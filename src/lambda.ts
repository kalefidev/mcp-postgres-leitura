import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { lerConfig } from './banco.js';
import { criarHttp } from './http.js';

/** Só o que é usado do evento do API Gateway (HTTP API, formato 2.0). */
interface Evento {
  rawPath: string;
  headers: Record<string, string>;
  body?: string;
  isBase64Encoded: boolean;
  requestContext: { http: { method: string } };
}

const { MCP_URL, MCP_EMISSOR, MCP_PARAMETRO_BANCO } = process.env;
if (!MCP_URL || !MCP_EMISSOR || !MCP_PARAMETRO_BANCO) throw new Error('Defina MCP_URL, MCP_EMISSOR e MCP_PARAMETRO_BANCO.');

// Uma leitura por processo. A conexão do banco nunca passa pelas variáveis da Lambda.
const { Parameter } = await new SSMClient().send(new GetParameterCommand({ Name: MCP_PARAMETRO_BANCO, WithDecryption: true }));
const http = criarHttp(lerConfig({ ...process.env, DATABASE_URL: Parameter?.Value }), { url: new URL(MCP_URL), emissor: MCP_EMISSOR });

export async function handler({ rawPath, headers, body, isBase64Encoded, requestContext }: Evento) {
  const destino = new URL(MCP_URL!);
  destino.pathname = rawPath;
  const resposta = await http(
    new Request(destino, { method: requestContext.http.method, headers, body: body && Buffer.from(body, isBase64Encoded ? 'base64' : 'utf8') }),
  );
  return { statusCode: resposta.status, headers: Object.fromEntries(resposta.headers), body: await resposta.text() };
}
