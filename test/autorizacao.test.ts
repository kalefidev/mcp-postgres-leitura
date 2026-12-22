import { SignJWT, UnsecuredJWT } from 'jose';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { lerConfig } from '../src/banco.js';
import { criarHttp } from '../src/http.js';
import { chaves, emissor, emitir, escopo, url } from './tokens.js';

const config = lerConfig(process.env);
const http = criarHttp(config, { url, emissor, chaves });
const METADADOS = 'https://mcp.exemplo.invalid/.well-known/oauth-protected-resource/mcp';

const pedido = (authorization?: string, destino: URL | string = url) =>
  new Request(destino, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(authorization !== undefined && { authorization }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'consultar', arguments: { sql: 'SELECT 42 AS n' } } }),
  });

const log = vi.spyOn(console, 'error').mockImplementation(() => {});
beforeEach(() => void log.mockClear());
afterAll(() => vi.restoreAllMocks());

const agora = () => Math.floor(Date.now() / 1000);
const declaracoes = () => ({ iss: emissor, aud: url.href, token_use: 'access', scope: escopo, exp: agora() + 300 });

const recusados: [nome: string, authorization: () => Promise<string> | string | undefined][] = [
  ['ausente', () => undefined],
  ['vazio', () => 'Bearer '],
  ['de outro esquema', async () => `Basic ${await emitir()}`],
  ['que não é JWT', () => 'Bearer abc'],
  ['vencido', async () => `Bearer ${await emitir({ exp: agora() - 1 })}`],
  ['sem validade', async () => `Bearer ${await emitir({ exp: undefined })}`],
  ['sem usuário', async () => `Bearer ${await emitir({ sub: undefined })}`],
  ['ainda não válido', async () => `Bearer ${await emitir({ nbf: agora() + 300 })}`],
  ['de outro emissor', async () => `Bearer ${await emitir({ iss: `${emissor}2` })}`],
  ['de outro público', async () => `Bearer ${await emitir({ aud: 'https://outro.exemplo.invalid/mcp' })}`],
  ['de público parecido', async () => `Bearer ${await emitir({ aud: `${url.href}/outro` })}`],
  ['sem público (login sem o parâmetro resource)', async () => `Bearer ${await emitir({ aud: undefined })}`],
  ['de identidade, e não de acesso', async () => `Bearer ${await emitir({ token_use: 'id' })}`],
  ['assinado por outra chave', async () => `Bearer ${await emitir({}, { chaveErrada: true })}`],
  ['com o conteúdo trocado', async () => {
    const [cabeca, , assinatura] = (await emitir()).split('.');
    return `Bearer ${cabeca}.${Buffer.from(JSON.stringify({ ...declaracoes(), sub: 'outro' })).toString('base64url')}.${assinatura}`;
  }],
  ['sem assinatura (alg none)', () => `Bearer ${new UnsecuredJWT(declaracoes()).encode()}`],
  ['HS256 assinado com um segredo qualquer', async () =>
    `Bearer ${await new SignJWT(declaracoes()).setProtectedHeader({ alg: 'HS256', kid: 'k1' }).sign(new TextEncoder().encode('x'.repeat(32)))}`],
];

describe('autorização', () => {
  it.each(recusados)('401 para token %s', async (_, authorization) => {
    const r = await http(pedido(await authorization()));
    expect(r.status).toBe(401);
    const desafio = r.headers.get('www-authenticate')!;
    expect(desafio).toMatch(/^Bearer [\x20-\x7e]+$/); // a RFC 6750 só permite ASCII
    expect(desafio).toContain(`resource_metadata="${METADADOS}"`);
    expect(desafio).toContain(`scope="${escopo}"`);
  });

  it.each([undefined, '', 'openid', 'consultar', `${escopo}2`])('403 para token com escopo %s', async (scope) => {
    const r = await http(pedido(`Bearer ${await emitir({ scope })}`));
    expect(r.status).toBe(403);
    expect(r.headers.get('www-authenticate')).toMatch(/error="insufficient_scope"/);
    expect(r.headers.get('www-authenticate')).toContain(`scope="${escopo}"`);
  });

  it('não aceita token na URL', async () => {
    expect((await http(pedido(undefined, `${url}?access_token=${await emitir()}`))).status).toBe(401);
  });

  it('sem autorização não toca no banco', async () => {
    const semBanco = criarHttp({ ...config, url: 'postgresql://ninguem:x@127.0.0.1:1/nada' }, { url, emissor, chaves });
    expect((await semBanco(pedido())).status).toBe(401);
    expect((await semBanco(pedido(`Bearer ${await emitir()}`))).status).toBe(503);
  });

  it('com token válido consulta, registra quem foi e não leva o token adiante', async () => {
    const token = await emitir();
    const request = pedido(`Bearer ${token}`);
    const r = await http(request);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('[[42]]');
    expect(request.headers.has('authorization')).toBe(false);
    const registros = log.mock.calls.flat().join('\n');
    expect(registros).toMatch(/"acao":"consultar".*"quem":"usuario-ficticio"/);
    expect(registros).not.toContain(token.split('.')[2]);
  });

  it('falha ao buscar as chaves é erro do servidor, não do token', async () => {
    const semChaves = criarHttp(config, { url, emissor, chaves: async () => Promise.reject(new TypeError('fetch failed')) });
    const r = await semChaves(pedido(`Bearer ${await emitir()}`));
    expect(r.status).toBe(500);
    expect(await r.text()).not.toMatch(/fetch/);
  });
});

describe('metadados do recurso (RFC 9728)', () => {
  it('são públicos e apontam para o emissor', async () => {
    const r = await http(new Request(METADADOS));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      resource: url.href,
      authorization_servers: [emissor],
      scopes_supported: [escopo],
      bearer_methods_supported: ['header'],
      resource_name: 'mcp-postgres-leitura',
    });
  });
});
