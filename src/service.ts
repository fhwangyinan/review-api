import {
  diagnostic,
  errorFields,
  logRequest,
  requestId,
  type Logger,
} from "./logging.js";
import { Buffer } from "node:buffer";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { SongLookup } from "./lookup.js";
import { SongAliases, integer, parseInteger, type SongQuery } from "./track.js";
import { isMap } from "./names.js";
import { mapCommentEmoji, mapCommentListEmoji } from "./emoji.js";
import { ProviderTransport } from "./providers.js";
import { SourceRouter, type CommentSource } from "./source-router.js";
import { resolveTimeouts, type Timeouts } from "./timeouts.js";
import {
  ApiEnhancedTransport,
  Deadline,
  DeadlineError,
  within,
  type Transport,
  type UpstreamResponse,
} from "./transport.js";
export interface ReviewApiOptions extends Partial<Timeouts> {
  upstream?: string;
  username?: string;
  password?: string;
  mapEmoji?: boolean;
  aliases?: SongAliases | string | Record<string, unknown>;
  transport?: Transport;
  fetcher?: typeof fetch;
  cursorSecret?: string;
  log?: (message: string) => void;
  logger?: Logger;
  sourceOrder?: CommentSource[];
  prefetch?: boolean;
  /** Minimum total before accepting a source immediately; 0 restores first-nonempty selection. */
  minComments?: number;
  qqUpstream?: string;
  kugouUpstream?: string;
  /** Provider continuation tokens are opaque, unlike the original timestamp cursor. */
  opaqueCursor?: boolean;
}
export const jsonHeaders = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET",
  "x-powered-by": "Amcfy music comment api server",
};
export const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: jsonHeaders });
const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const base64 = (value: string) =>
  Buffer.from(value).toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
