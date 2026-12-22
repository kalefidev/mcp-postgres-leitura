terraform {
  required_version = ">= 1.11" # argumento só de escrita (value_wo) e trava nativa do S3

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
  }

  # O nome do bucket entra por -backend-config, para não ficar no repositório.
  backend "s3" {
    key          = "mcp-postgres-leitura/demo.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = local.regiao

  default_tags {
    tags = { projeto = local.nome }
  }
}

data "aws_caller_identity" "atual" {}

locals {
  nome   = "mcp-postgres-leitura"
  regiao = "us-east-2"
  conta  = data.aws_caller_identity.atual.account_id
  url    = "${aws_apigatewayv2_api.mcp.api_endpoint}/mcp"
}
