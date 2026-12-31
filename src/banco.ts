import type { Socket } from 'node:net';
import pg from 'pg';
import Cursor from 'pg-cursor';
import * as z from 'zod';
import { ErroDeConsulta, traduzirErro } from './erros.js';

const inteiro = (padrao: number, maximo: number) => z.coerce.number().int().min(1).max(maximo).default(padrao);

const Ambiente = z.object({
  DATABASE_URL: z.string().min(1),
  MCP_PG_TIMEOUT_MS: inteiro(5_000, 60_000),
  MCP_PG_MAX_LINHAS: inteiro(100, 1_000),
  MCP_PG_MAX_BYTES: inteiro(100_000, 1_000_000),
  // Separados por ";" porque a assinatura de uma função tem vírgula.
  MCP_PG_ACEITAR: z.string().default('').transform((lista) => lista.split(';').map((nome) => nome.trim()).filter(Boolean)),
});

export interface Config {
  url: string;
  timeoutMs: number;
  maxLinhas: number;
  maxBytes: number;
  /** Atalhos que a pessoa expôs de propósito, pelo nome que listarAtalhos() mostra. */
  aceitos: string[];
}

export function lerConfig(env: NodeJS.ProcessEnv): Config {
  const lido = Ambiente.safeParse(env);
  if (!lido.success) {
    // Só o nome das variáveis: o valor pode conter a senha.
    throw new Error(`Configuração inválida: ${lido.error.issues.map((i) => i.path.join('.')).join(', ')}`);
  }
  const e = lido.data;
  return { url: e.DATABASE_URL, timeoutMs: e.MCP_PG_TIMEOUT_MS, maxLinhas: e.MCP_PG_MAX_LINHAS, maxBytes: e.MCP_PG_MAX_BYTES, aceitos: e.MCP_PG_ACEITAR };
}

export interface Resultado {
  colunas: string[];
  linhas: unknown[][];
  truncado: boolean;
}

/** Teto do que o processo recebe do banco numa consulta, para uma linha gigante não esgotar a memória. */
const MAX_BYTES_DE_REDE = 8_000_000;

// Só tipos que o JSON representa sem perda; o resto (datas, numeric, bigint) segue como texto do Postgres.
const COM_CONVERSAO = new Set([16, 21, 23, 114, 3802]); // bool, int2, int4, json, jsonb
const types = {
  getTypeParser: (oid: number, formato?: 'text') =>
    COM_CONVERSAO.has(oid) ? pg.types.getTypeParser(oid, formato) : (valor: string) => valor,
} as pg.CustomTypesConfig;

/**
 * Executa um comando em transação READ ONLY, com tempo, linhas e bytes limitados.
 * NÃO valida o SQL: consulta que vem de fora passa antes por validarConsulta().
 *
 * Uma conexão por chamada, encerrada sem COMMIT: set_config, trava ou outro
 * estado de sessão deixado por uma consulta não alcança a seguinte.
 */
export async function executar(config: Config, sql: string, parametros: unknown[] = []): Promise<Resultado> {
  const cliente = new pg.Client({ connectionString: config.url, connectionTimeoutMillis: 5_000 });
  cliente.on('error', () => {}); // a falha já chega pela promessa em andamento
  let guarda: NodeJS.Timeout | undefined;
  try {
    await cliente.connect();
    const socket = (cliente as unknown as { connection: { stream: Socket } }).connection.stream;

    const interrompido = new Promise<never>((_, rejeitar) => {
      const derrubar = (erro: ErroDeConsulta) => {
        rejeitar(erro);
        socket.destroy();
      };
      let recebidos = 0;
      socket.on('data', (parte: Buffer) => {
        recebidos += parte.length;
        if (recebidos > MAX_BYTES_DE_REDE) {
          derrubar(new ErroDeConsulta('limite_bytes', 'Resultado grande demais. Selecione menos colunas ou menos linhas.'));
        }
      });
      // Reserva para banco que parou de responder; o normal é o statement_timeout agir antes.
      guarda = setTimeout(() => derrubar(traduzirErro({ code: '57014' })), config.timeoutMs + 5_000);
    });

    return await Promise.race([consultar(cliente, config, sql, parametros), interrompido]);
  } catch (erro) {
    throw traduzirErro(erro);
  } finally {
    clearTimeout(guarda);
    await cliente.end().catch(() => {});
  }
}

async function consultar(cliente: pg.Client, config: Config, sql: string, parametros: unknown[]): Promise<Resultado> {
  await cliente.query(`BEGIN READ ONLY; SET LOCAL statement_timeout = ${config.timeoutMs}`);
  // O cursor usa o protocolo estendido, que recusa mais de um comando por texto,
  // e pede só as linhas necessárias. A linha a mais revela se houve corte.
  const cursor = cliente.query(new Cursor(sql, parametros, { rowMode: 'array', types }));
  const { linhas, colunas } = await new Promise<{ linhas: unknown[][]; colunas: string[] }>((resolver, rejeitar) => {
    cursor.read(config.maxLinhas + 1, (erro, lidas, resultado) => {
      if (erro) rejeitar(erro);
      else resolver({ linhas: lidas, colunas: resultado.fields.map((campo) => campo.name) });
    });
  });

  const cabem: unknown[][] = [];
  let bytes = 0;
  for (const linha of linhas.slice(0, config.maxLinhas)) {
    bytes += Buffer.byteLength(JSON.stringify(linha));
    if (bytes > config.maxBytes) break;
    cabem.push(linha);
  }
  return { colunas, linhas: cabem, truncado: cabem.length < linhas.length };
}
