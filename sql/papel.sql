-- Papel que o servidor MCP usa. É a barreira principal: o que não está
-- liberado aqui o banco recusa, mesmo que as outras camadas falhem.
-- A senha é definida fora deste arquivo (veja scripts/banco.mjs).
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'mcp_leitor') THEN
    CREATE ROLE mcp_leitor LOGIN NOCREATEDB NOCREATEROLE NOINHERIT CONNECTION LIMIT 10;
  END IF;
  -- Por padrão qualquer papel pode criar tabela temporária no banco.
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
END $$;

ALTER ROLE mcp_leitor SET default_transaction_read_only = on;

GRANT USAGE ON SCHEMA loja TO mcp_leitor;
GRANT SELECT ON loja.produtos, loja.pedidos, loja.avaliacoes TO mcp_leitor;
-- Permissão por coluna: email e cpf ficam de fora.
GRANT SELECT (id, nome, cidade) ON loja.clientes TO mcp_leitor;
