#!/bin/bash

# ./build-amd64.sh
# ./build-arm64.sh

set -e

IMAGE_NAME="${IMAGE_NAME:-ghcr.io/fhwangyinan/review-api}"
VERSION=$(cat pubspec.yaml | grep version | awk '{print $2}')

echo "🛠 Building Docker image $IMAGE_NAME:$VERSION for amd64 + arm64"

docker buildx create --use || true
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -t "$IMAGE_NAME:$VERSION" \
  -t "$IMAGE_NAME:latest" \
  --push .
