import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Logger,
  logOptions,
  type LogRecord,
  diagnostic,
  logRequest,
} from "../src/logging.js";
import { createReviewApi } from "../src/index.js";
import { FixtureTransport, sample } from "./helpers.js";
const query =
  "https://review.test/comments?title=Signal&artist=Artist&duration=200&token=private-token&cursor=private-cursor";
function capture(level = "debug", includeQuery = true) {
  const records: LogRecord[] = [],
    lines: string[] = [];
  const logger = new Logger(
    logOptions({
      REVIEW_API_LOG_LEVEL: level,
      REVIEW_API_LOG_FORMAT: "json",
      REVIEW_API_LOG_QUERY: String(includeQuery),
    }),
    (line, record) => {
      lines.push(line);
      records.push(record);
    },
  );
  return { logger, records, lines };
}
const transport = () =>
  new FixtureTransport({
    searchTracks: [sample(8)],
    commentPage: {
      comments: [{ commentId: "one", content: "Comment" }],
      totalCount: 5,
      hasMore: false,
    },
  });

test("request IDs correlate matching and result events and reject caller-controlled log IDs", async () => {
  const c = capture(),
    api = createReviewApi({ logger: c.logger, transport: transport() });
  const response = await api.fetch(
    new Request(query, { headers: { "X-Request-ID": "spoofed\tvalue" } }),
  );
  assert.equal(response.status, 200);
  const id = response.headers.get("X-Request-ID");
  assert.match(id!, /^[a-f0-9-]{36}$/);
  assert.match(
    response.headers.get("Access-Control-Expose-Headers")!,
    /X-Request-ID/,
  );
  assert.ok(c.records.every((r) => r.requestId === id));
  assert.ok(
    c.records.some((r) => r.event === "lookup.match" && r.trackId === 8),
  );
  assert.ok(
    c.records.some((r) => r.event === "comments.result" && r.comments === 1),
  );
  assert.ok(
    c.records.some(
      (r) =>
        r.event === "request.completed" &&
        r.status === 200 &&
        typeof r.durationMs === "number",
    ),
  );
  assert.ok(!c.lines.join("").includes("private-token"));
  assert.ok(!c.lines.join("").includes("private-cursor"));
});

test("concurrent requests keep their own ID and song metadata while sharing lookup work", async () => {
  const c = capture(),
    t = transport();
  t.state.routeDelays = { "/search": 30 };
  const api = createReviewApi({ logger: c.logger, transport: t });
  const responses = await Promise.all([
    api.fetch(new Request(query)),
    api.fetch(new Request(query)),
  ]);
  const ids = responses.map((r) => r.headers.get("X-Request-ID"));
  assert.notEqual(ids[0], ids[1]);
  for (const id of ids) {
    assert.equal(
      c.records.filter(
        (r) => r.requestId === id && r.event === "request.started",
      ).length,
      1,
    );
    assert.equal(
      c.records.filter(
        (r) => r.requestId === id && r.event === "request.completed",
      ).length,
      1,
    );
  }
  const shared = c.records.find((r) => r.event === "lookup.shared");
  assert.ok(shared);
  assert.equal(shared.ownerRequestId, ids[0]);
  assert.equal(shared.requestId, ids[1]);
  assert.equal(t.calls.filter((r) => r.path === "/search").length, 1);
});

test("source scopes and prefetch preserve a common request ID without crossing sources", async () => {
  const c = capture(),
    t = new FixtureTransport({ searchTracks: [], cloudTracks: [] });
  const api = createReviewApi({
    logger: c.logger,
    transport: t,
    upstream: "https://ne.test",
    sourceOrder: ["netease", "qq"],
    qqUpstream: "https://user:password@qq.test/private-endpoint",
    fetcher: async (input) => {
      const url = new URL(String(input));
      return Response.json(
        url.pathname.endsWith("/search")
          ? {
              code: 200,
              items: [
                {
                  id: 8,
                  title: "Signal",
                  singer: [{ id: 12, name: "Artist" }],
                  interval: 200,
                },
              ],
            }
          : {
              code: 200,
              comments: [{ id: "q1", content: "QQ" }],
              total: 500,
              more: false,
            },
      );
    },
  });
  // A path/query-bearing upstream is valid configuration; URLs are never logged.
  const result = await api.fetch(new Request(query));
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.source, "qq");
  const id = result.headers.get("X-Request-ID");
  assert.ok(c.records.every((r) => r.requestId === id));
  assert.ok(
    c.records.some((r) => r.event === "lookup.match" && r.source === "netease"),
  );
  assert.ok(
    c.records.some((r) => r.event === "provider.response" && r.source === "qq"),
  );
  assert.equal(
    c.records.filter((r) => r.event === "request.started").length,
    1,
  );
  assert.ok(!c.lines.join("").includes("password"));
  assert.ok(!c.lines.join("").includes("hidden"));
});

