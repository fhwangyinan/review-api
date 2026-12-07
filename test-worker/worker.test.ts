import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Miniflare,
  convertV4MiniflareOptions,
  Response as MfResponse,
} from "miniflare";
const sample = {
  id: 34478601,
  name: "Hidden Title",
  ar: [{ id: 17313, name: "西野カナ", trans: "西野加奈" }],
  al: { name: "Album" },
  dt: 259013,
};
test(
  "workerd applies runtime timeout variables to a slow upstream",
  { timeout: 15000 },
  async () => {
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        scriptPath: ".worker-build/worker.js",
        compatibilityDate: "2026-12-03",
        bindings: {
          WYY_API_BASE_URL: "https://upstream.test",
          REVIEW_API_REQUEST_TIMEOUT_MS: "1000",
          REVIEW_API_SOURCE_TIMEOUT_MS: "1000",
          REVIEW_API_TOTAL_TIMEOUT_MS: "40",
          REVIEW_API_LOG_LEVEL: "silent",
        },
        outboundService: async () => {
          await new Promise((resolve) => setTimeout(resolve, 250));
          return new MfResponse(
            JSON.stringify({ code: 200, result: { songs: [sample] } }),
          );
        },
      }),
    );
    try {
      const response = await mf.dispatchFetch(
        "https://review.test/comments?title=Signal&artist=Artist",
      );
      assert.equal(response.status, 504);
      assert.equal(
        ((await response.json()) as any).error,
        "Comment request deadline exceeded",
      );
    } finally {
      await mf.dispose();
    }
  },
);
test(
  "workerd uses api-enhanced for aliases, emoji and signed pagination after restart",
  { timeout: 20000 },
  async () => {
    const calls: { uri: string; data: Record<string, string> }[] = [];
    const upstream = "https://upstream.test";
    const options = () =>
      convertV4MiniflareOptions({
        modules: true,
        scriptPath: ".worker-build/worker.js",
        compatibilityDate: "2026-12-03",
        bindings: { WYY_API_BASE_URL: upstream, REVIEW_API_MAP_EMOJI: "true" },
        outboundService: async (request) => {
          const url = new URL(request.url);
          assert.equal(url.origin, upstream);
          assert.equal(request.method, "GET");
          assert.equal(await request.text(), "");
          const data = Object.fromEntries(url.searchParams);
          calls.push({ uri: url.pathname, data });
          const result =
            url.pathname === "/comment/new"
              ? {
                  code: 200,
                  data: {
                    comments: [
                      {
                        commentId: 42,
                        content: "[微笑][狗头][YYDS]",
                        time: 1700000000000,
                      },
                    ],
                    totalCount: 95,
                    hasMore: true,
                  },
                }
              : url.pathname === "/song/detail"
                ? { code: 200, songs: [{ ...sample, tns: ["说明书"] }] }
                : data.type === "100"
                  ? { code: 200, result: { artists: [] } }
                  : { code: 200, result: { songs: [sample] } };
          return new MfResponse(JSON.stringify(result), {
            headers: { "Content-Type": "application/json" },
          });
        },
      });
    let mf = new Miniflare(options());
    try {
      const initial = await mf.dispatchFetch(
        "https://review.test/comments?title=说明书&artist=西野加奈&duration=259.013&sort=latest",
      );
      assert.equal(initial.status, 200);
      const firstRequestId = initial.headers.get("X-Request-ID");
      assert.match(firstRequestId!, /^[a-f0-9-]{36}$/);
      const first = (await initial.json()) as any;
      assert.equal(first.comments[0].content, "🙂🐶🏆");
      assert.equal(first.total, 95);
      assert.match(first.nextCursor, /^v1\./);
      assert.ok(calls.some((call) => call.uri === "/song/detail"));
      const warmCalls = calls.length;
      const repeated = await mf.dispatchFetch(
        "https://review.test/comments?title=说明书&artist=西野加奈&duration=259.013&sort=latest",
      );
      assert.equal(repeated.status, 200);
      assert.equal(((await repeated.json()) as any).total, 95);
      assert.equal(calls.length, warmCalls);
      await mf.dispose();
      mf = new Miniflare(options());
      calls.length = 0;
      const next = await mf.dispatchFetch(
        "https://review.test/comments?" +
          new URLSearchParams({
            title: "说明书",
            artist: "西野加奈",
            duration: "259.013",
            sort: "latest",
            page: "2",
            cursor: first.nextCursor,
          }),
      );
      assert.equal(next.status, 200);
      assert.notEqual(next.headers.get("X-Request-ID"), firstRequestId);
      assert.equal(((await next.json()) as any).comments[0].content, "🙂🐶🏆");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].uri, "/comment/new");
      assert.equal(calls[0].data.id, "34478601");
      assert.equal(calls[0].data.cursor, "1700000000000");
      const invalid = await mf.dispatchFetch("https://review.test/comments");
      assert.equal(invalid.status, 400);
    } finally {
      await mf.dispose();
    }
  },
);
test(
  "workerd supports api-enhanced, bearer auth, configurable emoji and CORS",
  { timeout: 15000 },
  async () => {
    const { createHash } = await import("node:crypto"),
      upstream = "https://upstream.test",
      token = createHash("sha256")
        .update("friendpass" + upstream)
        .digest("hex");
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        scriptPath: ".worker-build/worker.js",
        compatibilityDate: "2026-12-03",
        bindings: {
          WYY_API_BASE_URL: upstream,
          API_USERNAME: "friend",
          API_PASSWORD: "pass",
          REVIEW_API_MAP_EMOJI: "false",
        },
        outboundService: async (request) => {
          const url = new URL(request.url);
          assert.equal(url.origin, upstream);
          return new MfResponse(
            JSON.stringify(
              url.pathname === "/search"
                ? {
                    code: 200,
                    result: { songs: [{ ...sample, name: "Signal" }] },
                  }
                : {
                    code: 200,
                    data: {
                      comments: [{ content: "[大笑][微笑][多多亲吻][YYDS]" }],
                      totalCount: 1,
                      hasMore: false,
                    },
                  },
            ),
          );
        },
      }),
    );
    try {
      const blocked = await mf.dispatchFetch(
        "https://review.test/comments?title=Signal",
      );
      assert.equal(blocked.status, 403);
      const response = await mf.dispatchFetch(
        "https://review.test/comments?title=Signal&artist=西野加奈",
        { headers: { Authorization: "Bearer " + token } },
      );
      assert.equal(response.status, 200);
      assert.equal(
        ((await response.json()) as any).comments[0].content,
        "[大笑][微笑][多多亲吻][YYDS]",
      );
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
      const preflight = await mf.dispatchFetch("https://review.test/comments", {
        method: "OPTIONS",
      });
      assert.equal(preflight.status, 200);
    } finally {
      await mf.dispose();
    }
  },
);

