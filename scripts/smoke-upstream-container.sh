#!/usr/bin/env bash
set -euo pipefail
image="${1:?Usage: smoke-upstream-container.sh IMAGE SOURCE [PLATFORM]}"
source_name="${2:?SOURCE must be qq or kugou}"
platform="${3:-}"
case "$source_name" in qq|kugou) ;; *) exit 2 ;; esac
container_name="review-upstream-smoke-$$-${RANDOM}"
trap 'docker rm -f "$container_name" >/dev/null 2>&1 || true' EXIT
run_args=(-d --name "$container_name" -p 127.0.0.1::3000)
if [ -n "$platform" ]; then
  actual_platform="$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image" 2>/dev/null || true)"
  if [ "$actual_platform" != "$platform" ]; then docker pull --platform "$platform" "$image"; fi
  run_args+=(--platform "$platform")
fi
docker run "${run_args[@]}" "$image"
address="$(docker port "$container_name" 3000/tcp)"
for attempt in $(seq 1 30); do
  status="$(curl --silent --show-error --connect-timeout 2 --max-time 3 --output /dev/null --write-out '%{http_code}' "http://$address/")" || status=000
  if [ "$status" = 200 ]; then
    docker exec -i "$container_name" /usr/local/bin/node --input-type=module - "$source_name" < "$(dirname "$0")/upstream-runtime-check.mjs"
    echo "Upstream container ready: $source_name ${platform:-native}"
    exit 0
  fi
  if [ "$(docker inspect --format '{{.State.Running}}' "$container_name")" != true ]; then docker logs "$container_name"; exit 1; fi
  sleep 1
done
docker logs "$container_name"
echo "Upstream did not become ready" >&2
exit 1
