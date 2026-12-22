# mcp-postgres-leitura

Servidor MCP que deixa um assistente consultar um PostgreSQL sem poder alterar dados nem ler o que não foi liberado. Projeto de demonstração, em construção; o banco de exemplo é fictício.

## O que oferece

| Tipo | Nome | Para quê |
|---|---|---|
| Tool | `listar_tabelas` | tabelas e views liberadas |
| Tool | `descrever_tabela` | colunas, restrições e índices |
| Tool | `consultar` | executa um `SELECT` |
| Tool | `explicar_consulta` | plano de execução, com tempos reais se `medir=true` |
| Resource | `postgres://esquema` | esquema completo do que está liberado |
| Prompt | `analisar_consulta_lenta` | roteiro para investigar um `SELECT` lento |

Funciona por stdio com clientes das especificações `2026-07-28` e `2025-11-25`.

## Barreiras

1. **Papel do banco** só com `SELECT` no que foi liberado. É a garantia principal: o servidor não inicia com um papel que escreve.
2. **Transação `READ ONLY`** com `statement_timeout`, numa conexão nova por chamada e sem `COMMIT`.
3. **Parser do próprio PostgreSQL** aceita um único `SELECT`, sem escrita, trava, função perigosa ou catálogo do sistema.
4. **Limite** de linhas e de bytes.
5. **Permissão por coluna** para dado sensível.
6. **Auditoria** no stderr, sem SQL nem valores.

Os testes repetem cada ataque com o parser desligado: o banco recusa sozinho.

**Limites conhecidos**

- Uma função `SECURITY DEFINER` que o papel possa executar roda com os poderes do dono dela. Revogue o `EXECUTE` das que expõem dados.
- Texto guardado no banco pode tentar dar ordens ao assistente. O servidor o marca como dado e limita o que dá para fazer, mas não controla como o modelo reage.

## Rodar

Precisa de Node 22.12+ e PostgreSQL. Copie `.env.example` para `.env` e ajuste as senhas.

```sh
npm ci
npm run banco   # apaga e recria o esquema "loja" de exemplo e o papel mcp_leitor
npm run build
npm start
npm test        # também recria o banco de exemplo
```

Para usar com o seu banco, adapte `sql/papel.sql` às suas tabelas. Num cliente MCP, configure o comando `node /caminho/dist/index.js` com a variável `DATABASE_URL`.
