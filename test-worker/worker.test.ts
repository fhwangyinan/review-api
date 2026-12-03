import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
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
function decode(body: string) {
  const params = new URLSearchParams(body).get("params")!,
    decipher = createDecipheriv(
      "aes-128-ecb",
      Buffer.from("e82ckenh8dichen8"),
      null,
    );
  return Buffer.concat([
    decipher.update(Buffer.from(params, "hex")),
    decipher.final(),
  ]).toString("utf8");
}
test(
  "workerd supports native NetEase eapi/weapi, translation aliases, emoji and a cursor after restart",
  { timeout: 20000 },
  async () => {
    const calls: { uri: string; data: any }[] = [];
    const options = () =>
      convertV4MiniflareOptions({
        modules: true,
        scriptPath: ".worker-build/worker.js",
        compatibilityDate: "2026-12-03",
        bindings: { REVIEW_API_MAP_EMOJI: "true" },
        outboundService: async (request) => {
          const url = new URL(request.url),
            body = await request.text();
          let data: any = {};
          if (url.pathname.startsWith("/eapi/")) {
            const decoded = decode(body),
              parts = decoded.split("-36cd479b6b5-");
            assert.equal(parts[0], url.pathname.replace(/^\/eapi\//, "/api/"));
            data = JSON.parse(parts[1]);
            assert.equal(data.e_r, false);
          } else {
            assert.ok(url.pathname.startsWith("/weapi/"));
            const form = new URLSearchParams(body);
            assert.match(form.get("encSecKey")!, /^[0-9a-f]{256}$/);
            assert.ok(form.get("params"));
          }
          calls.push({ uri: url.pathname, data });
          const result =
            url.pathname === "/eapi/v2/resource/comments"
              ? {
                  code: 200,
                  data: {
                    comments: [
                      { commentId: 42, content: "[大笑]", time: 1700000000000 },
                    ],
                    totalCount: 95,
                    hasMore: true,
                  },
                }
              : url.pathname === "/weapi/v3/song/detail"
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
      const first = (await initial.json()) as any;
      assert.equal(first.comments[0].content, "😆");
      assert.equal(first.total, 95);
      assert.match(first.nextCursor, /^v1\./);
      assert.ok(calls.some((call) => call.uri === "/weapi/v3/song/detail"));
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
      assert.equal(((await next.json()) as any).comments[0].content, "😆");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].uri, "/eapi/v2/resource/comments");
      assert.equal(calls[0].data.threadId, "R_SO_4_34478601");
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
                      comments: [{ content: "[大笑]" }],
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
        "[大笑]",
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
