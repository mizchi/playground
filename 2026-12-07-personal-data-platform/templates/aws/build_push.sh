#!/usr/bin/env bash
# terraform apply から呼ばれる (main.tf の terraform_data.image)。
# リポジトリの Dockerfile で pdp のイメージを作り、Lambda 用の層 (この Dockerfile) を重ねて ECR に送る。
# タグは中身のハッシュなので、同じタグがもう ECR にあれば何もしない。
set -euo pipefail
: "${APP_DIR:?}" "${IMAGE_URI:?}" "${REGION:?}" "${PLATFORM:?}"
here=$(cd "$(dirname "$0")" && pwd)
registry=${IMAGE_URI%%/*}
repo=${IMAGE_URI#*/}
repo=${repo%:*}
tag=${IMAGE_URI##*:}

if aws ecr describe-images --region "$REGION" --repository-name "$repo" --image-ids "imageTag=$tag" > /dev/null 2>&1; then
  echo "$IMAGE_URI はもう ECR にある"
  exit 0
fi
# DOCKER_BUILD_ARGS: プロキシの内側でビルドするときなどに足す引数 (ふつうは要らない)
# --provenance=false: Lambda はアテステーションつきのイメージ (マニフェストのリスト) を受け付けない
# shellcheck disable=SC2086 # DOCKER_BUILD_ARGS は空白で分けて渡す
docker build --platform "$PLATFORM" --provenance=false ${DOCKER_BUILD_ARGS:-} -t "pdp-base:$tag" "$APP_DIR"
docker build --platform "$PLATFORM" --provenance=false --build-arg "BASE=pdp-base:$tag" -t "$IMAGE_URI" "$here"
aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$registry"
docker push "$IMAGE_URI"
