# pdp を AWS に立てる。
#
#   S3 Tables (テーブルバケット)  Iceberg のテーブル。compaction などの手入れは S3 Tables がやる
#   S3 (raw バケット)             元ファイル (inbox/)。取り込み直せば、テーブルはいつでも作り直せる
#   ECR + Lambda (コンテナ)       リポジトリの Dockerfile のイメージに Lambda Web Adapter を重ねる
#     pdp-http    Function URL で MCP と元ファイルのアップロードを受ける (Bearer トークン)
#     pdp-ingest  EventBridge Scheduler が毎日呼ぶ。外からは呼べない
#   SSM Parameter Store           Bearer トークン (SecureString)。state には残さない
data "aws_caller_identity" "me" {}

locals {
  account  = data.aws_caller_identity.me.account_id
  app_dir  = abspath(var.app_dir != "" ? var.app_dir : "${path.module}/../..")
  platform = var.architecture == "arm64" ? "linux/arm64" : "linux/amd64"

  # イメージに入るもの。どれかが変わったら、タグが変わってイメージを作り直す
  app_files = sort(concat(
    [for f in fileset(local.app_dir, "{pdp,context,pipelines}/**") : f if !strcontains(f, "__pycache__")],
    ["Dockerfile", ".dockerignore", "pyproject.toml", "uv.lock"],
  ))
  image_tag = substr(sha1(join("\n", concat(
    [for f in local.app_files : "${f} ${filesha1("${local.app_dir}/${f}")}"],
    [for f in ["Dockerfile", "lambda-entry.sh"] : "lambda/${f} ${filesha1("${path.module}/${f}")}"],
    [local.platform],
  ))), 0, 16)

  functions = {
    http   = "${var.name}-http"
    ingest = "${var.name}-ingest"
  }
  # pdp の設定 (pdp/lake.py の s3tables)。認証は Lambda の実行ロール
  pdp_env = {
    PDP_BACKEND                         = "s3tables"
    PDP_S3TABLES_ARN                    = aws_s3tables_table_bucket.lake.arn
    PDP_RAW                             = "s3://${aws_s3_bucket.raw.bucket}"
    PDP_S3TABLES_SNAPSHOT_MAX_AGE_HOURS = tostring(var.snapshot_max_age_hours)
    PDP_S3TABLES_MIN_SNAPSHOTS          = tostring(var.min_snapshots)
  }
}

# ---- データ

resource "aws_s3tables_table_bucket" "lake" {
  name          = var.name
  force_destroy = var.force_destroy
}

resource "aws_s3_bucket" "raw" {
  bucket        = "${var.name}-raw-${local.account}"
  force_destroy = var.force_destroy
}

resource "aws_s3_bucket_public_access_block" "raw" {
  bucket                  = aws_s3_bucket.raw.id
  block_public_acls       = true
  ignore_public_acls      = true
  block_public_policy     = true
  restrict_public_buckets = true
}

# 同じ名前で送り直しても、前の版が残る
resource "aws_s3_bucket_versioning" "raw" {
  bucket = aws_s3_bucket.raw.id
  versioning_configuration {
    status = "Enabled"
  }
}

# ---- イメージ

resource "aws_ecr_repository" "pdp" {
  name                 = var.name
  image_tag_mutability = "IMMUTABLE" # タグは中身のハッシュ
  force_delete         = true
  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "pdp" {
  repository = aws_ecr_repository.pdp.name
  policy = jsonencode({
    # タグのないものだけ消す。タグ付きは Lambda が使っているかもしれない (前のタグに戻したとき、ECR は push の順にしか数えない)
    rules = [{
      rulePriority = 1
      description  = "タグのないイメージを 1 日で消す"
      selection    = { tagStatus = "untagged", countType = "sinceImagePushed", countUnit = "days", countNumber = 1 }
      action       = { type = "expire" }
    }]
  })
}

# Lambda がこのアカウントの関数のために、イメージを読めるようにする
resource "aws_ecr_repository_policy" "pdp" {
  repository = aws_ecr_repository.pdp.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "LambdaPull"
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
      Condition = { StringLike = { "aws:sourceArn" = "arn:aws:lambda:${var.region}:${local.account}:function:*" } }
    }]
  })
}

# 手元の Docker でビルドして ECR に送る (build_push.sh)。タグが変わったときだけ動く
resource "terraform_data" "image" {
  input            = "${aws_ecr_repository.pdp.repository_url}:${local.image_tag}"
  triggers_replace = ["${aws_ecr_repository.pdp.repository_url}:${local.image_tag}"]

  provisioner "local-exec" {
    command     = "./build_push.sh"
    working_dir = path.module
    environment = {
      APP_DIR           = local.app_dir
      IMAGE_URI         = self.input
      REGION            = var.region
      PLATFORM          = local.platform
      DOCKER_BUILD_ARGS = var.docker_build_args
    }
  }
}

# ---- Bearer トークン

# apply のたびに作るが、SSM に書くのは token_version が変わったときだけ。値は state にも plan にも出ない
ephemeral "random_password" "mcp_token" {
  length  = 48
  special = false
}

resource "aws_ssm_parameter" "mcp_token" {
  name             = "/${var.name}/mcp-token"
  description      = "pdp の MCP と元ファイルのアップロードの Bearer トークン"
  type             = "SecureString"
  value_wo         = ephemeral.random_password.mcp_token.result
  value_wo_version = var.token_version
}

