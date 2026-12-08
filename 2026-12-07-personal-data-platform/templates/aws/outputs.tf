output "mcp_url" {
  description = "MCP の入口"
  value       = "${aws_lambda_function_url.http.function_url}mcp"
}

output "inbox_url" {
  description = "元ファイルを送る先 (PUT <inbox_url><ファイル名>)"
  value       = "${aws_lambda_function_url.http.function_url}inbox/"
}

output "token_command" {
  description = "Bearer トークンを出すコマンド (値は state にない)"
  value       = "aws ssm get-parameter --region ${var.region} --name ${aws_ssm_parameter.mcp_token.name} --with-decryption --query Parameter.Value --output text"
}

output "claude_mcp_add" {
  description = "Claude Code に足すコマンド"
  value       = "claude mcp add --transport http pdp ${aws_lambda_function_url.http.function_url}mcp --header \"Authorization: Bearer $(aws ssm get-parameter --region ${var.region} --name ${aws_ssm_parameter.mcp_token.name} --with-decryption --query Parameter.Value --output text)\""
}

output "ingest_now" {
  description = "取り込みを今すぐ走らせるコマンド (終わるまで待つ)"
  value       = "aws lambda invoke --region ${var.region} --function-name ${aws_lambda_function.ingest.function_name} --cli-binary-format raw-in-base64-out --cli-read-timeout 0 --payload '{}' /dev/stdout"
}

output "profile" {
  description = "手元の pdp から同じデータを読み書きする設定 (profiles/s3tables.env に書く。秘密はない)"
  value       = <<-EOT
    PDP_BACKEND=s3tables
    PDP_S3TABLES_ARN=${aws_s3tables_table_bucket.lake.arn}
    PDP_RAW=s3://${aws_s3_bucket.raw.bucket}
    PDP_S3TABLES_SNAPSHOT_MAX_AGE_HOURS=${var.snapshot_max_age_hours}
    PDP_S3TABLES_MIN_SNAPSHOTS=${var.min_snapshots}
  EOT
}

output "table_bucket_arn" {
  value = aws_s3tables_table_bucket.lake.arn
}

output "raw_bucket" {
  value = aws_s3_bucket.raw.bucket
}

output "image" {
  description = "Lambda が使っているイメージ (ECR から手で消さない)"
  value       = terraform_data.image.output
}
