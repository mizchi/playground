# pdp をコンテナで動かす (Cloudflare Containers など)。cloudflare/wrangler.jsonc から使う。
# 中で `pdp mcp --http 0.0.0.0:8080 --allow-ingest` が動く。認証は前に立つ Worker が受け持つ。
# context/ と pipelines/ はイメージに焼き込む。直したらデプロイし直す (git の履歴とデプロイが揃う)。
FROM python:3.13-slim
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
WORKDIR /app
# UV_NO_CACHE: uv のキャッシュ (300 MB 以上) をイメージに残さない
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_NO_CACHE=1

# 手元でビルドするときだけ、プロキシの CA を secret で渡せる (docker build --secret id=ca,src=...)。
# Cloudflare のビルドでは渡さないので、何もしない
COPY pyproject.toml uv.lock ./
RUN --mount=type=secret,id=ca,target=/run/ca.crt,required=false \
    if [ -f /run/ca.crt ]; then export SSL_CERT_FILE=/run/ca.crt; fi; \
    uv sync --frozen --no-dev --no-install-project

COPY pdp ./pdp
COPY context ./context
COPY pipelines ./pipelines
COPY profiles ./profiles

# DuckDB の拡張を焼き込む (起動のたびにダウンロードしない。avro は iceberg が使う。読み取り専用の Lambda では後から入れられない)
RUN --mount=type=secret,id=ca,target=/run/ca.crt,required=false \
    if [ -f /run/ca.crt ]; then export SSL_CERT_FILE=/run/ca.crt; fi; \
    .venv/bin/python -c "import duckdb; c = duckdb.connect(); [c.execute(f'INSTALL {e}') for e in ('iceberg', 'avro', 'httpfs', 'aws')]"

EXPOSE 8080
# プロジェクト自体はインストールせず、/app を作業ディレクトリにして python -m pdp で動かす
CMD [".venv/bin/python", "-m", "pdp", "mcp", "--http", "0.0.0.0:8080", "--allow-ingest"]
