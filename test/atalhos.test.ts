import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listarAtalhos } from '../src/atalhos.js';
import { executar, lerConfig } from '../src/banco.js';
import { exigirPapelDeLeitura } from '../src/esquema.js';

// Objetos que o dono do banco cria e que, por baixo, leem ou escrevem com mais poder do que o papel.
// Um papel só destes testes os enxerga: o mcp_leitor dos outros arquivos não é afetado.
const adminUrl = process.env.DATABASE_ADMIN_URL!;
const dono = new pg.Client({ connectionString: adminUrl });
await dono.connect();
const { super: superusuario, usuario } = (
  await dono.query('SELECT rolsuper AS super, rolname AS usuario FROM pg_roles WHERE rolname = current_user')
).rows[0];

const url = new URL(process.env.DATABASE_URL!);
url.username = 'mcp_atalhos';
const config = { ...lerConfig(process.env), url: url.href };

const limpar = `
DROP SCHEMA IF EXISTS atalhos CASCADE;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'mcp_atalhos') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA loja FROM mcp_atalhos;
    REVOKE ALL ON SCHEMA loja FROM mcp_atalhos;
    DROP ROLE mcp_atalhos;
  END IF;
END $$;`;
const montar = `
CREATE ROLE mcp_atalhos LOGIN NOINHERIT PASSWORD ${pg.escapeLiteral(decodeURIComponent(url.password))};
GRANT USAGE ON SCHEMA loja TO mcp_atalhos;
GRANT SELECT (id, nome, cidade) ON loja.clientes TO mcp_atalhos;
GRANT SELECT ON loja.pedidos TO mcp_atalhos;
CREATE SCHEMA atalhos;
GRANT USAGE ON SCHEMA atalhos TO mcp_atalhos;

CREATE TABLE atalhos.marcas (n integer);
CREATE TABLE atalhos.contratos (id integer, dono text);
INSERT INTO atalhos.contratos VALUES (1, 'mcp_atalhos'), (2, 'outra pessoa');
ALTER TABLE atalhos.contratos ENABLE ROW LEVEL SECURITY;
CREATE POLICY so_os_seus ON atalhos.contratos USING (dono = current_user);
GRANT SELECT ON atalhos.contratos TO mcp_atalhos;

-- Vazam.
CREATE FUNCTION atalhos.f_cpf(integer) RETURNS text LANGUAGE sql SECURITY DEFINER AS 'SELECT cpf FROM loja.clientes WHERE id = $1';
CREATE VIEW atalhos.v_direta AS SELECT id, cpf FROM loja.clientes;
CREATE VIEW atalhos.v_filtro AS SELECT id FROM loja.clientes WHERE cpf = 'CPF-FICTICIO-007';
CREATE VIEW atalhos.v_linha AS SELECT id, row_to_json(c) AS linha FROM loja.clientes c;
CREATE VIEW atalhos.v_escondida AS SELECT id, email FROM loja.clientes;
CREATE VIEW atalhos.v_aninhada AS SELECT id, email AS contato FROM atalhos.v_escondida;
CREATE MATERIALIZED VIEW atalhos.v_copia AS SELECT id, cpf FROM loja.clientes;
CREATE VIEW atalhos.v_sem_rls AS SELECT id FROM atalhos.contratos;

-- Tentam escrever.
CREATE FUNCTION atalhos.f_grava() RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'INSERT INTO atalhos.marcas VALUES (1) RETURNING n';
CREATE FUNCTION atalhos.f_desliga() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS
  $$ BEGIN PERFORM set_config('transaction_read_only', 'off', true); INSERT INTO atalhos.marcas VALUES (2); RETURN 2; END $$;

-- Não contornam nada: o servidor não pode reclamar destes.
CREATE VIEW atalhos.v_segura AS SELECT c.nome, p.criado_em FROM loja.clientes c JOIN loja.pedidos p ON p.cliente_id = c.id;
CREATE VIEW atalhos.v_de_quem_chama WITH (security_invoker) AS SELECT id, cpf FROM loja.clientes;
CREATE VIEW atalhos.v_sobre_a_de_quem_chama AS SELECT cpf FROM atalhos.v_de_quem_chama;
CREATE FUNCTION atalhos.f_de_quem_chama() RETURNS text LANGUAGE sql AS 'SELECT cpf FROM loja.clientes LIMIT 1';
CREATE FUNCTION atalhos.f_gatilho() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS 'BEGIN RETURN NEW; END';
CREATE FUNCTION atalhos.f_revogada() RETURNS text LANGUAGE sql SECURITY DEFINER AS 'SELECT cpf FROM loja.clientes LIMIT 1';

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA atalhos FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA atalhos TO mcp_atalhos;
REVOKE EXECUTE ON FUNCTION atalhos.f_revogada() FROM mcp_atalhos;
GRANT SELECT ON atalhos.v_direta, atalhos.v_filtro, atalhos.v_linha, atalhos.v_aninhada, atalhos.v_copia, atalhos.v_sem_rls,
  atalhos.v_segura, atalhos.v_de_quem_chama, atalhos.v_sobre_a_de_quem_chama TO mcp_atalhos;`;

