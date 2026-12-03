import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import {
  NeteaseTransport,
  createReviewApi,
  SongAliases,
} from "../src/index.js";
import { eapi, weapi, route } from "../src/netease.js";
import { FixtureTransport, sample } from "./helpers.js";
import { simplified, traditional, Name } from "../src/names.js";
test("eapi signs the internal path and encrypts with AES-128-ECB", () => {
  const data = { id: "34478601", pageSize: 20 },
    body = eapi("/api/v2/resource/comments", data),
    decipher = createDecipheriv(
      "aes-128-ecb",
      Buffer.from("e82ckenh8dichen8"),
      null,
    );
  const decoded = Buffer.concat([
    decipher.update(Buffer.from(body.params, "hex")),
    decipher.final(),
  ]).toString();
  const text = JSON.stringify(data),
    hash = createHash("md5")
      .update(`nobody/api/v2/resource/commentsuse${text}md5forencrypt`)
      .digest("hex");
  assert.equal(
    decoded,
    `/api/v2/resource/comments-36cd479b6b5-${text}-36cd479b6b5-${hash}`,
  );
});
test("weapi applies both AES layers and fixed-width raw RSA", () => {
  const data = { c: '[{"id":34478601}]' },
    body = weapi(data, "0123456789abcdef");
  const decrypt = (text: string, key: string) => {
    const decipher = createDecipheriv(
      "aes-128-cbc",
      Buffer.from(key),
      Buffer.from("0102030405060708"),
    );
    return Buffer.concat([
      decipher.update(Buffer.from(text, "base64")),
      decipher.final(),
    ]).toString();
  };
  assert.equal(
    decrypt(decrypt(body.params, "0123456789abcdef"), "0CoJUm6Qyw8W8jud"),
    JSON.stringify(data),
  );
  assert.match(body.encSecKey, /^[0-9a-f]{256}$/);
});
test("direct adapter preserves latest and hot comment pagination and all required routes", () => {
  assert.equal(
    route("/comment/new", {
      id: "1",
      type: "0",
      sortType: "2",
      pageNo: "3",
      pageSize: "20",
    }).data.cursor,
    "normalHot#40",
  );
  assert.equal(
    route("/comment/new", { id: "1", sortType: "3", cursor: "1700000000000" })
      .data.cursor,
    "1700000000000",
  );
  for (const [path, params] of [
    ["/search", { keywords: "Story" }],
    ["/cloudsearch", { keywords: "Story" }],
    ["/song/detail", { ids: "1,2" }],
    ["/artists", { id: "1" }],
    ["/artist/album", { id: "1" }],
    ["/artist/songs", { id: "1" }],
    ["/album", { id: "1" }],
    ["/comment/music", { id: "1" }],
  ] as const)
    assert.ok(route(path, params).uri.startsWith("/api/"));
  assert.throws(() => route("/song/detail", { ids: '1],"injected":true' }));
  assert.throws(() => route("/unknown", {}));
  assert.throws(() => route("/artists", { id: "1/../../other" }));
});
test("direct adapter captures anonymous cookies and decrypts encrypted responses", async () => {
  let n = 0;
  const transport = new NeteaseTransport({
    fetcher: async (_url, init) => {
      n++;
      const plaintext = JSON.stringify({ code: 200, result: { songs: [] } }),
        cipher = createCipheriv(
          "aes-128-ecb",
          Buffer.from("e82ckenh8dichen8"),
          null,
        );
      if (n === 2)
        assert.match(
          (init!.headers as Record<string, string>).Cookie,
          /NMTID=visitor/,
        );
      return new Response(
        Buffer.concat([cipher.update(plaintext), cipher.final()]),
        { headers: { "Set-Cookie": "NMTID=visitor; Path=/; HttpOnly" } },
      );
    },
  });
  for (let i = 0; i < 2; i++)
    assert.equal(
      (
        await transport.request(
          "/search",
          { keywords: "Story" },
          AbortSignal.timeout(1000),
        )
      ).body.code,
      200,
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
