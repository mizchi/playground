terraform {
  # ephemeral リソースと write-only の属性 (MCP のトークンを state に残さない) に 1.11 が要る
  required_version = ">= 1.11"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = ">= 3.7"
    }
  }
}

provider "aws" {
  region = var.region
  default_tags {
    tags = {
      app        = var.name
      managed-by = "terraform"
    }
  }
}
