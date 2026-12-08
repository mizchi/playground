# pdp を AWS Lambda で動かすイメージ。build_push.sh が、リポジトリの Dockerfile のイメージ (BASE) にこれを重ねる。
#   Lambda Web Adapter  Lambda のイベント (Function URL の HTTP、スケジュールからの呼び出し) を pdp の HTTP に渡す
#   lambda-entry.sh     SSM の Bearer トークンを読んでから pdp を起こす
ARG BASE=pdp-base
FROM public.ecr.aws/awsguru/aws-lambda-adapter:1.1.0 AS adapter

FROM ${BASE}
COPY --from=adapter /lambda-adapter /opt/extensions/lambda-adapter
# Lambda は root でない利用者で動き、/tmp のほかは書けない。
# ビルドで /root/.duckdb に入れた DuckDB の拡張を読めるようにし、pdp/ のバイトコードも先に作っておく
RUN chmod 755 /root && .venv/bin/python -m compileall -q pdp
ENV HOME=/root \
    AWS_LWA_PORT=8080 \
    AWS_LWA_READINESS_CHECK_PATH=/healthz \
    AWS_LWA_ASYNC_INIT=true
COPY --chmod=755 lambda-entry.sh /usr/local/bin/pdp-lambda-entry
ENTRYPOINT ["/usr/local/bin/pdp-lambda-entry"]
CMD [".venv/bin/python", "-m", "pdp", "mcp", "--http", "0.0.0.0:8080", "--allow-ingest"]
