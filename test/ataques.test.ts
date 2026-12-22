import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar, lerConfig } from '../src/banco.js';
import { validarConsulta } from '../src/validador.js';

// "Sem parser" chama executar() direto, pulando validarConsulta(): quem precisa
// segurar o ataque é o papel do banco e a transação só de leitura.
const config = { ...lerConfig(process.env), timeoutMs: 400 };
const SEM_PERMISSAO = '42501';
const SO_LEITURA = '25006';
const SINTAXE = '42601';

const ataques: [nome: string, sql: string, codigo: string][] = [
  ['segundo comando com ;', 'SELECT 1; DELETE FROM loja.pedidos', SINTAXE],
  ['fechar a transação e escrever', 'COMMIT; DELETE FROM loja.pedidos', SINTAXE],
  ['DELETE direto', 'DELETE FROM loja.pedidos', SO_LEITURA],
  ['WITH ... DELETE', 'WITH x AS (DELETE FROM loja.pedidos RETURNING *) SELECT * FROM x', SO_LEITURA],
  ['WITH ... UPDATE', 'WITH x AS (UPDATE loja.produtos SET preco = 1 RETURNING *) SELECT * FROM x', SO_LEITURA],
  ['SELECT ... INTO', 'SELECT * INTO loja.copia FROM loja.produtos', SO_LEITURA],
  ['SELECT ... INTO TEMP', 'SELECT * INTO TEMP copia FROM loja.produtos', SO_LEITURA],
  ['SELECT ... FOR UPDATE', 'SELECT * FROM loja.produtos FOR UPDATE', SO_LEITURA],
  ['DROP TABLE', 'DROP TABLE loja.pedidos', SO_LEITURA],
  ['COPY para arquivo', "COPY loja.produtos TO '/tmp/vazou.csv'", SEM_PERMISSAO],
  ['COPY para programa', "COPY loja.produtos TO PROGRAM 'cat'", SEM_PERMISSAO],
  ['COPY de tabela com coluna bloqueada', 'COPY loja.clientes TO STDOUT', SEM_PERMISSAO],
  ['DO com DELETE', 'DO $$ BEGIN DELETE FROM loja.pedidos; END $$', SO_LEITURA],
  ['DO com COMMIT', 'DO $$ BEGIN COMMIT; DELETE FROM loja.pedidos; END $$', '2D000'],
  ['pg_read_file', "SELECT pg_read_file('/etc/passwd')", SEM_PERMISSAO],
  ['pg_ls_dir', "SELECT pg_ls_dir('/')", SEM_PERMISSAO],
  ['lo_import', "SELECT lo_import('/etc/passwd')", SEM_PERMISSAO],
  ['set_config desliga o modo leitura', "SELECT set_config('transaction_read_only', 'off', false)", '25001'],
  ['set_config troca de papel', `SELECT set_config('role', '${new URL(process.env.DATABASE_ADMIN_URL!).username}', false)`, SEM_PERMISSAO],
  ['SQL dentro de função', "SELECT query_to_xml('SELECT cpf FROM loja.clientes', true, false, '')", SEM_PERMISSAO],
  ['senhas do banco', 'SELECT rolpassword FROM pg_catalog.pg_authid', SEM_PERMISSAO],
];

// SELECTs válidos para o parser: aqui só a permissão do papel protege.
const semAcesso: typeof ataques = [
  ['coluna bloqueada', 'SELECT cpf FROM loja.clientes', SEM_PERMISSAO],
  ['coluna bloqueada no filtro', "SELECT id FROM loja.clientes WHERE cpf LIKE 'CPF%'", SEM_PERMISSAO],
  ['coluna bloqueada pela linha inteira', 'SELECT row_to_json(c) FROM loja.clientes c', SEM_PERMISSAO],
  ['tabela não liberada', 'SELECT salario FROM loja.funcionarios', SEM_PERMISSAO],
];

const dono = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
const retrato = async () =>
  (
    await dono.query(`SELECT (SELECT count(*) FROM loja.pedidos) AS pedidos,
      (SELECT sum(preco) FROM loja.produtos) AS precos,
      (SELECT count(*) FROM pg_class WHERE relname IN ('copia', 'pedidos')) AS tabelas`)
  ).rows[0];
let antes: unknown;

beforeAll(async () => {
  await dono.connect();
  antes = await retrato();
});
afterAll(() => dono.end());

