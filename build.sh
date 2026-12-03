#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"

IMAGE_NAME="${IMAGE_NAME:-ghcr.io/fhwangyinan/review-api}"
VERSION="$(node -p 'require("./package.json").version')"

echo "Building and publishing $IMAGE_NAME:$VERSION for amd64 + arm64"
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -t "$IMAGE_NAME:$VERSION" \
  -t "$IMAGE_NAME:latest" \
  --push .
