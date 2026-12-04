import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiEnhancedTransport, createReviewApi } from "../src/index.js";
import { sample } from "./helpers.js";

const page = (content = "original") => ({
  code: 200,
  data: {
    comments: [{ commentId: 42, content }],
    totalCount: 1,
    hasMore: false,
  },
});
const params = { id: "8", sortType: "2", pageNo: "1", pageSize: "20" };
const signal = () => AbortSignal.timeout(2000);

test("many concurrent and subsequent listeners reuse one lookup and comment request", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const paths: string[] = [];
  const api = createReviewApi({
    fetcher: async (input) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      await new Promise((resolve) => setTimeout(resolve, 10));
      return Response.json(
        path === "/search"
          ? { code: 200, result: { songs: [sample(8)] } }
          : page(),
      );
    },
  });
  const query = (duration?: number) =>
    api.fetch(
      new Request(
        "https://review.test/comments?title=Signal&artist=Artist" +
          (duration === undefined ? "" : `&duration=${duration}`),
      ),
    );
  for (let batch = 0; batch < 2; batch++) {
    const responses = await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        query(batch === 0 ? 200 + index / 1000 : undefined),
      ),
    );
    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.equal(
        ((await response.json()) as any).comments[0].content,
        "original",
      );
    }
  }
  assert.deepEqual(paths, ["/search", "/comment/new"]);
  now += 60000;
  await Promise.all(Array.from({ length: 30 }, query));
  assert.deepEqual(paths, ["/search", "/comment/new", "/comment/new"]);
});

test("shared search results still select separate recordings for different durations", async () => {
  let searches = 0;
  const sources: string[] = [];
  const api = createReviewApi({
    fetcher: async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/search") {
        searches++;
        return Response.json({
          code: 200,
          result: { songs: [sample(8), sample(9, "Signal", "Artist", 220000)] },
        });
      }
      const id = url.searchParams.get("id")!;
      sources.push(id);
      return Response.json(page(`source ${id}`));
    },
  });
  const responses = await Promise.all(
    [200, 220].map((duration) =>
      api.fetch(
        new Request(
          `https://review.test/comments?title=Signal&artist=Artist&duration=${duration}`,
        ),
      ),
    ),
  );
  assert.deepEqual(
    await Promise.all(
      responses.map(async (response) => {
        assert.equal(response.status, 200);
        return ((await response.json()) as any).comments[0].content;
      }),
    ),
    ["source 8", "source 9"],
  );
  assert.equal(searches, 1);
  assert.deepEqual(sources.sort(), ["8", "9"]);
});

test("one cancelled caller does not cancel another caller sharing an upstream request", async () => {
  let calls = 0;
  let finish!: () => void;
  let upstreamSignal!: AbortSignal;
  const transport = new ApiEnhancedTransport(
    "http://upstream.test",
    async (_, init) => {
      calls++;
      upstreamSignal = init!.signal!;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return Response.json(page());
    },
  );
  const first = new AbortController();
  const second = new AbortController();
  const cancelled = transport.request("/comment/new", params, first.signal);
  const waiting = transport.request("/comment/new", params, second.signal);
  await Promise.resolve();
  const rejected = assert.rejects(cancelled, /caller left/);
  first.abort(new Error("caller left"));
  await rejected;
  assert.equal(upstreamSignal.aborted, false);
  finish();
  assert.equal((await waiting).body.data.comments[0].content, "original");
  assert.equal(calls, 1);
});

test("all cancelled callers abort the upstream work and do not leave a stuck cache miss", async () => {
  let calls = 0;
  let upstreamSignal!: AbortSignal;
  const transport = new ApiEnhancedTransport(
    "http://upstream.test",
    async (_, init) => {
      if (++calls === 1) {
        upstreamSignal = init!.signal!;
        await new Promise((_, reject) =>
          upstreamSignal.addEventListener(
            "abort",
            () => reject(upstreamSignal.reason),
            { once: true },
          ),
        );
      }
      return Response.json(page());
    },
  );
  const controller = new AbortController();
  const first = transport.request("/comment/new", params, controller.signal);
  const second = transport.request("/comment/new", params, controller.signal);
  const settled = Promise.allSettled([first, second]);
  await Promise.resolve();
  controller.abort();
  assert.deepEqual(
    (await settled).map((result) => result.status),
    ["rejected", "rejected"],
  );
  assert.equal(upstreamSignal.aborted, true);
  assert.equal(
    (await transport.request("/comment/new", params, signal())).code,
    200,
  );
  assert.equal(calls, 2);
});

