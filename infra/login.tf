# O Cognito é o servidor de autorização. Só o administrador cria usuário.
resource "aws_cognito_user_pool" "mcp" {
  name           = local.nome
  user_pool_tier = "ESSENTIALS" # exigido pelo vínculo de `resource` e pelo CIMD

  admin_create_user_config {
    allow_admin_create_user_only = true
  }
  account_recovery_setting {
    recovery_mechanism {
      name     = "admin_only"
      priority = 1
    }
  }
  password_policy {
    minimum_length    = 14
    require_lowercase = true
    require_numbers   = true
    require_symbols   = false
    require_uppercase = true
  }
}

resource "aws_cognito_user_pool_domain" "mcp" {
  domain                = local.nome
  user_pool_id          = aws_cognito_user_pool.mcp.id
  managed_login_version = 2 # o vínculo de `resource` só existe nesta versão
}

# O identificador precisa ser a URL do servidor: é o que o cliente manda em `resource` e volta em `aud`.
resource "aws_cognito_resource_server" "mcp" {
  user_pool_id = aws_cognito_user_pool.mcp.id
  identifier   = local.url
  name         = local.nome

  scope {
    scope_name        = "consultar"
    scope_description = "Consultar o banco de demonstracao, somente leitura"
  }
}

# Cliente público (PKCE obrigatório) para quem usa ID fixo, e base da política abaixo.
resource "aws_cognito_user_pool_client" "mcp" {
  name         = local.nome
  user_pool_id = aws_cognito_user_pool.mcp.id

  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = aws_cognito_resource_server.mcp.scope_identifiers
  callback_urls                        = ["http://localhost/callback", "http://127.0.0.1/callback"] # qualquer porta
  supported_identity_providers         = ["COGNITO"]
  prevent_user_existence_errors        = "ENABLED"
  enable_token_revocation              = true

  access_token_validity  = 30
  refresh_token_validity = 1
  token_validity_units {
    access_token  = "minutes"
    refresh_token = "days"
  }
  refresh_token_rotation { # a especificação do MCP exige para cliente público
    feature                    = "ENABLED"
    retry_grace_period_seconds = 10
  }
}

resource "aws_cognito_managed_login_branding" "mcp" {
  user_pool_id                = aws_cognito_user_pool.mcp.id
  client_id                   = aws_cognito_user_pool_client.mcp.id
  use_cognito_provided_values = true
}

# Client ID Metadata Documents: o cliente se identifica por uma URL, sem cadastro prévio.
# Lista fechada: só estes documentos. O provider aws ainda não tem um recurso próprio.
resource "aws_cloudcontrolapi_resource" "clientes" {
  type_name = "AWS::Cognito::CIMDPolicy"
  desired_state = jsonencode({
    UserPoolId = aws_cognito_user_pool.mcp.id
    ClientId   = aws_cognito_user_pool_client.mcp.id
    PolicyName = local.nome
    URLPatterns = [
      "https://claude.ai/oauth/claude-code-client-metadata",
      "https://claude.ai/oauth/mcp-oauth-client-metadata",
    ]
  })
}

output "client_id" {
  value = aws_cognito_user_pool_client.mcp.id
}

output "user_pool_id" {
  value = aws_cognito_user_pool.mcp.id
}