const DO_DONO = `SECURITY DEFINER: roda com o poder de ${usuario}`;
const ESPERADOS = [
  { objeto: 'atalhos.f_cpf(integer)', motivo: DO_DONO },
  { objeto: 'atalhos.f_desliga()', motivo: DO_DONO },
  { objeto: 'atalhos.f_grava()', motivo: DO_DONO },
  { objeto: 'atalhos.v_aninhada', motivo: 'lê com o poder do dono: loja.clientes.email' },
  { objeto: 'atalhos.v_copia', motivo: 'lê com o poder do dono: loja.clientes.cpf' },
  { objeto: 'atalhos.v_direta', motivo: 'lê com o poder do dono: loja.clientes.cpf' },
  { objeto: 'atalhos.v_filtro', motivo: 'lê com o poder do dono: loja.clientes.cpf' },
  { objeto: 'atalhos.v_linha', motivo: 'lê com o poder do dono: loja.clientes.cpf, loja.clientes.email' },
  { objeto: 'atalhos.v_sem_rls', motivo: 'lê com o poder do dono: atalhos.contratos sem a segurança por linha' },
];

beforeAll(async () => {
  await dono.query(limpar);
  await dono.query(montar); // um texto só: tudo numa transação
});
afterAll(async () => {
  await dono.query(limpar);
  await dono.end();
});

describe('o vazamento existe: papel, transação e parser não seguram', () => {
  it.each([
    ['função SECURITY DEFINER', 'SELECT atalhos.f_cpf(7)', 'CPF-FICTICIO-007'],
    ['view', 'SELECT cpf FROM atalhos.v_direta WHERE id = 7', 'CPF-FICTICIO-007'],
    ['view que filtra pela coluna bloqueada', 'SELECT id FROM atalhos.v_filtro', 7],
    ['view que devolve a linha inteira', "SELECT linha->>'cpf' FROM atalhos.v_linha WHERE id = 7", 'CPF-FICTICIO-007'],
    ['view sobre view não liberada', 'SELECT contato FROM atalhos.v_aninhada WHERE id = 7', 'cliente7@exemplo.invalid'],
    ['view materializada', 'SELECT cpf FROM atalhos.v_copia WHERE id = 7', 'CPF-FICTICIO-007'],
    ['view que pula a segurança por linha', 'SELECT id FROM atalhos.v_sem_rls WHERE id = 2', 2],
  ])('%s', async (_nome, sql, valor) => {
    expect((await executar(config, sql)).linhas).toEqual([[valor]]);
  });
});