test("short TTLs expire without being extended by reads", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  for (const [path, query, body, ttl] of [
    ["/comment/new", params, page(), 60000],
    ["/comment/new", { ...params, sortType: "3" }, page(), 15000],
    [
      "/comment/new",
      params,
      { code: 200, data: { comments: [], totalCount: 0 } },
      5000,
    ],
    [
      "/search",
      { keywords: "Signal", type: "1" },
      { code: 200, result: { songs: [sample(8)] } },
      60000,
    ],
  ] as const) {
    let calls = 0;
    const transport = new ApiEnhancedTransport(
      "http://upstream.test",
      async () => {
        calls++;
        return Response.json(body);
      },
    );
    await transport.request(path, query, signal());
    now += ttl - 1;
    await transport.request(path, query, signal());
    assert.equal(calls, 1);
    now++;
    await transport.request(path, query, signal());
    assert.equal(calls, 2);
  }
});

test("keys include every pagination parameter, normalize order and isolate transports", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return Response.json(page());
  };
  const transport = new ApiEnhancedTransport("http://upstream.test", fetcher);
  await transport.request("/comment/new", params, signal());
  await transport.request(
    "/comment/new",
    { pageSize: "20", pageNo: "1", sortType: "2", id: "8" },
    signal(),
  );
  assert.equal(calls, 1);
  for (const changed of [
    { id: "9" },
    { sortType: "3" },
    { pageNo: "2" },
    { pageSize: "5" },
    { cursor: "1700000000000" },
  ])
    await transport.request(
      "/comment/new",
      { ...params, ...changed },
      signal(),
    );
  assert.equal(calls, 6);
  await new ApiEnhancedTransport("http://other.test", fetcher).request(
    "/comment/new",
    params,
    signal(),
  );
  assert.equal(calls, 7);
});

test("errors, malformed success responses and non-read endpoints are never cached", async () => {
  let attempts = 0;
  const recovering = new ApiEnhancedTransport(
    "http://upstream.test",
    async () => {
      if (++attempts === 1) throw new Error("offline");
      return Response.json(page());
    },
  );
  await assert.rejects(
    recovering.request("/comment/new", params, signal()),
    /offline/,
  );
  await recovering.request("/comment/new", params, signal());
  await recovering.request("/comment/new", params, signal());
  assert.equal(attempts, 2);
  for (const [status, body] of [
    [429, page()],
    [503, page()],
    [200, { code: 301 }],
    [200, { code: 200, data: { comments: "bad" } }],
    [200, "<html>failure</html>"],
  ] as const) {
    let calls = 0;
    const transport = new ApiEnhancedTransport(
      "http://upstream.test",
      async () => {
        calls++;
        return Response.json(body, { status });
      },
    );
    await transport.request("/comment/new", params, signal());
    await transport.request("/comment/new", params, signal());
    assert.equal(calls, 2, JSON.stringify(body));
  }
  for (const [path, query] of [
    ["/login", {}],
    ["/search", { cookie: "secret" }],
    ["/search", { timestamp: "1" }],
  ] as const) {
    let calls = 0;
    const transport = new ApiEnhancedTransport(
      "http://upstream.test",
      async () => {
        calls++;
        return Response.json({ code: 200, result: { songs: [sample(8)] } });
      },
    );
    await transport.request(path, query, signal());
    await transport.request(path, query, signal());
    assert.equal(calls, 2);
  }
});

