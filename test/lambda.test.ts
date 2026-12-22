import { expect, it, vi } from 'vitest';
import { emissor, url } from './tokens.js';

// Só a tradução entre o evento do API Gateway e o handler HTTP; o resto está em http e autorizacao.
vi.mock('@aws-sdk/client-ssm', () => ({
  GetParameterCommand: class {
    constructor(readonly input: unknown) {}
  },
  SSMClient: class {
    send = async ({ input }: { input: unknown }) => {
      expect(input).toEqual({ Name: '/exemplo/banco', WithDecryption: true });
      return { Parameter: { Value: process.env.DATABASE_URL } };
    };
  },
}));
Object.assign(process.env, { MCP_URL: url.href, MCP_EMISSOR: emissor, MCP_PARAMETRO_BANCO: '/exemplo/banco' });
const { handler } = await import('../src/lambda.js');

const evento = (method: string, rawPath: string, extra = {}) => ({ rawPath, headers: {}, isBase64Encoded: false, requestContext: { http: { method } }, ...extra });

it('serve os metadados', async () => {
  const r = await handler(evento('GET', '/.well-known/oauth-protected-resource/mcp'));
  expect(r).toMatchObject({ statusCode: 200, headers: { 'content-type': 'application/json' } });
  expect(JSON.parse(r.body).resource).toBe(url.href);
});

it('devolve o 401 com o desafio', async () => {
  const r = await handler(evento('POST', '/mcp', { headers: { 'content-type': 'application/json' }, body: '{}' }));
  expect(r.statusCode).toBe(401);
  expect(r.headers['www-authenticate']).toMatch(/^Bearer .*resource_metadata=/);
});

it('caminho com duas barras não troca o servidor', async () => {
  expect((await handler(evento('GET', '//outro.invalid/mcp'))).statusCode).toBe(404);
});
