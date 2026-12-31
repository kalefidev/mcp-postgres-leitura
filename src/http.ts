import { createMcpHandler, originValidationResponse } from '@modelcontextprotocol/server';
import { criarAutorizacao, type OpcoesDeAutorizacao } from './autorizacao.js';
import type { Config } from './banco.js';
import { traduzirErro } from './erros.js';
import { exigirPapelDeLeitura } from './esquema.js';
import { criarServidor } from './servidor.js';

/** Atende o MCP por Streamable HTTP sem sessão: cada POST traz o seu token, cria e descarta um servidor. */
export function criarHttp(config: Config, opcoes: OpcoesDeAutorizacao): (request: Request) => Promise<Response> {
  const { url } = opcoes;
  const { caminhoDosMetadados, metadados, exigirToken } = criarAutorizacao(opcoes);
  const mcp = createMcpHandler(({ authInfo }) => criarServidor(config, authInfo?.extra?.quem as string | undefined), {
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
    const { pathname } = new URL(request.url);
    if (pathname === caminhoDosMetadados) return Response.json(metadados);
    if (pathname !== url.pathname) return Response.json({ error: 'not_found' }, { status: 404 });

    const authInfo = await exigirToken(request);
    if (authInfo instanceof Response) return authInfo;
    request.headers.delete('authorization');

    try {
      await conferirPapel();
    } catch (erro) {
      const { codigo, message } = traduzirErro(erro); // o motivo fica no log; quem chama só vê o 503
      console.error(JSON.stringify({ quando: new Date().toISOString(), acao: 'iniciar', ok: false, codigo, motivo: message }));
      return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
    }
    return mcp.fetch(request, { authInfo });
  };
}
