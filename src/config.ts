import type { ReviewApiOptions } from "./service.js";
export interface Env {
  WYY_API_BASE_URL?: string;
  API_USERNAME?: string;
  API_PASSWORD?: string;
  REVIEW_API_MAP_EMOJI?: string;
  SONG_ALIASES_JSON?: string;
  NETEASE_COOKIE?: string;
  CURSOR_SECRET?: string;
}
export function optionsFromEnv(env: Env): ReviewApiOptions {
  return {
    upstream: env.WYY_API_BASE_URL?.trim() || undefined,
    username: env.API_USERNAME ?? "",
    password: env.API_PASSWORD ?? "",
    mapEmoji: !["false", "0", "off", "no"].includes(
      env.REVIEW_API_MAP_EMOJI?.trim().toLowerCase() ?? "",
    ),
    aliases: env.SONG_ALIASES_JSON?.trim() || undefined,
    neteaseCookie: env.NETEASE_COOKIE,
    cursorSecret: env.CURSOR_SECRET,
  };
}
