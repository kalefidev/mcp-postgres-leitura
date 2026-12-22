# Um provedor por conta, criado por outro projeto. Aqui só se lê.
data "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"
}

data "aws_iam_policy_document" "confianca_deploy" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [data.aws_iam_openid_connect_provider.github.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      # Com os IDs numéricos: recriar um repositório com o mesmo nome não herda o acesso.
      values = ["repo:kalefidev@99693392/mcp-postgres-leitura@1507044733:ref:refs/heads/main"]
    }
  }
}

# O CI só troca o código desta função. A infraestrutura muda pela máquina do dono.
data "aws_iam_policy_document" "deploy" {
  statement {
    actions   = ["lambda:UpdateFunctionCode", "lambda:GetFunctionConfiguration"]
    resources = [aws_lambda_function.mcp.arn]
  }
  statement {
    actions   = ["freetier:GetAccountPlanState"] # trava de custo
    resources = ["*"]
  }
}

resource "aws_iam_role" "deploy" {
  name               = "${local.nome}-deploy"
  description        = "Publica o codigo da Lambda pelo GitHub Actions, somente na main"
  assume_role_policy = data.aws_iam_policy_document.confianca_deploy.json
}

resource "aws_iam_role_policy" "deploy" {
  name   = "minimo"
  role   = aws_iam_role.deploy.id
  policy = data.aws_iam_policy_document.deploy.json
}

output "papel_deploy_arn" {
  value = aws_iam_role.deploy.arn
}
