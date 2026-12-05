import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { SourceRouter, type CommentSource } from "../src/source-router.js";
import {
  createReviewApi,
  optionsFromEnv,
  ProviderTransport,
} from "../src/index.js";
import { FixtureTransport, sample } from "./helpers.js";

const base =
  "https://test/comments?title=Signal&artist=Artist&duration=200&limit=2";
const order: CommentSource[] = ["netease", "qq", "kugou"];
const page = (
  source: string,
  total: unknown,
  extra: Record<string, unknown> = {},
) => ({
  comments: [{ commentId: source + "-1", content: source }],
  total,
  hasMore: true,
  nextCursor: "v1." + source,
  ...extra,
});
function fixture(pages: Partial<Record<CommentSource, unknown>>, min?: number) {
  const calls: { source: CommentSource; url: URL }[] = [];
  const router = new SourceRouter(
    order,
    (source) => ({
      endpoint: `https://${source}.test`,
      fetch: async (request) => {
        calls.push({ source, url: new URL(request.url) });
        const body = pages[source];
        if (body instanceof Error) throw body;
        if (typeof body === "number")
          return Response.json(
            { error: "Temporary failure" },
            { status: body },
          );
        return Response.json(
          body ?? { comments: [], total: 0, hasMore: false },
        );
      },
    }),
    "stable",
    () => {},
    false,
    min,
  );
  const read = async (url = base) => {
    const response = await router.fetch(new Request(url));
    return { response, body: await response.json() };
  };
  return { router, calls, read };
}

test("default threshold is enabled at 100; a qualifying primary stops further access", async () => {
  const f = fixture({ netease: page("netease", 100), qq: page("qq", 900) });
  assert.equal(f.router.minComments, 100);
  assert.equal((await f.read()).body.source, "netease");
  assert.deepEqual(
    f.calls.map((c) => c.source),
    ["netease"],
  );
  assert.equal(optionsFromEnv({}).minComments, 100);
});

test("a low primary advances until the first source reaching the threshold", async () => {
  const f = fixture({
    netease: page("netease", 3),
    qq: page("qq", 100),
    kugou: page("kugou", 9999),
  });
  const { body } = await f.read();
  assert.equal(body.source, "qq");
  assert.deepEqual(
    f.calls.map((c) => c.source),
    ["netease", "qq"],
  );
  assert.deepEqual(body.comments, [{ commentId: "qq-1", content: "qq" }]);
});

for (const totals of [
  [40, 20, 30],
  [20, 40, 30],
  [20, 30, 40],
  [40, 40, 10],
  [20, 40, 40],
]) {
  test(`if no source qualifies, greatest count wins with stable priority: ${totals}`, async () => {
    const f = fixture(
      Object.fromEntries(order.map((s, i) => [s, page(s, totals[i])])),
    );
    const winner = order[totals.indexOf(Math.max(...totals))];
    const { body } = await f.read();
    assert.equal(body.source, winner);
    assert.deepEqual(
      f.calls.map((c) => c.source),
      order,
    );
    assert.equal(body.comments[0].commentId, winner + "-1");
    assert.match(body.nextCursor, /^ms1\./);
    assert.equal(body.hasMore, true);
  });
}

test("zero disables count preference and restores first nonempty selection", async () => {
  const f = fixture({ netease: page("netease", 1), qq: page("qq", 9999) }, 0);
  assert.equal((await f.read()).body.source, "netease");
  assert.deepEqual(
    f.calls.map((c) => c.source),
    ["netease"],
  );
});

test("selection uses total count, not the requested page size or the number of rows", async () => {
  const f = fixture({ netease: page("netease", 2000), qq: page("qq", 9999) });
  assert.equal(
    (await f.read(base.replace("limit=2", "limit=1"))).body.source,
    "netease",
  );
  assert.equal(f.calls.length, 1);
});

test("empty lists cannot win on an upstream's large total", async () => {
  const f = fixture({
    netease: page("netease", 99999, { comments: [] }),
    qq: page("qq", 1),
  });
  assert.equal((await f.read()).body.source, "qq");
});

test("malformed totals fall back to distinct visible comments instead of inventing volume", async () => {
  for (const invalid of [undefined, null, -1, Infinity, "bad", true, [], {}]) {
    const f = fixture({ netease: page("netease", invalid), qq: page("qq", 2) });
    assert.equal((await f.read()).body.source, "qq", String(invalid));
  }
  const f = fixture({
    netease: page("netease", null, {
      hotComments: [{ commentId: "netease-1", content: "duplicate" }],
    }),
    qq: page("qq", 2),
  });
  assert.equal((await f.read()).body.source, "qq");
  const numeric = fixture({ netease: page("netease", "100") });
  assert.equal((await numeric.read()).body.source, "netease");
  assert.equal(numeric.calls.length, 1);
});

for (const failure of [502, 504, new Error("Disconnected")]) {
  test(`valid below-threshold comments survive later failure: ${String(failure)}`, async () => {
    const f = fixture({ netease: page("netease", 7), qq: failure });
    const { response, body } = await f.read();
    assert.equal(response.status, 200);
    assert.equal(body.source, "netease");
    assert.equal(body.total, 7);
  });
}

