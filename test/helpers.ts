import type { Transport, UpstreamResponse } from "../src/index.js";
export class FixtureTransport implements Transport {
  readonly calls: { path: string; query: Record<string, string> }[] = [];
  constructor(public state: Record<string, any>) {}
  async request(
    path: string,
    query: Record<string, string>,
    signal: AbortSignal,
  ): Promise<UpstreamResponse> {
    this.calls.push({ path, query });
    const s = this.state,
      delay = s.routeDelays?.[path];
    if (delay)
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        const abort = () => {
            clearTimeout(timer);
            reject(signal.reason);
          },
          timer = setTimeout(() => {
            signal.removeEventListener("abort", abort);
            resolve();
          }, delay);
        signal.addEventListener("abort", abort, { once: true });
      });
    if (query.type === "100" || query.type === "10")
      return {
        code: 200,
        body: {
          code: 200,
          result:
            query.type === "100"
              ? { artists: s.catalogArtists ?? [] }
              : { albums: s.catalogAlbums ?? [] },
        },
      };
    if (path === "/search" || path === "/cloudsearch")
      return {
        code: 200,
        body: {
          code: 200,
          result: {
            songs:
              s.tracksByKeyword?.[query.keywords] ??
              (path === "/search"
                ? s.searchTracks
                : query.keywords.includes("(Radio Edit)")
                  ? s.radioTracks
                  : s.cloudTracks) ??
              [],
          },
        },
      };
    if (path === "/song/detail") {
      const code = s.detailStatus ?? 200;
      return {
        code,
        body: {
          code,
          songs: (s.detailTracks ?? []).filter((song: any) =>
            query.ids.split(",").includes(String(song.id)),
          ),
        },
      };
    }
    if (path === "/artist/album")
      return {
        code: 200,
        body: { code: 200, hotAlbums: s.artistAlbums ?? [] },
      };
    if (path === "/artists") {
      const code = s.artistStatuses?.[query.id] ?? 200;
      return {
        code,
        body: {
          code,
          hotSongs: s.artistTracksById?.[query.id] ?? s.artistTracks ?? [],
        },
      };
    }
    if (path === "/artist/songs")
      return {
        code: 200,
        body: { code: 200, songs: s.artistSongTracks ?? [] },
      };
    if (path === "/album") {
      const code = s.releaseStatuses?.[query.id] ?? 200;
      return {
        code,
        body: {
          code,
          songs: s.releaseTracks?.[query.id] ?? [],
          ...(s.releaseMetadata?.[query.id]
            ? { album: s.releaseMetadata[query.id] }
            : {}),
        },
      };
    }
    if (path === "/comment/music")
      return { code: 200, body: { code: 200, total: 2, ...s.commentPage } };
    if (path === "/comment/new") {
      const code =
          query.pageSize === "1"
            ? (s.commentStatus ?? 200)
            : (s.commentPageStatuses?.[query.id] ?? s.commentStatus ?? 200),
        total = s.commentTotals?.[query.id];
      return {
        code,
        body: {
          code,
          data: {
            ...s.commentPage,
            ...(total !== undefined ? { totalCount: total } : {}),
            ...(total === 0 ? { comments: [] } : {}),
          },
        },
      };
    }
    return { code: 404, body: { code: 404 } };
  }
}
export const sample = (
  id: number,
  title = "Signal",
  artist = "Artist",
  ms = 200000,
) => ({
  id,
  name: title,
  ar: [{ id: 12, name: artist }],
  al: { name: "Album" },
  dt: ms,
});
