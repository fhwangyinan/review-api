import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createReviewApi,
  optionsFromEnv,
  ProviderTransport,
} from "../src/index.js";
import { SourceRouter } from "../src/source-router.js";
import { kugouTime } from "../src/providers.js";
import { createHostedHandler } from "../src/hosted.js";
import { FixtureTransport, sample } from "./helpers.js";

const comment = (id = "q1") => ({
  id,
  content: "[微笑]",
  nick: "Listener",
  avatar: "https://example.test/avatar",
  praiseCount: 8,
  time: 1700000000,
});
const qqSong = {
  id: 8,
  title: "Signal",
  name: "Signal",
  singer: [{ id: 12, name: "Artist" }],
  album: { id: 3, title: "Album" },
  interval: 200,
};
const kgSong = {
  MixSongID: "8",
  SongName: "Signal",
  Singers: [{ id: 12, name: "Artist" }],
  AlbumID: "3",
  AlbumName: "Album",
  Duration: 200,
};
function setup({
  ne = false,
  qq = true,
  kg = true,
  order = ["netease", "qq", "kugou"],
  error = "",
  page2empty = false,
  ...rest
}: Record<string, any> = {}) {
  const calls: URL[] = [];
  const neTransport = new FixtureTransport({
    searchTracks: ne ? [sample(8)] : [],
    cloudTracks: ne ? [sample(8)] : [],
    commentPage: {
      comments: ne
        ? [{ commentId: 1, content: "NE", time: 1700000000000 }]
        : [],
      totalCount: ne ? 1 : 0,
      hasMore: false,
    },
  });
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(url);
    const source = url.hostname;
    if (source === error)
      return Response.json({ error: "Unavailable" }, { status: 503 });
    if (url.pathname === "/search")
      return Response.json(
        source === "qq.test"
          ? { code: 200, items: qq ? [qqSong] : [] }
          : { status: 1, data: { lists: kg ? [kgSong] : [] } },
      );
    if (source === "qq.test") {
      const second = url.searchParams.get("offset") !== "0";
      return Response.json({
        code: 200,
        comments: second && page2empty ? [] : [comment(second ? "q2" : "q1")],
        total: 22,
        more: !(second && page2empty),
        nextCursor: second ? "sequence:3" : "sequence:2",
      });
    }
    return Response.json({
      status: 1,
      err_code: 0,
      list: [
        {
          id: 1,
          content: "KG",
          user_name: "Listener",
          addtime: "2026-12-05 09:00:00",
          like: { count: 9 },
        },
      ],
      count: 12,
      current_page: Number(url.searchParams.get("page")),
      maxPage: 2,
    });
  };
  const api = createReviewApi({
    upstream: "https://ne.test",
    transport: neTransport,
    qqUpstream: "https://qq.test",
    kugouUpstream: "https://kg.test",
    sourceOrder: order,
    minComments: 0,
    fetcher,
    ...rest,
  });
  return { api, calls, neTransport };
}
const base =
  "https://service.test/comments?title=Signal&artist=Artist&album=Album&duration=200&limit=2";
const query = (
  api: ReturnType<typeof createReviewApi>,
  url = base,
  headers?: HeadersInit,
) => api.fetch(new Request(url, { headers }));

