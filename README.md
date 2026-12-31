# mcp-postgres-leitura

Servidor MCP que deixa um assistente consultar um PostgreSQL sem poder alterar dados nem ler o que não foi liberado. Projeto de demonstração; o banco de exemplo é fictício.

![MCP Inspector chamando a tool consultar: o pedido da coluna cpf é recusado por falta de permissão](docs/captura.png)

*O pacote instalado, no MCP Inspector, pedindo uma coluna que o papel do banco não pode ler.*

## O problema

Ligar um assistente direto ao banco é útil e perigoso: a consulta é escrita por um modelo, que erra e pode ser enganado por texto guardado no próprio banco. Pedir "não apague nada" no prompt não protege. Aqui quem impede é o PostgreSQL, com um papel que só lê, e as outras camadas reduzem o que sobra.

## Instalar

Precisa de Node 22.12+ e de um PostgreSQL com um papel só de leitura (veja [`sql/papel.sql`](sql/papel.sql)). No cliente MCP:

```json
{
  "mcpServers": {
    "postgres": {
      "command": "npx",
      "args": ["-y", "https://github.com/kalefidev/mcp-postgres-leitura/releases/download/v0.2.0/mcp-postgres-leitura-0.2.0.tgz"],
      "env": { "DATABASE_URL": "postgresql://papel_de_leitura:SENHA@host:5432/banco" }
    }
  }
}
```

No Windows, alguns clientes precisam de `"command": "cmd"` com `"args": ["/c", "npx", ...]`.

