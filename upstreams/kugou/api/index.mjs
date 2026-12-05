import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { publicHandler } from "./runtime.mjs";
const require = createRequire(import.meta.url);
const { createRequest } = require("kugoumusicapi/util/request");
const { calculateMid } = require("kugoumusicapi/util/util");
const search = require("kugoumusicapi/module/search");
const comments = require("kugoumusicapi/module/comment_music");
const axios = require("axios");
// The dependency does not accept a timeout argument. Bound its shared client once.
axios.defaults.timeout = 8000;
const cookie = { KUGOU_API_MID: calculateMid(randomUUID()) };
const integer = (s, fallback, max) =>
  /^\d+$/.test(s ?? "") && Number(s) > 0 ? Math.min(Number(s), max) : fallback;
export default {
  fetch: publicHandler(["/search", "/comment/music"], async (url) => {
    const q = url.searchParams;
    try {
      if (url.pathname === "/search") {
        const keywords = q.get("keywords")?.trim();
        if (
          !keywords ||
          keywords.length > 120 ||
          !["song", null].includes(q.get("type"))
        )
          return { status: 400, body: { error: "Invalid search parameters" } };
        const result = await search(
          {
            keywords,
            type: "song",
            page: integer(q.get("page"), 1, 1000),
            pagesize: integer(q.get("pagesize"), 24, 50),
            cookie,
          },
          createRequest,
        );
        return { status: result.status, body: result.body };
      }
      const mixsongid = q.get("mixsongid");
      if (!/^\d{1,15}$/.test(mixsongid ?? "") || Number(mixsongid) <= 0)
        return { status: 400, body: { error: "Invalid song ID" } };
      const result = await comments(
        {
          mixsongid,
          page: integer(q.get("page"), 1, 5000),
          pagesize: integer(q.get("pagesize"), 20, 100),
          cookie,
        },
        createRequest,
      );
      return { status: result.status, body: result.body };
    } catch {
      return { status: 502, body: { error: "Upstream request failed" } };
    }
  }),
};
