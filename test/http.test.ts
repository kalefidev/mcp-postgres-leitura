import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lerConfig } from '../src/banco.js';
import { criarHttp } from '../src/http.js';
import { chaves, emissor, emitir, url } from './tokens.js';

const config = lerConfig(process.env);
const http = criarHttp(config, { url, emissor, chaves });
const authorization = `Bearer ${await emitir()}`;

// Um POST cru, para o que um cliente correto não faria.
const post = (headers: Record<string, string> = {}, corpo: unknown = LISTAR, destino: URL | string = url) =>
  http(
    new Request(destino, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization, ...headers },
      body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
    }),
  );
const LISTAR = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

beforeAll(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
afterAll(() => vi.restoreAllMocks());

describe.each([
  ['2025-11-25', 'legacy'],
  ['2026-07-28', { pin: '2026-07-28' }],
] as const)('cliente oficial por HTTP, protocolo %s', (versao, mode) => {
  const cliente = new Client({ name: 'teste', version: '1.0.0' }, { versionNegotiation: { mode } });
  const respostas: Response[] = [];

  beforeAll(async () => {
    const buscar = async (destino: string | URL | Request, init?: RequestInit) => {
      const resposta = await http(new Request(destino, init));
      respostas.push(resposta);
      return resposta;
    };
    await cliente.connect(new StreamableHTTPClientTransport(url, { fetch: buscar, requestInit: { headers: { authorization } } }));
  });
  afterAll(() => cliente.close());

  it('negocia a versão, lista e consulta', async () => {
    expect(cliente.getNegotiatedProtocolVersion()).toBe(versao);
    expect((await cliente.listTools()).tools).toHaveLength(4);
    const r = await cliente.callTool({ name: 'consultar', arguments: { sql: 'SELECT count(*) FROM loja.pedidos' } });
    expect(JSON.parse((r.content as { text: string }[])[0]!.text).linhas).toEqual([['5000']]);
  });

  it('mantém as barreiras do banco', async () => {
    for (const sql of ['DELETE FROM loja.pedidos', 'SELECT cpf FROM loja.clientes']) {
      expect((await cliente.callTool({ name: 'consultar', arguments: { sql } })).isError).toBe(true);
    }
  });

  it('não cria sessão nem promete avisos de mudança', () => {
    expect(respostas.length).toBeGreaterThan(0);
    expect(respostas.every((r) => !r.headers.has('mcp-session-id'))).toBe(true);
    expect(JSON.stringify(cliente.getServerCapabilities())).not.toMatch(/"(listChanged|subscribe)":true/);
  });
});

describe('transporte HTTP', () => {
  it.each(['https://atacante.invalid', 'http://localhost:3000', 'null'])('recusa a origem %s', async (origin) => {
    expect((await post({ origin })).status).toBe(403);
  });

  it('aceita requisição sem Origin ou da própria origem', async () => {
    expect((await post()).status).toBe(200);
    expect((await post({ origin: url.origin })).status).toBe(200);
  });

  it('só atende POST no caminho do MCP', async () => {
    for (const method of ['GET', 'DELETE']) expect((await http(new Request(url, { method, headers: { authorization } }))).status).toBe(405);
    expect((await post({}, LISTAR, new URL('/outro', url))).status).toBe(404);
  });

  it('recusa corpo grande e corpo que não é JSON', async () => {
    expect((await post({}, { ...LISTAR, params: { x: 'a'.repeat(100_000) } })).status).toBe(413);
    expect((await post({}, '{')).status).toBe(400);
  });

  // Um fluxo aberto prenderia uma das poucas execuções simultâneas da Lambda.
  it('recusa na hora a assinatura de avisos', async () => {
    const versao = '2026-07-28';
    const r = await post(
      { 'mcp-protocol-version': versao, 'mcp-method': 'subscriptions/listen' },
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'subscriptions/listen',
        params: {
          notifications: { toolsListChanged: true },
          _meta: {
            'io.modelcontextprotocol/protocolVersion': versao,
            'io.modelcontextprotocol/clientInfo': { name: 'teste', version: '1.0.0' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      },
    );
    expect(await r.text()).toMatch(/Subscription limit reached/);
  });

  it('não atende com um papel que escreve, e não explica por quê a quem chama', async () => {
    const comDono = criarHttp({ ...config, url: process.env.DATABASE_ADMIN_URL! }, { url, emissor, chaves });
    const r = await comDono(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization }, body: JSON.stringify(LISTAR) }));
    expect(r.status).toBe(503);
    expect(await r.text()).not.toMatch(/papel|DATABASE_URL|SELECT/);
  });
});
