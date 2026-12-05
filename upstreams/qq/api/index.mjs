import { createRequire } from "node:module";
import { publicHandler } from "./runtime.mjs";
const require = createRequire(import.meta.url);
const {
  createMusicuClient,
} = require("../node_modules/@yakult-green-tea/qq-music-api/dist/src/protocol/musicu.js");
const {
  createFetchTransport,
} = require("../node_modules/@yakult-green-tea/qq-music-api/dist/src/transport/fetch.js");
const {
  WEB_ANONYMOUS_COMM,
  LITE_ANONYMOUS_COMM,
  LITE_ANONYMOUS_HEADERS,
} = require("../node_modules/@yakult-green-tea/qq-music-api/dist/src/protocol/clientProfiles.js");
const {
  searchIdOf,
} = require("../node_modules/@yakult-green-tea/qq-music-api/dist/src/services/search/search.js");
const {
  QqApiError,
} = require("../node_modules/@yakult-green-tea/qq-music-api/dist/src/protocol/errors.js");
const {
  failureResult,
} = require("../node_modules/@yakult-green-tea/qq-music-api/dist/src/services/recommend/newRouteResult.js");
const routes = ["/search", "/comment/hot", "/comment/new", "/comment/count"];
const finite = (n) =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0;
const integer = (s, fallback, max) =>
  /^\d+$/.test(s ?? "") && Number(s) > 0 ? Math.min(Number(s), max) : fallback;
export default {
  fetch: publicHandler(routes, async (url, signal) => {
    const q = url.searchParams,
      search = url.pathname === "/search";
    const fetcher = (url, init) =>
      fetch(url, {
        ...init,
        signal: AbortSignal.any([
          signal,
          ...(init?.signal ? [init.signal] : []),
        ]),
      });
    const client = createMusicuClient({
      http: createFetchTransport(fetcher),
      comm: search ? LITE_ANONYMOUS_COMM : WEB_ANONYMOUS_COMM,
      ...(search ? { headers: LITE_ANONYMOUS_HEADERS } : {}),
      maxRetries: 0,
      timeoutMs: 8000,
    });
    try {
      if (search) {
        const keyword = q.get("keyword")?.trim();
        if (
          !keyword ||
          keyword.length > 60 ||
          !["song", null].includes(q.get("type"))
        )
          throw new QqApiError("input");
        const limit = integer(q.get("limit"), 20, 20),
          page = integer(q.get("page"), 1, 1000);
        const data = await client.execute({
          module: "music.search.SearchCgiService",
          method: "DoSearchForQQMusicLite",
          param: {
            search_id: searchIdOf(),
            remoteplace: "search.android.keyboard",
            query: keyword,
            search_type: 7,
            num_per_page: limit,
            page_num: page,
            highlight: 0,
            nqc_flag: 0,
            page_id: 1,
            grp: 1,
          },
          readOnly: true,
          operation: "search",
        });
        if (
          !data ||
          (data.code !== undefined && data.code !== 0) ||
          !Array.isArray(data.body?.item_song) ||
          !data.meta
        )
          throw new QqApiError("invalid-response");
        return {
          status: 200,
          body: {
            code: 200,
            items: data.body.item_song.map(
              ({
                id,
                mid,
                name,
                title,
                singer,
                album,
                interval,
                alia,
                alias,
                tns,
                transNames,
                transName,
                trans,
              }) => ({
                id,
                mid,
                name,
                title,
                singer,
                album,
                interval,
                alia,
                alias,
                tns,
                transNames,
                transName,
                trans,
              }),
            ),
            total: finite(data.meta.sum),
            more: data.meta.nextpage === 1,
          },
        };
      }
      const id = q.get("id");
      if (!/^\d{1,15}$/.test(id ?? "") || Number(id) <= 0)
        throw new QqApiError("input");
      if (url.pathname === "/comment/count") {
        const data = await client.execute({
          module: "music.globalComment.CommentCountSrv",
          method: "GetCmCount",
          param: { request: { biz_id: id, biz_type: 1, biz_sub_type: 2 } },
          readOnly: true,
          allowedCodes: [10000],
          operation: "comment.count",
        });
        if (
          !Number.isSafeInteger(data?.response?.count) ||
          data.response.count < 0
        )
          throw new QqApiError("invalid-response");
        return { status: 200, body: { code: 200, count: data.response.count } };
      }
      const limit = integer(q.get("limit"), 20, 50),
        offset = integer(q.get("offset"), 0, 500000),
        page = Math.floor(offset / limit),
        cursor = q.get("cursor") ?? "";
      if ((page > 0 && !cursor) || cursor.length > 512)
        throw new QqApiError("input");
      const hot = url.pathname === "/comment/hot";
      const data = await client.execute({
        module: "music.globalComment.CommentRead",
        method: hot ? "GetHotCommentList" : "GetNewCommentList",
        param: {
          BizType: 1,
          BizId: id,
          LastCommentSeqNo: cursor,
          PageSize: limit,
          PageNum: page,
          ...(hot
            ? { HotType: 1, WithAirborne: 0, PicEnable: 1 }
            : {
                HashTagID: "",
                SelfSeeEnable: 1,
                AudioEnable: 1,
                PicEnable: 1,
              }),
        },
        readOnly: true,
        operation: hot ? "comment.hot" : "comment.new",
      });
      const list = data?.CommentList;
      if (!list || (list.Comments != null && !Array.isArray(list.Comments)))
        throw new QqApiError("invalid-response");
      const raw = list.Comments ?? [];
      const comments = raw
        .filter(
          (c) => typeof c.CmId === "string" && typeof c.Content === "string",
        )
        .map((c) => ({
          id: c.CmId,
          content: c.Content,
          nick: c.Nick ?? "",
          avatar: c.Avatar ?? "",
          praiseCount: finite(c.PraiseNum),
          time: finite(c.PubTime),
          replyCount: finite(c.ReplyCnt),
        }));
      if (raw.length && !comments.length)
        throw new QqApiError("invalid-response");
      const next =
        typeof raw.at(-1)?.SeqNo === "string" ? raw.at(-1).SeqNo : "";
      return {
        status: 200,
        body: {
          code: 200,
          comments,
          total: finite(list.Total),
          more:
            comments.length > 0 &&
            [1, true].includes(list.HasMore) &&
            !!next &&
            next !== cursor,
          nextCursor: next,
        },
      };
    } catch (error) {
      return failureResult(search ? "search" : "get-hot-comments", error);
    }
  }),
};
