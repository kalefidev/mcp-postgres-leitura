import { listarAtalhos } from './atalhos.js';
import { type Config, executar } from './banco.js';
import { ErroDeConsulta } from './erros.js';

// $1 filtra uma tabela ("nome" ou "esquema.nome"); $2 pede também colunas, restrições e índices.
// Só entra o que o papel atual pode ler. De coluna bloqueada sai apenas a contagem, e
// restrição ou índice que a cite fica de fora para não revelar o nome.
const SQL = `
SELECT jsonb_build_object(
         'tabela', n.nspname || '.' || c.relname,
         'tipo', CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'view materializada' WHEN 'f' THEN 'tabela externa' ELSE 'tabela' END,
         'linhasEstimadas', CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint END,
         'comentario', obj_description(c.oid, 'pg_class')
       ) || CASE WHEN $2::boolean THEN jsonb_build_object(
         'colunas', col.liberadas,
         'colunasBloqueadas', col.bloqueadas,
         'restricoes', (
           SELECT coalesce(jsonb_agg(pg_get_constraintdef(r.oid) ORDER BY r.contype DESC, r.conname), '[]')
           FROM pg_constraint r
           WHERE r.conrelid = c.oid AND r.contype IN ('p', 'u', 'f', 'c')
             AND NOT EXISTS (SELECT FROM unnest(r.conkey) k WHERE NOT has_column_privilege(c.oid, k, 'SELECT'))
             AND NOT EXISTS (SELECT FROM unnest(r.confkey) k WHERE NOT has_column_privilege(r.confrelid, k, 'SELECT'))
         ),
         'indices', (
           SELECT coalesce(jsonb_agg(pg_get_indexdef(i.indexrelid) ORDER BY i.indexrelid::regclass::text), '[]')
           FROM pg_index i
           WHERE i.indrelid = c.oid AND (col.bloqueadas = 0 OR (
             i.indexprs IS NULL AND i.indpred IS NULL
             AND NOT EXISTS (SELECT FROM unnest(i.indkey::int2[]) k WHERE NOT has_column_privilege(c.oid, k, 'SELECT'))
           ))
         )
       ) ELSE '{}' END
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE NOT p.pode) AS bloqueadas,
         jsonb_agg(jsonb_build_object(
           'nome', a.attname,
           'tipo', format_type(a.atttypid, a.atttypmod),
           'obrigatoria', a.attnotnull,
           'comentario', col_description(c.oid, a.attnum)
         ) ORDER BY a.attnum) FILTER (WHERE p.pode) AS liberadas
  FROM pg_attribute a
  CROSS JOIN LATERAL (SELECT has_column_privilege(c.oid, a.attnum, 'SELECT') AS pode) p
  WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
) col
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND NOT c.relispartition
  AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
  AND has_schema_privilege(n.oid, 'USAGE') AND col.liberadas IS NOT NULL
  AND ($1::text IS NULL OR $1 IN (c.relname, n.nspname || '.' || c.relname))
ORDER BY n.nspname, c.relname`;

export interface Esquema {
  tabelas: { tabela: string }[];
  truncado: boolean;
}

export async function lerEsquema(config: Config, opcoes: { tabela?: string; detalhes: boolean }): Promise<Esquema> {
  const { linhas, truncado } = await executar({ ...config, maxLinhas: 1_000 }, SQL, [opcoes.tabela ?? null, opcoes.detalhes]);
  if (opcoes.tabela !== undefined && linhas.length === 0) {
    throw new ErroDeConsulta('sem_tabela', 'Tabela não encontrada ou não liberada. Veja os nomes com listar_tabelas.');
  }
  return { tabelas: linhas.map(([tabela]) => tabela as { tabela: string }), truncado };
}

// Considera também os papéis que o usuário pode assumir com SET ROLE.
const SQL_PAPEL = `
SELECT EXISTS (
  SELECT FROM pg_roles r
  WHERE pg_has_role(current_user, r.oid, 'MEMBER') AND (
    r.rolsuper OR r.rolbypassrls OR r.rolcreaterole
    OR r.rolname IN ('pg_write_all_data', 'pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program')
    OR EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
        AND (has_table_privilege(r.oid, c.oid, 'DELETE, TRUNCATE') OR has_any_column_privilege(r.oid, c.oid, 'INSERT, UPDATE'))
    )
  )
)`;

/** O papel do banco é a barreira principal: com um que escreve, ou que tem como contornar os GRANTs, o servidor nem inicia. */
export async function exigirPapelDeLeitura(config: Config): Promise<void> {
  const { linhas } = await executar(config, SQL_PAPEL);
  if (linhas[0]?.[0] !== false) {
    throw new ErroDeConsulta('papel', 'O usuário de DATABASE_URL pode mais do que ler. Use um papel só com SELECT (exemplo em sql/papel.sql).');
  }
  const atalhos = await listarAtalhos(config);
  if (atalhos.length > 0) {
    const lista = atalhos.slice(0, 10).map(({ objeto, motivo }) => `${objeto} (${motivo})`);
    if (atalhos.length > 10) lista.push(`mais ${atalhos.length - 10}`);
    throw new ErroDeConsulta(
      'atalho',
      `O papel alcança mais do que foi liberado por meio de: ${lista.join('; ')}. Revogue o acesso ou, se for de propósito, ponha os nomes em MCP_PG_ACEITAR, separados por ";".`,
    );
  }
}