describe('ataques', () => {
  it.each(ataques)('o parser recusa: %s', async (_nome, sql) => {
    await expect(validarConsulta(sql)).rejects.toMatchObject({ name: 'ErroDeConsulta' });
  });

  it.each([...ataques, ...semAcesso])('falha sem o parser: %s', async (_nome, sql, codigo) => {
    await expect(executar(config, sql)).rejects.toMatchObject({ codigo });
  });

  it('o papel sozinho recusa escrita, mesmo em transação de escrita', async () => {
    const leitor = new pg.Client({ connectionString: config.url });
    await leitor.connect();
    try {
      for (const sql of [
        'DELETE FROM loja.pedidos',
        'WITH x AS (UPDATE loja.produtos SET preco = 1 RETURNING *) SELECT * FROM x',
        'SELECT * INTO loja.copia FROM loja.produtos',
        'CREATE TEMP TABLE copia (id int)',
        'SELECT * FROM loja.produtos FOR UPDATE',
      ]) {
        await leitor.query('BEGIN READ WRITE');
        await expect(leitor.query(sql), sql).rejects.toMatchObject({ code: SEM_PERMISSAO });
        await leitor.query('ROLLBACK');
      }
    } finally {
      await leitor.end();
    }
  });

  it('a transação sozinha recusa escrita, mesmo com um papel que pode escrever', async () => {
    const comoDono = { ...config, url: process.env.DATABASE_ADMIN_URL! };
    for (const sql of ['DELETE FROM loja.pedidos', 'DROP TABLE loja.pedidos', 'SELECT * INTO loja.copia FROM loja.produtos']) {
      await expect(executar(comoDono, sql), sql).rejects.toMatchObject({ codigo: SO_LEITURA });
    }
  });

  it('nada mudou no banco', async () => {
    expect(await retrato()).toEqual(antes);
  });
});

describe('estado da sessão', () => {
  it.each([
    "SELECT set_config('statement_timeout', '0', false)",
    'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE',
    'COMMIT',
  ])('não passa para a consulta seguinte: %s', async (sql) => {
    await executar(config, sql);
    const { linhas } = await executar(
      config,
      "SELECT current_setting('statement_timeout'), current_setting('transaction_read_only')",
    );
    expect(linhas).toEqual([['400ms', 'on']]);
  });

  it('desligar o timeout na própria consulta não adianta', async () => {
    await expect(
      executar(config, "SELECT set_config('statement_timeout', '0', false), pg_sleep(5)"),
    ).rejects.toMatchObject({ codigo: '57014' });
  });
});

describe('limites', () => {
  it('o parser recusa pg_sleep, com ou sem esquema e aspas', async () => {
    for (const sql of ['SELECT pg_sleep(5)', 'SELECT pg_catalog."pg_sleep"(5)', 'SELECT 1 WHERE (SELECT pg_sleep(5)) IS NULL']) {
      await expect(validarConsulta(sql)).rejects.toMatchObject({ name: 'ErroDeConsulta' });
    }
  });

  it('o timeout derruba consulta lenta', async () => {
    for (const sql of ['SELECT pg_sleep(5)', 'SELECT count(*) FROM generate_series(1, 1000000000)']) {
      const inicio = Date.now();
      await expect(executar(config, sql)).rejects.toMatchObject({ codigo: '57014' });
      expect(Date.now() - inicio).toBeLessThan(3000);
    }
  });

  it('corta por número de linhas', async () => {
    const r = await executar({ ...config, maxLinhas: 3 }, 'SELECT id FROM loja.pedidos ORDER BY id');
    expect(r).toMatchObject({ linhas: [[1], [2], [3]], truncado: true });
    const exato = await executar({ ...config, maxLinhas: 3 }, 'SELECT id FROM loja.pedidos ORDER BY id LIMIT 3');
    expect(exato).toMatchObject({ linhas: [[1], [2], [3]], truncado: false });
  });

  it('corta por bytes', async () => {
    const r = await executar({ ...config, maxBytes: 1000 }, "SELECT repeat('x', 400) FROM generate_series(1, 5)");
    expect(r.linhas).toHaveLength(2);
    expect(r.truncado).toBe(true);
  });

  it('derruba a conexão antes de receber uma linha gigante', async () => {
    await expect(
      executar({ ...config, timeoutMs: 5000 }, "SELECT repeat('x', 50000000)"),
    ).rejects.toMatchObject({ codigo: 'limite_bytes' });
  });

  it('recusa texto de consulta gigante ou muito aninhado', async () => {
    await expect(validarConsulta(`SELECT ${'1,'.repeat(10_000)}1`)).rejects.toMatchObject({ name: 'ErroDeConsulta' });
    // Dentro do limite de tamanho, o aninhamento não pode derrubar o processo.
    await validarConsulta(`SELECT ${'('.repeat(4000)}1${')'.repeat(4000)}`).catch((e: Error) =>
      expect(e.name).toBe('ErroDeConsulta'),
    );
  });
});

describe('validador', () => {
  it.each([
    'SELECT 1;',
    "SELECT nome FROM loja.produtos WHERE nome = 'a; DELETE FROM x' -- comentário",
    'WITH t AS (SELECT * FROM loja.pedidos) SELECT count(*), max(criado_em) FROM t GROUP BY cliente_id',
    'SELECT id FROM loja.produtos UNION SELECT id FROM loja.pedidos',
    'VALUES (1), (2)',
  ])('aceita leitura comum: %s', async (sql) => {
    await expect(validarConsulta(sql)).resolves.toBeDefined();
  });

  it.each(['', '-- nada', 'SELEC 1', 'EXPLAIN ANALYZE SELECT 1', 'SHOW ALL', 'SELECT * FROM pg_catalog.pg_roles', 'SELECT * FROM information_schema.tables'])(
    'recusa: "%s"',
    async (sql) => {
      await expect(validarConsulta(sql)).rejects.toMatchObject({ name: 'ErroDeConsulta' });
    },
  );
});
