import assert from "node:assert/strict";
import { createRequire } from "node:module";

const source = process.argv[2];
const require = createRequire("/app/api/index.mjs");
const calls = [];
if (source === "qq") {
  globalThis.fetch = async (_url, init) => {
    const req = JSON.parse(init.body).req_0;
    calls.push(req);
    const data =
      req.method === "DoSearchForQQMusicLite"
        ? {
            code: 0,
            body: {
              item_song: [
                {
                  id: 8,
                  title: "Signal",
                  name: "Signal",
                  interval: 200,
                  singer: [{ id: 12, name: "Artist" }],
                },
              ],
            },
            meta: { sum: 1, nextpage: 0 },
          }
        : {
            CommentList: {
              Comments: [
                {
                  CmId: `qq-${calls.length}`,
                  Content: "Comment",
                  Nick: "Listener",
                  PubTime: 1700000000,
                  PraiseNum: 5,
                  SeqNo: `sequence-${calls.length}`,
                },
              ],
              HasMore: 1,
              Total: 10,
            },
          };
    return Response.json({ code: 0, req_0: { code: 0, data } });
  };
} else if (source === "kugou") {
  const axios = require("axios");
  axios.defaults.adapter = async (config) => {
    calls.push(config);
    const data = config.url.includes("search")
      ? {
          status: 1,
          error_code: 0,
          data: {
            lists: [
              {
                MixSongID: "8",
                SongName: "Signal",
                Duration: 200,
                Singers: [{ id: 12, name: "Artist" }],
              },
            ],
          },
        }
      : {
          status: 1,
          err_code: 0,
          count: 10,
          current_page: config.params.p,
          maxPage: 2,
          list: [
            {
              id: config.params.p,
              content: "Comment",
              user_name: "Listener",
              addtime: "2026-01-01 09:00:00",
              like: { count: 5 },
            },
          ],
        };
    return { status: 200, statusText: "OK", data, headers: {}, config };
  };
} else throw new Error("Invalid source");

const { default: entry } = await import("file:///app/api/index.mjs");
const call = async (path) => {
  const response = await entry.fetch(
    new Request("https://upstream.test" + path),
  );
  assert.equal(response.status, 200);
  return response.json();
};
const result = await call(
  source === "qq"
    ? "/search?keyword=Signal&type=song"
    : "/search?keywords=Signal&type=song",
);
assert.equal(
  source === "qq" ? result.items[0].id : result.data.lists[0].MixSongID,
  source === "qq" ? 8 : "8",
);
for (const kind of source === "qq" ? ["hot", "new"] : ["music"]) {
  const path = `/comment/${kind}`;
  const query = source === "qq" ? "id=8&limit=2" : "mixsongid=8&pagesize=2";
  const first = await call(path + "?" + query);
  const next =
    source === "qq"
      ? "&offset=2&cursor=" + encodeURIComponent(first.nextCursor)
      : "&page=2";
  const second = await call(path + "?" + query + next);
  assert.notEqual(
    (first.comments ?? first.list)[0].id,
    (second.comments ?? second.list)[0].id,
  );
  if (source === "qq")
    assert.equal(calls.at(-1).param.LastCommentSeqNo, first.nextCursor);
}
assert.equal(
  (await entry.fetch(new Request("https://upstream.test/login"))).status,
  404,
);
console.log(
  `Runtime passed: ${source}, pinned SDK, anonymous search, two comment pages, read-only routes`,
);
