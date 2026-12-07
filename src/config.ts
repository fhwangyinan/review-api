import type { ReviewApiOptions } from "./service.js";
import type { CommentSource } from "./source-router.js";
import {
  defaultTimeouts,
  resolveTimeouts,
  timeoutVariables,
  type Timeouts,
} from "./timeouts.js";
export interface Env {
  WYY_API_BASE_URL?: string;
  API_USERNAME?: string;
  API_PASSWORD?: string;
  REVIEW_API_MAP_EMOJI?: string;
  SONG_ALIASES_JSON?: string;
  CURSOR_SECRET?: string;
  REVIEW_API_SOURCE_ORDER?: string;
  REVIEW_API_PREFETCH?: string;
  REVIEW_API_MIN_COMMENTS?: string;
  REVIEW_API_REQUEST_TIMEOUT_MS?: string;
  REVIEW_API_SOURCE_TIMEOUT_MS?: string;
  REVIEW_API_TOTAL_TIMEOUT_MS?: string;
  REVIEW_API_LOG_LEVEL?: string;
  REVIEW_API_LOG_FORMAT?: string;
  REVIEW_API_LOG_QUERY?: string;
  QQ_API_BASE_URL?: string;
  KUGOU_API_BASE_URL?: string;
}
export function optionsFromEnv(env: Env): ReviewApiOptions {
  const timeouts: Partial<Timeouts> = {};
  for (const key of Object.keys(defaultTimeouts) as (keyof Timeouts)[]) {
    const variable = timeoutVariables[key];
    const raw = env[variable]?.trim();
    if (raw && !/^\d+$/.test(raw)) throw new TypeError(`Invalid ${variable}`);
    if (raw) timeouts[key] = Number(raw);
  }
  const rawMinimum = env.REVIEW_API_MIN_COMMENTS?.trim();
  if (rawMinimum && !/^\d+$/.test(rawMinimum))
    throw new TypeError("Invalid REVIEW_API_MIN_COMMENTS");
  const minComments = rawMinimum ? Number(rawMinimum) : 100;
  if (!Number.isSafeInteger(minComments) || minComments < 0)
    throw new TypeError("Invalid REVIEW_API_MIN_COMMENTS");
  return {
    ...resolveTimeouts(timeouts),
    minComments,
    upstream: env.WYY_API_BASE_URL?.trim() || undefined,
    username: env.API_USERNAME ?? "",
    password: env.API_PASSWORD ?? "",
    mapEmoji: !["false", "0", "off", "no"].includes(
      env.REVIEW_API_MAP_EMOJI?.trim().toLowerCase() ?? "",
    ),
    aliases: env.SONG_ALIASES_JSON?.trim() || undefined,
    cursorSecret: env.CURSOR_SECRET,
    prefetch: !["false", "0", "off", "no"].includes(
      env.REVIEW_API_PREFETCH?.trim().toLowerCase() ?? "",
    ),
    ...(env.REVIEW_API_SOURCE_ORDER !== undefined
      ? {
          sourceOrder: env.REVIEW_API_SOURCE_ORDER.split(",").map((source) =>
            source.trim().toLowerCase(),
          ) as CommentSource[],
        }
      : {}),
    qqUpstream: env.QQ_API_BASE_URL?.trim() || undefined,
    kugouUpstream: env.KUGOU_API_BASE_URL?.trim() || undefined,
  };
}
