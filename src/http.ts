import { createMcpHandler, originValidationResponse } from '@modelcontextprotocol/server';
import type { Config } from './banco.js';
import { traduzirErro } from './erros.js';
import { exigirPapelDeLeitura } from './esquema.js';
import { criarServidor } from './servidor.js';

export interface OpcoesHttp {
  /** Endereço público do servidor, por exemplo https://exemplo.com/mcp. */
  url: URL;
}

/** Atende o MCP por Streamable HTTP sem sessão: cada POST cria e descarta um servidor. */
export function criarHttp(config: Config, { url }: OpcoesHttp): (request: Request) => Promise<Response> {
  const mcp = createMcpHandler(() => criarServidor(config), {
    maxRequestBodySize: 64_000,
    maxSubscriptions: 0, // um fluxo aberto prenderia a execução até o tempo limite
  });

  // Uma vez por processo, como no stdio. Falha não fica guardada: a próxima chamada tenta de novo.
  let papelConferido: Promise<void> | undefined;
  const conferirPapel = () =>
    (papelConferido ??= exigirPapelDeLeitura(config).catch((erro) => {
      papelConferido = undefined;
      throw erro;
    }));

  return async (request) => {
    // Cliente que não é navegador não manda Origin; página de outro site é recusada.
    const recusada = originValidationResponse(request, [url.hostname]);
    if (recusada) return recusada;
    if (new URL(request.url).pathname !== url.pathname) return Response.json({ error: 'not_found' }, { status: 404 });

    try {
      await conferirPapel();
    } catch (erro) {
      console.error(JSON.stringify({ quando: new Date().toISOString(), acao: 'iniciar', ok: false, codigo: traduzirErro(erro).codigo }));
      return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
    }
    return mcp.fetch(request);
  };
}
