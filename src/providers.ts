import { diagnostic, errorFields } from "./logging.js";
import {
  ApiEnhancedTransport,
  cached,
  remember,
  type Transport,
  type UpstreamResponse,
} from "./transport.js";
import { isMap, names, catalogText, nfkc, Name } from "./names.js";
import type { CommentSource } from "./source-router.js";

const positive = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const text = (value: unknown) => (typeof value === "string" ? value : "");
const number = (value: unknown) =>
  Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : 0;
const rows = (value: unknown): Record<string, any>[] =>
  Array.isArray(value) ? value.filter(isMap) : [];
const noError = (value: unknown) =>
  value == null ||
  ((typeof value === "number" ||
    (typeof value === "string" && value.trim() !== "")) &&
    Number.isFinite(Number(value)) &&
    Number(value) === 0);
function titleWithSuffix(name: string, value: string) {
  const suffix = nfkc(catalogText(value));
  if (!suffix) return name;
  const wrapped = /^(?:\((.*)\)|\[(.*)\]|【(.*)】)$/.exec(suffix);
  const label = (
    wrapped?.slice(1).find((part) => part !== undefined) ?? suffix
  ).trim();
  if (!label) return name;
  const tail =
    /(?:\(([^()]*)\)|\[([^\[\]]*)\]|【([^】]*)】|\s[-–—]\s+(.+))\s*$/.exec(
      nfkc(name),
    );
  const existing = tail?.slice(1).find((part) => part !== undefined);
  return existing !== undefined &&
    new Name(existing).matches(new Name(label)) >= 2
    ? name
    : `${name} (${label})`;
}