function scope(query: SongQuery, sort: string, limit: number) {
  // The legacy service encodes an integral double as 240.0. Preserve existing cursor signatures.
  let duration =
    query.duration === null ? "null" : JSON.stringify(query.duration);
  if (
    query.duration !== null &&
    Number.isInteger(query.duration) &&
    !/[.e]/i.test(duration)
  )
    duration += ".0";
  return `[${[query.title, query.artist, query.album].map((value) => JSON.stringify(value)).join(",")},${duration},${JSON.stringify(sort)},${limit}]`;
}
export class ReviewApi {
  readonly upstream: string;
  readonly username: string;
  readonly password: string;
  readonly mapEmoji: boolean;
  readonly transport: Transport;
  readonly lookup: SongLookup;
  private readonly pendingPages = new Map<
    string,
    {
      work: Promise<UpstreamResponse>;
      ownerRequestId: string | undefined;
      controller: AbortController;
      users: number;
    }
  >();
  private readonly cursorSecret?: string;
  private readonly log: (message: string) => void;
  private readonly router?: SourceRouter;
  private readonly opaqueCursor: boolean;
  private readonly logger?: Logger;
  private readonly timeouts: Timeouts;
  constructor(options: ReviewApiOptions = {}) {
    this.timeouts = resolveTimeouts(options);
    const minComments = options.minComments ?? 100;
    if (!Number.isSafeInteger(minComments) || minComments < 0)
      throw new TypeError("Invalid REVIEW_API_MIN_COMMENTS");
    this.upstream = options.upstream ?? "http://127.0.0.1:3000";
    this.username = options.username ?? "";
    this.password = options.password ?? "";
    this.mapEmoji = options.mapEmoji ?? true;
    this.cursorSecret = options.cursorSecret;
    this.log = options.log ?? (() => {});
    this.logger = options.logger;
    this.opaqueCursor = options.opaqueCursor ?? false;
    this.transport =
      options.transport ??
      new ApiEnhancedTransport(this.upstream, options.fetcher);
    const aliases =
      options.aliases instanceof SongAliases
        ? options.aliases
        : new SongAliases(options.aliases);
    this.lookup = new SongLookup(
      this.transport,
      aliases,
      this.log,
      this.transport instanceof ProviderTransport ? 3 : 12,
      this.timeouts.requestTimeoutMs,
    );
    if (options.sourceOrder) {
      const endpoints = {
        netease: this.upstream,
        qq: options.qqUpstream,
        kugou: options.kugouUpstream,
      };
      this.router = new SourceRouter(
        options.sourceOrder,
        (source) => {
          const endpoint = endpoints[source];
          if (!endpoint)
            throw new TypeError(`Missing upstream URL for ${source}`);
          if (source === "netease")
            return {
              endpoint,
              fetch: (request, onRecovery) =>
                this.runSource(request, (scoped) =>
                  new URL(request.url).pathname === "/comments"
                    ? this.comments(scoped, onRecovery)
                    : this.legacy(scoped),
                ),
              prefetch: (request, signal) => this.prefetch(request, signal),
            };
          const child = new ReviewApi({
            ...this.timeouts,
            upstream: endpoint,
            mapEmoji: this.mapEmoji,
            cursorSecret:
              options.cursorSecret === undefined
                ? undefined
                : createHmac("sha256", options.cursorSecret)
                    .update(
                      JSON.stringify([
                        "review-api provider cursor",
                        source,
                        endpoint,
                      ]),
                    )
                    .digest("hex"),
            transport: new ProviderTransport(source, endpoint, options.fetcher),
            opaqueCursor: true,
            log: (message) => this.log(`[${source}] ${message}`),
          });
          return {
            endpoint,
            fetch: (request, onRecovery) =>
              child.fetch(
                request,
                onRecovery,
                options.sourceOrder!.length > 1 ? minComments : 0,
              ),
            prefetch: (request, signal) => child.prefetch(request, signal),
          };
        },
        options.cursorSecret ??
          JSON.stringify([this.username, this.password, endpoints]),
        this.log,
        options.prefetch ?? true,
        minComments,
        this.timeouts.totalTimeoutMs,
      );
    }
  }
  async fetch(
    request: Request,
    onRecovery?: () => void,
    countThreshold = 0,
  ): Promise<Response> {
    return logRequest(
      this.logger,
      request,
      this.router
        ? undefined
        : this.transport instanceof ProviderTransport
          ? this.transport.source
          : "netease",
      () =>
        this.router
          ? this.fetchInternal(request, onRecovery, countThreshold)
          : this.runSource(request, (scoped) =>
              this.fetchInternal(scoped, onRecovery, countThreshold),
            ),
    );
  }
  private async runSource(
    request: Request,
    work: (request: Request) => Promise<Response>,
  ): Promise<Response> {
    const timeoutMs = Math.min(
      this.timeouts.sourceTimeoutMs,
      this.timeouts.totalTimeoutMs,
    );
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new DeadlineError()),
      timeoutMs,
    );
    const signal = AbortSignal.any([request.signal, controller.signal]);
    try {
      return await within(
        work(new Request(request, { signal })),
        timeoutMs,
        signal,
      );
    } catch (error) {
      if (
        request.signal.aborted &&
        !(request.signal.reason instanceof DeadlineError)
      )
        return jsonResponse(499, { error: "Request cancelled" });
      if (
        controller.signal.aborted ||
        error instanceof DeadlineError ||
        isTimeout(error)
      ) {
        diagnostic("warn", "query.timeout", { scope: "source", timeoutMs });
        return jsonResponse(504, {
          error: "Comment request deadline exceeded",
        });
      }
      throw error;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  private async fetchInternal(
    request: Request,
    onRecovery?: () => void,
    countThreshold = 0,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS")
      return new Response("", { headers: jsonHeaders });
    if (request.method !== "GET")
      return new Response("Page not found", { status: 404 });
    if (this.router && ["/", "/comments"].includes(url.pathname)) {
      const authError = this.authorizationError(
        request,
        url.pathname === "/comments",
      );
      if (authError) return jsonResponse(403, { error: authError });
      return this.router.fetch(request);
    }
    if (url.pathname === "/comments")
      return this.comments(request, onRecovery, countThreshold);
    if (url.pathname === "/") {
      try {
        return await this.legacy(request);
      } catch (error) {
        diagnostic("error", "legacy.failed", errorFields(error));
        this.log("Legacy comment request failed");
        return jsonResponse(502, { error: "api-enhanced request failed" });
      }
    }
    return new Response("Page not found", { status: 404 });
  }
  get token() {
    return createHash("sha256")
      .update(this.username + this.password + this.upstream)
      .digest("hex");
  }
  authorizationError(request: Request, allowsBearer = false): string | null {
    if (!this.username && !this.password) return null;
    let token = new URL(request.url).searchParams.get("token");
    const authorization = request.headers.get("authorization");
    if (
      allowsBearer &&
      token === null &&
      authorization?.toLowerCase().startsWith("bearer ")
    )
      token = authorization.slice(7).trim();
    if (token === null) return "missing token";
    return safeEqual(token, this.token) ? null : "invalid token";
  }
  private signature(payload: string, queryScope: string): string {
    const key =
      this.cursorSecret ??
      JSON.stringify([
        "review-api cursor v1",
        this.username,
        this.password,
        this.upstream,
      ]);
    return createHmac("sha256", key)
      .update(payload + "." + queryScope)
      .digest("hex");
  }
  private writeCursor(
    id: number,
    upstream: string | null,
    queryScope: string,
    page: number,
  ): string {
    const payload = base64(JSON.stringify([id, upstream, page]));
    return `v1.${payload}.${this.signature(payload, queryScope)}`;
  }
  private readCursor(
    cursor: string,
    queryScope: string,
    page: number,
    sort: string,
  ): { id: number; upstream: string | null } | null {
    if (cursor.length > (this.opaqueCursor ? 2048 : 512)) return null;
    const parts = cursor.split(".");
    if (
      parts.length !== 3 ||
      !safeEqual(parts[2], this.signature(parts[1], queryScope))
    )
      return null;
    try {
      const fields = JSON.parse(
        Buffer.from(parts[1], "base64url").toString("utf8"),
      );
      if (!Array.isArray(fields) || fields.length !== 3) return null;
      const [id, timestamp, nextPage] = fields;
      return integer(id) &&
        id > 0 &&
        (timestamp === null || typeof timestamp === "string") &&
        integer(nextPage) &&
        nextPage === page &&
        (sort !== "latest" || this.nextTimestamp(timestamp, null) !== null)
        ? { id, upstream: timestamp }
        : null;
    } catch {
      return null;
    }
  }
  private nextTimestamp(
    value: unknown,
    previous: string | null,
  ): string | null {
    const timestamp =
      typeof value === "string"
        ? value.trim()
        : integer(value)
          ? String(value)
          : null;
    return timestamp !== null &&
      (this.opaqueCursor
        ? timestamp.length <= 512
        : (parseInteger(timestamp) ?? 0) > 0) &&
      timestamp !== previous
      ? timestamp
      : null;
  }
  private async fetchPage(
    params: Record<string, string>,
    elapsed: Deadline,
  ): Promise<UpstreamResponse> {
    const key = JSON.stringify(params),
      remaining = elapsed.remaining;
    if (remaining <= 0) return { code: 504, body: null };
    const existing = this.pendingPages.get(key);
    let work = existing?.work;
    if (existing)
      diagnostic("debug", "comments.shared", {
        trackId: Number(params.id),
        ownerRequestId: existing.ownerRequestId,
      });
    if (!work) {
      const controller = new AbortController();
      work = (async () => {
        try {
          return await this.transport.request(
            "/comment/new",
            params,
            AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(
                Math.max(
                  1,
                  Math.ceil(
                    Math.min(remaining, this.timeouts.requestTimeoutMs),
                  ),
                ),
              ),
            ]),
          );
        } catch (error) {
          return {
            code: elapsed.expired || isTimeout(error) ? 504 : 502,
            body: null,
          };
        }
      })().finally(() => {
        if (this.pendingPages.get(key)?.work === work)
          this.pendingPages.delete(key);
      });
      this.pendingPages.set(key, {
        work,
        ownerRequestId: requestId(),
        controller,
        users: 0,
      });
    }
    const entry = this.pendingPages.get(key)!;
    entry.users++;
    try {
      const started = performance.now();
      const response = await within(work, remaining, elapsed.signal);
      diagnostic(response.code >= 400 ? "warn" : "debug", "comments.page", {
        trackId: Number(params.id),
        status: response.code,
        page: Number(params.pageNo),
        sort: params.sortType === "3" ? "latest" : "hot",
        durationMs: Math.round(performance.now() - started),
      });
      return response;
    } catch {
      return { code: 504, body: null };
    } finally {
      if (--entry.users === 0 && this.pendingPages.get(key) === entry) {
        this.pendingPages.delete(key);
        entry.controller.abort();
      }
    }
  }
  /** At most one ordinary search and one confident comment page, using the existing raw-response cache. */
  async prefetch(request: Request, signal: AbortSignal): Promise<void> {
    const params = new URL(request.url).searchParams;
    const raw = Number(params.get("duration"));
    const query: SongQuery = {
      title: params.get("title")?.trim() ?? "",
      artist: params.get("artist")?.trim() ?? "",
      album: params.get("album")?.trim() ?? "",
      duration: Number.isFinite(raw) && raw > 0 ? raw : null,
    };
    if (!query.title || signal.aborted) return;
    const elapsed = new Deadline(
      Math.min(
        5000,
        this.timeouts.sourceTimeoutMs,
        this.timeouts.totalTimeoutMs,
      ),
      signal,
    );
    const id = await this.lookup.prime(query, elapsed);
    if (id === null || elapsed.expired) return;
    const limit = Math.max(
      1,
      Math.min(100, parseInteger(params.get("limit") ?? "") ?? 20),
    );
    await this.transport.request(
      "/comment/new",
      {
        type: "0",
        id: String(id),
        sortType: params.get("sort") === "latest" ? "3" : "2",
        pageNo: "1",
        pageSize: String(limit),
      },
      AbortSignal.any([
        signal,
        AbortSignal.timeout(
          Math.max(
            1,
            Math.ceil(
              Math.min(elapsed.remaining, this.timeouts.requestTimeoutMs),
            ),
          ),
        ),
      ]),
    );
  }
  async comments(
    request: Request,
    onRecovery?: () => void,
    countThreshold = 0,
  ): Promise<Response> {
    const params = new URL(request.url).searchParams,
      authError = this.authorizationError(request, true);
    if (authError) return jsonResponse(403, { error: authError });
    const title = params.get("title")?.trim() ?? "",
      artist = params.get("artist")?.trim() ?? "",
      album = params.get("album")?.trim() ?? "";
    const rawDuration = params.get("duration")?.trim(),
      duration = rawDuration ? Number(rawDuration) : NaN;
    if (!title) return jsonResponse(400, { error: "title is required" });
    const sort = params.get("sort") ?? "hot",
      page = parseInteger(params.get("page") ?? "1") ?? 0,
      limit = Math.max(
        1,
        Math.min(100, parseInteger(params.get("limit") ?? "") ?? 20),
      ),
      cursor = params.get("cursor");
    if (!["hot", "latest"].includes(sort) || page < 1)
      return jsonResponse(400, { error: "Invalid sort or page" });
    if (sort === "latest" && page > 1 && !cursor)
      return jsonResponse(400, { error: "cursor is required after page 1" });
    const query: SongQuery = {
        title,
        artist,
        album,
        duration: Number.isFinite(duration) && duration > 0 ? duration : null,
      },
      queryScope = scope(query, sort, limit);
    const pageCursor =
      page > 1 && cursor?.startsWith("v1.")
        ? this.readCursor(cursor, queryScope, page, sort)
        : null;
    if (page > 1 && cursor?.startsWith("v1.") && pageCursor === null)
      return jsonResponse(400, {
        error: "Invalid cursor. Reload the first page.",
      });
    const elapsed = new Deadline(
      Math.min(this.timeouts.sourceTimeoutMs, this.timeouts.totalTimeoutMs),
      request.signal,
    );
    try {
      let songId =
        pageCursor?.id ??
        (await this.lookup.find(query, null, elapsed, onRecovery));
      if (songId === null)
        return jsonResponse(200, { comments: [], total: 0, hasMore: false });
      const upstreamCursor = pageCursor?.upstream ?? cursor;
      let triedAlternative = false,
        data: Record<string, any>,
        comments: unknown[],
        featured: unknown;
      for (;;) {
        const response = await this.fetchPage(
          {
            type: "0",
            id: String(songId),
            sortType: sort === "hot" ? "2" : "3",
            pageNo: String(page),
            pageSize: String(limit),
            ...((sort === "latest" || this.opaqueCursor) &&
            page > 1 &&
            upstreamCursor
              ? { cursor: upstreamCursor! }
              : {}),
          },
          elapsed,
        );
        const body = response.body,
          pageData = isMap(body) ? body.data : null,
          pageComments = isMap(pageData) ? pageData.comments : null;
        const valid =
            response.code === 200 &&
            isMap(body) &&
            body.code === 200 &&
            isMap(pageData) &&
            Array.isArray(pageComments),
          featuredPage = isMap(pageData) ? pageData.hotComments : null,
          total = isMap(pageData)
            ? parseInteger(String(pageData.totalCount ?? ""))
            : null;
        const empty =
            valid &&
            pageComments.length === 0 &&
            !(Array.isArray(featuredPage) && featuredPage.length > 0) &&
            total === 0,
          retryable =
            [502, 503, 504].includes(response.code) ||
            (response.code === 200 && !valid);
        if (
          !triedAlternative &&
          page === 1 &&
          (empty || retryable) &&
          !elapsed.expired
        ) {
          diagnostic("info", "comments.recovery", {
            trackId: songId,
            reason: empty ? "empty" : "upstream_failure",
            status: response.code,
          });
          onRecovery?.();
          triedAlternative = true;
          try {
            const alternative = await this.lookup.find(query, songId, elapsed);
            if (alternative !== null) {
              songId = alternative;
              continue;
            }
          } catch (error) {
            if (error instanceof DeadlineError)
              return jsonResponse(504, {
                error: "Comment request deadline exceeded",
              });
            diagnostic("warn", "comments.recovery_unavailable", {
              trackId: songId,
              ...errorFields(error),
            });
            this.log("Comment lookup: source_recovery_unavailable");
          }
        }
        if (response.code === 504 || elapsed.expired)
          return jsonResponse(504, {
            error: "Comment request deadline exceeded",
          });
        if (!valid) throw new Error("Unexpected /comment/new response");
        data = pageData;
        comments = pageComments;
        featured = featuredPage;
        break;
      }
      if (
        page === 1 &&
        comments.length === 0 &&
        (sort !== "hot" || !Array.isArray(featured) || featured.length === 0)
      ) {
        this.log(`Comment lookup: matched_no_comments id=${songId}`);
      }
      const last = comments.at(-1),
        nextUpstream =
          this.nextTimestamp(data.cursor, upstreamCursor) ??
          this.nextTimestamp(isMap(last) ? last.time : null, upstreamCursor);
      const hasMore =
        comments.length > 0 &&
        data.hasMore === true &&
        ((!this.opaqueCursor && sort === "hot") || nextUpstream !== null);
      diagnostic("info", "comments.result", {
        trackId: songId,
        comments: comments.length,
        featured: Array.isArray(featured) ? featured.length : 0,
        total: data.totalCount,
        page,
        sort,
        hasMore,
      });
      const result = jsonResponse(200, {
        comments: this.mapEmoji ? mapCommentListEmoji(comments) : comments,
        ...(sort === "hot" && page === 1 && Array.isArray(featured)
          ? {
              hotComments: this.mapEmoji
                ? mapCommentListEmoji(featured)
                : featured,
            }
          : {}),
        ...(data.totalCount != null ? { total: data.totalCount } : {}),
        hasMore,
        ...(hasMore
          ? {
              nextCursor: this.writeCursor(
                songId,
                sort === "latest" || this.opaqueCursor ? nextUpstream : null,
                queryScope,
                page + 1,
              ),
            }
          : {}),
      });
      if (
        countThreshold > 0 &&
        Math.max(
          comments.length,
          parseInteger(String(data.totalCount ?? "")) ?? 0,
        ) < countThreshold &&
        page === 1 &&
        this.transport instanceof ProviderTransport &&
        this.transport.source === "qq" &&
        (comments.length > 0 ||
          (Array.isArray(featured) && featured.length > 0)) &&
        !elapsed.expired &&
        !request.signal.aborted
      ) {
        const count = await this.transport.commentCount(
          songId,
          AbortSignal.any([
            request.signal,
            AbortSignal.timeout(
              Math.max(
                1,
                Math.ceil(
                  Math.min(
                    2000,
                    elapsed.remaining,
                    this.timeouts.requestTimeoutMs,
                  ),
                ),
              ),
            ),
          ]),
        );
        diagnostic(count === null ? "warn" : "debug", "comments.total", {
          trackId: songId,
          total: count,
          listTotal: data.totalCount,
          fallback: count === null,
        });
        if (count !== null)
          result.headers.set("x-review-api-total-comments", String(count));
        else this.log("Comment count: unavailable; using known list count");
      }
      return result;
    } catch (error) {
      if (error instanceof DeadlineError)
        return jsonResponse(504, {
          error: "Comment request deadline exceeded",
        });
      diagnostic("error", "comments.failed", errorFields(error));
      this.log(
        "Comment request failed: " +
          (error instanceof Error ? error.message : "upstream failure"),
      );
      return jsonResponse(502, { error: "api-enhanced request failed" });
    }
  }
  async legacy(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    if (!params.get("song_name") || !params.get("singer_name"))
      return new Response("params error", { status: 400 });
    const authError = this.authorizationError(request);
    if (authError) return new Response(authError, { status: 403 });
    const song = formatName(params.get("song_name")!),
      artist = formatName(params.get("singer_name")!),
      album = formatName(params.get("album_name") ?? "");
    const response = await this.transport.request(
      "/search",
      { keywords: artist ? `${song}/${artist}` : song },
      AbortSignal.any([
        request.signal,
        AbortSignal.timeout(this.timeouts.requestTimeoutMs),
      ]),
    );
    const rows =
      isMap(response.body) &&
      response.body.code === 200 &&
      Array.isArray(response.body.result?.songs)
        ? response.body.result.songs
        : [];
    const tracks = rows
      .filter((row: any) => isMap(row) && integer(row.id) && row.id > 0)
      .map((row: any) => ({
        id: row.id,
        name: formatName(typeof row.name === "string" ? row.name : ""),
        album: formatName(isMap(row.album) ? (row.album.name ?? "") : ""),
        artist: formatName(
          Array.isArray(row.artists)
            ? row.artists
                .filter(isMap)
                .map((artist: any) => artist.name)
                .filter((name: any) => typeof name === "string")
                .join("/")
            : "",
        ),
      }));
    const selected =
      tracks.find(
        (row: any) =>
          row.name === song && row.artist === artist && row.album === album,
      ) ??
      tracks.find((row: any) => row.name === song && row.artist === artist) ??
      tracks.find((row: any) => row.name === song) ??
      tracks[0];
    diagnostic("info", "legacy.match", {
      candidates: tracks.length,
      trackId: selected?.id,
      reason: selected ? "legacy_selection" : "no_candidate",
    });
    if (!selected)
      return jsonResponse(200, { code: 200, msg: "success", body: [] });
    const page = await this.transport.request(
      "/comment/music",
      { id: String(selected.id), limit: "1" },
      AbortSignal.any([
        request.signal,
        AbortSignal.timeout(this.timeouts.requestTimeoutMs),
      ]),
    );
    const data = page.body;
    const list =
      page.code === 200 &&
      isMap(data) &&
      data.total > 0 &&
      data.hotComments != null
        ? [...data.hotComments, ...data.comments]
        : [];
    diagnostic("info", "legacy.result", {
      trackId: selected.id,
      comments: list.length,
      total: isMap(data) ? data.total : undefined,
      status: page.code,
    });
    return jsonResponse(200, {
      code: 200,
      msg: "success",
      body: list.map((item: any) => ({
        nick: item.user.nickname ?? "",
        avatarurl: item.user.avatarUrl,
        content: this.mapEmoji
          ? mapCommentEmoji(item.content ?? "")
          : (item.content ?? ""),
        praiseNum: item.likedCount,
        createTime: Math.trunc(item.time / 1000),
        commentId: String(item.commentId),
        type: 2,
      })),
    });
  }
}
const isTimeout = (error: unknown) =>
  error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
export function formatName(value: string) {
  return value
    .replace(/[&;、\\,]/g, "/")
    .replace(/《/g, "")
    .replace(/》/g, " ")
    .replace(/ /g, "");
}
export const createReviewApi = (options: ReviewApiOptions = {}) =>
  new ReviewApi(options);
