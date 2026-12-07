import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import entry from "../api/index.mjs";

const calls = [];
let responseDelay = 0;
const server = createServer(async (request, response) => {
  if (responseDelay) await delay(responseDelay);
  const url = new URL(request.url, "http://upstream.test");
  calls.push(url);
  response.setHeader("Content-Type", "application/json");
  if (url.pathname.startsWith("/qq/")) {
    response.end(
      JSON.stringify(
        url.pathname.endsWith("/search")
          ? {
              code: 200,
              items: [
                {
                  id: 8,
                  title: "Signal",
                  interval: 200,
                  singer: [{ id: 12, name: "Artist" }],
                },
              ],
            }
          : url.pathname.endsWith("/comment/count")
            ? { code: 200, count: 20000 }
            : {
                code: 200,
                comments: [{ id: "qq-one", content: "QQ" }],
                total: 20,
                more: false,
              },
      ),
    );
    return;
  }
  response.end(
    JSON.stringify(
      url.pathname === "/search" || url.pathname === "/cloudsearch"
        ? {
            code: 200,
            result: {
              songs: [
                {
                  id: 8,
                  name: "Signal",
                  artists: [{ id: 12, name: "Artist" }],
                  dt: 200000,
                },
              ],
            },
          }
        : url.pathname === "/comment/music"
          ? {
              code: 200,
              total: 1,
              hotComments: [
                {
                  commentId: 42,
                  content: "[微笑]",
                  user: { nickname: "Listener" },
                  time: 1700000000000,
                },
              ],
              comments: [],
            }
          : {
              code: 200,
              data: {
                comments: [
                  {
                    commentId: 42,
                    content: "[微笑][YYDS]",
                    time: 1700000000000,
                    beReplied: [{ content: "[云抱抱]" }],
                  },
                ],
                totalCount: 25,
                hasMore: true,
              },
            },
    ),
  );
});
const keys = [
  "WYY_API_BASE_URL",
  "API_USERNAME",
  "API_PASSWORD",
  "SONG_ALIASES_JSON",
  "REVIEW_API_MAP_EMOJI",
  "CURSOR_SECRET",
  "REVIEW_API_MIN_COMMENTS",
  "REVIEW_API_REQUEST_TIMEOUT_MS",
  "REVIEW_API_SOURCE_TIMEOUT_MS",
  "REVIEW_API_TOTAL_TIMEOUT_MS",
  "REVIEW_API_SOURCE_ORDER",
  "QQ_API_BASE_URL",
  "REVIEW_API_LOG_LEVEL",
  "REVIEW_API_LOG_FORMAT",
  "REVIEW_API_LOG_QUERY",
];
const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
let upstream;
before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  upstream = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  for (const key of keys) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
  await new Promise((resolve) => server.close(resolve));
});
function configure(overrides = {}) {
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, { WYY_API_BASE_URL: upstream, ...overrides });
  calls.length = 0;
}

test("Vercel rejects missing and invalid upstream configuration without accessing a fallback", async () => {
  for (const value of [undefined, "", "   ", "netease:direct"]) {
    configure();
    if (value === undefined) delete process.env.WYY_API_BASE_URL;
    else process.env.WYY_API_BASE_URL = value;
    const response = await entry.fetch(
      new Request("https://review.test/comments?title=Signal"),
    );
    assert.equal(response.status, 500);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(
      (await response.json()).error,
      value?.trim()
        ? /Invalid service configuration/
        : /WYY_API_BASE_URL is required/,
    );
    assert.equal(calls.length, 0);
  }
});

test("Vercel preserves query parameters and signed pagination across cold instances", async () => {
  configure({ CURSOR_SECRET: "stable-test-secret" });
  const params = new URLSearchParams({
    title: "Signal",
    artist: "Artist",
    duration: "200",
    sort: "latest",
    limit: "5",
  });
  const first = await entry.fetch(
    new Request(`https://review.test/comments?${params}`),
  );
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  const body = await first.json();
  assert.equal(body.comments[0].content, "🙂🏆");
  assert.equal(body.comments[0].beReplied[0].content, "🫂");
  assert.match(body.nextCursor, /^v1\./);
  const warmCalls = calls.length;
  const repeated = await entry.fetch(
    new Request(`https://review.test/comments?${params}`),
  );
  assert.equal(repeated.status, 200);
  assert.equal(repeated.headers.get("cache-control"), "no-store");
  assert.equal((await repeated.json()).total, 25);
  assert.equal(calls.length, warmCalls);
  const { default: coldEntry } = await import(
    `../dist/vercel.js?cold=${Date.now()}`
  );
  calls.length = 0;
  params.set("page", "2");
  params.set("cursor", body.nextCursor);
  const next = await coldEntry.fetch(
    new Request(`https://review.test/comments?${params}`),
  );
  assert.equal(next.status, 200);
  assert.equal((await next.json()).total, 25);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pathname, "/comment/new");
  assert.equal(calls[0].searchParams.get("id"), "8");
  assert.equal(calls[0].searchParams.get("cursor"), "1700000000000");
  assert.equal(calls[0].searchParams.get("pageSize"), "5");
});

