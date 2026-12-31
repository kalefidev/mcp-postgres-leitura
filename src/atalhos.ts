import { type Config, executar } from './banco.js';

export interface Atalho {
  objeto: string;
  motivo: string;
}

// Entre o que o papel pode usar, acha o que roda com mais poder do que ele ou fora da transação READ ONLY.
// Só entra objeto criado por usuário (oid a partir de 16384). $1 traz os nomes aceitos de propósito.
const SQL = `
WITH RECURSIVE papeis AS (
  SELECT oid FROM pg_roles WHERE pg_has_role(current_user, oid, 'MEMBER')
),
-- View comum lê com o poder do dono, e a materializada guarda o que ele leu. Com security_invoker
-- vale a permissão de quem consulta, mesmo quando outra view passa por ela: fica de fora.
views AS (
  SELECT c.oid, c.relnamespace, r.oid AS regra,
         -- pg_depend não registra as colunas de uma referência à linha inteira, como row_to_json(tabela).
         r.ev_action::text ~ ':varattno 0 ' AS linha_inteira
  FROM pg_class c
  JOIN pg_rewrite r ON r.ev_class = c.oid AND r.rulename = '_RETURN'
  WHERE c.oid >= 16384 AND c.relkind IN ('v', 'm') AND NOT EXISTS (
    SELECT FROM pg_options_to_table(c.reloptions) WHERE option_name = 'security_invoker' AND option_value::boolean
  )
),
-- Da view liberada até as tabelas, atravessando as views que ela usa.
alcance AS (
  SELECT v.oid AS raiz, v.regra, v.linha_inteira
  FROM views v
  WHERE EXISTS (
    SELECT FROM papeis p
    WHERE has_schema_privilege(p.oid, v.relnamespace, 'USAGE') AND has_any_column_privilege(p.oid, v.oid, 'SELECT')
  )
  UNION
  SELECT a.raiz, v.regra, v.linha_inteira
  FROM alcance a
  JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = a.regra AND d.refclassid = 'pg_class'::regclass
  JOIN views v ON v.oid = d.refobjid
),
lidas AS (
  SELECT a.raiz, a.linha_inteira, d.refobjsubid AS coluna, t.oid, t.relrowsecurity, format('%I.%I', n.nspname, t.relname) AS tabela
  FROM alcance a
  JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = a.regra AND d.refclassid = 'pg_class'::regclass
  JOIN pg_class t ON t.oid = d.refobjid AND t.relkind IN ('r', 'p', 'f')
  JOIN pg_namespace n ON n.oid = t.relnamespace
),
atalhos AS (
  SELECT format('%I.%I', n.nspname, c.relname) AS objeto,
         'lê com o poder do dono: ' || string_agg(x.oque, ', ' ORDER BY x.oque) AS motivo
  FROM (
    SELECT l.raiz, l.tabela || '.' || quote_ident(a.attname) AS oque
    FROM lidas l
    JOIN pg_attribute a ON a.attrelid = l.oid AND a.attnum > 0 AND NOT a.attisdropped
      AND (l.linha_inteira OR a.attnum = l.coluna)
    WHERE NOT EXISTS (SELECT FROM papeis p WHERE has_column_privilege(p.oid, l.oid, a.attnum, 'SELECT'))
    UNION
    SELECT l.raiz, l.tabela || ' sem a segurança por linha' FROM lidas l WHERE l.relrowsecurity
  ) x
  JOIN pg_class c ON c.oid = x.raiz
  JOIN pg_namespace n ON n.oid = c.relnamespace
  GROUP BY 1
  UNION ALL
  SELECT format('%I.%I(%s)', n.nspname, f.proname, pg_get_function_identity_arguments(f.oid)),
         CASE WHEN f.prosecdef THEN 'SECURITY DEFINER: roda com o poder de ' || pg_get_userbyid(f.proowner)
              ELSE 'linguagem sem restrições: ' || l.lanname END
  FROM pg_proc f
  JOIN pg_namespace n ON n.oid = f.pronamespace
  JOIN pg_language l ON l.oid = f.prolang
  WHERE f.oid >= 16384 AND f.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
    AND (f.prosecdef OR (NOT l.lanpltrusted AND l.lanname NOT IN ('c', 'internal')))
    AND EXISTS (SELECT FROM papeis p WHERE has_function_privilege(p.oid, f.oid, 'EXECUTE'))
  UNION ALL
  -- ponytail: lista curta das extensões conhecidas que saem da transação; outra em C passa sem aviso.
  SELECT 'extensão ' || e.extname, 'abre conexão fora da transação só de leitura'
  FROM pg_extension e
  WHERE e.extname IN ('dblink', 'http', 'pg_net') AND EXISTS (
    SELECT FROM pg_depend d
    JOIN papeis p ON has_function_privilege(p.oid, d.objid, 'EXECUTE')
    WHERE d.classid = 'pg_proc'::regclass AND d.refclassid = 'pg_extension'::regclass AND d.refobjid = e.oid AND d.deptype = 'e'
  )
)
SELECT objeto, motivo FROM atalhos WHERE objeto <> ALL ($1::text[]) ORDER BY objeto COLLATE "C"`;

/** Funções, views e extensões que dariam ao papel mais do que os GRANTs dele dizem. */
export async function listarAtalhos(config: Config): Promise<Atalho[]> {
  const { linhas } = await executar({ ...config, maxLinhas: 1_000, maxBytes: 1_000_000 }, SQL, [config.aceitos]);
  return linhas.map(([objeto, motivo]) => ({ objeto, motivo }) as Atalho);
}