test("debug logs explain rejected candidates without changing selection", async () => {
  const c = capture(),
    t = new FixtureTransport({
      searchTracks: [sample(8, "Signal (Live)")],
      cloudTracks: [sample(8, "Signal (Live)")],
    });
  const api = createReviewApi({ logger: c.logger, transport: t });
  assert.equal(
    (await (await api.fetch(new Request(query))).json()).comments.length,
    0,
  );
  const candidate = (
    c.records.find((r) => r.event === "lookup.candidates")?.candidates as any[]
  )?.[0];
  assert.equal(candidate.trackId, 8);
  assert.equal(candidate.eligible, false);
  assert.equal(candidate.version, "live");
  assert.equal(typeof candidate.artistScore, "number");
});

test("query logging can be disabled without losing duration, scores, IDs or outcomes", async () => {
  const c = capture("debug", false),
    t = new FixtureTransport({
      searchTracks: [sample(8, "Signal (Live)")],
      cloudTracks: [],
    });
  await createReviewApi({ logger: c.logger, transport: t }).fetch(
    new Request(query),
  );
  const lines = c.lines.join("");
  assert.ok(!lines.includes("Signal"));
  assert.ok(!lines.includes("Artist"));
  assert.ok(
    c.records.some(
      (r) => r.event === "request.started" && r.duration === "200",
    ),
  );
  assert.ok(c.records.some((r) => r.event === "lookup.candidates"));
});

test("levels suppress debug and silent suppresses all request logs", async () => {
  for (const level of ["info", "warn", "error", "silent"]) {
    const c = capture(level);
    await createReviewApi({ logger: c.logger, transport: transport() }).fetch(
      new Request(query),
    );
    assert.ok(!c.records.some((r) => r.level === "debug"));
    if (["warn", "error", "silent"].includes(level))
      assert.equal(c.records.length, 0);
  }
  for (const env of [
    { REVIEW_API_LOG_LEVEL: "verbose" },
    { REVIEW_API_LOG_FORMAT: "xml" },
  ])
    assert.throws(() => logOptions(env));
});

test("logger strips credentials, control characters, oversized fields and never prints error messages", async () => {
  const c = capture();
  c.logger.write("info", "example", {
    authorization: "secret",
    token: "secret",
    cookie: "secret",
    cursor: "secret",
    password: "secret",
    apiKey: "secret",
    nested: { secret: "secret" },
    message: "https://u:p@server/path?token=secret\nBearer secret token=secret",
    title: "Song\nforged-entry",
  });
  const text = c.lines.join("");
  assert.ok(!text.includes("secret"));
  assert.ok(!text.includes("forged-entry\n"));
  assert.ok(!text.includes("https://"));
  assert.equal(c.lines[0].split("\n").length, 1);
  const api = createReviewApi({
    logger: c.logger,
    fetcher: async () => {
      throw new Error("password=secret https://u:p@host");
    },
  });
  assert.equal((await api.fetch(new Request(query))).status, 502);
  assert.ok(!c.lines.join("").includes("secret"));
});

test("each request has a bounded debug budget and still emits its terminal event", async () => {
  const c = capture();
  await logRequest(c.logger, new Request(query), "netease", async () => {
    for (let i = 0; i < 400; i++) diagnostic("debug", "many", { i });
    return Response.json({ comments: [] });
  });
  assert.equal(c.records.length, 151);
  assert.equal(c.records.filter((r) => r.event === "log.truncated").length, 1);
  assert.equal(c.records.at(-1)?.event, "request.completed");
});

test("a failing optional log sink does not turn a successful request into a failure", async () => {
  const logger = new Logger(logOptions({}), () => {
    throw new Error("sink broken");
  });
  const response = await createReviewApi({
    logger,
    transport: transport(),
  }).fetch(new Request(query));
  assert.equal(response.status, 200);
});

test("shared recovery progress runs each prefetch listener in its original request context", async () => {
  const c = capture();
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const started = new Promise<void>((resolve) => (entered = resolve));
  const t = new FixtureTransport({ searchTracks: [], cloudTracks: [] });
  const original = t.request.bind(t);
  t.request = async (path, params, signal) => {
    if (path === "/search") {
      entered();
      await gate;
    }
    return original(path, params, signal);
  };
  const api = createReviewApi({
    logger: c.logger,
    transport: t,
    upstream: "https://ne.test",
    sourceOrder: ["netease", "qq"],
    qqUpstream: "https://qq.test",
    fetcher: async (input) => {
      const url = new URL(String(input));
      return Response.json(
        url.pathname === "/search"
          ? {
              code: 200,
              items: [
                {
                  id: 8,
                  title: "Signal",
                  singer: [{ id: 12, name: "Artist" }],
                  interval: 200,
                },
              ],
            }
          : {
              code: 200,
              comments: [{ id: "q", content: "QQ" }],
              total: 500,
              more: false,
            },
      );
    },
  });
  const first = api.fetch(new Request(query));
  await started;
  const second = api.fetch(new Request(query));
  await new Promise((resolve) => setTimeout(resolve, 0));
  release();
  const responses = await Promise.all([first, second]);
  const ids = responses.map((r) => r.headers.get("X-Request-ID"));
  assert.notEqual(ids[0], ids[1]);
  const prefetched = c.records.filter(
    (r) => r.event === "source.prefetch_started",
  );
  assert.deepEqual(new Set(prefetched.map((r) => r.requestId)), new Set(ids));
});
