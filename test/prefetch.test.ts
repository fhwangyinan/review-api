import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { createReviewApi, optionsFromEnv } from "../src/index.js";
import { SourceRouter } from "../src/source-router.js";
import { sample } from "./helpers.js";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};
const base =
  "https://service.test/comments?title=Signal&artist=Artist&album=Album&duration=200&limit=2";
const qqSong = {
  id: 8,
  title: "Signal",
  name: "Signal",
  singer: [{ id: 12, name: "Artist" }],
  album: { id: 3, title: "Album" },
  interval: 200,
};
const qqPage = {
  code: 200,
  comments: [{ id: "q1", content: "QQ", nick: "Listener", time: 1700000000 }],
  total: 10,
  more: true,
  nextCursor: "seq2",
};
const nePage = {
  code: 200,
  data: {
    comments: [{ commentId: 1, content: "NE" }],
    totalCount: 1,
    hasMore: false,
  },
};
function fixture({
  recover = false,
  prefetch = true,
  blockQQ = false,
  order = ["netease", "qq", "kugou"],
  qqRows = [qqSong],
}: Record<string, any> = {}) {
  const calls: { source: string; path: string; params: URLSearchParams }[] = [];
  const cloudEntered = deferred(),
    finishNE = deferred(),
    qqStarted = deferred(),
    finishQQ = deferred(),
    qqDone = deferred(),
    qqAborted = deferred();
  let aborted = 0;
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)),
      source = url.hostname;
    calls.push({ source, path: url.pathname, params: url.searchParams });
    if (source === "ne.test") {
      if (url.pathname === "/search")
        return Response.json({ code: 200, result: { songs: [] } });
      if (url.pathname === "/cloudsearch") {
        if (url.searchParams.get("type") === "1") {
          cloudEntered.resolve();
          await finishNE.promise;
        }
        return Response.json({
          code: 200,
          result: {
            songs: recover ? [sample(8)] : [],
            artists: [],
            albums: [],
          },
        });
      }
      return Response.json(nePage);
    }
    if (source === "qq.test") {
      if (url.pathname === "/search") {
        qqStarted.resolve();
        if (blockQQ) {
          const signal = init?.signal!;
          await new Promise<void>((resolve, reject) => {
            const abort = () => {
              aborted++;
              qqAborted.resolve();
              reject(signal.reason);
            };
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
            finishQQ.promise.then(() => {
              signal.removeEventListener("abort", abort);
              resolve();
            });
          });
        }
        return Response.json({ code: 200, items: qqRows });
      }
      qqDone.resolve();
      return Response.json(qqPage);
    }
    if (url.pathname === "/search")
      return Response.json({
        status: 1,
        data: {
          lists: [
            {
              MixSongID: "8",
              SongName: "Signal",
              Singers: [{ id: 12, name: "Artist" }],
              AlbumName: "Album",
              Duration: 200,
            },
          ],
        },
      });
    return Response.json({
      status: 1,
      list: [{ id: 1, content: "KG", addtime: "2026-01-01 09:00:00" }],
      count: 1,
      maxPage: 1,
      current_page: 1,
    });
  };
  const api = createReviewApi({
    upstream: "https://ne.test",
    qqUpstream: "https://qq.test",
    kugouUpstream: "https://kg.test",
    sourceOrder: order,
    minComments: 0,
    prefetch,
    fetcher,
  });
  return {
    api,
    calls,
    cloudEntered,
    finishNE,
    qqStarted,
    finishQQ,
    qqDone,
    qqAborted,
    aborted: () => aborted,
  };
}

test(
  "ordinary search miss overlaps recovery with next-source search and a confident first page",
  { timeout: 4000 },
  async () => {
    const f = fixture();
    const response = f.api.fetch(new Request(base));
    await f.qqDone.promise;
    await setImmediate();
    assert.ok(
      f.calls.some((c) => c.source === "ne.test" && c.path === "/cloudsearch"),
    );
    assert.equal(
      f.calls.filter((c) => c.source === "qq.test" && c.path === "/search")
        .length,
      1,
    );
    assert.equal(
      f.calls.some((c) => c.source === "kg.test"),
      false,
    );
    f.finishNE.resolve();
    const body = await (await response).json();
    assert.equal(body.source, "qq");
    assert.equal(body.comments[0].content, "QQ");
    assert.equal(
      f.calls.filter((c) => c.source === "qq.test" && c.path === "/search")
        .length,
      1,
    );
    assert.equal(
      f.calls.filter((c) => c.source === "qq.test" && c.path === "/comment/hot")
        .length,
      1,
    );
  },
);

test(
  "a slower higher-priority recovery wins and cancels unused prefetch",
  { timeout: 4000 },
  async () => {
    const f = fixture({ recover: true, blockQQ: true });
    const response = f.api.fetch(new Request(base));
    await f.qqStarted.promise;
    f.finishNE.resolve();
    const body = await (await response).json();
    assert.equal(body.source, "netease");
    assert.equal(body.comments[0].content, "NE");
    await f.qqAborted.promise;
    assert.equal(f.aborted(), 1);
    assert.equal(
      f.calls.some(
        (c) => c.source === "qq.test" && c.path.startsWith("/comment"),
      ),
      false,
    );
    assert.equal(
      f.calls.some((c) => c.source === "kg.test"),
      false,
    );
  },
);

test(
  "even a completed lower-priority comment page cannot overtake a successful primary",
  { timeout: 4000 },
  async () => {
    const f = fixture({ recover: true });
    const response = f.api.fetch(new Request(base));
    await f.qqDone.promise;
    f.finishNE.resolve();
    const body = await (await response).json();
    assert.equal(body.source, "netease");
  },
);

