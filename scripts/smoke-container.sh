#!/usr/bin/env bash
set -euo pipefail

image="${1:?Usage: smoke-container.sh IMAGE [PLATFORM]}"
platform="${2:-}"
container_name="review-api-smoke-$$-${RANDOM}"
trap 'docker rm -f "$container_name" >/dev/null 2>&1 || true' EXIT

run_args=(-d --name "$container_name" -p 127.0.0.1::8383)
if [ -n "$platform" ]; then
  actual_platform="$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image" 2>/dev/null || true)"
  if [ "$actual_platform" != "$platform" ]; then
    docker pull --platform "$platform" "$image"
  fi
  run_args+=(--platform "$platform")
fi
docker run "${run_args[@]}" "$image"
address="$(docker port "$container_name" 8383/tcp)"

# Docker can accept a connection before Node.js starts listening. Treat both
# connection refusal and reset as startup states, and keep the wait bounded.
status=000
for attempt in $(seq 1 30); do
  status="$(curl --silent --show-error --connect-timeout 2 --max-time 3 \
    --output /dev/null --write-out '%{http_code}' "http://$address/comments")" || status=000
  if [ "$status" = 400 ]; then
    echo "Container ready: ${platform:-native} returned HTTP 400"
    docker exec -i "$container_name" /usr/local/bin/node --input-type=module < "$(dirname "$0")/container-runtime-check.mjs"
    exit 0
  fi
  if [ "$(docker inspect --format '{{.State.Running}}' "$container_name")" != true ]; then
    docker logs "$container_name"
    echo "Container exited before becoming ready" >&2
    exit 1
  fi
  sleep 1
done

docker logs "$container_name"
echo "Container did not become ready; last HTTP status: $status" >&2
exit 1
