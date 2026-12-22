import { fingerprint, hasSqlDetails, parse } from 'libpg-query';
import { ErroDeConsulta } from './erros.js';

export const MAX_CONSULTA = 10_000;

// ponytail: lista de bloqueio, não cobre toda extensão. Serve para recusar cedo e
// com mensagem clara; a garantia é o papel do banco (sql/papel.sql).
// Famílias: administração, arquivos, sessão, e funções que executam SQL recebido em texto.
const FUNCAO_BLOQUEADA =
  /^(pg_|lo_|dblink|inet_|http)|_to_xml|^(set_config|current_setting|nextval|setval|ts_stat|ts_rewrite|crosstab|connectby)/;

export interface ConsultaValidada {
  /** Identifica a forma da consulta, sem os valores. */
  impressao: string;
  tabelas: string[];
}

type No = Record<string, unknown>;

/** Aceita um único SELECT, sem escrita, trava, função perigosa ou catálogo do sistema. */
export async function validarConsulta(sql: string): Promise<ConsultaValidada> {
  if (sql.length > MAX_CONSULTA) recusar(`Consulta grande demais: o limite é ${MAX_CONSULTA} caracteres.`);

  let comandos: { stmt?: unknown }[];
  let impressao: string;
  try {
    comandos = (await parse(sql)).stmts ?? [];
    impressao = await fingerprint(sql);
  } catch (erro) {
    throw new ErroDeConsulta(
      'parser',
      hasSqlDetails(erro) ? `Consulta inválida: ${erro.message}` : 'Consulta vazia ou impossível de analisar.',
    );
  }
  if (comandos.length !== 1) recusar('Envie exatamente um comando SELECT por vez.');

  const tabelas = new Set<string>();
  const ctes = new Set<string>();
  const pendentes: unknown[] = [comandos[0]!.stmt];
  while (pendentes.length > 0) {
    const no = pendentes.pop();
    if (typeof no !== 'object' || no === null) continue;
    for (const [tipo, valor] of Object.entries(no)) {
      if (tipo.endsWith('Stmt') && tipo !== 'SelectStmt') recusar('Só SELECT é aceito, inclusive dentro de WITH.');
      if (tipo === 'intoClause') recusar('SELECT ... INTO cria tabela e não é aceito.');
      if (tipo === 'lockingClause') recusar('SELECT ... FOR UPDATE/SHARE trava linhas e não é aceito.');
      if (tipo === 'FuncCall') conferirFuncao(valor as No);
      if (tipo === 'RangeVar') tabelas.add(conferirTabela(valor as No));
      if (tipo === 'CommonTableExpr') ctes.add((valor as { ctename: string }).ctename);
      pendentes.push(valor);
    }
  }
  return { impressao, tabelas: [...tabelas].filter((t) => !ctes.has(t)).sort() };
}

function conferirFuncao(no: No) {
  const partes = no.funcname as { String: { sval: string } }[];
  const nome = partes.at(-1)!.String.sval;
  if (FUNCAO_BLOQUEADA.test(nome.toLowerCase())) recusar(`A função ${nome} não é permitida.`);
}

function conferirTabela({ schemaname, relname }: No): string {
  if (/^(pg_|information_schema$)/.test(String(schemaname ?? '')) || /^pg_/.test(String(relname))) {
    recusar('O catálogo do sistema não é acessível. Use listar_tabelas e descrever_tabela.');
  }
  return schemaname ? `${schemaname}.${relname}` : String(relname);
}

function recusar(mensagem: string): never {
  throw new ErroDeConsulta('parser', mensagem);
}
