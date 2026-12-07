import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay, setImmediate } from "node:timers/promises";
import { createReviewApi, optionsFromEnv } from "../src/index.js";
import { createHostedHandler } from "../src/hosted.js";
import { SourceRouter, type CommentSource } from "../src/source-router.js";
import { defaultTimeouts, timeoutVariables } from "../src/timeouts.js";
import { sample } from "./helpers.js";

const url =
  "https://review.test/comments?title=Signal&artist=Artist&duration=200";
const page = {
  code: 200,
  data: { comments: [{ commentId: 42 }], totalCount: 1, hasMore: false },
};

test("all entry points parse three independent timeout settings and reject invalid values", async () => {
  for (const [key, variable] of Object.entries(timeoutVariables)) {
    assert.equal(
      (optionsFromEnv({}) as any)[key],
      (defaultTimeouts as any)[key],
    );
    for (const raw of ["", "  "])
      assert.equal(
        (optionsFromEnv({ [variable]: raw }) as any)[key],
        (defaultTimeouts as any)[key],
      );
    assert.equal((optionsFromEnv({ [variable]: " 7500 " }) as any)[key], 7500);
    for (const raw of [
      "0",
      "-1",
      "1.5",
      "1e3",
      "Infinity",
      "NaN",
      "300001",
      "9007199254740993",
    ])
      assert.throws(
        () => optionsFromEnv({ [variable]: raw }),
        new RegExp(variable),
      );
    for (const value of [0, -1, 1.5, Infinity, NaN, 300001])
      assert.throws(
        () => createReviewApi({ [key]: value }),
        new RegExp(variable),
      );
    const invalid = await createHostedHandler()(new Request(url), {
      WYY_API_BASE_URL: "https://upstream.test",
      [variable]: "0",
    });
    assert.equal(invalid.status, 500);
  }
});

test(
  "default NE search tolerates a cold response past the former 2.2 second cutoff",
  { timeout: 6000 },
  async () => {
    const api = createReviewApi({
      fetcher: async (input, init) => {
        if (new URL(String(input)).pathname === "/search") {
          await delay(2400, undefined, { signal: init!.signal! });
          return Response.json({ code: 200, result: { songs: [sample(8)] } });
        }
        return Response.json(page);
      },
    });
    assert.equal(api.lookup.requestTimeoutMs, 5000);
    const response = await api.fetch(new Request(url));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).comments, [{ commentId: 42 }]);
  },
);

for (const source of ["netease", "qq", "kugou"] as const) {
  test(`${source} uses the configured request timeout for search and comments`, async () => {
    for (const blocked of ["search", "comments"]) {
      let stopped = 0;
      const api = createReviewApi({
        sourceOrder: [source],
        upstream: "https://ne.test",
        qqUpstream: "https://qq.test",
        kugouUpstream: "https://kg.test",
        requestTimeoutMs: 25,
        sourceTimeoutMs: 1000,
        totalTimeoutMs: 2000,
        fetcher: async (input, init) => {
          const search = new URL(String(input)).pathname === "/search";
          if (blocked === "search" || !search) {
            try {
              await delay(1000, undefined, { signal: init!.signal! });
            } catch (error) {
              stopped++;
              throw error;
            }
          }
          const track =
            source === "netease"
              ? { code: 200, result: { songs: [sample(8)] } }
              : source === "qq"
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
                    status: 1,
                    data: {
                      lists: [
                        {
                          MixSongID: "8",
                          SongName: "Signal",
                          Singers: [{ id: 12, name: "Artist" }],
                          Duration: 200,
                        },
                      ],
                    },
                  };
          return Response.json(track);
        },
      });
      const started = performance.now();
      const response = await api.fetch(new Request(url));
      assert.ok(response.status >= 500);
      assert.ok(performance.now() - started < 900);
      assert.ok(stopped > 0);
    }
  });
}

for (const path of [
  "/comments?title=Signal&artist=Artist",
  "/?song_name=Signal&singer_name=Artist",
]) {
  test(`the source and total caps bound ${path} even if a transport ignores cancellation`, async () => {
    for (const limits of [
      { sourceTimeoutMs: 25, totalTimeoutMs: 300 },
      { sourceTimeoutMs: 300, totalTimeoutMs: 25 },
    ]) {
      const signals: AbortSignal[] = [];
      const api = createReviewApi({
        ...limits,
        transport: {
          request: async (_path, _params, signal) => {
            signals.push(signal);
            return new Promise(() => {});
          },
        },
      });
      const started = performance.now();
      const response = await api.fetch(
        new Request("https://review.test" + path),
      );
      assert.equal(response.status, 504);
      assert.ok(performance.now() - started < 500);
      await setImmediate();
      assert.ok(signals.length > 0);
      assert.ok(signals.every((signal) => signal.aborted));
    }
  });
}

for (const legacy of [false, true]) {
  test(`the total router budget returns the best completed source and stops further sources (legacy=${legacy})`, async () => {
    const calls: CommentSource[] = [];
    let cancelled = false;
    const router = new SourceRouter(
      ["netease", "qq", "kugou"],
      (source) => ({
        endpoint: "https://" + source + ".test",
        fetch: async (request) => {
          calls.push(source);
          if (source === "netease")
            return Response.json({
              comments: [{ commentId: 1, content: "saved" }],
              total: 12,
              hasMore: false,
            });
          request.signal.addEventListener(
            "abort",
            () => {
              cancelled = true;
            },
            { once: true },
          );
          return new Promise(() => {});
        },
      }),
      "secret",
      () => {},
      false,
      100,
      35,
    );
    const response = await router.fetch(
      new Request(
        legacy
          ? "https://review.test/?song_name=Signal&singer_name=Artist"
          : url,
      ),
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.source, "netease");
    assert.equal(
      legacy ? body.body[0].content : body.comments[0].content,
      "saved",
    );
    assert.deepEqual(calls, ["netease", "qq"]);
    assert.equal(cancelled, true);
  });
}

test("an unknown unfinished source at the total deadline remains a timeout, not an empty success", async () => {
  const router = new SourceRouter(
    ["netease", "qq"],
    (source) => ({
      endpoint: "https://" + source + ".test",
      fetch: async () =>
        source === "netease"
          ? Response.json({ comments: [], total: 0 })
          : new Promise(() => {}),
    }),
    "secret",
    () => {},
    false,
    100,
    25,
  );
  assert.equal((await router.fetch(new Request(url))).status, 504);
});

test("a cancelled client gets 499 without cancelling another user sharing lookup or comments", async () => {
  for (const blocked of ["/search", "/comment/new"]) {
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (entered = resolve));
    let cancelled = false;
    const paths: string[] = [];
    const api = createReviewApi({
      fetcher: async (input, init) => {
        const path = new URL(String(input)).pathname;
        paths.push(path);
        if (path === blocked) {
          entered();
          init!.signal!.addEventListener(
            "abort",
            () => {
              cancelled = true;
            },
            { once: true },
          );
          await gate;
          init!.signal!.throwIfAborted();
        }
        return Response.json(
          path === "/search"
            ? { code: 200, result: { songs: [sample(8)] } }
            : page,
        );
      },
    });
    const controller = new AbortController();
    const first = api.fetch(new Request(url, { signal: controller.signal }));
    await started;
    const second = api.fetch(new Request(url));
    await setImmediate();
    controller.abort();
    assert.equal((await first).status, 499);
    assert.equal(cancelled, false);
    release();
    assert.equal((await second).status, 200);
    assert.equal(paths.filter((path) => path === blocked).length, 1);
  }
});