test("source priority stops at the first actual comment result without accessing later sources", async () => {
  const { api, calls } = setup({ ne: true });
  const result = await (await query(api)).json();
  assert.equal(result.source, "netease");
  assert.equal(result.comments[0].content, "NE");
  assert.equal(calls.length, 0);
});
test("empty primary falls through to QQ, preserving schema, timestamp and emoji option", async () => {
  const { api, calls } = setup();
  const body = await (await query(api)).json();
  assert.equal(body.source, "qq");
  assert.equal(body.comments.length, 1);
  assert.equal(body.comments[0].time, 1700000000000);
  assert.notEqual(body.comments[0].content, "[微笑]");
  assert.equal(
    calls.some((u) => u.hostname === "kg.test"),
    false,
  );
});
test("empty QQ falls through to Kugou and configured order takes precedence over comment count", async () => {
  const { api } = setup({ qq: false });
  assert.equal((await (await query(api)).json()).source, "kugou");
  const { api: qqFirst, neTransport } = setup({
    ne: true,
    order: ["qq", "netease"],
  });
  assert.equal((await (await query(qqFirst)).json()).source, "qq");
  assert.equal(neTransport.calls.length, 0);
});
test("temporary upstream failure falls through while all empty sources produce a truthful empty response", async () => {
  const { api } = setup({ order: ["qq", "kugou"], error: "qq.test" });
  assert.equal((await (await query(api)).json()).source, "kugou");
  const { api: empty } = setup({ qq: false, kg: false });
  assert.deepEqual(await (await query(empty)).json(), {
    comments: [],
    total: 0,
    hasMore: false,
    source: null,
  });
});
test("signed continuation fixes the selected source and passes the opaque QQ sequence", async () => {
  const { api, calls, neTransport } = setup();
  const first = await (await query(api, base + "&sort=latest")).json();
  assert.match(first.nextCursor, /^ms1\./);
  const before = neTransport.calls.length;
  const second = await (
    await query(
      api,
      base +
        "&sort=latest&page=2&cursor=" +
        encodeURIComponent(first.nextCursor),
    )
  ).json();
  assert.equal(second.source, "qq");
  assert.equal(second.comments[0].commentId, "q2");
  assert.equal(neTransport.calls.length, before);
  assert.equal(calls.at(-1)?.searchParams.get("cursor"), "sequence:2");
});
test("empty continuation stays at the selected source without triggering another provider", async () => {
  const { api, calls } = setup({ order: ["qq", "kugou"], page2empty: true });
  const first = await (await query(api)).json();
  const second = await (
    await query(
      api,
      base + "&page=2&cursor=" + encodeURIComponent(first.nextCursor),
    )
  ).json();
  assert.equal(second.source, "qq");
  assert.deepEqual(second.comments, []);
  assert.equal(second.hasMore, false);
  assert.ok(calls.every((u) => u.hostname === "qq.test"));
});
test("cursor rejects altered queries, signatures, pages, endpoint bindings and unsigned page 2", async () => {
  const { api } = setup({ order: ["qq"] });
  const first = await (await query(api)).json();
  const cursor = encodeURIComponent(first.nextCursor);
  for (const url of [
    base + "&page=2",
    base + "&page=3&cursor=" + cursor,
    base.replace("duration=200", "duration=201") + "&page=2&cursor=" + cursor,
    base +
      "&page=2&cursor=" +
      encodeURIComponent(first.nextCursor.slice(0, -1) + "z"),
    base +
      "&page=2&cursor=" +
      encodeURIComponent(
        first.nextCursor.replace(/\.[^.]+$/, "." + "汉".repeat(64)),
      ),
  ])
    assert.equal((await query(api, url)).status, 400);
  const { api: other } = setup({
    order: ["qq"],
    qqUpstream: "https://another.test",
  });
  assert.equal(
    (await query(other, base + "&page=2&cursor=" + cursor)).status,
    400,
  );
});
test("authentication is enforced before any provider and secrets are not sent to upstreams", async () => {
  const { api, calls, neTransport } = setup({ username: "u", password: "p" });
  assert.equal((await query(api)).status, 403);
  assert.equal(calls.length, 0);
  assert.equal(neTransport.calls.length, 0);
  const response = await query(api, base, {
    authorization: "Bearer " + api.token,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).source, "qq");
  assert.ok(calls.every((u) => !u.searchParams.has("token")));
});
test("legacy response uses the same sequential matching and exposes one provider in the legacy DTO", async () => {
  const { api } = setup();
  const r = await query(
    api,
    "https://t/?song_name=Signal&singer_name=Artist&album_name=Album",
  );
  const body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(body.source, "qq");
  assert.equal(body.body[0].nick, "Listener");
  assert.equal(body.body[0].createTime, 1700000000);
  assert.equal(body.body[0].commentId, "q1");
});
test("native adapters share repeat search requests and isolate identical provider IDs from NE aliases", async () => {
  const { api, calls } = setup({
    order: ["qq"],
    aliases: { 8: { titles: ["Other"], artists: ["Wrong"] } },
    mapEmoji: false,
  });
  const first = await (await query(api)).json();
  assert.equal(first.source, "qq");
  assert.equal(first.comments[0].content, "[微笑]");
  const count = calls.length;
  await query(api);
  assert.equal(calls.length, count);
});
test("Kugou timestamps are explicit China time and unsupported latest sorting does not become hot data", async () => {
  assert.equal(
    kugouTime("2026-12-05 09:00:00"),
    Date.parse("2026-12-05T01:00:00Z"),
  );
  assert.equal(kugouTime("garbage"), 0);
  const { api, calls } = setup({ order: ["kugou", "qq"] });
  const body = await (await query(api, base + "&sort=latest")).json();
  assert.equal(body.source, "qq");
  assert.ok(
    !calls.some(
      (u) => u.hostname === "kg.test" && u.pathname === "/comment/music",
    ),
  );
});
test("QQ title retains version qualifiers rather than silently accepting a live recording", async () => {
  const transport = new ProviderTransport("qq", "https://qq.test", async () =>
    Response.json({
      code: 200,
      items: [{ ...qqSong, title: "Signal (Live)" }],
    }),
  );
  const response = await transport.request(
    "/search",
    { keywords: "Signal", type: "1" },
    AbortSignal.timeout(1000),
  );
  assert.equal(response.body.result.songs[0].name, "Signal (Live)");
  assert.equal(response.body.result.songs[0].dt, 200000);
});
test("configuration validates source order and supports hosted QQ-only deployment", async () => {
  assert.deepEqual(
    optionsFromEnv({
      REVIEW_API_SOURCE_ORDER: " QQ, netease ",
      QQ_API_BASE_URL: "https://qq.test",
    }).sourceOrder,
    ["qq", "netease"],
  );
  for (const order of [[], ["qq", "qq"], ["unknown"]])
    assert.throws(() => setup({ order }));
  assert.throws(() => setup({ order: ["qq"], qqUpstream: undefined }));
  const handler = createHostedHandler();
  const response = await handler(new Request("https://t/comments"), {
    REVIEW_API_SOURCE_ORDER: "qq",
    QQ_API_BASE_URL: "https://qq.test",
  });
  assert.equal(response.status, 400);
  const missing = await handler(new Request(base), {
    REVIEW_API_SOURCE_ORDER: "netease,qq",
    QQ_API_BASE_URL: "https://qq.test",
  });
  assert.equal(missing.status, 500);
});
test("malformed success responses are not reported as successful empty comments", async () => {
  const router = new SourceRouter(
    ["qq"],
    () => ({
      endpoint: "https://t",
      fetch: async () => Response.json({ nope: true }),
    }),
    "secret",
    () => {},
    true,
    0,
  );
  assert.equal((await router.fetch(new Request(base))).status, 502);
});

