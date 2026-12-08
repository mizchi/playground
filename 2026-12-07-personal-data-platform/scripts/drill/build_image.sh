#!/usr/bin/env bash
# 運用の練習 (run.py) の最後の context とパイプライン (.drill/home/) を焼き込んだイメージを作る。
# 「context を直してデプロイした」状態を手元で作るためのもの。本番のデプロイ (wrangler deploy) はリポジトリの context/ を焼き込む。
#
#   uv run python scripts/drill/run.py --pdp docker   # 先に練習を回す (.drill/home/ に patch を当てた context ができる)
#   ./scripts/drill/build_image.sh                    # -> pdp:drill
#   ./scripts/drill/build_image.sh pdp:foo            # タグを変えるとき
#
# 中身は、リポジトリの Dockerfile、コード (pdp/)、依存 (pyproject.toml, uv.lock)、profiles/ と、
# .drill/home/ の context/ と pipelines/。ビルドしたあと、イメージの中の context/ と pipelines/ が
# .drill/home/ と同じかを、ファイルのハッシュで確かめる。
#
# プロキシの内側でビルドするときは HTTPS_PROXY をそのまま渡す (ビルドは --network host)。
# プロキシの CA を足すときは DOCKER_BUILD_CA=<PEM のパス> を設定する (Dockerfile の secret "ca" に渡す)。
set -euo pipefail
cd "$(dirname "$0")/../.."
tag=${1:-pdp:drill}
home=.drill/home

for d in context pipelines; do
  [ -d "$home/$d" ] || { echo "$home/$d がない。先に scripts/drill/run.py を回す" >&2; exit 1; }
done

build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
cp Dockerfile .dockerignore pyproject.toml uv.lock "$build/"
cp -r pdp profiles "$build/"
cp -r "$home/context" "$home/pipelines" "$build/"

echo "リポジトリの context/ と pipelines/ からの違い:"
for d in context pipelines; do
  diff -rq "$d" "$home/$d" | sed -E \
    -e "s#^Files ([^ ]+) and .* differ\$#  変わった    \1#" \
    -e "s#^Only in $home/([^:]+): (.*)\$#  増えた      \1/\2#" \
    -e "s#^Only in ([^:]+): (.*)\$#  なくなった  \1/\2#" || true
done

args=()
if [ -n "${HTTPS_PROXY:-}" ]; then
  args+=(--network host --build-arg HTTPS_PROXY --build-arg HTTP_PROXY --build-arg NO_PROXY)
fi
if [ -n "${DOCKER_BUILD_CA:-}" ]; then
  args+=(--secret "id=ca,src=$DOCKER_BUILD_CA")
fi
start=$(date +%s)
docker build -q ${args[@]+"${args[@]}"} -t "$tag" "$build" > /dev/null
echo "ビルドした: $tag ($(docker image inspect "$tag" --format '{{.Id}}' | cut -c8-19)、$(($(date +%s) - start)) 秒)"

# イメージの中の context/ と pipelines/ が、.drill/home/ と同じか
listing='find context pipelines -type f -not -path "*/__pycache__/*" | LC_ALL=C sort | xargs sha256sum'
inside=$(docker run --rm --entrypoint sh "$tag" -c "cd /app && $listing")
local_=$(cd "$home" && sh -c "$listing")
if [ "$inside" = "$local_" ]; then
  echo "イメージの中の context/ と pipelines/ は $home/ と同じ ($(echo "$inside" | wc -l | tr -d ' ') ファイル)"
else
  echo "イメージの中の context/ と pipelines/ が $home/ と違う:" >&2
  diff <(echo "$local_") <(echo "$inside") >&2 || true
  exit 1
fi