Opcionais: `MCP_PG_TIMEOUT_MS` (5000), `MCP_PG_MAX_LINHAS` (100), `MCP_PG_MAX_BYTES` (100000) e `MCP_PG_ACEITAR` (funções e views expostas de propósito, veja [Funções e views](#funções-e-views)).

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

## Arquitetura

```mermaid
flowchart LR
  subgraph local["Na máquina de quem usa"]
    C1[Cliente MCP] -- stdio --> S1[Servidor]
  end
  subgraph aws["AWS"]
    G[API Gateway<br/>limite de requisições] --> L[Lambda<br/>confere o token]
    P[(SSM<br/>conexão do banco)] -.-> L
  end
  C2[Cliente MCP] -- "POST /mcp + token" --> G
  C2 -. login no navegador .-> K[Cognito]
  S1 -- papel só de leitura --> B[(PostgreSQL)]
  L -- papel só de leitura --> D[(PostgreSQL<br/>de demonstração)]
```

## Barreiras

1. **Papel do banco** só com `SELECT` no que foi liberado. É a garantia principal: o servidor não inicia com um papel que escreve, nem com um que alcança função, view ou extensão capaz de contornar os `GRANT`s.
2. **Transação `READ ONLY`** com `statement_timeout`, numa conexão nova por chamada e sem `COMMIT`.
3. **Parser do próprio PostgreSQL** aceita um único `SELECT`, sem escrita, trava, função perigosa ou catálogo do sistema.
4. **Limite** de linhas e de bytes; a conexão é derrubada se o banco mandar mais de 8 MB.
5. **Permissão por coluna** para dado sensível.
6. **Auditoria** no stderr, sem SQL nem valores. No acesso remoto, com o identificador de quem chamou.

## Funções e views

Um papel só com `SELECT` ainda pode ler o que não foi liberado, por meio de um objeto que roda com o poder do dono. Ao iniciar, o servidor procura esses objetos e, se achar algum, não sobe:

```
O papel alcança mais do que foi liberado por meio de: loja.contato (lê com o poder do dono: loja.clientes.email). Revogue o acesso ou, se for de propósito, ponha os nomes em MCP_PG_ACEITAR, separados por ";".
```

| Encontra | Por que contorna o `GRANT` |
|---|---|
| Função `SECURITY DEFINER` | roda como o dono |
| View comum, também quando está por trás de outra view | lê as tabelas como o dono; com `security_invoker` não |
| View que usa a linha inteira, como `row_to_json(tabela)` | o catálogo do PostgreSQL não registra as colunas lidas, então a checagem olha a definição |
| View materializada | guarda uma cópia feita pelo dono |
| View sobre tabela com segurança por linha (RLS) | aplica as regras do dono, não as de quem consulta |
| Função em linguagem sem restrições, e as extensões `dblink`, `http` e `pg_net` | agem fora da transação `READ ONLY` |

Uma view feita para expor parte de uma tabela é um uso legítimo: basta pôr o nome dela em `MCP_PG_ACEITAR`.

## Modelo de ameaças

| Ameaça | O que segura | Como foi testado |
|---|---|---|
| Escrita (`DELETE`, `DROP`, CTE que altera, `SELECT INTO`, `DO`, `COPY`) | papel, transação `READ ONLY`, parser | cada ataque repetido com o parser desligado; o banco recusa sozinho |
| Ler coluna ou tabela não liberada | permissão do papel | filtro, linha inteira e função que executa SQL |
| Ler o que não foi liberado por função ou view | checagem ao iniciar | cada vazamento reproduzido no banco e depois encontrado pela checagem |
| Função que grava por baixo | transação `READ ONLY`; se ela abre outra conexão, checagem ao iniciar | `INSERT`, tentativa de desligar o modo leitura e uma gravação real por `dblink` |
| Ler arquivo do servidor ou senhas do banco | permissão do papel | `pg_read_file`, `pg_ls_dir`, `lo_import`, `pg_authid` |
| Mudar o estado da sessão (`set_config`) | uma conexão por chamada | a chamada seguinte volta ao padrão |
| Consulta lenta ou enorme | `statement_timeout`, cursor, cortes | `pg_sleep`, um bilhão de linhas, linha de 50 MB |
| Token ausente, vencido, de outro emissor, outro público ou sem escopo | conferência na Lambda | testes com chaves geradas no próprio teste |
| Página de outro site chamando o servidor | conferência de `Origin` | teste HTTP |

**O que não está coberto**

- A checagem de funções e views roda ao iniciar: um objeto criado depois só aparece no próximo início. Extensões em C fora da lista acima não são examinadas.
- Texto guardado no banco pode tentar dar ordens ao assistente. O servidor o marca como dado e limita o que dá para fazer, mas **a reação do modelo a texto malicioso não foi testada**.
- Uma linha muito grande ainda é montada pelo banco antes de o servidor desistir dela. Numa medição local de uma linha de 200 MB, o processo ficou perto de 105 MB; dentro da Lambda (512 MB) isso não foi medido, e uma linha assim pode derrubar a execução.
- Quem tem permissão de leitura pode inferir dados por agregação. Libere só o que pode ser lido.

## Decisões

| Decisão | Motivo | Custo |
|---|---|---|
| A permissão do banco é a garantia; o parser é só mais uma camada | analisar SQL sozinho não cobre tudo | exige criar um papel antes de usar |
| Não iniciar quando algo contorna o `GRANT`, em vez de só avisar | aviso em log passa despercebido | quem expõe uma view de propósito precisa declarar o nome |
| Uma conexão por chamada | nada vaza de uma consulta para a outra | latência de abrir conexão |
| HTTP sem sessão | cabe numa Lambda e cada `POST` leva seu token | sem fluxo de notificações do servidor |
| Token validado na Lambda | o Cognito aceita qualquer `resource`, então o servidor confere o `aud` | recusar um token também executa a função |
| Limite no API Gateway (2 req/s) | segura o consumo | vale para todos somados |
| Publicação do código por OIDC | o GitHub Actions não guarda chave da AWS | a infraestrutura é aplicada à parte |

## Acesso remoto

Há um servidor de demonstração em `https://x3o3mrx838.execute-api.us-east-2.amazonaws.com/mcp`. O cadastro é fechado: sem token a resposta é `401`.

- Sem token, a resposta traz o endereço dos metadados (RFC 9728), e o cliente descobre sozinho onde fazer login.
- Cada chamada confere assinatura, emissor, público (`aud` igual à URL do servidor), validade, tipo e escopo. Depois disso o token é descartado e não chega às tools.
- A senha do banco fica no SSM Parameter Store, fora das variáveis da Lambda e do estado do Terraform.

O Cognito cobre o que a especificação de autorização do MCP pede, com estas diferenças:

| Especificação | Cognito | Efeito aqui |
|---|---|---|
| Metadados do emissor por RFC 8414 ou OpenID Connect | só OpenID Connect | permitido; o cliente tenta os dois |
| `resource` no pedido de token vira o `aud` | sim, no login gerenciado, e aceita qualquer URL | o servidor exige o próprio endereço em `aud` |
| Client ID Metadata Documents (recomendado) | sim, com lista de endereços aceitos | lista fechada em `infra/login.tf` |
| `iss` na resposta do login (RFC 9207) | não anunciado | o cliente segue sem essa conferência |

## Como testar

Copie `.env.example` para `.env` e ajuste as senhas. **Use um banco descartável:** `npm run banco` e `npm test` apagam e recriam o esquema `loja`.

```sh
npm ci
npm test        # recria o banco de exemplo e roda os testes
npm start
```

O CI roda os mesmos testes com PostgreSQL 18. O servidor remoto é criado com Terraform em `infra/` e o código é publicado por `scripts/publicar.sh`; os dois passam por `scripts/trava-custo.sh`, que só segue se a conta AWS estiver no plano Free.

## Limites conhecidos e o que falta

- Testado com o MCP Inspector, o cliente do SDK e, no acesso remoto, o Claude Code. Login pelo claude.ai e por uma pessoa no navegador não foram testados.
- O limite de 2 requisições por segundo não foi testado sob carga.
- O pacote ainda não está no registro do npm; por isso a instalação usa o `.tgz` do [release](https://github.com/kalefidev/mcp-postgres-leitura/releases) no GitHub.
- A seguir: publicar no npm com procedência e no registro de servidores MCP.

## Licença

[MIT](LICENSE)
