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

Funciona por stdio, na própria máquina, ou por HTTP, com login. Atende clientes das especificações `2026-07-28` e `2025-11-25`.

## Barreiras

1. **Papel do banco** só com `SELECT` no que foi liberado. É a garantia principal: o servidor não inicia com um papel que escreve.
2. **Transação `READ ONLY`** com `statement_timeout`, numa conexão nova por chamada e sem `COMMIT`.
3. **Parser do próprio PostgreSQL** aceita um único `SELECT`, sem escrita, trava, função perigosa ou catálogo do sistema.
4. **Limite** de linhas e de bytes.
5. **Permissão por coluna** para dado sensível.
6. **Auditoria** no stderr, sem SQL nem valores. No acesso remoto, com o identificador de quem chamou.

Os testes repetem cada ataque com o parser desligado: o banco recusa sozinho.

**Limites conhecidos**

- Uma função `SECURITY DEFINER` que o papel possa executar roda com os poderes do dono dela. Revogue o `EXECUTE` das que expõem dados.
- Texto guardado no banco pode tentar dar ordens ao assistente. O servidor o marca como dado e limita o que dá para fazer, mas não controla como o modelo reage.
- O corte por bytes acontece depois que a linha chega à memória. No acesso remoto, uma única linha acima de uns 50 MB pode derrubar aquela execução da Lambda (512 MB); a chamada falha e a próxima começa em outra.

## Acesso remoto

```
cliente MCP ── POST /mcp + token ──> API Gateway ──> Lambda ──> PostgreSQL (papel que só lê)
     └──────── login no navegador ──> Cognito
```

- **Sem sessão:** cada `POST` traz o próprio token e é atendido por um servidor criado na hora.
- **Recurso OAuth:** sem token, a resposta é `401` com o endereço dos metadados (RFC 9728), e o cliente descobre sozinho onde fazer login.
- **Token conferido a cada chamada:** assinatura, emissor, público (`aud` igual à URL deste servidor), validade, tipo e escopo. Depois disso ele é descartado e não chega às tools.
- **`Origin`** de outro site é recusado.
- **Senha do banco** no SSM Parameter Store, fora das variáveis da Lambda e do estado do Terraform.
- **Limite de requisições** no API Gateway. O publicador do GitHub Actions entra na AWS por OIDC e só consegue trocar o código desta função.

O Cognito cobre o que a especificação de autorização do MCP pede, com estas diferenças:

| Especificação | Cognito | Efeito aqui |
|---|---|---|
| Metadados do emissor por RFC 8414 ou OpenID Connect | só OpenID Connect | permitido; o cliente tenta os dois |
| `resource` no pedido de token vira o `aud` | sim, no login gerenciado (planos Essentials e Plus), e aceita qualquer URL | o servidor exige o seu próprio endereço em `aud`; login sem `resource` gera token recusado |
| Client ID Metadata Documents (recomendado) | sim, com lista de endereços aceitos | lista fechada em `infra/login.tf`; outros clientes usam o ID fixo |
| `iss` na resposta do login (recomendado, RFC 9207) | não anunciado | o cliente segue sem essa conferência |

## Rodar

Precisa de Node 22.12+ e PostgreSQL. Copie `.env.example` para `.env` e ajuste as senhas.

```sh
npm ci
npm run banco   # apaga e recria o esquema "loja" de exemplo e o papel mcp_leitor
npm run build
npm start
npm test        # também recria o banco de exemplo
```

O servidor remoto é criado com Terraform em `infra/` e o código é publicado por `scripts/publicar.sh`. Os dois passam por `scripts/trava-custo.sh`, que só segue se a conta AWS estiver no plano Free.

Para usar com o seu banco, adapte `sql/papel.sql` às suas tabelas. Num cliente MCP, configure o comando `node /caminho/dist/index.js` com a variável `DATABASE_URL`.
