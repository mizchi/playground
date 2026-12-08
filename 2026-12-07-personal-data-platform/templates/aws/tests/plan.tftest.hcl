# AWS につながずに、plan の中身を確かめる (terraform test)。イメージのビルドは plan では動かない。
mock_provider "aws" {
  override_during = plan

  override_data {
    target = data.aws_caller_identity.me
    values = { account_id = "123456789012" }
  }
  override_resource {
    target = aws_s3tables_table_bucket.lake
    values = { arn = "arn:aws:s3tables:ap-northeast-1:123456789012:bucket/pdp" }
  }
  override_resource {
    target = aws_s3_bucket.raw
    values = { arn = "arn:aws:s3:::pdp-raw-123456789012", id = "pdp-raw-123456789012" }
  }
  override_resource {
    target = aws_ecr_repository.pdp
    values = { repository_url = "123456789012.dkr.ecr.ap-northeast-1.amazonaws.com/pdp" }
  }
  override_resource {
    target = aws_ssm_parameter.mcp_token
    values = { arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/pdp/mcp-token" }
  }
  override_resource {
    target = aws_cloudwatch_log_group.lambda
    values = { arn = "arn:aws:logs:ap-northeast-1:123456789012:log-group:/aws/lambda/pdp" }
  }
  override_resource {
    target = aws_lambda_function_url.http
    values = { function_url = "https://example.lambda-url.ap-northeast-1.on.aws/" }
  }
}

run "defaults" {
  command = plan

  assert {
    condition     = aws_s3_bucket.raw.bucket == "pdp-raw-123456789012" && !aws_s3_bucket.raw.force_destroy && !aws_s3tables_table_bucket.lake.force_destroy
    error_message = "raw バケットの名前が scripts/aws/s3tables_setup.py と違うか、既定で消せるようになっている"
  }
  assert {
    condition = alltrue([for f in [aws_lambda_function.http, aws_lambda_function.ingest] :
      f.environment[0].variables["PDP_BACKEND"] == "s3tables" &&
      f.environment[0].variables["PDP_S3TABLES_ARN"] == aws_s3tables_table_bucket.lake.arn &&
      f.environment[0].variables["PDP_RAW"] == "s3://pdp-raw-123456789012" &&
      f.environment[0].variables["PDP_S3TABLES_SNAPSHOT_MAX_AGE_HOURS"] == "720"
    ])
    error_message = "pdp の設定が足りない"
  }
  assert {
    condition     = aws_lambda_function.http.environment[0].variables["PDP_MCP_TOKEN_SSM"] == "/pdp/mcp-token"
    error_message = "pdp-http がトークンを読まない"
  }
  assert {
    condition = (
      aws_lambda_function.ingest.environment[0].variables["AWS_LWA_PASS_THROUGH_PATH"] == "/ingest" &&
      !contains(keys(aws_lambda_function.ingest.environment[0].variables), "PDP_MCP_TOKEN_SSM")
    )
    error_message = "pdp-ingest はスケジュールの呼び出しを /ingest に渡し、トークンを持たない"
  }
  assert {
    condition = (
      aws_lambda_function_url.http.authorization_type == "NONE" &&
      aws_lambda_permission.url.action == "lambda:InvokeFunctionUrl" &&
      aws_lambda_permission.url.function_url_auth_type == "NONE" &&
      aws_lambda_permission.url_invoke.action == "lambda:InvokeFunction" &&
      aws_lambda_permission.url_invoke.invoked_via_function_url
    )
    error_message = "認証なしの Function URL には InvokeFunctionUrl と InvokeFunction (URL 経由だけ) の 2 つが要る"
  }
  assert {
    condition = !anytrue(flatten([for st in local.lambda_policy.Statement :
      [for a in flatten([st.Action]) : length(regexall("Delete|\\*", a)) > 0]
    ]))
    error_message = "Lambda のロールに消す権限やワイルドカードの操作が入っている"
  }
  assert {
    condition     = aws_scheduler_schedule.ingest.schedule_expression == "cron(17 3 * * ? *)" && aws_scheduler_schedule.ingest.schedule_expression_timezone == "Asia/Tokyo"
    error_message = "取り込みの時刻"
  }
  assert {
    condition     = startswith(terraform_data.image.input, "123456789012.dkr.ecr.ap-northeast-1.amazonaws.com/pdp:") && length(local.image_tag) == 16
    error_message = "イメージのタグ"
  }
  assert {
    condition = (
      contains(local.app_files, "pdp/ingest.py") && contains(local.app_files, "uv.lock") &&
      length([for f in local.app_files : f if startswith(f, "pipelines/")]) > 0 &&
      length([for f in local.app_files : f if strcontains(f, "__pycache__")]) == 0
    )
    error_message = "イメージのハッシュに入るファイル"
  }
  assert {
    condition     = output.mcp_url == "https://example.lambda-url.ap-northeast-1.on.aws/mcp"
    error_message = "MCP の URL"
  }
}

run "arm64" {
  command = plan
  variables {
    architecture = "arm64"
  }
  assert {
    condition     = aws_lambda_function.http.architectures == tolist(["arm64"]) && local.platform == "linux/arm64"
    error_message = "arm64 で立てる"
  }
}

run "rotate_token" {
  command = plan
  variables {
    token_version = 2
  }
  assert {
    condition     = aws_ssm_parameter.mcp_token.value_wo_version == 2 && aws_lambda_function.http.environment[0].variables["PDP_MCP_TOKEN_VERSION"] == "2"
    error_message = "トークンを替えると、SSM と Lambda の設定が変わる"
  }
}

run "bad_name" {
  command = plan
  variables {
    name = "My_PDP"
  }
  expect_failures = [var.name]
}

run "bad_architecture" {
  command = plan
  variables {
    architecture = "amd64"
  }
  expect_failures = [var.architecture]
}
