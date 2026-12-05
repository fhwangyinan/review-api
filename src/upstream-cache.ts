import type { UpstreamResponse } from "./transport.js";

// Cache only public read endpoints used by the matching service. Keep raw JSON
// so a caller cannot mutate a response that a later request will receive.
const encoder = new TextEncoder();
function lifetime(path: string, params: Record<string, string>, body: any) {
  if (!body || typeof body !== "object" || body.code !== 200) return 0;
  let rows: unknown,
    extra: unknown,
    ttl = 60000;
  switch (path) {
    case "/search":
    case "/cloudsearch":
      rows =
        body.result?.[
          params.type === "100"
            ? "artists"
            : params.type === "10"
              ? "albums"
              : "songs"
        ];
      break;
    case "/song/detail":
    case "/album":
    case "/artist/songs":
      rows = body.songs;
      break;
    case "/artists":
      rows = body.hotSongs;
      break;
    case "/artist/album":
      rows = body.hotAlbums;
      break;
    case "/comment/new":
      rows = body.data?.comments;
      extra = body.data?.hotComments;
      ttl = params.sortType === "3" ? 15000 : 60000;
      break;
    case "/comment/count":
      return Number.isSafeInteger(body.count) && body.count >= 0
        ? body.count > 0
          ? 60000
          : 5000
        : 0;
    case "/comment/music":
      rows = body.comments;
      extra = body.hotComments;
      break;
    default:
      return 0;
  }
  if (!Array.isArray(rows) || (extra !== undefined && !Array.isArray(extra)))
    return 0;
  return rows.length || (Array.isArray(extra) && extra.length) ? ttl : 5000;
}

export class UpstreamCache {
  private entries = new Map<string, { json: string; expires: number }>();
  key(path: string, params: Record<string, string>): string | undefined {
    if (
      ![
        "/search",
        "/cloudsearch",
        "/song/detail",
        "/album",
        "/artists",
        "/artist/album",
        "/artist/songs",
        "/comment/new",
        "/comment/music",
        "/comment/count",
      ].includes(path)
    )
      return undefined;
    if (
      Object.keys(params).some((key) =>
        ["cookie", "token", "authorization", "timestamp"].includes(
          key.toLowerCase(),
        ),
      )
    )
      return undefined;
    const key = JSON.stringify([
      path,
      Object.entries(params).sort(([a], [b]) => a.localeCompare(b)),
    ]);
    return encoder.encode(key).byteLength <= 2048 ? key : undefined;
  }
  get(key: string): UpstreamResponse | undefined {
    const entry = this.entries.get(key);
    this.entries.delete(key);
    if (!entry || entry.expires <= Date.now()) return undefined;
    this.entries.set(key, entry);
    return { code: 200, body: JSON.parse(entry.json) };
  }
  put(
    key: string,
    path: string,
    params: Record<string, string>,
    response: UpstreamResponse,
    json: string,
    headers: Headers,
  ) {
    if (response.code !== 200) return;
    const directives = headers.get("cache-control") ?? "";
    if (/(?:^|,)\s*(?:no-store|no-cache|private)(?:\s|,|=|$)/i.test(directives))
      return;
    let ttl = lifetime(path, params, response.body);
    const age = Math.max(0, Number(headers.get("age")) || 0);
    for (const match of directives.matchAll(
      /(?:^|,)\s*(?:s-maxage|max-age)\s*=\s*"?(\d+)"?/gi,
    ))
      ttl = Math.min(ttl, Math.max(0, Number(match[1]) - age) * 1000);
    if (ttl <= 0 || encoder.encode(json).byteLength > 128 * 1024) return;
    this.entries.delete(key);
    while (this.entries.size >= 64)
      this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(key, { json, expires: Date.now() + ttl });
  }
}
