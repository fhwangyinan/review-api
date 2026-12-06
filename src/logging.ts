import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";
export interface LogOptions {
  level: LogLevel;
  format: "text" | "json";
  query: boolean;
}
export interface LogRecord {
  time: string;
  level: Exclude<LogLevel, "silent">;
  event: string;
  [key: string]: unknown;
}
const ranks = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
export function logOptions(
  env: Record<string, string | undefined>,
): LogOptions {
  const level = env.REVIEW_API_LOG_LEVEL?.trim().toLowerCase() || "info";
  const format = env.REVIEW_API_LOG_FORMAT?.trim().toLowerCase() || "text";
  if (!Object.hasOwn(ranks, level))
    throw new TypeError("Invalid REVIEW_API_LOG_LEVEL");
  if (!["text", "json"].includes(format))
    throw new TypeError("Invalid REVIEW_API_LOG_FORMAT");
  return {
    level: level as LogLevel,
    format: format as "text" | "json",
    query: !["false", "0", "off", "no"].includes(
      env.REVIEW_API_LOG_QUERY?.trim().toLowerCase() ?? "",
    ),
  };
}
const sensitive =
  /token|password|authorization|cookie|secret|signature|cursor|api[_-]?key/i;
const metadata =
  /^(?:title|artist|album|keywords|query|name|titles|artists|albums)$/i;