test("upstream cache directives and Age shorten or prohibit local caching", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  for (const headers of [
    { "Cache-Control": "no-store" },
    { "Cache-Control": "private, max-age=120" },
    { "Cache-Control": "no-cache" },
    { "Cache-Control": "max-age=0" },
  ]) {
    let calls = 0;
    const transport = new ApiEnhancedTransport(
      "http://upstream.test",
      async () => {
        calls++;
        return Response.json(page(), { headers });
      },
    );
    await transport.request("/comment/new", params, signal());
    await transport.request("/comment/new", params, signal());
    assert.equal(calls, 2, JSON.stringify(headers));
  }
  let calls = 0;
  const transport = new ApiEnhancedTransport(
    "http://upstream.test",
    async () => {
      calls++;
      return Response.json(page(), {
        headers: { "Cache-Control": "public, max-age=120", Age: "115" },
      });
    },
  );
  await transport.request("/comment/new", params, signal());
  now += 4999;
  await transport.request("/comment/new", params, signal());
  assert.equal(calls, 1);
  now++;
  await transport.request("/comment/new", params, signal());
  assert.equal(calls, 2);
});

test("public response bodies do not retain or replay upstream Set-Cookie headers", async () => {
  let calls = 0;
  const transport = new ApiEnhancedTransport(
    "http://upstream.test",
    async () => {
      calls++;
      return Response.json(page(), {
        headers: { "Set-Cookie": "session=secret" },
      });
    },
  );
  for (let i = 0; i < 2; i++)
    assert.deepEqual(
      await transport.request("/comment/new", params, signal()),
      {
        code: 200,
        body: page(),
      },
    );
  assert.equal(calls, 1);
});

test("cached JSON is isolated from mutations and an aborted request cannot use it", async () => {
  let calls = 0;
  const transport = new ApiEnhancedTransport(
    "http://upstream.test",
    async () => {
      calls++;
      return Response.json(page());
    },
  );
  const first = await transport.request("/comment/new", params, signal());
  first.body.data.comments[0].content = "changed";
  const second = await transport.request("/comment/new", params, signal());
  assert.equal(second.body.data.comments[0].content, "original");
  second.body.data.comments[0].content = "changed again";
  assert.equal(
    (await transport.request("/comment/new", params, signal())).body.data
      .comments[0].content,
    "original",
  );
  const abort = new AbortController();
  abort.abort(new Error("stop"));
  await assert.rejects(
    transport.request("/comment/new", params, abort.signal),
    /stop/,
  );
  assert.equal(calls, 1);
});

test("entry and payload limits bound the disposable cache", async () => {
  const ids: string[] = [];
  const transport = new ApiEnhancedTransport(
    "http://upstream.test",
    async (input) => {
      ids.push(new URL(String(input)).searchParams.get("id")!);
      return Response.json(page());
    },
  );
  for (let id = 0; id < 64; id++)
    await transport.request("/comment/new", { id: String(id) }, signal());
  await transport.request("/comment/new", { id: "0" }, signal());
  await transport.request("/comment/new", { id: "64" }, signal());
  await transport.request("/comment/new", { id: "0" }, signal());
  await transport.request("/comment/new", { id: "1" }, signal());
  assert.equal(ids.length, 66);
  assert.equal(ids.at(-1), "1");
  let calls = 0;
  const large = new ApiEnhancedTransport("http://upstream.test", async () => {
    calls++;
    return Response.json(page("x".repeat(129 * 1024)));
  });
  for (let i = 0; i < 2; i++)
    await large.request("/comment/new", params, signal());
  assert.equal(calls, 2);
});

test("legacy comments are cached and authentication still precedes cache access", async () => {
  const paths: string[] = [];
  const api = createReviewApi({
    username: "friend",
    password: "pass",
    fetcher: async (input) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      return Response.json(
        path === "/search"
          ? {
              code: 200,
              result: {
                songs: [{ ...sample(8), artists: [{ name: "Artist" }] }],
              },
            }
          : {
              code: 200,
              total: 1,
              hotComments: [],
              comments: [{ content: "legacy", user: {}, time: 1700000000000 }],
            },
      );
    },
  });
  const url = `https://review.test/?song_name=Signal&singer_name=Artist&token=${api.token}`;
  for (let i = 0; i < 2; i++) {
    const response = await api.fetch(new Request(url));
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as any).body[0].content, "legacy");
  }
  assert.equal(
    (
      await api.fetch(
        new Request("https://review.test/?song_name=Signal&singer_name=Artist"),
      )
    ).status,
    403,
  );
  assert.deepEqual(paths, ["/search", "/comment/music"]);
});
