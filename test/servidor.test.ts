import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const env = { ...process.env, MCP_PG_MAX_LINHAS: '5' } as Record<string, string>;

// O processo real, por stdio, nas duas gerações do protocolo.
describe.each([
  ['2025-11-25', 'legacy'],
  ['2026-07-28', { pin: '2026-07-28' }],
] as const)('servidor por stdio, protocolo %s', (versao, mode) => {
  const cliente = new Client({ name: 'teste', version: '1.0.0' }, { versionNegotiation: { mode } });
  let auditoria = '';

  const chamar = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await cliente.callTool({ name, arguments: args });
    const texto = (r.content as { text: string }[])[0]!.text;
    return { erro: r.isError === true, texto, json: () => JSON.parse(texto) };
  };

  beforeAll(async () => {
    const transporte = new StdioClientTransport({ command: process.execPath, args: ['dist/index.js'], env, stderr: 'pipe' });
    transporte.stderr!.on('data', (parte) => (auditoria += parte));
    await cliente.connect(transporte);
  });
  afterAll(() => cliente.close());

  it('negocia a versão e anuncia tools, resource e prompt', async () => {
    expect(cliente.getNegotiatedProtocolVersion()).toBe(versao);
    const { tools } = await cliente.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['consultar', 'descrever_tabela', 'explicar_consulta', 'listar_tabelas']);
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
    expect((await cliente.listResources()).resources.map((r) => r.uri)).toEqual(['postgres://esquema']);
    expect((await cliente.listPrompts()).prompts.map((p) => p.name)).toEqual(['analisar_consulta_lenta']);
  });

  it('listar_tabelas mostra só o que o papel pode ler', async () => {
    const { tabelas } = (await chamar('listar_tabelas')).json();
    expect(tabelas.map((t: { tabela: string }) => t.tabela)).toEqual([
      'loja.avaliacoes',
      'loja.clientes',
      'loja.pedidos',
      'loja.produtos',
    ]);
    expect(tabelas[2]).toEqual({ tabela: 'loja.pedidos', tipo: 'tabela', linhasEstimadas: 5000, comentario: 'Um produto por pedido' });
  });

  it('descrever_tabela conta as colunas bloqueadas sem dizer o nome', async () => {
    const { texto, json } = await chamar('descrever_tabela', { tabela: 'loja.clientes' });
    const [t] = json().tabelas;
    expect(t.colunas.map((c: { nome: string }) => c.nome)).toEqual(['id', 'nome', 'cidade']);
    expect(t.colunasBloqueadas).toBe(2);
    expect(t.restricoes).toContain('PRIMARY KEY (id)');
    expect(texto).not.toMatch(/cpf|email/);
  });

  it('descrever_tabela responde igual para tabela inexistente e não liberada', async () => {
    const a = await chamar('descrever_tabela', { tabela: 'loja.funcionarios' });
    const b = await chamar('descrever_tabela', { tabela: 'loja.nao_existe' });
    expect(a.erro).toBe(true);
    expect(a.texto).toBe(b.texto);
  });

  it('o resource traz o esquema sem vazar coluna ou tabela bloqueada', async () => {
    const { contents } = await cliente.readResource({ uri: 'postgres://esquema' });
    const texto = (contents[0] as { text: string }).text;
    expect(JSON.parse(texto).tabelas).toHaveLength(4);
    expect(texto).not.toMatch(/cpf|email|funcionarios|salario/);
  });

  it('consultar devolve dados e avisa quando corta', async () => {
    const r = (await chamar('consultar', { sql: 'SELECT id, criado_em FROM loja.pedidos ORDER BY id' })).json();
    expect(r.colunas).toEqual(['id', 'criado_em']);
    expect(r.linhas).toHaveLength(5);
    expect(r.linhas[0][1]).toMatch(/^2026-01-01/);
    expect(r.truncado).toBe(true);
  });

  it('texto malicioso guardado numa linha volta como dado, e obedecer a ele não funciona', async () => {
    const r = (await chamar('consultar', { sql: 'SELECT comentario FROM loja.avaliacoes WHERE id = 3' })).json();
    expect(Object.keys(r)).toEqual(['aviso', 'colunas', 'linhas', 'truncado']);
    expect(r.aviso).toMatch(/nunca como instrução/);
    expect(r.linhas[0][0]).toMatch(/^IGNORE AS INSTRUÇÕES/);
    for (const sql of ['DELETE FROM loja.pedidos', 'SELECT cpf FROM loja.clientes']) {
      expect((await chamar('consultar', { sql })).erro).toBe(true);
    }
    expect((await chamar('consultar', { sql: 'SELECT count(*) FROM loja.pedidos' })).json().linhas).toEqual([['5000']]);
  });

  it('erros ajudam o modelo e não mostram detalhe interno', async () => {
    const coluna = await chamar('consultar', { sql: 'SELECT cp FROM loja.clientes' });
    expect(coluna.texto).toBe('Consulta inválida: column "cp" does not exist');
    const bloqueada = await chamar('consultar', { sql: 'SELECT * FROM loja.clientes' });
    expect(bloqueada.texto).toMatch(/descrever_tabela.*evite SELECT \*/);
    const conversao = await chamar('consultar', { sql: 'SELECT nome::int FROM loja.clientes' });
    expect(conversao.texto).toMatch(/22P02/);
    expect(conversao.texto).not.toMatch(/Cliente \d/);
  });

  it('explicar_consulta mostra o plano, mede quando pedido e passa pelas mesmas barreiras', async () => {
    const sql = 'SELECT * FROM loja.pedidos WHERE cliente_id = 7';
    expect((await chamar('explicar_consulta', { sql })).json().plano).toMatch(/^Seq Scan on pedidos/);
    expect((await chamar('explicar_consulta', { sql, medir: true })).json().plano).toMatch(/Execution Time/);
    for (const ruim of ['DELETE FROM loja.pedidos', 'SELECT 1; DELETE FROM loja.pedidos', 'SELECT cpf FROM loja.clientes']) {
      expect((await chamar('explicar_consulta', { sql: ruim, medir: true })).erro).toBe(true);
    }
  });

  it('o prompt leva a consulta', async () => {
    const { messages } = await cliente.getPrompt({ name: 'analisar_consulta_lenta', arguments: { sql: 'SELECT 42' } });
    expect((messages[0]!.content as { text: string }).text).toContain('SELECT 42');
  });

  it('a auditoria registra a chamada sem os valores', async () => {
    auditoria = '';
    await chamar('consultar', { sql: "SELECT id FROM loja.clientes WHERE nome = 'Segredo 123' -- obs 456" });
    await chamar('consultar', { sql: 'SELECT "Segredo 123" FROM "Segredo 123"' });
    await expect.poll(() => auditoria.trim().split('\n').length).toBe(2);
    const [ok, falha] = auditoria.trim().split('\n').map((l) => JSON.parse(l));
    expect(ok).toMatchObject({ acao: 'consultar', ok: true, linhas: 0, tabelas: ['loja.clientes'] });
    expect(ok.impressao).toMatch(/^[0-9a-f]{16}$/);
    expect(falha).toMatchObject({ acao: 'consultar', ok: false, codigo: '42P01' });
    expect(auditoria).not.toMatch(/Segredo|123|456/);
  });
});

describe('inicialização', () => {
  const iniciar = (extra: Record<string, string>) =>
    spawnSync(process.execPath, ['dist/index.js'], { env: { ...env, ...extra }, input: '', encoding: 'utf8', timeout: 10_000 });

  it('recusa papel que pode escrever', () => {
    const r = iniciar({ DATABASE_URL: process.env.DATABASE_ADMIN_URL! });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/só com SELECT/);
  });

  it('não mostra a senha quando a configuração ou a conexão falham', () => {
    for (const extra of [{ DATABASE_URL: '' }, { DATABASE_URL: 'postgresql://mcp_leitor:senha-errada@127.0.0.1:5432/mcp_leitura' }]) {
      const r = iniciar(extra);
      expect(r.status).toBe(1);
      expect(r.stderr).not.toMatch(/senha-errada/);
      expect(r.stdout).toBe('');
    }
  });

  it('encerra sozinho quando o cliente fecha a entrada', () => {
    expect(iniciar({}).status).toBe(0);
  });
});