# ---- Lambda

resource "aws_iam_role" "lambda" {
  name = "${var.name}-lambda"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

locals {
  lambda_policy = {
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = [for g in aws_cloudwatch_log_group.lambda : "${g.arn}:*"]
      },
      # テーブルの読み書き。テーブルは消せない (片付けは terraform destroy で)
      {
        Sid    = "Tables"
        Effect = "Allow"
        Action = [
          "s3tables:GetTableBucket",
          "s3tables:GetNamespace",
          "s3tables:ListNamespaces",
          "s3tables:CreateNamespace",
          "s3tables:GetTable",
          "s3tables:ListTables",
          "s3tables:CreateTable",
          "s3tables:GetTableMetadataLocation",
          "s3tables:UpdateTableMetadataLocation",
          "s3tables:GetTableData",
          "s3tables:PutTableData",
          "s3tables:PutTableMaintenanceConfiguration", # スナップショットを残す長さ (snapshot_max_age_hours)
        ]
        Resource = [aws_s3tables_table_bucket.lake.arn, "${aws_s3tables_table_bucket.lake.arn}/table/*"]
      },
      # 元ファイル。足すだけで、消さない
      { Sid = "RawList", Effect = "Allow", Action = "s3:ListBucket", Resource = aws_s3_bucket.raw.arn },
      { Sid = "RawObjects", Effect = "Allow", Action = ["s3:GetObject", "s3:PutObject"], Resource = "${aws_s3_bucket.raw.arn}/*" },
      { Sid = "Token", Effect = "Allow", Action = "ssm:GetParameter", Resource = aws_ssm_parameter.mcp_token.arn },
    ]
  }
}

resource "aws_iam_role_policy" "lambda" {
  role   = aws_iam_role.lambda.id
  policy = jsonencode(local.lambda_policy)
}

resource "aws_cloudwatch_log_group" "lambda" {
  for_each          = local.functions
  name              = "/aws/lambda/${each.value}"
  retention_in_days = var.log_retention_days
}

# MCP と元ファイルのアップロード。/healthz 以外は Bearer トークンが要る (pdp が確かめる)
resource "aws_lambda_function" "http" {
  function_name = local.functions.http
  role          = aws_iam_role.lambda.arn
  package_type  = "Image"
  image_uri     = terraform_data.image.output
  architectures = [var.architecture]
  memory_size   = var.memory_size
  timeout       = var.query_timeout
  ephemeral_storage {
    size = 1024
  }
  environment {
    variables = merge(local.pdp_env, {
      PDP_MCP_TOKEN_SSM     = aws_ssm_parameter.mcp_token.name
      PDP_MCP_TOKEN_VERSION = tostring(var.token_version) # トークンを替えたら、動いているものを起こし直す
    })
  }
  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.lambda["http"].name
  }
  depends_on = [aws_iam_role_policy.lambda, aws_ecr_repository_policy.pdp]
}

resource "aws_lambda_function_url" "http" {
  function_name      = aws_lambda_function.http.function_name
  authorization_type = "NONE" # MCP クライアントは SigV4 で署名できないので、認証は Bearer トークンで
}

# 認証なしの Function URL には、2 つの許可が要る (2025-10 から)
resource "aws_lambda_permission" "url" {
  statement_id           = "FunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.http.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_permission" "url_invoke" {
  statement_id             = "FunctionUrlInvoke"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.http.function_name
  principal                = "*"
  invoked_via_function_url = true
}

# 取り込み。スケジューラが呼ぶと、Lambda Web Adapter がそれを POST /ingest にする。URL はないので、トークンも持たない
resource "aws_lambda_function" "ingest" {
  function_name = local.functions.ingest
  role          = aws_iam_role.lambda.arn
  package_type  = "Image"
  image_uri     = terraform_data.image.output
  architectures = [var.architecture]
  memory_size   = var.memory_size
  timeout       = 900
  ephemeral_storage {
    size = 1024
  }
  environment {
    variables = merge(local.pdp_env, {
      AWS_LWA_PASS_THROUGH_PATH = "/ingest"
    })
  }
  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.lambda["ingest"].name
  }
  depends_on = [aws_iam_role_policy.lambda, aws_ecr_repository_policy.pdp]
}

# 失敗しても呼び直さない (次の日にまた走る。今すぐなら outputs の ingest_now)
resource "aws_lambda_function_event_invoke_config" "ingest" {
  function_name          = aws_lambda_function.ingest.function_name
  maximum_retry_attempts = 0
}

# ---- 毎日の取り込み

resource "aws_iam_role" "scheduler" {
  name = "${var.name}-scheduler"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = { StringEquals = { "aws:SourceAccount" = local.account } }
    }]
  })
}

resource "aws_iam_role_policy" "scheduler" {
  role = aws_iam_role.scheduler.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "lambda:InvokeFunction", Resource = aws_lambda_function.ingest.arn }]
  })
}

resource "aws_scheduler_schedule" "ingest" {
  name                         = "${var.name}-ingest"
  schedule_expression          = var.ingest_schedule
  schedule_expression_timezone = var.schedule_timezone
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = aws_lambda_function.ingest.arn
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ source = "pdp-schedule" })
    retry_policy {
      maximum_retry_attempts = 0
    }
  }
}
