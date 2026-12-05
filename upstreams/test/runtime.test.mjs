import { test } from "node:test";
import assert from "node:assert/strict";
import { publicHandler } from "../qq/api/runtime.mjs";
const request = (path) => new Request("https://upstream.test" + path);
test("host exposes only the declared read routes and rejects forwarded credentials", async () => {
  let count = 0;
  const handler = publicHandler(["/search"], async () => {
    count++;
    return { status: 200, body: { code: 200, items: [] } };
  });
  assert.equal(
    (await handler(new Request("https://t/search", { method: "POST" }))).status,
    405,
  );
  for (const path of [
    "/login",
    "/comment/send",
    "/search?cookie=secret",
    "/search?token=secret",
    "/search?proxy=other",
  ])
    assert.ok((await handler(request(path))).status >= 400);
  assert.equal(count, 0);
});
test("host merges equivalent reads, caches successful results and returns busy instead of flooding upstream", async () => {
  let calls = 0,
    release;
  const blocked = new Promise((resolve) => (release = resolve));
  const handler = publicHandler(["/search"], async () => {
    calls++;
    await blocked;
    return { status: 200, body: { code: 200, items: [{ id: 1 }] } };
  });
  const first = handler(request("/search?a=1&b=2")),
    same = handler(request("/search?b=2&a=1")),
    second = handler(request("/search?a=2"));
  const busy = await handler(request("/search?a=3"));
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get("retry-after"), "2");
  release();
  const responses = await Promise.all([first, same, second]);
  assert.ok(responses.every((r) => r.status === 200));
  assert.equal(calls, 2);
  assert.equal((await handler(request("/search?a=1&b=2"))).status, 200);
  assert.equal(calls, 2);
});
test("host never caches upstream errors", async () => {
  let calls = 0;
  const handler = publicHandler(["/search"], async () => {
    calls++;
    return { status: 502, body: { error: "Unavailable" } };
  });
  await handler(request("/search"));
  await handler(request("/search"));
  assert.equal(calls, 2);
});