function clean(value: unknown, query: boolean, depth = 0): unknown {
  if (typeof value === "string")
    return value
      .replace(/https?:\/\/[^\s<>"']+/gi, "[url]")
      .replace(
        /(?:bearer\s+\S+|(?:token|password|authorization|cookie|secret|signature|cursor|api[_-]?key)\s*[:=]\s*[^\s,;]+)/gi,
        "[redacted]",
      )
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .slice(0, 350);
  if (value === null || typeof value === "boolean" || typeof value === "number")
    return value;
  if (depth >= 4) return "[truncated]";
  if (Array.isArray(value))
    return value.slice(0, 5).map((v) => clean(v, query, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 24)
        .filter(
          ([key]) => !sensitive.test(key) && (query || !metadata.test(key)),
        )
        .map(([key, v]) => [key, clean(v, query, depth + 1)]),
    );
  return undefined;
}
export class Logger {
  constructor(
    readonly options: LogOptions,
    private readonly sink?: (line: string, record: LogRecord) => void,
  ) {}
  enabled(level: Exclude<LogLevel, "silent">) {
    return ranks[level] >= ranks[this.options.level];
  }
  write(
    level: Exclude<LogLevel, "silent">,
    event: string,
    fields: Record<string, unknown> = {},
  ) {
    if (!this.enabled(level)) return;
    let safe = clean(fields, this.options.query) as Record<string, unknown>;
    if (JSON.stringify(safe).length > 8000)
      safe = {
        requestId: safe.requestId,
        source: safe.source,
        fieldsTruncated: true,
      };
    const record: LogRecord = {
      ...safe,
      time: new Date().toISOString(),
      level,
      event,
    };
    const { message, ...rest } = safe;
    const line =
      this.options.format === "json"
        ? JSON.stringify(record)
        : `${record.time} ${level.toUpperCase()} ${event}${message ? " " + String(message) : ""} ${JSON.stringify(rest)}`;
    // Logging must not change the outcome of a music request.
    try {
      if (this.sink) this.sink(line, record);
      else {
        const output = this.options.format === "json" ? record : line;
        if (level === "error") console.error(output);
        else if (level === "warn") console.warn(output);
        else console.log(output);
      }
    } catch {}
  }
}
interface Context {
  logger?: Logger;
  request: {
    id: string;
    lines: number;
    truncated: boolean;
    selectedSource?: string;
  };
  source?: string;
  phase?: string;
}
const storage = new AsyncLocalStorage<Context>();
export const requestId = () => storage.getStore()?.request.id;
export function withLogContext<T>(
  fields: { source?: string; phase?: string },
  work: () => T,
): T {
  const current = storage.getStore();
  return current ? storage.run({ ...current, ...fields }, work) : work();
}
export function bindLogContext<T extends (...args: any[]) => any>(work: T): T {
  const current = storage.getStore();
  return ((...args: Parameters<T>) =>
    current ? storage.run(current, () => work(...args)) : work(...args)) as T;
}
export const debugEnabled = () =>
  storage.getStore()?.logger?.enabled("debug") ?? false;
export function diagnostic(
  level: Exclude<LogLevel, "silent">,
  event: string,
  fields: Record<string, unknown> = {},
) {
  const context = storage.getStore();
  if (!context?.logger?.enabled(level)) return;
  if (
    context.request.lines >= 149 &&
    event !== "request.completed" &&
    event !== "request.failed"
  ) {
    if (!context.request.truncated) {
      context.request.truncated = true;
      context.logger.write("warn", "log.truncated", {
        requestId: context.request.id,
        limit: 150,
      });
    }
    return;
  }
  context.request.lines++;
  context.logger.write(level, event, {
    ...fields,
    requestId: context.request.id,
    ...(context.source ? { source: context.source } : {}),
    ...(context.phase ? { phase: context.phase } : {}),
  });
}
export function selectedSource(source: string) {
  const c = storage.getStore();
  if (c) c.request.selectedSource = source;
}
export function errorFields(error: unknown) {
  const name = error instanceof Error ? error.name : "UnknownError";
  const cause =
    error && typeof error === "object" ? (error as any).cause : null;
  const raw = (error as any)?.code ?? cause?.code;
  const safeReason =
    error instanceof Error &&
    /^(?:Invalid REVIEW_API_[A-Z_]+|Missing upstream URL for (?:netease|qq|kugou)|Missing upstream configuration|WYY_API_BASE_URL must be an HTTP\(S\) URL)$/.test(
      error.message,
    )
      ? error.message
      : undefined;
  return {
    ...(safeReason ? { reason: safeReason } : {}),
    errorType: /^[A-Za-z][A-Za-z0-9_]{0,50}$/.test(name) ? name : "Error",
    ...(typeof raw === "string" && /^[A-Z_0-9]{1,40}$/.test(raw)
      ? { errorCode: raw }
      : {}),
  };
}
export async function logRequest(
  logger: Logger | undefined,
  request: Request,
  source: string | undefined,
  work: () => Promise<Response>,
): Promise<Response> {
  if (storage.getStore()) return work();
  const context: Context = {
    logger,
    request: { id: randomUUID(), lines: 0, truncated: false },
    source,
  };
  return storage.run(context, async () => {
    const started = performance.now(),
      url = new URL(request.url),
      p = url.searchParams;
    diagnostic("info", "request.started", {
      method: request.method,
      path: ["/", "/comments"].includes(url.pathname)
        ? url.pathname
        : "[other]",
      title: p.get("title") ?? p.get("song_name"),
      artist: p.get("artist") ?? p.get("singer_name"),
      album: p.get("album") ?? p.get("album_name"),
      duration: p.get("duration"),
      sort: p.get("sort") ?? "hot",
      page: p.get("page") ?? "1",
      limit: p.get("limit") ?? "20",
      continuation: p.has("cursor"),
    });
    try {
      const result = await work();
      diagnostic(
        result.status >= 500 ? "error" : result.status >= 400 ? "warn" : "info",
        "request.completed",
        {
          status: result.status,
          durationMs: Math.round(performance.now() - started),
          selectedSource: context.request.selectedSource,
          cancelled: request.signal.aborted,
        },
      );
      const headers = new Headers(result.headers);
      headers.set("X-Request-ID", context.request.id);
      headers.set(
        "Access-Control-Expose-Headers",
        [headers.get("Access-Control-Expose-Headers"), "X-Request-ID"]
          .filter(Boolean)
          .join(", "),
      );
      return new Response(result.body, {
        status: result.status,
        statusText: result.statusText,
        headers,
      });
    } catch (error) {
      diagnostic("error", "request.failed", {
        ...errorFields(error),
        durationMs: Math.round(performance.now() - started),
      });
      throw error;
    }
  });
}
