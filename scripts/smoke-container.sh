#!/usr/bin/env bash
set -euo pipefail

image="${1:?Usage: smoke-container.sh IMAGE [PLATFORM]}"
platform="${2:-}"
container_name="review-api-smoke-$$-${RANDOM}"
trap 'docker rm -fv "$container_name" >/dev/null 2>&1 || true' EXIT

run_args=(-d --name "$container_name" -p 127.0.0.1::8383
  -e REVIEW_API_LOG_DIR=/app/logs -e REVIEW_API_LOG_FORMAT=json
  --mount type=volume,destination=/app/logs)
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
    docker exec -i "$container_name" /usr/local/bin/node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
let records=[];
for(let attempt=0;attempt<40;attempt++){
  const names=(await readdir("/app/logs")).filter(name=>name.endsWith(".log"));
  records=[];
  for(const name of names){
    const info=await stat("/app/logs/"+name);assert.equal(info.uid,1000);
    const lines=(await readFile("/app/logs/"+name,"utf8")).trim().split("\n").filter(Boolean);
    for(const line of lines){try{records.push(JSON.parse(line));}catch{}}
  }
  if(records.some(r=>r.event==="request.completed"&&r.status===400))break;
  await setTimeout(50);
}
assert.ok(records.some(r=>r.event==="request.completed"&&r.status===400&&r.requestId));
console.log("Non-root volume logging passed");
JS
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