test("threshold fallback does not turn all-source failures into an empty success", async () => {
  const f = fixture({ qq: 502 });
  assert.equal((await f.read()).response.status, 502);
  const empty = fixture({});
  assert.equal((await empty.read()).body.source, null);
});

test("latest sort skips unsupported sources even if they might have more comments", async () => {
  const f = fixture({
    netease: page("netease", 5),
    qq: page("qq", 8),
    kugou: page("kugou", 1000),
  });
  assert.equal((await f.read(base + "&sort=latest")).body.source, "qq");
  assert.deepEqual(
    f.calls.map((c) => c.source),
    ["netease", "qq"],
  );
});

test("continuation stays on the saved winner even after threshold and counts change", async () => {
  const pages = { netease: page("netease", 8), qq: page("qq", 20) };
  const f = fixture(pages);
  const { body: first } = await f.read();
  assert.equal(first.source, "qq");
  pages.netease = page("netease", 9999);
  pages.qq = page("qq", 0, { comments: [], hasMore: false, nextCursor: null });
  f.calls.length = 0;
  const secondRouter = new SourceRouter(
    order,
    (source) => ({
      endpoint: `https://${source}.test`,
      fetch: async (request) => {
        f.calls.push({ source, url: new URL(request.url) });
        return Response.json(pages[source as keyof typeof pages]);
      },
    }),
    "stable",
    () => {},
    false,
    0,
  );
  const second = await secondRouter.fetch(
    new Request(
      base + "&page=2&cursor=" + encodeURIComponent(first.nextCursor),
    ),
  );
  const body = await second.json();
  assert.equal(body.source, "qq");
  assert.deepEqual(body.comments, []);
  assert.deepEqual(
    f.calls.map((c) => c.source),
    ["qq"],
  );
  assert.equal(f.calls[0].url.searchParams.get("cursor"), "v1.qq");
});

test("legacy endpoint uses the same threshold and still returns a single flat list", async () => {
  const f = fixture({ netease: page("netease", 4), qq: page("qq", 25) });
  const { body } = await f.read(
    "https://test/?song_name=Signal&singer_name=Artist&duration=200",
  );
  assert.equal(body.source, "qq");
  assert.equal(body.body.length, 1);
  assert.equal(body.body[0].content, "qq");
  assert.equal(body.comments, undefined);
});

test("cancelled comparison does not return an older saved result or start another source", async () => {
  const controller = new AbortController(),
    calls: string[] = [];
  const router = new SourceRouter(
    order,
    (source) => ({
      endpoint: `https://${source}.test`,
      fetch: async () => {
        calls.push(source);
        if (source === "qq") controller.abort();
        return Response.json(page(source, 5));
      },
    }),
    "stable",
    () => {},
  );
  assert.equal(
    (await router.fetch(new Request(base, { signal: controller.signal })))
      .status,
    499,
  );
  assert.deepEqual(calls, ["netease", "qq"]);
});

test("configuration accepts nonnegative integers and rejects invalid thresholds", () => {
  for (const [text, expected] of [
    [undefined, 100],
    ["", 100],
    [" ", 100],
    ["0", 0],
    [" 250 ", 250],
    ["1000", 1000],
  ] as const)
    assert.equal(
      optionsFromEnv({ REVIEW_API_MIN_COMMENTS: text }).minComments,
      expected,
    );
  for (const value of [
    "-1",
    "1.5",
    "false",
    "NaN",
    "Infinity",
    "1e3",
    "0x10",
    "9007199254740992",
  ])
    assert.throws(
      () => optionsFromEnv({ REVIEW_API_MIN_COMMENTS: value }),
      /MIN_COMMENTS/,
    );
  for (const minComments of [
    -1,
    NaN,
    Infinity,
    0.5,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.throws(() => createReviewApi({ minComments }), /MIN_COMMENTS/);
    assert.throws(() => fixture({}, minComments), /MIN_COMMENTS/);
  }
});

const qqSong = {
  id: 8,
  title: "Signal",
  interval: 200,
  singer: [{ id: 12, name: "Artist" }],
};
function apiFixture({
  minComments = 100,
  fullCount = 20000,
  countStatus = 200,
  order: sourceOrder = ["netease", "qq", "kugou"],
}: {
  minComments?: number;
  fullCount?: unknown;
  countStatus?: number;
  order?: CommentSource[];
} = {}) {
  const calls: URL[] = [];
  const transport = new FixtureTransport({
    searchTracks: [sample(8)],
    commentPage: {
      comments: [{ commentId: "ne", content: "NE" }],
      totalCount: 50,
      hasMore: false,
    },
  });
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.hostname === "qq.test") {
      if (url.pathname === "/search")
        return Response.json({ code: 200, items: [qqSong] });
      if (url.pathname === "/comment/count")
        return Response.json(
          { code: countStatus, count: fullCount },
          { status: countStatus },
        );
      return Response.json({
        code: 200,
        comments: [
          {
            id: "qq-" + url.searchParams.get("offset"),
            content: "QQ",
            time: 1700000000,
          },
        ],
        total: 20,
        more: true,
        nextCursor: "seq2",
      });
    }
    assert.equal(url.hostname, "kg.test");
    return Response.json(
      url.pathname === "/search"
        ? { status: 1, data: { lists: [] } }
        : { status: 1, list: [], count: 0 },
    );
  };
  const api = createReviewApi({
    sourceOrder,
    upstream: "https://ne.test",
    qqUpstream: "https://qq.test",
    kugouUpstream: "https://kg.test",
    transport,
    fetcher,
    minComments,
  });
  return { api, calls, transport };
}