test("raw provider cursors cannot be replayed as old NE cursors with an explicitly shared secret", async () => {
  const { api, neTransport } = setup({ cursorSecret: "stable-secret" });
  const first = await (await query(api)).json();
  const [, payload] = first.nextCursor.split(".");
  const [, inner] = JSON.parse(Buffer.from(payload, "base64url").toString());
  const before = neTransport.calls.length;
  const response = await query(
    api,
    base + "&page=2&cursor=" + encodeURIComponent(inner),
  );
  assert.equal(response.status, 400);
  assert.equal(neTransport.calls.length, before);
});

test("provider HTTP root URLs can contain a path prefix and missing artist IDs retain textual identity", async () => {
  const urls: URL[] = [];
  const transport = new ProviderTransport(
    "qq",
    "https://t/api/qq/",
    async (input) => {
      urls.push(new URL(String(input)));
      return Response.json({
        code: 200,
        items: [{ ...qqSong, singer: [{ name: "Artist" }] }],
      });
    },
  );
  const response = await transport.request(
    "/search",
    { keywords: "Signal", type: "1" },
    AbortSignal.timeout(1000),
  );
  assert.equal(urls[0].pathname, "/api/qq/search");
  assert.equal(response.body.result.songs[0].ar[0].name, "Artist");
  assert.equal(response.body.result.songs[0].ar[0].id, undefined);
});

test("hosted provider search tolerates a cold start while remaining within its source deadline", async () => {
  const transport = new ProviderTransport("qq", "https://qq.test", async () => {
    await new Promise((resolve) => setTimeout(resolve, 2300));
    return Response.json({ code: 200, items: [qqSong] });
  });
  const api = createReviewApi({ transport });
  const body = await api.lookup.get(
    "/search",
    { keywords: "Signal", type: "1" },
    new (await import("../src/transport.js")).Deadline(5000),
  );
  assert.equal(body?.result?.songs?.[0]?.id, 8);
});

for (const status of [429, 502, 504])
  test(`a confirmed empty source does not hide another source's ${status} failure`, async () => {
    for (const order of [
      ["netease", "qq"],
      ["qq", "netease"],
    ] as const) {
      const router = new SourceRouter(
        [...order],
        (source) => ({
          endpoint: `https://${source}.test`,
          fetch: async () =>
            source === "qq"
              ? Response.json(
                  { error: "Upstream temporarily unavailable" },
                  { status },
                )
              : Response.json({ comments: [], total: 0, hasMore: false }),
        }),
        "secret",
        () => {},
      );
      assert.equal((await router.fetch(new Request(base))).status, status);
    }
  });

test("unsupported sorting is distinct from upstream failure and does not hide a valid empty result", async () => {
  for (const order of [
    ["qq", "kugou"],
    ["kugou", "qq"],
  ] as const) {
    const router = new SourceRouter(
      [...order],
      () => ({
        endpoint: "https://t",
        fetch: async () =>
          Response.json({ comments: [], total: 0, hasMore: false }),
      }),
      "secret",
      () => {},
    );
    assert.equal(
      (await router.fetch(new Request(base + "&sort=latest"))).status,
      200,
    );
  }
  const { api } = setup({ order: ["kugou"] });
  assert.equal((await query(api, base + "&sort=latest")).status, 501);
});

test("a malformed continuation stays on its source and returns an error instead of a false success", async () => {
  const calls: string[] = [];
  const router = new SourceRouter(
    ["qq", "kugou"],
    (source) => ({
      endpoint: `https://${source}.test`,
      fetch: async (request) => {
        calls.push(source);
        return Response.json(
          new URL(request.url).searchParams.has("cursor")
            ? { malformed: true }
            : {
                comments: [{ commentId: "one", content: "Comment" }],
                nextCursor: "v1.inner",
              },
        );
      },
    }),
    "secret",
    () => {},
    true,
    0,
  );
  const first = await (await router.fetch(new Request(base))).json();
  const second = await router.fetch(
    new Request(
      base + "&page=2&cursor=" + encodeURIComponent(first.nextCursor),
    ),
  );
  assert.equal(second.status, 502);
  assert.deepEqual(calls, ["qq", "qq"]);
});