test(
  "workerd rejects missing or invalid api-enhanced configuration without an outbound request",
  { timeout: 20000 },
  async () => {
    for (const value of [undefined, "", "   ", "netease:direct"]) {
      let requests = 0;
      const mf = new Miniflare(
        convertV4MiniflareOptions({
          modules: true,
          scriptPath: ".worker-build/worker.js",
          compatibilityDate: "2026-12-03",
          bindings: value === undefined ? {} : { WYY_API_BASE_URL: value },
          outboundService: async () => {
            requests++;
            return new MfResponse("unexpected outbound request", {
              status: 500,
            });
          },
        }),
      );
      try {
        const response = await mf.dispatchFetch(
          "https://review.test/comments?title=Signal",
        );
        assert.equal(response.status, 500);
        const body = (await response.json()) as any;
        assert.match(
          body.error,
          value?.trim()
            ? /Invalid service configuration/
            : /WYY_API_BASE_URL is required/,
        );
        assert.equal(requests, 0);
      } finally {
        await mf.dispose();
      }
    }
  },
);

test(
  "workerd applies the default count threshold and allows explicit zero to preserve priority",
  { timeout: 20000 },
  async () => {
    for (const minimum of [undefined, "0"]) {
      const calls: string[] = [];
      const mf = new Miniflare(
        convertV4MiniflareOptions({
          modules: true,
          scriptPath: ".worker-build/worker.js",
          compatibilityDate: "2026-12-03",
          bindings: {
            WYY_API_BASE_URL: "https://ne.test",
            QQ_API_BASE_URL: "https://qq.test",
            REVIEW_API_SOURCE_ORDER: "netease,qq",
            ...(minimum === undefined
              ? {}
              : { REVIEW_API_MIN_COMMENTS: minimum }),
          },
          outboundService: async (request) => {
            const url = new URL(request.url);
            calls.push(url.hostname + url.pathname);
            let body;
            if (url.hostname === "qq.test") {
              body =
                url.pathname === "/search"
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
                  : url.pathname === "/comment/count"
                    ? { code: 200, count: 20000 }
                    : {
                        code: 200,
                        comments: [{ id: "qq-one", content: "QQ" }],
                        total: 20,
                        more: false,
                      };
            } else
              body =
                url.pathname === "/search"
                  ? {
                      code: 200,
                      result: {
                        songs: [
                          {
                            id: 8,
                            name: "Signal",
                            ar: [{ id: 12, name: "Artist" }],
                            dt: 200000,
                          },
                        ],
                      },
                    }
                  : {
                      code: 200,
                      data: {
                        comments: [{ commentId: "ne-one", content: "NE" }],
                        totalCount: 50,
                        hasMore: false,
                      },
                    };
            return new MfResponse(JSON.stringify(body), {
              headers: { "Content-Type": "application/json" },
            });
          },
        }),
      );
      try {
        const response = await mf.dispatchFetch(
          "https://test/comments?title=Signal&artist=Artist&duration=200",
        );
        assert.equal(response.status, 200);
        const body = (await response.json()) as any;
        assert.equal(body.source, minimum === "0" ? "netease" : "qq");
        assert.equal(
          calls.some((path) => path === "qq.test/comment/count"),
          minimum !== "0",
        );
        assert.equal(
          response.headers.has("x-review-api-total-comments"),
          false,
        );
      } finally {
        await mf.dispose();
      }
    }
  },
);
