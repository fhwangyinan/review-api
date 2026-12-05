import { test } from "node:test";
import assert from "node:assert/strict";
import qq from "../qq/api/index.mjs";
test("QQ host sends the validated anonymous request contract with real sequence continuation and nested count", async () => {
  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const data = JSON.parse(init.body),
      req = data.req_0;
    calls.push(req);
    const result =
      req.method === "GetCmCount"
        ? { response: { count: 100 } }
        : req.method === "DoSearchForQQMusicLite"
          ? {
              code: 0,
              body: {
                item_song: [
                  {
                    id: 8,
                    title: "Signal (Live)",
                    name: "Signal",
                    interval: 200,
                    alias: ["Translated Signal"],
                    tns: ["Another Signal"],
                    transName: "Local Signal",
                    singer: [{ id: 12, name: "Artist" }],
                    content: "unneeded lyrics",
                  },
                ],
              },
              meta: { sum: 1, nextpage: 0 },
            }
          : {
              CommentList: {
                Comments: [
                  {
                    CmId: "comment-" + calls.length,
                    Content: "Comment",
                    Nick: "Listener",
                    PubTime: 1700000000,
                    PraiseNum: 5,
                    SeqNo: "sequence-" + calls.length,
                  },
                ],
                HasMore: 1,
                Total: 100,
              },
            };
    return Response.json({
      code: 0,
      req_0: { code: req.method === "GetCmCount" ? 10000 : 0, data: result },
    });
  };
  try {
    const search = await (
      await qq.fetch(
        new Request("https://t/search?keyword=Signal&type=song&limit=2"),
      )
    ).json();
    assert.equal(calls[0].module, "music.search.SearchCgiService");
    assert.equal(calls[0].param.search_type, 7);
    assert.equal(search.items[0].title, "Signal (Live)");
    assert.equal(search.items[0].content, undefined);
    assert.deepEqual(search.items[0].alias, ["Translated Signal"]);
    assert.deepEqual(search.items[0].tns, ["Another Signal"]);
    assert.equal(search.items[0].transName, "Local Signal");
    for (const sort of ["hot", "new"]) {
      const first = await (
        await qq.fetch(
          new Request("https://t/comment/" + sort + "?id=8&limit=2"),
        )
      ).json();
      assert.equal(first.more, true);
      const u = new URL("https://t/comment/" + sort);
      u.search = new URLSearchParams({
        id: "8",
        limit: "2",
        offset: "2",
        cursor: first.nextCursor,
      });
      const second = await (await qq.fetch(new Request(u))).json();
      assert.equal(calls.at(-1).param.LastCommentSeqNo, first.nextCursor);
      assert.notEqual(first.comments[0].id, second.comments[0].id);
    }
    const count = await (
      await qq.fetch(new Request("https://t/comment/count?id=8"))
    ).json();
    assert.equal(count.count, 100);
    assert.deepEqual(calls.at(-1).param, {
      request: { biz_id: "8", biz_type: 1, biz_sub_type: 2 },
    });
    assert.equal(
      (
        await qq.fetch(
          new Request("https://t/comment/new?id=8&offset=2&limit=2"),
        )
      ).status,
      400,
    );
  } finally {
    globalThis.fetch = previous;
  }
});
