import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  ApiEnhancedTransport,
  createReviewApi,
  optionsFromEnv,
  SongAliases,
} from "../src/index.js";
import { FixtureTransport, sample } from "./helpers.js";
import { simplified, traditional, Name } from "../src/names.js";

test("the default service sends plain HTTP API requests only to local api-enhanced", async () => {
  const requests: URL[] = [];
  const api = createReviewApi({
    fetcher: async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, "http://127.0.0.1:3000");
      assert.equal(init?.method ?? "GET", "GET");
      assert.equal(init?.body, undefined);
      requests.push(url);
      return Response.json(
        url.pathname === "/search"
          ? {
              code: 200,
              result: { songs: [sample(8)] },
            }
          : {
              code: 200,
              data: {
                comments: [{ content: "[大笑]" }],
                totalCount: 1,
                hasMore: false,
              },
            },
      );
    },
  });
  assert.ok(api.transport instanceof ApiEnhancedTransport);
  assert.equal(api.upstream, "http://127.0.0.1:3000");
  const response = await api.fetch(
    new Request("https://review.test/comments?title=Signal&artist=Artist"),
  );
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as any).comments[0].content, "😆");
  assert.deepEqual(
    requests.map((url) => url.pathname),
    ["/search", "/comment/new"],
  );
  assert.equal(requests[0].searchParams.get("keywords"), "Signal Artist");
  assert.equal(requests[1].searchParams.get("id"), "8");
});

test("configured api-enhanced paths and authentication retain the existing upstream identity", async () => {
  const options = optionsFromEnv({
    WYY_API_BASE_URL: "  https://upstream.test/prefix/  ",
    API_USERNAME: "friend",
    API_PASSWORD: "pass",
  });
  const api = createReviewApi({
    ...options,
    fetcher: async (input) => {
      const url = new URL(String(input));
      assert.equal(
        url.href,
        "https://upstream.test/prefix/search?keywords=A%26B%2BC",
      );
      return Response.json({ code: 200, result: { songs: [] } });
    },
  });
  assert.ok(api.transport instanceof ApiEnhancedTransport);
  assert.equal(api.upstream, "https://upstream.test/prefix/");
  assert.equal(
    api.token,
    createHash("sha256")
      .update("friendpasshttps://upstream.test/prefix/")
      .digest("hex"),
  );
  await api.transport.request(
    "/search",
    { keywords: "A&B+C" },
    AbortSignal.timeout(1000),
  );
});

test("the removed direct protocol selector is rejected instead of enabling a fallback", () => {
  assert.throws(
    () => createReviewApi({ upstream: "netease:direct" }),
    /HTTP\(S\)/,
  );
  assert.equal(optionsFromEnv({ WYY_API_BASE_URL: "   " }).upstream, undefined);
  assert.equal(
    createReviewApi(optionsFromEnv({})).upstream,
    "http://127.0.0.1:3000",
  );
});

test("deduplicates concurrent lookup and comment pages", async () => {
  const transport = new FixtureTransport({
      searchTracks: [sample(8)],
      commentPage: {
        comments: [{ commentId: 42 }],
        totalCount: 95,
        hasMore: false,
      },
      routeDelays: { "/search": 15, "/comment/new": 15 },
    }),
    api = createReviewApi({ transport });
  const responses = await Promise.all(
    Array.from({ length: 8 }, () =>
      api.fetch(
        new Request("https://review.test/comments?title=Signal&artist=Artist"),
      ),
    ),
  );
  for (const response of responses) assert.equal(response.status, 200);
  assert.equal(transport.calls.filter((r) => r.path === "/search").length, 1);
  assert.equal(
    transport.calls.filter((r) => r.path === "/comment/new").length,
    1,
  );
});
test("dictionary lookups preserve inherited JavaScript property names", async () => {
  const { mapCommentEmoji } = await import("../src/index.js");
  assert.equal(
    mapCommentEmoji("[constructor][toString][__proto__]"),
    "[constructor][toString][__proto__]",
  );
  assert.equal(simplified("constructor愛"), "constructor爱");
  assert.equal(traditional("toString爱"), "toString愛");
  assert.ok(new Name("Constructor").matches(new Name("constructor")) > 0);
  assert.throws(() => new SongAliases('{"1":{"artists":[1]}}'));
});