test("full service compares QQ's overall count while preserving the public hot-pool total and cursor", async () => {
  const { api, calls } = apiFixture();
  const response = await api.fetch(new Request(base));
  const body = await response.json();
  assert.equal(body.source, "qq");
  assert.equal(body.total, 20);
  assert.equal(body.comments[0].content, "QQ");
  assert.equal(response.headers.has("x-review-api-total-comments"), false);
  assert.ok(calls.every((c) => c.hostname === "qq.test"));
  assert.equal(calls.filter((c) => c.pathname === "/comment/count").length, 1);
  const before = calls.length;
  const second = await api.fetch(
    new Request(base + "&page=2&cursor=" + encodeURIComponent(body.nextCursor)),
  );
  assert.equal((await second.json()).source, "qq");
  assert.ok(calls.slice(before).every((c) => c.pathname === "/comment/hot"));
});

test("QQ overall count is shared across repeat requests, limits and sort modes", async () => {
  const { api, calls } = apiFixture();
  for (const suffix of ["", "&sort=latest", "&limit=3", ""]) {
    const result = await api.fetch(new Request(base + suffix));
    assert.equal((await result.json()).source, "qq");
  }
  assert.equal(calls.filter((c) => c.pathname === "/comment/count").length, 1);
});

test("disabled preference and single-source deployments make no extra count requests", async () => {
  for (const options of [
    { minComments: 0 },
    { order: ["qq"] as CommentSource[] },
  ]) {
    const { api, calls } = apiFixture(options);
    const result = await api.fetch(new Request(base));
    assert.equal(
      (await result.json()).source,
      options.minComments === 0 ? "netease" : "qq",
    );
    assert.equal(
      calls.some((c) => c.pathname === "/comment/count"),
      false,
    );
  }
});

for (const opts of [
  { countStatus: 503 },
  { fullCount: "bad" },
  { fullCount: -1 },
  { fullCount: 0 },
])
  test(`failed or inconsistent QQ counts preserve known comments: ${JSON.stringify(opts)}`, async () => {
    const { api } = apiFixture(opts);
    const response = await api.fetch(new Request(base));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).source, "netease"); // Known 50 outranks the hot pool's known 20.
  });

test("concurrent QQ count readers share one HTTP read and cancel independently", async () => {
  let finish!: (response: Response) => void, started!: () => void;
  const entered = new Promise<void>((resolve) => (started = resolve));
  let calls = 0;
  const transport = new ProviderTransport("qq", "https://qq.test", async () => {
    calls++;
    started();
    return new Promise<Response>((resolve) => (finish = resolve));
  });
  const cancelled = new AbortController();
  const first = transport.commentCount(8, cancelled.signal);
  await entered;
  const second = transport.commentCount(8, AbortSignal.timeout(1000));
  await setImmediate();
  cancelled.abort();
  assert.equal(await first, null);
  finish(Response.json({ code: 200, count: 20000 }));
  assert.equal(await second, 20000);
  assert.equal(calls, 1);
  assert.equal(
    await transport.commentCount(8, AbortSignal.timeout(1000)),
    20000,
  );
  assert.equal(calls, 1);
});

test("QQ already reaching the minimum on its known list count needs no separate count read", async () => {
  const { api, calls } = apiFixture({
    minComments: 10,
    order: ["qq", "netease"],
  });
  assert.equal(
    (await (await api.fetch(new Request(base))).json()).source,
    "qq",
  );
  assert.equal(
    calls.some((c) => c.pathname === "/comment/count"),
    false,
  );
});

for (const mode of ["no-store", "invalid", "failure"])
  test(`unusable QQ counts are not cached: ${mode}`, async () => {
    let calls = 0;
    const transport = new ProviderTransport(
      "qq",
      "https://qq.test",
      async () => {
        calls++;
        return Response.json(
          {
            code: mode === "failure" ? 503 : 200,
            count: mode === "invalid" ? "bad" : 123,
          },
          {
            status: mode === "failure" ? 503 : 200,
            headers:
              mode === "no-store" ? { "Cache-Control": "no-store" } : undefined,
          },
        );
      },
    );
    for (let i = 0; i < 2; i++)
      assert.equal(
        await transport.commentCount(8, AbortSignal.timeout(1000)),
        mode === "no-store" ? 123 : null,
      );
    assert.equal(calls, 2);
  });
