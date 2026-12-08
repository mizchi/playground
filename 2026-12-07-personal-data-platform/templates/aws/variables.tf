variable "region" {
  description = "立てるリージョン"
  type        = string
  default     = "ap-northeast-1"
}

variable "name" {
  description = "テーブルバケット、ECR、Lambda などの名前の頭。テーブルバケットの名前の決まりに合わせる (小文字、数字、-)"
  type        = string
  default     = "pdp"
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$", var.name))
    error_message = "小文字、数字、- だけで 3〜42 文字 (- で始まらず、終わらない)。"
  }
}

variable "architecture" {
  description = "Lambda の CPU。手元の Docker と同じにするとビルドが速い (Apple Silicon なら arm64)"
  type        = string
  default     = "x86_64"
  validation {
    condition     = contains(["x86_64", "arm64"], var.architecture)
    error_message = "x86_64 か arm64。"
  }
}

variable "memory_size" {
  description = "Lambda のメモリ (MB)。CPU もこれに比例する"
  type        = number
  default     = 2048
}

variable "query_timeout" {
  description = "MCP と元ファイルのアップロードを受ける Lambda (pdp-http) の時間切れ (秒)"
  type        = number
  default     = 120
}

variable "ingest_schedule" {
  description = "取り込みを走らせる時刻 (EventBridge Scheduler の式)。既定は毎日 03:17"
  type        = string
  default     = "cron(17 3 * * ? *)"
}

variable "schedule_timezone" {
  description = "ingest_schedule のタイムゾーン"
  type        = string
  default     = "Asia/Tokyo"
}

variable "snapshot_max_age_hours" {
  description = "Iceberg のスナップショットを残す時間。S3 Tables の既定は 120 時間 (5 日) なので、pdp がテーブルを作るときに変える"
  type        = number
  default     = 720
}

variable "min_snapshots" {
  description = "古くても残すスナップショットの数"
  type        = number
  default     = 10
}

variable "log_retention_days" {
  description = "CloudWatch Logs を残す日数"
  type        = number
  default     = 30
}

variable "token_version" {
  description = "MCP の Bearer トークンの版。上げて apply すると、新しいトークンに替わる"
  type        = number
  default     = 1
}

variable "docker_build_args" {
  description = "docker build に足す引数 (プロキシの内側でビルドするときなど)。ふつうは空"
  type        = string
  default     = ""
}

variable "app_dir" {
  description = "pdp のディレクトリ (Dockerfile、pdp/、context/、pipelines/ のあるところ)。空ならこのテンプレートの 2 つ上"
  type        = string
  default     = ""
}

variable "force_destroy" {
  description = "true なら、terraform destroy でテーブルと元ファイルも消す。消す前に、この値で一度 apply する"
  type        = bool
  default     = false
}