test(
  "prefetch false keeps strict sequential execution and environment false values are recognized",
  { timeout: 4000 },
  async () => {
    for (const value of ["false", "0", "OFF", " no "])
      assert.equal(
        optionsFromEnv({ REVIEW_API_PREFETCH: value }).prefetch,
        false,
      );
    assert.equal(optionsFromEnv({}).prefetch, true);
    const f = fixture({ prefetch: false });
    const response = f.api.fetch(new Request(base));
    await f.cloudEntered.promise;
    await setImmediate();
    assert.equal(
      f.calls.some((c) => c.source === "qq.test"),
      false,
    );
    f.finishNE.resolve();
    assert.equal((await (await response).json()).source, "qq");
  },
);

test(
  "speculative work never expands searches or starts the third source before the second becomes active",
  { timeout: 4000 },
  async () => {
    const f = fixture({ qqRows: [] });
    const response = f.api.fetch(new Request(base));
    await f.qqStarted.promise;
    await setImmediate();
    assert.equal(f.calls.filter((c) => c.source === "qq.test").length, 1);
    assert.equal(
      f.calls.some((c) => c.source === "kg.test"),
      false,
    );
    f.finishNE.resolve();
    assert.equal((await (await response).json()).source, "kugou");
  },
);

test(
  "untrusted ordinary candidates only warm search, without comment or catalog requests",
  { timeout: 4000 },
  async () => {
    const f = fixture({ qqRows: [{ ...qqSong, title: "Signal (Live)" }] });
    const controller = new AbortController();
    const work = f.api.fetch(new Request(base, { signal: controller.signal }));
    await f.qqStarted.promise;
    await setImmediate();
    assert.equal(f.calls.filter((c) => c.source === "qq.test").length, 1);
    controller.abort();
    f.finishNE.resolve();
    assert.equal((await work).status, 499);
  },
);

test(
  "late lookup joiners receive recovery progress; one cancelled listener leaves shared prefetch usable",
  { timeout: 4000 },
  async () => {
    const f = fixture({ blockQQ: true });
    const firstController = new AbortController();
    const first = f.api.fetch(
      new Request(base, { signal: firstController.signal }),
    );
    await f.qqStarted.promise;
    const second = f.api.fetch(new Request(base));
    await setImmediate();
    await setImmediate();
    firstController.abort();
    await setImmediate();
    assert.equal(f.aborted(), 0);
    f.finishQQ.resolve();
    await f.qqDone.promise;
    f.finishNE.resolve();
    assert.equal((await first).status, 499);
    assert.equal((await (await second).json()).source, "qq");
    assert.equal(
      f.calls.filter((c) => c.source === "ne.test" && c.path === "/search")
        .length,
      1,
    );
    assert.equal(
      f.calls.filter((c) => c.source === "qq.test" && c.path === "/search")
        .length,
      1,
    );
    assert.equal(
      f.calls.filter((c) => c.source === "qq.test" && c.path === "/comment/hot")
        .length,
      1,
    );
  },
);

test(
  "client cancellation aborts unused speculative HTTP work without opening another source",
  { timeout: 4000 },
  async () => {
    const f = fixture({ blockQQ: true });
    const controller = new AbortController();
    const response = f.api.fetch(
      new Request(base, { signal: controller.signal }),
    );
    await f.qqStarted.promise;
    controller.abort();
    await f.qqAborted.promise;
    f.finishNE.resolve();
    assert.equal((await response).status, 499);
    assert.equal(
      f.calls.some((c) => c.source === "kg.test"),
      false,
    );
  },
);

test(
  "latest sorting skips unsupported prefetch targets and continuations never prefetch",
  { timeout: 4000 },
  async () => {
    const f = fixture({ order: ["netease", "kugou", "qq"] });
    const first = f.api.fetch(new Request(base + "&sort=latest"));
    await f.qqDone.promise;
    assert.equal(
      f.calls.some((c) => c.source === "kg.test"),
      false,
    );
    f.finishNE.resolve();
    const body = await (await first).json();
    assert.equal(body.source, "qq");
    const before = f.calls.length;
    const second = await f.api.fetch(
      new Request(
        base +
          "&sort=latest&page=2&cursor=" +
          encodeURIComponent(body.nextCursor),
      ),
    );
    assert.equal((await second.json()).source, "qq");
    assert.ok(f.calls.slice(before).every((c) => c.source === "qq.test"));
  },
);

test(
  "legacy parameters prefetch the same normalized query and return a single source",
  { timeout: 4000 },
  async () => {
    const f = fixture();
    const response = f.api.fetch(
      new Request(
        "https://service.test/?song_name=Signal&singer_name=Artist&album_name=Album&duration=200&limit=2",
      ),
    );
    await f.qqDone.promise;
    f.finishNE.resolve();
    const body = await (await response).json();
    assert.equal(body.source, "qq");
    assert.equal(body.body[0].content, "QQ");
    assert.equal(
      f.calls.filter((c) => c.source === "qq.test" && c.path === "/search")
        .length,
      1,
    );
  },
);

test("prefetch failures do not change the selected higher-priority response", async () => {
  let prefetched = false;
  const router = new SourceRouter(
    ["netease", "qq"],
    (source) => ({
      endpoint: "https://" + source + ".test",
      fetch: async (_request, notify) => {
        assert.equal(source, "netease");
        notify?.();
        await setImmediate();
        return Response.json({
          comments: [{ commentId: 1, content: "NE" }],
          hasMore: false,
        });
      },
      prefetch: async () => {
        prefetched = true;
        throw Error("Temporary failure");
      },
    }),
    "secret",
    () => {},
    true,
    0,
  );
  const result = await (await router.fetch(new Request(base))).json();
  assert.equal(prefetched, true);
  assert.equal(result.source, "netease");
});
