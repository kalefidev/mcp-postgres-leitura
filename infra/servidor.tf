# Conexão do papel que só lê. O valor não entra no plano nem no estado do Terraform.
# Passe TF_VAR_database_url na criação ou, para trocar a senha, junto com value_wo_version + 1.
# Nos outros usos a variável é ignorada.
variable "database_url" {
  type      = string
  sensitive = true
  ephemeral = true
  default   = "nao-definida"
}

resource "aws_ssm_parameter" "banco" {
  name             = "/${local.nome}/database-url"
  type             = "SecureString" # chave gerenciada pela AWS
  value_wo         = var.database_url
  value_wo_version = 1
}

resource "aws_cloudwatch_log_group" "mcp" {
  name              = "/aws/lambda/${local.nome}"
  retention_in_days = 7
}

data "aws_iam_policy_document" "confianca_lambda" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "lambda" {
  statement {
    actions   = ["ssm:GetParameter"]
    resources = [aws_ssm_parameter.banco.arn]
  }
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.mcp.arn}:*"]
  }
}

resource "aws_iam_role" "lambda" {
  name               = "${local.nome}-lambda"
  assume_role_policy = data.aws_iam_policy_document.confianca_lambda.json
}

resource "aws_iam_role_policy" "lambda" {
  name   = "minimo"
  role   = aws_iam_role.lambda.id
  policy = data.aws_iam_policy_document.lambda.json
}

data "archive_file" "pacote" {
  type        = "zip"
  source_dir  = "${path.module}/../pacote"
  output_path = "${path.module}/../pacote.zip"
}

resource "aws_lambda_function" "mcp" {
  function_name = local.nome
  role          = aws_iam_role.lambda.arn
  runtime       = "nodejs24.x"
  architectures = ["arm64"]
  handler       = "dist/lambda.handler"
  filename      = data.archive_file.pacote.output_path
  memory_size   = 512
  timeout       = 20 # maior que o limite da consulta (5 s) mais a folga da conexão

  environment {
    variables = {
      MCP_URL             = local.url
      MCP_EMISSOR         = "https://${aws_cognito_user_pool.mcp.endpoint}"
      MCP_PARAMETRO_BANCO = aws_ssm_parameter.banco.name
    }
  }

  # O Terraform cria a função; depois disso o código é publicado por scripts/publicar.sh.
  lifecycle {
    ignore_changes = [filename]
  }
  depends_on = [aws_iam_role_policy.lambda, aws_cloudwatch_log_group.mcp]
}

resource "aws_apigatewayv2_api" "mcp" {
  name          = local.nome
  protocol_type = "HTTP"
}

resource "aws_apigatewayv2_stage" "padrao" {
  api_id      = aws_apigatewayv2_api.mcp.id
  name        = "$default"
  auto_deploy = true

  # Vale para todos somados. Segura o consumo de crédito, já que recusar um token também roda a Lambda.
  default_route_settings {
    throttling_rate_limit  = 2
    throttling_burst_limit = 10
  }
}

resource "aws_apigatewayv2_integration" "mcp" {
  api_id                 = aws_apigatewayv2_api.mcp.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.mcp.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "mcp" {
  for_each = toset(["ANY /mcp", "GET /.well-known/oauth-protected-resource/mcp"])

  api_id    = aws_apigatewayv2_api.mcp.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.mcp.id}"
}

resource "aws_lambda_permission" "api" {
  function_name = aws_lambda_function.mcp.function_name
  action        = "lambda:InvokeFunction"
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.mcp.execution_arn}/*"
}

output "url" {
  value = local.url
}