test("Vercel forwards auth, alias JSON and the disabled emoji option from the environment", async () => {
  configure({
    API_USERNAME: "friend",
    API_PASSWORD: "pass",
    REVIEW_API_MAP_EMOJI: "false",
    SONG_ALIASES_JSON: JSON.stringify({
      8: { titles: ["自定义歌名"], artists: ["艺人别名"] },
    }),
  });
  const url =
    "https://review.test/comments?" +
    new URLSearchParams({
      title: "自定义歌名",
      artist: "艺人别名",
      duration: "200",
    });
  assert.equal((await entry.fetch(new Request(url))).status, 403);
  assert.equal(calls.length, 0);
  const token = createHash("sha256")
    .update("friendpass" + upstream)
    .digest("hex");
  const response = await entry.fetch(
    new Request(url, { headers: { Authorization: "Bearer " + token } }),
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.comments[0].content, "[微笑][YYDS]");
  assert.equal(body.comments[0].beReplied[0].content, "[云抱抱]");
});

test("Vercel retains the legacy root interface", async () => {
  configure();
  const response = await entry.fetch(
    new Request("https://review.test/?song_name=Signal&singer_name=Artist"),
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.code, 200);
  assert.equal(body.body[0].content, "🙂");
  assert.equal(body.body[0].nick, "Listener");
  assert.ok(calls.some((url) => url.pathname === "/comment/music"));
});

test("Vercel retains missing-parameter, preflight and unknown-route responses", async () => {
  configure();
  assert.equal(
    (await entry.fetch(new Request("https://review.test/comments"))).status,
    400,
  );
  const preflight = await entry.fetch(
    new Request("https://review.test/comments", { method: "OPTIONS" }),
  );
  assert.equal(preflight.status, 200);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  const missing = await entry.fetch(new Request("https://review.test/missing"));
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), "Page not found");
  assert.equal(
    (
      await entry.fetch(
        new Request("https://review.test/comments", { method: "POST" }),
      )
    ).status,
    404,
  );
  assert.equal(calls.length, 0);
});

test("Vercel uses the default comment threshold and rebuilds its warm handler when the setting changes", async () => {
  for (const minimum of [undefined, "0", "10"]) {
    configure({
      REVIEW_API_SOURCE_ORDER: "netease,qq",
      QQ_API_BASE_URL: upstream + "/qq",
      ...(minimum === undefined ? {} : { REVIEW_API_MIN_COMMENTS: minimum }),
    });
    const response = await entry.fetch(
      new Request(
        "https://test/comments?title=Signal&artist=Artist&duration=200",
      ),
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.source, minimum === undefined ? "qq" : "netease");
    assert.equal(
      calls.some((c) => c.pathname === "/qq/comment/count"),
      minimum === undefined,
    );
    assert.equal(response.headers.has("x-review-api-total-comments"), false);
  }
  configure({ REVIEW_API_MIN_COMMENTS: "-1" });
  const invalid = await entry.fetch(
    new Request("https://test/comments?title=Signal"),
  );
  assert.equal(invalid.status, 500);
  assert.equal(calls.length, 0);
});

test("Vercel reads configurable deadlines and rejects invalid values", async () => {
  for (const key of [
    "REVIEW_API_REQUEST_TIMEOUT_MS",
    "REVIEW_API_SOURCE_TIMEOUT_MS",
    "REVIEW_API_TOTAL_TIMEOUT_MS",
  ]) {
    configure({ [key]: "0", REVIEW_API_LOG_LEVEL: "silent" });
    assert.equal(
      (await entry.fetch(new Request("https://test/comments?title=Signal")))
        .status,
      500,
    );
    assert.equal(calls.length, 0);
  }
  configure({
    REVIEW_API_REQUEST_TIMEOUT_MS: "500",
    REVIEW_API_SOURCE_TIMEOUT_MS: "500",
    REVIEW_API_TOTAL_TIMEOUT_MS: "35",
    REVIEW_API_LOG_LEVEL: "silent",
  });
  responseDelay = 150;
  try {
    const started = performance.now();
    assert.equal(
      (
        await entry.fetch(
          new Request("https://test/comments?title=Signal&artist=Artist"),
        )
      ).status,
      504,
    );
    assert.ok(performance.now() - started < 140);
  } finally {
    responseDelay = 0;
  }
});

test("Vercel emits correlated structured logs and honours warm-instance log setting changes", async () => {
  configure({ REVIEW_API_LOG_FORMAT: "json", REVIEW_API_LOG_LEVEL: "debug" });
  const logs = [],
    original = console.log;
  console.log = (record) => logs.push(record);
  try {
    const response = await entry.fetch(
      new Request(
        "https://test/comments?title=Signal&artist=Artist&duration=200&token=private-token",
      ),
    );
    assert.equal(response.status, 200);
    const id = response.headers.get("X-Request-ID");
    assert.match(id, /^[a-f0-9-]{36}$/);
    assert.ok(
      logs.some((r) => r.event === "lookup.match" && r.requestId === id),
    );
    assert.ok(
      logs.some((r) => r.event === "request.completed" && r.requestId === id),
    );
    assert.ok(!JSON.stringify(logs).includes("private-token"));
    logs.length = 0;
    configure({ REVIEW_API_LOG_LEVEL: "silent" });
    assert.equal(
      (
        await entry.fetch(
          new Request(
            "https://test/comments?title=Signal&artist=Artist&duration=200",
          ),
        )
      ).status,
      200,
    );
    assert.equal(logs.length, 0);
  } finally {
    console.log = original;
  }
});