describe('o que o próprio banco já segura', () => {
  it.each([
    ['função que grava', 'SELECT atalhos.f_grava()', '25006'],
    ['função que tenta desligar o modo leitura', 'SELECT atalhos.f_desliga()', '25001'],
    ['view com security_invoker', 'SELECT cpf FROM atalhos.v_de_quem_chama', '42501'],
    ['view comum sobre uma com security_invoker', 'SELECT cpf FROM atalhos.v_sobre_a_de_quem_chama', '42501'],
    ['função que roda como quem chama', 'SELECT atalhos.f_de_quem_chama()', '42501'],
  ])('%s', async (_nome, sql, codigo) => {
    await expect(executar(config, sql)).rejects.toMatchObject({ codigo });
    expect((await dono.query('SELECT count(*)::int AS n FROM atalhos.marcas')).rows[0].n).toBe(0);
  });
});

describe('o servidor encontra os atalhos', () => {
  it('lista cada um com o motivo, e só eles', async () => {
    expect(await listarAtalhos(config)).toEqual(ESPERADOS);
  });

  it('não inicia, e diz o quê e o que fazer', async () => {
    const recusa = expect(exigirPapelDeLeitura(config)).rejects;
    await recusa.toMatchObject({ codigo: 'atalho', message: expect.stringMatching(/v_linha \(lê .*\.cpf.*MCP_PG_ACEITAR/s) });
  });

  it('inicia quando cada objeto é aceito pelo nome; um esquecido basta para recusar', async () => {
    const aceitos = lerConfig({ ...process.env, MCP_PG_ACEITAR: ESPERADOS.map((a) => a.objeto).join(' ; ') }).aceitos;
    await expect(exigirPapelDeLeitura({ ...config, aceitos })).resolves.toBeUndefined();
    await expect(exigirPapelDeLeitura({ ...config, aceitos: aceitos.slice(1) })).rejects.toMatchObject({ codigo: 'atalho' });
  });

  it('não reclama do papel de exemplo', async () => {
    expect(await listarAtalhos(lerConfig(process.env))).toEqual([]);
  });
});

// Precisam de superusuário para criar: rodam no CI.
describe.skipIf(!superusuario)('fora da transação só de leitura', () => {
  beforeAll(() => dono.query('CREATE EXTENSION IF NOT EXISTS dblink SCHEMA atalhos'));

  it('uma função que abre outra conexão grava de verdade, e é encontrada', async () => {
    const { pathname, password } = new URL(adminUrl);
    const conexao = `host=127.0.0.1 dbname=${pathname.slice(1)} user=${usuario} password=${decodeURIComponent(password)}`;
    await dono.query(`
      CREATE FUNCTION atalhos.f_dblink() RETURNS text LANGUAGE sql SECURITY DEFINER AS
        $f$ SELECT atalhos.dblink_exec(${pg.escapeLiteral(conexao)}, 'INSERT INTO atalhos.marcas VALUES (3)') $f$`);
    await executar(config, 'SELECT atalhos.f_dblink()');
    expect((await dono.query('SELECT n FROM atalhos.marcas')).rows).toEqual([{ n: 3 }]);

    const objetos = (await listarAtalhos(config)).map((a) => a.objeto);
    expect(objetos).toContain('atalhos.f_dblink()');
    expect(objetos).toContain('extensão dblink'); // o EXECUTE dela é público por padrão
  });

  it('função em linguagem sem restrições é encontrada mesmo rodando como quem chama', async () => {
    await dono.query(`
      CREATE LANGUAGE atalhos_livre HANDLER plpgsql_call_handler;
      CREATE FUNCTION atalhos.f_livre() RETURNS integer LANGUAGE atalhos_livre AS 'BEGIN RETURN 1; END'`);
    try {
      expect(await listarAtalhos(config)).toContainEqual({ objeto: 'atalhos.f_livre()', motivo: 'linguagem sem restrições: atalhos_livre' });
    } finally {
      await dono.query('DROP LANGUAGE atalhos_livre CASCADE');
    }
  });
});
