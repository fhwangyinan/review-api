import { UpstreamCache } from "./upstream-cache.js";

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
  constructor(milliseconds = 10000) {
    this.end = performance.now() + milliseconds;
  }
  get remaining() {
    return Math.max(0, this.end - performance.now());
  }
  get expired() {
    return this.remaining <= 0;
  }
}
export async function within<T>(
  work: Promise<T>,
  milliseconds: number,
): Promise<T> {
  if (milliseconds <= 0) throw new DeadlineError();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DeadlineError()), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export class ApiEnhancedTransport implements Transport {
  private readonly cache = new UpstreamCache();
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
    if (hit !== undefined) return hit;
    const url = new URL(this.baseUrl.replace(/\/+$/, "") + path);
    url.search = new URLSearchParams(params).toString();
    const response = await this.fetcher(url, {
      signal,
      headers: { "User-Agent": "music-review-api/1.3.5" },
    });
    const text = await response.text();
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
