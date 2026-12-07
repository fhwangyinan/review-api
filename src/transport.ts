import { diagnostic, errorFields, requestId } from "./logging.js";
import { UpstreamCache } from "./upstream-cache.js";
import { defaultTimeouts } from "./timeouts.js";

export interface UpstreamResponse {
  code: number;
  body: any;
}
export interface Transport {
  request(
    path: string,
    params: Record<string, string>,
    signal: AbortSignal,
  ): Promise<UpstreamResponse>;
}
export class DeadlineError extends Error {
  constructor() {
    super("Comment request deadline exceeded");
    this.name = "DeadlineError";
  }
}
export class Deadline {
  readonly end: number;
  constructor(
    milliseconds: number = defaultTimeouts.sourceTimeoutMs,
    readonly signal?: AbortSignal,
  ) {
    this.end = performance.now() + milliseconds;
  }
  get remaining() {
    return this.signal?.aborted ? 0 : Math.max(0, this.end - performance.now());
  }
  get expired() {
    return this.remaining <= 0;
  }
}
export async function within<T>(
  work: Promise<T>,
  milliseconds: number,
  signal?: AbortSignal,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        abort = () => reject(signal?.reason);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
        else if (milliseconds <= 0) reject(new DeadlineError());
        else
          timer = setTimeout(
            () => reject(new DeadlineError()),
            Math.ceil(milliseconds),
          );
      }),
      work,
    ]);
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
  }
}
export class ApiEnhancedTransport implements Transport {
  private readonly cache = new UpstreamCache();
  private readonly pending = new Map<
    string,
    {
      controller: AbortController;
      ownerRequestId: string | undefined;
      users: number;
      work: Promise<UpstreamResponse>;
    }
  >();
  constructor(
    readonly baseUrl: string,
    readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {
    const url = new URL(baseUrl);
    if (!["http:", "https:"].includes(url.protocol))
      throw new TypeError("WYY_API_BASE_URL must be an HTTP(S) URL");
  }
  async request(
    path: string,
    params: Record<string, string>,
    signal: AbortSignal,
  ): Promise<UpstreamResponse> {
    signal.throwIfAborted();
    const key = this.cache.key(path, params);
    const hit = key === undefined ? undefined : this.cache.get(key);
    if (hit !== undefined) {
      diagnostic("debug", "upstream.cache_hit", { path });
      return hit;
    }
    if (key === undefined) return this.load(path, params, signal);
    let entry = this.pending.get(key);
    if (!entry) {
      const controller = new AbortController();
      const next = {
        controller,
        ownerRequestId: requestId(),
        users: 0,
        work: Promise.resolve().then(() =>
          this.load(path, params, controller.signal, key),
        ),
      };
      next.work = next.work.finally(() => {
        if (this.pending.get(key) === next) this.pending.delete(key);
      });
      entry = next;
      this.pending.set(key, entry);
    }
    if (entry.users)
      diagnostic("debug", "upstream.shared", {
        path,
        ownerRequestId: entry.ownerRequestId,
      });
    entry.users++;
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    try {
      return structuredClone(await Promise.race([entry.work, cancelled]));
    } finally {
      signal.removeEventListener("abort", abort);
      if (--entry.users === 0 && this.pending.get(key) === entry) {
        this.pending.delete(key);
        entry.controller.abort();
      }
    }
  }
  private async load(
    path: string,
    params: Record<string, string>,
    signal: AbortSignal,
    key?: string,
  ): Promise<UpstreamResponse> {
    signal.throwIfAborted();
    const url = new URL(this.baseUrl.replace(/\/+$/, "") + path);
    url.search = new URLSearchParams(params).toString();
    const started = performance.now();
    let response: Response;
    try {
      response = await this.fetcher(url, {
        signal,
        headers: { "User-Agent": "music-review-api" },
      });
      diagnostic(response.ok ? "debug" : "warn", "upstream.response", {
        path,
        status: response.status,
        durationMs: Math.round(performance.now() - started),
      });
    } catch (error) {
      diagnostic("warn", "upstream.failed", {
        path,
        ...errorFields(error),
        durationMs: Math.round(performance.now() - started),
      });
      throw error;
    }
    const text = await response.text();
    signal.throwIfAborted();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    const result = { code: response.status, body };
    if (key !== undefined)
      this.cache.put(key, path, params, result, text, response.headers);
    return result;
  }
}
export function remember<K, V>(
  map: Map<K, { value: V; expires: number }>,
  key: K,
  value: V,
  ttl: number,
  max: number,
) {
  if (map.size >= max) map.delete(map.keys().next().value!);
  map.set(key, { value, expires: Date.now() + ttl });
}
export function cached<K, V>(
  map: Map<K, { value: V; expires: number }>,
  key: K,
): V | undefined {
  const item = map.get(key);
  map.delete(key);
  if (item && item.expires > Date.now()) {
    map.set(key, item);
    return item.value;
  }
  return undefined;
}
