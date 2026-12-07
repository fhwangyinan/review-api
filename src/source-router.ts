import {
  diagnostic,
  errorFields,
  selectedSource,
  withLogContext,
} from "./logging.js";
import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Deadline, DeadlineError, within } from "./transport.js";
import { defaultTimeouts, resolveTimeouts } from "./timeouts.js";

export type CommentSource = "netease" | "qq" | "kugou";
interface Backend {
  endpoint: string;
  fetch(request: Request, onRecovery?: () => void): Promise<Response>;
  prefetch?(request: Request, signal: AbortSignal): Promise<void>;
}
const json = (status: number, body: unknown) =>
  Response.json(body, {
    status,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
  });

/** Select once on the first page. Continuations never fall through to another source. */
export class SourceRouter {
  private readonly backends = new Map<CommentSource, Backend>();
  private readonly binding: string;
  constructor(
    readonly order: CommentSource[],
    make: (source: CommentSource) => Backend,
    private readonly secret: string,
    private readonly log: (message: string) => void,
    private readonly prefetchEnabled = true,
    readonly minComments = 100,
    readonly totalTimeoutMs: number = defaultTimeouts.totalTimeoutMs,
  ) {
    resolveTimeouts({ totalTimeoutMs });
    if (
      !order.length ||
      new Set(order).size !== order.length ||
      order.some((s) => !["netease", "qq", "kugou"].includes(s))
    )
      throw new TypeError("Invalid REVIEW_API_SOURCE_ORDER");
    if (!Number.isSafeInteger(minComments) || minComments < 0)
      throw new TypeError("Invalid REVIEW_API_MIN_COMMENTS");
    for (const source of order) this.backends.set(source, make(source));
    this.binding = JSON.stringify(
      [...this.backends].map(([id, b]) => [id, b.endpoint]),
    );
  }
  private signature(payload: string, url: URL) {
    const params = [...url.searchParams]
      .filter(([key]) => !["cursor", "page", "token"].includes(key))
      .sort(([a], [b]) => a.localeCompare(b));
    return createHmac("sha256", this.secret)
      .update(JSON.stringify([payload, url.pathname, params, this.binding]))
      .digest("hex");
  }
  private read(
    cursor: string,
    url: URL,
    page: number,
  ): { source: CommentSource; inner: string } | null {
    if (cursor.length > 4096) return null;
    const [version, payload, signature, extra] = cursor.split(".");
    if (version !== "ms1" || !payload || !signature || extra !== undefined)
      return null;
    const expected = this.signature(payload, url);
    if (
      !/^[a-f0-9]{64}$/.test(signature) ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    )
      return null;
    try {
      const fields = JSON.parse(Buffer.from(payload, "base64url").toString());
      if (!Array.isArray(fields) || fields.length !== 3) return null;
      const [source, inner, next] = fields;
      return this.backends.has(source) &&
        typeof inner === "string" &&
        inner.startsWith("v1.") &&
        inner.length <= 2048 &&
        next === page
        ? { source, inner }
        : null;
    } catch {
      return null;
    }
  }
  async fetch(request: Request): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new DeadlineError()),
      this.totalTimeoutMs,
    );
    const signal = AbortSignal.any([request.signal, controller.signal]);
    try {
      return await this.fetchWithin(
        new Request(request, { signal }),
        new Deadline(this.totalTimeoutMs, signal),
        request.signal,
      );
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  private async fetchWithin(
    request: Request,
    elapsed: Deadline,
    clientSignal: AbortSignal,
  ): Promise<Response> {
    const url = new URL(request.url),
      legacy = url.pathname === "/";
    if (
      legacy &&
      (!url.searchParams.get("song_name") ||
        !url.searchParams.get("singer_name"))
    )
      return json(400, { error: "params error" });
    const page = legacy ? 1 : Number(url.searchParams.get("page") ?? 1),
      cursor = url.searchParams.get("cursor");
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      (page === 1 && cursor?.startsWith("ms1."))
    )
      return json(400, { error: "Invalid page or cursor" });
    let selected: CommentSource | undefined, inner: string | undefined;
    let exhausted = false;
    if (!legacy && page > 1) {
      const parsed = cursor ? this.read(cursor, url, page) : null;
      if (parsed) {
        selected = parsed.source;
        inner = parsed.inner;
      } else if (cursor?.startsWith("v1.") && this.backends.has("netease")) {
        selected = "netease";
        inner = cursor;
      } else
        return json(400, { error: "Invalid cursor. Reload the first page." });
    }
    const supported = (source: CommentSource) =>
      legacy || source !== "kugou" || url.searchParams.get("sort") !== "latest";
    const requestFor = (source: CommentSource) => {
      const childUrl = new URL(url);
      if (legacy) {
        childUrl.pathname = "/comments";
        childUrl.searchParams.set("title", url.searchParams.get("song_name")!);
        childUrl.searchParams.set(
          "artist",
          url.searchParams.get("singer_name")!,
        );
        childUrl.searchParams.set(
          "album",
          url.searchParams.get("album_name") ?? "",
        );
        childUrl.searchParams.set("page", "1");
        childUrl.searchParams.set("sort", "hot");
        childUrl.searchParams.delete("cursor");
      }
      if (inner) childUrl.searchParams.set("cursor", inner);
      const headers = new Headers(request.headers);
      if (source !== "netease") {
        childUrl.searchParams.delete("token");
        headers.delete("authorization");
      }
      return new Request(childUrl, { headers, signal: request.signal });
    };
    const reply = (
      source: CommentSource,
      status: number,
      body: any,
      comparedCount?: number,
    ) => {
      if (typeof body.nextCursor === "string") {
        const payload = Buffer.from(
          JSON.stringify([source, body.nextCursor, page + 1]),
        ).toString("base64url");
        body.nextCursor = `ms1.${payload}.${this.signature(payload, url)}`;
      }
      selectedSource(source);
      diagnostic("info", "source.selected", {
        selectedSource: source,
        total: body.total,
        comments: body.comments.length,
        page,
        minComments: this.minComments,
        comparedCount,
        reason: selected
          ? "cursor_pinned"
          : this.minComments === 0
            ? "first_nonempty"
            : (comparedCount ?? 0) >= this.minComments
              ? "minimum_reached"
              : "best_available",
      });
      this.log(`Comment source: ${source} selected`);
      if (legacy) {
        const seen = new Set<string>();
        const comments = [
          ...(Array.isArray(body.hotComments) ? body.hotComments : []),
          ...body.comments,
        ].filter((c) => {
          const id = String(c.commentId);
          if (seen.has(id)) return false;
          seen.add(id);
          return true;
        });
        return json(200, {
          code: 200,
          msg: "success",
          source,
          body: comments.map((c) => ({
            nick: c.user?.nickname ?? "",
            avatarurl: c.user?.avatarUrl ?? "",
            content: c.content ?? "",
            praiseNum: c.likedCount ?? 0,
            createTime: Math.trunc((c.time ?? 0) / 1000),
            commentId: String(c.commentId),
            type: 2,
          })),
        });
      }
      return json(status, { ...body, source });
    };
    const total = (value: unknown): number | null => {
      if (
        typeof value !== "number" &&
        !(typeof value === "string" && /^\d+$/.test(value.trim()))
      )
        return null;
      const n = Number(value);
      return Number.isSafeInteger(n) && n >= 0 ? n : null;
    };
    const warmed = new Set<CommentSource>();
    let warmController: AbortController | undefined;
    const stopPrefetch = () => warmController?.abort();
    const prefetchNext = (source: CommentSource) => {
      if (!this.prefetchEnabled || selected || request.signal.aborted) return;
      const next = this.order
        .slice(this.order.indexOf(source) + 1)
        .find(supported);
      if (!next || warmed.has(next)) return;
      const backend = this.backends.get(next)!;
      if (!backend.prefetch) return;
      warmed.add(next);
      stopPrefetch();
      const controller = new AbortController();
      warmController = controller;
      const signal = AbortSignal.any([request.signal, controller.signal]);
      // Only the active source can trigger a single next-source warmup. A warmup cannot recurse.
      void Promise.resolve()
        .then(async () => {
          if (signal.aborted) return;
          this.log(`Comment source: ${next} prefetch`);
          await withLogContext(
            { source: next, phase: "prefetch" },
            async () => {
              diagnostic("debug", "source.prefetch_started");
              await backend.prefetch!(requestFor(next), signal);
              diagnostic("debug", "source.prefetch_completed");
            },
          );
        })
        .catch((error) =>
          diagnostic("debug", "source.prefetch_stopped", {
            targetSource: next,
            ...errorFields(error),
          }),
        );
    };
    request.signal.addEventListener("abort", stopPrefetch, { once: true });
    try {
      let error: Response | undefined,
        unsupported: Response | undefined,
        empty = false;
      let best:
        | { source: CommentSource; status: number; body: any; count: number }
        | undefined;
      for (const source of selected ? [selected] : this.order) {
        if (
          !legacy &&
          source === "kugou" &&
          url.searchParams.get("sort") === "latest"
        ) {
          const unavailable = json(501, {
            error: "This comment source does not support latest sorting",
          });
          if (selected) return unavailable;
          unsupported ??= unavailable;
          diagnostic("info", "source.skipped", {
            targetSource: source,
            reason: "unsupported_sort",
            sort: "latest",
          });
          this.log("Comment source: kugou latest sorting unavailable");
          continue;
        }
        if (clientSignal.aborted)
          return json(499, { error: "Request cancelled" });
        if (elapsed.expired) break;
        let response: Response;
        const sourceStarted = performance.now();
        try {
          response = await within(
            withLogContext({ source, phase: "query" }, async () => {
              diagnostic("debug", "source.started", {
                minComments: this.minComments,
              });
              return this.backends
                .get(source)!
                .fetch(requestFor(source), () => prefetchNext(source));
            }),
            elapsed.remaining,
            request.signal,
          );
        } catch (error) {
          exhausted = error instanceof DeadlineError || elapsed.expired;
          diagnostic("warn", "source.failed", {
            targetSource: source,
            ...errorFields(error),
          });
          response = json(exhausted ? 504 : 502, {
            error: "Comment source request failed",
          });
        }
        if (clientSignal.aborted)
          return json(499, { error: "Request cancelled" });
        if (exhausted || elapsed.expired) break;
        const body = await within(
          response
            .clone()
            .json()
            .catch(() => null),
          elapsed.remaining,
          request.signal,
        ).catch((error) => {
          exhausted = error instanceof DeadlineError || elapsed.expired;
          return null;
        });
        if (clientSignal.aborted)
          return json(499, { error: "Request cancelled" });
        if (exhausted || elapsed.expired) break;
        if (response.status === 400 || response.status === 403) return response;
        if (!response.ok || !body || !Array.isArray(body.comments)) {
          const failure = response.ok
            ? json(502, { error: "Invalid comment source response" })
            : response;
          if (selected) return failure;
          error ??= failure;
          diagnostic("warn", "source.unavailable", {
            targetSource: source,
            status: failure.status,
            durationMs: Math.round(performance.now() - sourceStarted),
          });
          this.log(`Comment source: ${source} unavailable`);
          continue;
        }
        diagnostic("info", "source.result", {
          targetSource: source,
          status: response.status,
          durationMs: Math.round(performance.now() - sourceStarted),
          comments: body.comments.length,
          listTotal: body.total,
          overallTotal: total(
            response.headers.get("x-review-api-total-comments"),
          ),
        });
        const hasComments =
          body.comments.length > 0 ||
          (Array.isArray(body.hotComments) && body.hotComments.length > 0);
        if (!hasComments && !selected) {
          empty = true;
          this.log(`Comment source: ${source} empty`);
          continue;
        }
        const visible = new Set(
          [
            ...body.comments,
            ...(Array.isArray(body.hotComments) ? body.hotComments : []),
          ].map((comment, index) =>
            comment?.commentId == null
              ? `missing-${index}`
              : `id-${String(comment.commentId)}`,
          ),
        ).size;
        const count = Math.max(
          visible,
          total(response.headers.get("x-review-api-total-comments")) ?? 0,
          total(body.total) ?? 0,
        );
        if (selected) return reply(source, response.status, body);
        if (count >= this.minComments)
          return reply(source, response.status, body, count);
        if (!best || count > best.count)
          best = { source, status: response.status, body, count };
        diagnostic("info", "source.below_minimum", {
          targetSource: source,
          count,
          minComments: this.minComments,
        });
        this.log(
          `Comment source: ${source} below minimum count=${count} minimum=${this.minComments}`,
        );
      }
      const timedOut = exhausted || elapsed.expired;
      if (timedOut)
        diagnostic("warn", "query.timeout", {
          scope: "total",
          timeoutMs: this.totalTimeoutMs,
        });
      if (best) {
        diagnostic("info", "source.best_available", {
          selectedSource: best.source,
          count: best.count,
          minComments: this.minComments,
          partialFailure: !!error || timedOut,
        });
        return reply(best.source, best.status, best.body, best.count);
      }
      if (timedOut) {
        return json(504, { error: "Comment request deadline exceeded" });
      }
      // An empty source cannot prove that a failed source has no comments.
      if (error) return error;
      if (empty)
        return json(
          200,
          legacy
            ? { code: 200, msg: "success", body: [], source: null }
            : { comments: [], total: 0, hasMore: false, source: null },
        );
      return unsupported ?? json(502, { error: "No comment source available" });
    } finally {
      request.signal.removeEventListener("abort", stopPrefetch);
      stopPrefetch();
    }
  }
}
