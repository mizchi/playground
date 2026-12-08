#!/bin/sh
# PDP_MCP_TOKEN_SSM (SSM のパラメータの名前) があれば、その値を PDP_MCP_TOKEN にしてから pdp を起こす。
# 読めなければ起動しない (トークンなしで外に出ないように)。
set -eu
if [ -n "${PDP_MCP_TOKEN_SSM:-}" ]; then
  PDP_MCP_TOKEN=$(/app/.venv/bin/python -c '
import os, boto3
p = boto3.client("ssm").get_parameter(Name=os.environ["PDP_MCP_TOKEN_SSM"], WithDecryption=True)
print(p["Parameter"]["Value"])
')
  [ -n "$PDP_MCP_TOKEN" ] || { echo "SSM の $PDP_MCP_TOKEN_SSM が空" >&2; exit 1; }
  export PDP_MCP_TOKEN
fi
exec "$@"