/** Adapt independent HTTP upstreams to the existing matcher contract, one isolated instance per source. */
export class ProviderTransport implements Transport {
  private readonly transport: ApiEnhancedTransport;
  private readonly tracks = new Map<
    number,
    { value: Record<string, any>; expires: number }
  >();
  constructor(
    readonly source: Exclude<CommentSource, "netease">,
    readonly endpoint: string,
    readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {
    const prefix = new URL(endpoint).pathname.replace(/\/+$/, "");
    this.transport = new ApiEnhancedTransport(endpoint, async (input, init) => {
      const url = new URL(String(input));
      return this.adapt(
        url.pathname.slice(prefix.length),
        Object.fromEntries(url.searchParams),
        init?.signal ?? undefined,
      );
    });
  }
  request(
    path: string,
    params: Record<string, string>,
    signal: AbortSignal,
  ): Promise<UpstreamResponse> {
    return this.transport.request(
      path === "/cloudsearch" ? "/search" : path,
      params,
      signal,
    );
  }
  /** A separate total is needed because hot-list totals can describe only the hot pool. */
  async commentCount(id: number, signal: AbortSignal): Promise<number | null> {
    if (this.source !== "qq") return null;
    try {
      const response = await this.request(
        "/comment/count",
        { id: String(id) },
        signal,
      );
      return response.code === 200 && response.body?.code === 200
        ? response.body.count
        : null;
    } catch {
      return null;
    }
  }
  private async read(
    path: string,
    params: Record<string, string>,
    signal?: AbortSignal | null,
  ) {
    const url = new URL(this.endpoint.replace(/\/+$/, "") + path);
    url.search = new URLSearchParams(params).toString();
    const started = performance.now();
    let response: Response | undefined;
    try {
      response = await this.fetcher(url, {
        signal,
        headers: { "User-Agent": "music-review-api" },
      });
      const body: unknown = await response.json();
      const businessOk =
        isMap(body) &&
        (this.source === "qq"
          ? body.code === 200
          : body.status === 1 &&
            noError(body.error_code) &&
            noError(body.err_code));
      diagnostic(
        response.ok && businessOk ? "debug" : "warn",
        "provider.response",
        {
          provider: this.source,
          path,
          status: response.status,
          durationMs: Math.round(performance.now() - started),
          businessCode: isMap(body)
            ? [body.code, body.error_code, body.err_code].find(
                (value) => typeof value === "number",
              )
            : undefined,
          businessValid: businessOk,
        },
      );
      return { response, body };
    } catch (error) {
      diagnostic("warn", "provider.failed", {
        provider: this.source,
        path,
        status: response?.status,
        failureKind: response ? "invalid_json" : "network_error",
        ...errorFields(error),
        durationMs: Math.round(performance.now() - started),
      });
      throw error;
    }
  }
  private track(item: Record<string, any>): Record<string, any> | null {
    const qq = this.source === "qq",
      id = positive(qq ? item.id : item.MixSongID);
    if (id === null) return null;
    const name = qq
      ? catalogText(text(item.title)) || catalogText(text(item.name))
      : catalogText(text(item.SongName));
    if (!name) return null;
    const suffix = qq ? "" : text(item.Suffix);
    const artists = rows(qq ? item.singer : item.Singers).map((a) => ({
      id: positive(a.id) ?? undefined,
      name: catalogText(text(a.name)) || catalogText(text(a.title)),
      alias: [...new Set([...names(a), catalogText(text(a.title))])].filter(
        (t) => t && t !== catalogText(text(a.name)),
      ),
    }));
    if (
      artists.every((artist) => !artist.name && !artist.alias.length) &&
      !qq &&
      text(item.SingerName)
    ) {
      const previous = artists.splice(0);
      const fallback = catalogText(text(item.SingerName))
        .split("、")
        .map((name) => name.trim())
        .filter(Boolean);
      const ids =
        Array.isArray(item.SingerId) && item.SingerId.length === fallback.length
          ? item.SingerId
          : [];
      artists.push(
        ...fallback.map((name, index) => ({
          id:
            previous.length === fallback.length
              ? previous[index].id
              : (positive(ids[index]) ?? undefined),
          name,
          alias: [],
        })),
      );
    }
    const duration = Number(qq ? item.interval : item.Duration);
    return {
      id,
      name: titleWithSuffix(name, suffix),
      alias: names({ ...item, name: undefined }),
      ar: artists,
      al: {
        id: positive(qq ? item.album?.id : item.AlbumID) ?? 0,
        name: qq
          ? catalogText(text(item.album?.title)) ||
            catalogText(text(item.album?.name))
          : catalogText(text(item.AlbumName)),
      },
      ...(Number.isFinite(duration) && duration > 0
        ? { dt: duration * 1000 }
        : {}),
    };
  }
  private async adapt(
    path: string,
    params: Record<string, string>,
    signal?: AbortSignal | null,
  ): Promise<Response> {
    const json = (body: unknown, headers?: Headers) =>
      Response.json(body, {
        headers: headers
          ? {
              "Cache-Control": headers.get("cache-control") ?? "",
              Age: headers.get("age") ?? "0",
            }
          : undefined,
      });
    if (["/search", "/cloudsearch"].includes(path)) {
      if (params.type === "100" || params.type === "10")
        return json({ code: 200, result: { artists: [], albums: [] } });
      const { response, body } = await this.read(
        "/search",
        this.source === "qq"
          ? { keyword: params.keywords, type: "song", page: "1", limit: "24" }
          : {
              keywords: params.keywords,
              type: "song",
              page: "1",
              pagesize: "24",
            },
        signal,
      );
      const native = isMap(body)
        ? this.source === "qq"
          ? body.items
          : body.data?.lists
        : null;
      if (
        !response.ok ||
        !isMap(body) ||
        (this.source === "qq"
          ? body.code !== 200
          : body.status !== 1 || !noError(body.error_code)) ||
        !Array.isArray(native)
      )
        return Response.json(
          { error: "Invalid upstream search response" },
          { status: response.ok ? 502 : response.status },
        );
      const songs = rows(native)
        .map((row) => this.track(row))
        .filter((row): row is Record<string, any> => row !== null);
      for (const song of songs)
        remember(this.tracks, song.id, song, 120000, 512);
      return json(
        { code: 200, result: { songs, songCount: songs.length } },
        response.headers,
      );
    }
    if (path === "/song/detail")
      return json({
        code: 200,
        songs: params.ids
          .split(",")
          .map((id) => cached(this.tracks, Number(id)))
          .filter(Boolean),
      });
    if (path === "/comment/count" && this.source === "qq") {
      const { response, body } = await this.read(
        path,
        { id: params.id },
        signal,
      );
      if (
        !response.ok ||
        !isMap(body) ||
        body.code !== 200 ||
        !Number.isSafeInteger(body.count) ||
        body.count < 0
      )
        return Response.json(
          { error: "Invalid upstream comment count" },
          { status: response.ok ? 502 : response.status },
        );
      return json({ code: 200, count: body.count }, response.headers);
    }
    // These optional catalog capabilities are not provided by this adapter. Do not issue unsupported requests.
    if (!["/comment/new", "/comment/music"].includes(path))
      return json({ code: 200, hotSongs: [], songs: [], hotAlbums: [] });
    const latest = params.sortType === "3",
      page = Number(params.pageNo ?? 1),
      limit = Math.min(
        this.source === "qq" ? 50 : 100,
        Number(params.pageSize ?? 20),
      );
    if (latest && this.source === "kugou")
      return Response.json(
        { error: "Latest comment sorting is not supported by this upstream" },
        { status: 501 },
      );
    const { response, body } = await this.read(
      this.source === "qq"
        ? latest
          ? "/comment/new"
          : "/comment/hot"
        : "/comment/music",
      this.source === "qq"
        ? {
            id: params.id,
            limit: String(limit),
            offset: String((page - 1) * limit),
            ...(params.cursor ? { cursor: params.cursor } : {}),
          }
        : { mixsongid: params.id, page: String(page), pagesize: String(limit) },
      signal,
    );
    const qq = this.source === "qq";
    if (
      qq &&
      response.status === 422 &&
      isMap(body) &&
      body.errorKey === "resource.not-found"
    )
      return json(
        {
          code: 200,
          data: { comments: [], totalCount: 0, hasMore: false },
          total: 0,
          comments: [],
          hotComments: [],
        },
        response.headers,
      );
    if (
      !response.ok ||
      !isMap(body) ||
      (qq
        ? body.code !== 200 || !Array.isArray(body.comments)
        : body.status !== 1 ||
          !noError(body.err_code) ||
          !Array.isArray(body.list))
    )
      return Response.json(
        { error: "Invalid upstream comment response" },
        { status: response.ok ? 502 : response.status },
      );
    const native = rows(qq ? body.comments : body.list);
    const seen = new Set<string>();
    const comments = native
      .filter(
        (c) =>
          (typeof c.id === "string" || typeof c.id === "number") &&
          String(c.id) &&
          typeof c.content === "string",
      )
      .filter((c) => {
        const id = String(c.id);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .map((c) => ({
        commentId: String(c.id),
        content: c.content,
        user: {
          nickname: text(qq ? c.nick : c.user_name),
          avatarUrl: text(qq ? c.avatar : c.user_pic),
        },
        likedCount: number(
          qq ? c.praiseCount : (c.like?.count ?? c.like?.likenum),
        ),
        time: qq ? number(c.time) * 1000 : kugouTime(c.addtime),
        beReplied: [],
      }));
    if (native.length && !comments.length)
      return Response.json(
        { error: "Malformed upstream comments" },
        { status: 502 },
      );
    const next = qq
      ? text(body.nextCursor) || text(native.at(-1)?.seqNo)
      : String(page + 1);
    const hasMore =
      comments.length > 0 &&
      (qq
        ? body.more === true && !!next && next !== params.cursor
        : number(body.maxPage) > page &&
          (body.current_page == null || number(body.current_page) === page));
    const total = number(qq ? body.total : body.count);
    return json(
      {
        code: 200,
        data: {
          comments,
          totalCount: total,
          hasMore,
          cursor: hasMore ? next : null,
        },
        total,
        comments,
        hotComments: [],
      },
      response.headers,
    );
  }
}

/** The upstream uses China local time without an offset. Keep timestamps independent of server timezone. */
export function kugouTime(value: unknown): number {
  const raw = text(value);
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) return 0;
  const parsed = Date.parse(raw.replace(" ", "T") + "+08:00");
  return Number.isFinite(parsed) ? parsed : 0;
}
