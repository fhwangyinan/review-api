import {
  diagnostic,
  debugEnabled,
  errorFields,
  requestId,
  bindLogContext,
} from "./logging.js";
import {
  Name,
  albumText,
  artistNames,
  containsHangul,
  containsKana,
  isMap,
  names,
  nfkc,
  romanizeHangul,
  romaji,
  simplified,
  traditional,
} from "./names.js";
import { Title } from "./title.js";
import {
  SongAliases,
  Track,
  integer,
  maps,
  parseInteger,
  type SongQuery,
} from "./track.js";
import { Matcher, type Candidate } from "./matcher.js";
import { defaultTimeouts } from "./timeouts.js";
import {
  Deadline,
  DeadlineError,
  cached,
  remember,
  within,
  type Transport,
} from "./transport.js";
type Catalog = {
  tracks: Track[];
  incomplete: boolean;
  artistId: number | null;
};
type Count = { total: number | null; hasComments: boolean };
type ArtistResolution = {
  artist: Record<string, any> | null;
  hotTracks: Track[] | null;
  incomplete: boolean;
};
export class SongLookup {
  private cache = new Map<string, { value: number; expires: number }>();
  private pending = new Map<
    string,
    {
      work: Promise<number | null>;
      ownerRequestId: string | undefined;
      recovering: boolean;
      listeners: Set<() => void>;
      controller: AbortController;
      users: number;
    }
  >();
  private commentCounts = new Map<number, { value: Count; expires: number }>();
  private artistNameCache = new Map<
    string,
    { value: Record<string, any>[]; expires: number }
  >();
  constructor(
    readonly transport: Transport,
    readonly aliases = new SongAliases(),
    readonly log: (message: string) => void = () => {},
    readonly commentProbeLimit = 12,
    readonly requestTimeoutMs: number = defaultTimeouts.requestTimeoutMs,
  ) {}
  async find(
    query: SongQuery,
    emptySource: number | null = null,
    deadline = new Deadline(),
    onRecovery?: () => void,
  ): Promise<number | null> {
    const key = JSON.stringify(query),
      found = cached(this.cache, key);
    if (emptySource === null && found !== undefined) {
      diagnostic("debug", "lookup.cache_hit", { trackId: found });
      return found;
    }
    if (deadline.expired) throw new DeadlineError();
    const pendingKey = key + ":" + emptySource;
    let entry = this.pending.get(pendingKey);
    if (!entry) {
      const next = {
        work: Promise.resolve<number | null>(null),
        ownerRequestId: requestId(),
        recovering: false,
        listeners: new Set<() => void>(),
        controller: new AbortController(),
        users: 0,
      };
      const sharedDeadline = new Deadline(
        deadline.remaining,
        next.controller.signal,
      );
      next.work = Promise.resolve()
        .then(() =>
          this.findUncached(query, emptySource, sharedDeadline, () => {
            if (next.recovering) return;
            next.recovering = true;
            for (const notify of next.listeners) notify();
          }),
        )
        .then((id) => {
          if (id !== null && !sharedDeadline.expired)
            remember(this.cache, key, id, 15 * 60000, 128);
          return id;
        })
        .finally(() => {
          if (this.pending.get(pendingKey) === next)
            this.pending.delete(pendingKey);
        });
      entry = next;
      this.pending.set(pendingKey, entry);
    } else
      diagnostic("debug", "lookup.shared", {
        ownerRequestId: entry.ownerRequestId,
      });
    const notify = onRecovery ? bindLogContext(onRecovery) : undefined;
    entry.users++;
    if (notify) {
      entry.listeners.add(notify);
      if (entry.recovering) notify();
    }
    try {
      return await within(entry.work, deadline.remaining, deadline.signal);
    } finally {
      if (notify) entry.listeners.delete(notify);
      if (--entry.users === 0 && this.pending.get(pendingKey) === entry) {
        this.pending.delete(pendingKey);
        entry.controller.abort();
      }
    }
  }
  tracks(songs: unknown): Track[] {
    return maps(songs)
      .filter(
        (song) =>
          integer(song.id) &&
          song.id > 0 &&
          typeof song.name === "string" &&
          song.name.trim(),
      )
      .map((song) =>
        Track.fromApi(song.id, song.name, song, this.aliases.byId.get(song.id)),
      );
  }
  merge(tracks: Map<number, Track>, incoming: Iterable<Track>) {
    for (const track of incoming)
      tracks.set(track.id, tracks.get(track.id)?.withDetails(track) ?? track);
  }
  async get(
    path: string,
    params: Record<string, string>,
    elapsed: Deadline,
  ): Promise<Record<string, any> | null> {
    const ms = Math.min(elapsed.remaining, this.requestTimeoutMs);
    if (ms <= 0) return null;
    const started = performance.now();
    try {
      const response = await this.transport.request(
        path,
        params,
        AbortSignal.any([
          AbortSignal.timeout(Math.max(1, Math.ceil(ms))),
          ...(elapsed.signal ? [elapsed.signal] : []),
        ]),
      );
      const valid =
        response.code === 200 &&
        isMap(response.body) &&
        response.body.code === 200
          ? response.body
          : null;
      diagnostic(valid ? "debug" : "warn", "lookup.upstream", {
        path,
        status: response.code,
        businessCode:
          typeof response.body?.code === "number"
            ? response.body.code
            : undefined,
        durationMs: Math.round(performance.now() - started),
        remainingMs: Math.round(elapsed.remaining),
        valid: !!valid,
        failureKind: valid
          ? undefined
          : response.code !== 200
            ? "http_error"
            : !isMap(response.body)
              ? "non_json"
              : "business_error",
      });
      return valid;
    } catch (error) {
      diagnostic("warn", "lookup.upstream_failed", {
        path,
        ...errorFields(error),
        durationMs: Math.round(performance.now() - started),
        remainingMs: Math.round(elapsed.remaining),
      });
      if (elapsed.signal?.aborted) return null;
      this.log(
        "Upstream request failed: " +
          (error instanceof Error ? error.message : String(error)),
      );
      return null;
    }
  }
  async search(
    path: string,
    keywords: string,
    elapsed: Deadline,
  ): Promise<Track[] | null> {
    const response = await this.get(
        path,
        { keywords, type: "1", limit: "24" },
        elapsed,
      ),
      result = response?.result;
    if (!isMap(result)) return null;
    const tracks = Array.isArray(result.songs)
      ? this.tracks(result.songs)
      : result.songCount === 0
        ? []
        : null;
    diagnostic("debug", "lookup.search", {
      path,
      keywords,
      candidates: tracks?.length ?? null,
    });
    return tracks;
  }
  alternateKeywords(keywords: string) {
    const normalized = nfkc(keywords);
    if (containsKana.test(normalized)) return romaji(normalized);
    if (containsHangul.test(normalized)) return romanizeHangul(normalized);
    const simple = simplified(normalized);
    return simple !== keywords ? simple : traditional(normalized);
  }
  /** Warm one ordinary search; do not expand into catalog or alternative searches. */
  async prime(query: SongQuery, elapsed: Deadline): Promise<number | null> {
    const hit = cached(this.cache, JSON.stringify(query));
    if (hit !== undefined) return hit;
    const tracks = await this.search(
      "/search",
      [query.title, query.artist].filter(Boolean).join(" "),
      elapsed,
    );
    if (!tracks || elapsed.expired) return null;
    const matcher = new Matcher(query);
    matcher.noteSearch(tracks);
    const match = matcher.best(tracks);
    if (!match.confident) return null;
    const id = match.candidates[0].track.id;
    const conflictingAlias = [...this.aliases.byId].some(
      ([other, alias]) =>
        other !== id &&
        alias.titles.some(
          (title) => matcher.title.matches(new Title(title).name) >= 2,
        ),
    );
    if (conflictingAlias) return null;
    remember(this.cache, JSON.stringify(query), id, 15 * 60000, 128);
    return id;
  }
  private async findUncached(
    query: SongQuery,
    emptySource: number | null,
    elapsed: Deadline,
    onRecovery: () => void,
  ): Promise<number | null> {
    const matcher = new Matcher(query),
      keywords = [query.title, query.artist].filter(Boolean).join(" "),
      primary = await this.search("/search", keywords, elapsed);
    matcher.noteSearch(primary ?? []);
    const tracks = new Map((primary ?? []).map((track) => [track.id, track]));
    const aliasIds = [...this.aliases.byId]
      .filter(([, alias]) =>
        alias.titles.some(
          (title) => matcher.title.matches(new Title(title).name) >= 2,
        ),
      )
      .map(([id]) => id);
    const initial = matcher.best(tracks.values());
    this.reportMatch(matcher, tracks, initial, "ordinary");
    if (
      emptySource === null &&
      initial.confident &&
      aliasIds.every((id) => id === initial.candidates[0].track.id)
    )
      return initial.candidates[0].track.id;
    if (!initial.candidates.length) onRecovery();
    const radioSearch = matcher.radioSearchUseful(tracks.values()),
      relaxedTitle = matcher.relaxedSearchTitle;
    const cloudKeywords = new Set([
      keywords,
      matcher.searchTitle,
      this.alternateKeywords(keywords),
      ...(matcher.leadArtist
        ? [`${matcher.searchTitle} ${matcher.leadArtist}`]
        : []),
      ...(matcher.creditSearchKeywords ? [matcher.creditSearchKeywords] : []),
      ...(radioSearch ? [matcher.radioKeywords] : []),
      ...(relaxedTitle !== null
        ? [`${relaxedTitle} ${query.artist}`.trim()]
        : []),
    ]);
    const pages = await Promise.all(
      [...cloudKeywords].map((key) =>
        this.search("/cloudsearch", key, elapsed),
      ),
    );
    let incomplete = primary === null || pages.some((page) => page === null);
    for (const page of pages)
      if (page) {
        matcher.noteSearch(page);
        this.merge(tracks, page);
      }
    let match = matcher.best(tracks.values());
    this.reportMatch(matcher, tracks, match, "expanded");
    if (!match.candidates.length) onRecovery();
    if (
      emptySource === null &&
      match.confident &&
      aliasIds.every((id) => id === match.candidates[0].track.id)
    )
      return match.candidates[0].track.id;
    let catalog: Promise<Catalog> | null = null;
    if (
      aliasIds.length === 0 &&
      !matcher.hasPlausibleIdentity(tracks.values()) &&
      matcher.catalogArtist
    )
      catalog = this.catalog(query, matcher.catalogArtist, elapsed, tracks);
    const detailIds = [
      ...new Set([
        ...aliasIds,
        ...(emptySource !== null ? [emptySource] : []),
        ...matcher.detailOrder(tracks.values()),
      ]),
    ].slice(0, 24);
    for (let offset = 0; offset < detailIds.length; offset += 12) {
      const details = await this.get(
        "/song/detail",
        { ids: detailIds.slice(offset, offset + 12).join(",") },
        elapsed,
      );
      if (!Array.isArray(details?.songs)) incomplete = true;
      this.merge(tracks, this.tracks(details?.songs));
      match = matcher.best(tracks.values());
      if (emptySource === null && match.confident && catalog === null)
        return match.candidates[0].track.id;
    }
    if (catalog || (match.needsCatalog && matcher.catalogArtist)) {
      const recovered = await (catalog ??
        this.catalog(query, matcher.catalogArtist, elapsed, tracks));
      this.merge(tracks, recovered.tracks);
      matcher.resolvedArtist = recovered.artistId;
      for (const track of recovered.tracks) matcher.catalogTracks.add(track.id);
      incomplete ||= recovered.incomplete;
    }
    match = matcher.best(tracks.values(), true);
    this.reportMatch(matcher, tracks, match, "final");
    if (
      matcher.resolvedArtist !== null &&
      match.reason === "ambiguous_recording" &&
      match.leaders.every((candidate) => candidate.albumVersionFallback)
    ) {
      const recovered = await this.artistCatalog(
        matcher.resolvedArtist,
        elapsed,
        query,
      );
      this.merge(tracks, recovered.tracks);
      for (const track of recovered.tracks) matcher.catalogTracks.add(track.id);
      incomplete ||= recovered.incomplete;
      match = matcher.best(tracks.values(), true);
    }
    if (elapsed.expired) throw new DeadlineError();
    if (!match.candidates.length && incomplete)
      throw new Error("Upstream lookup did not finish");
    if (!match.candidates.length) {
      const summary = match.leaders
        .map(
          (candidate) =>
            `${candidate.track.id}:${candidate.score.toFixed(1)}` +
            `/title=${candidate.title.toFixed(2)}/artist=${candidate.artist.toFixed(2)}` +
            `/album=${candidate.album}/duration_gap=${candidate.durationDifference?.toFixed(2) ?? "-"}`,
        )
        .join(",");
      this.log(
        `Comment lookup: ${match.reason}${summary ? " candidates=" + summary : ""}`,
      );
      return null;
    }
    let eligible = match.candidates.filter(
      (candidate) => candidate.track.id !== emptySource,
    );
    if (emptySource !== null) {
      const anchor = tracks.get(emptySource);
      if (!anchor) return null;
      eligible = eligible.filter((candidate) =>
        matcher.sameCommentGroup(anchor, candidate.track),
      );
    }
    if (!eligible.length) return null;
    const source = await this.chooseCommentSource(eligible, elapsed);
    if (match.reason !== "matched")
      this.log(`Comment lookup: ${match.reason} id=${source}`);
    return source;
  }
  private reportMatch(
    matcher: Matcher,
    tracks: Map<number, Track>,
    match: ReturnType<Matcher["best"]>,
    stage: string,
  ) {
    diagnostic("info", "lookup.match", {
      stage,
      candidates: tracks.size,
      accepted: match.candidates.length,
      confident: match.confident,
      reason: match.reason,
      trackId: match.candidates[0]?.track.id,
      leaders: match.confident
        ? undefined
        : match.leaders.slice(0, 3).map((c) => ({
            trackId: c.track.id,
            score: +c.score.toFixed(1),
            titleScore: +c.title.toFixed(3),
            artistScore: +c.artist.toFixed(3),
            albumScore: c.album,
            durationGap: c.durationDifference,
          })),
    });
    if (debugEnabled()) {
      const candidates = [...tracks.values()]
        .map((track) => {
          const artist = matcher.artistScore(track),
            title = matcher.titleScore(
              track,
              artist,
              matcher.canRelaxAlbumVersion(track, artist),
            );
          return {
            trackId: track.id,
            title: [...track.titles][0],
            artist: [...track.artists].join(" / "),
            album: [...track.albums][0],
            duration: track.duration,
            durationGap: matcher.durationDifference(track),
            titleScore: +title.toFixed(3),
            artistScore: +artist.toFixed(3),
            albumScore: matcher.albumMatch(track, title, artist),
            priority: +matcher.detailPriority(track).toFixed(1),
            eligible: matcher.score(track) !== null,
            version: track.version,
          };
        })
        .sort((a, b) => b.priority - a.priority)
        .slice(0, 5);
      diagnostic("debug", "lookup.candidates", { stage, candidates });
    }
  }
  async commentCount(id: number, elapsed: Deadline): Promise<Count | null> {
    const hit = cached(this.commentCounts, id);
    if (hit) return hit;
    const response = await this.get(
        "/comment/new",
        {
          type: "0",
          id: String(id),
          sortType: "2",
          pageNo: "1",
          pageSize: "1",
        },
        elapsed,
      ),
      data = response?.data;
    if (!isMap(data)) return null;
    const total = parseInteger(String(data.totalCount ?? "")),
      hasComments =
        (Array.isArray(data.comments) && data.comments.length > 0) ||
        (Array.isArray(data.hotComments) && data.hotComments.length > 0);
    const count = {
      total:
        total !== null && (total > 0 || (total === 0 && !hasComments))
          ? total
          : null,
      hasComments,
    };
    if (count.total === null && !hasComments) return null;
    remember(this.commentCounts, id, count, 5 * 60000, 256);
    return count;
  }
  async chooseCommentSource(
    candidates: Candidate[],
    elapsed: Deadline,
  ): Promise<number> {
    if (candidates.length === 1) return candidates[0].track.id;
    const sources = candidates.slice(0, this.commentProbeLimit);
    let choice = 0,
      bestTotal = 0,
      foundComments = false;
    for (let offset = 0; offset < sources.length; offset += 3) {
      if (elapsed.expired) break;
      const counts = await Promise.all(
        sources
          .slice(offset, offset + 3)
          .map((candidate) => this.commentCount(candidate.track.id, elapsed)),
      );
      counts.forEach((count, index) => {
        const total = count?.total ?? 0,
          hasComments = total > 0 || (count?.hasComments ?? false);
        if (total > bestTotal || (!foundComments && hasComments)) {
          bestTotal = total;
          foundComments = true;
          choice = offset + index;
        }
      });
      if (foundComments) break;
    }
    return sources[choice].track.id;
  }
  async catalogSearch(
    keywords: string,
    type: string,
    key: string,
    elapsed: Deadline,
  ): Promise<Record<string, any>[] | null> {
    if (type === "100") {
      const hit = cached(this.artistNameCache, keywords);
      if (hit) return hit;
    }
    const response = await this.get(
        "/cloudsearch",
        { keywords, type, limit: "8" },
        elapsed,
      ),
      result = response?.result;
    if (!isMap(result)) return null;
    const rows = result[key];
    if (Array.isArray(rows)) {
      const artists = maps(rows);
      if (type === "100" && artists.length)
        remember(this.artistNameCache, keywords, artists, 5 * 60000, 128);
      return artists;
    }
    return Object.keys(result).length === 0 ||
      result[key.slice(0, -1) + "Count"] === 0
      ? []
      : null;
  }
  catalogArtists(lead: string, candidates: Record<string, any>[]) {
    const primary = (value: string) =>
        simplified(nfkc(value).trim().toLowerCase()),
      name = primary(lead),
      valid = candidates.filter(
        (artist) =>
          integer(artist.id) &&
          artist.id > 0 &&
          typeof artist.name === "string",
      );
    const exact = valid.filter((artist) =>
        names(artist)
          .flatMap(artistNames)
          .some((alias) => primary(alias) === name),
      ),
      normalized = new Name(lead);
    const matching = exact.length
      ? exact
      : valid.filter(
          (artist) =>
            normalized.bestMatch(names(artist).flatMap(artistNames)) >= 2,
        );
    return [...new Map(matching.map((artist) => [artist.id, artist])).values()];
  }
  async resolveCatalogArtist(
    query: SongQuery,
    candidates: Record<string, any>[],
    evidence: Iterable<Track>,
    elapsed: Deadline,
  ): Promise<ArtistResolution> {
    if (candidates.length < 2)
      return {
        artist: candidates[0] ?? null,
        hotTracks: null,
        incomplete: false,
      };
    const tracks = [...evidence];
    const supported = candidates.filter((artist) =>
      this.supportsArtist(query, artist.id, tracks),
    );
    if (supported.length)
      return {
        artist: supported.length === 1 ? supported[0] : null,
        hotTracks: null,
        incomplete: false,
      };
    const musicSize = (artist: Record<string, any>) =>
        integer(artist.musicSize) ? artist.musicSize : 0,
      ranked = [...candidates].sort((a, b) => musicSize(b) - musicSize(a)),
      leading = ranked[0];
    if (
      musicSize(leading) >= 20 &&
      integer(leading.albumSize) &&
      leading.albumSize >= 3 &&
      musicSize(leading) >= Math.max(1, musicSize(ranked[1])) * 10
    )
      return { artist: leading, hotTracks: null, incomplete: false };
    if (candidates.length > 3)
      return { artist: null, hotTracks: null, incomplete: false };
    const pages = await Promise.all(
      candidates.map((artist) =>
        this.get("/artists", { id: String(artist.id) }, elapsed),
      ),
    );
    const winners = pages
      .map((page, index) => ({
        artist: candidates[index],
        tracks: this.tracks(page?.hotSongs),
      }))
      .filter((page) =>
        this.supportsArtist(query, page.artist.id, page.tracks),
      );
    const incomplete = pages.some((page) => !Array.isArray(page?.hotSongs)),
      winner = !incomplete && winners.length === 1 ? winners[0] : null;
    return {
      artist: winner?.artist ?? null,
      hotTracks: winner?.tracks ?? null,
      incomplete,
    };
  }
  private supportsArtist(query: SongQuery, id: number, tracks: Track[]) {
    const matcher = new Matcher(query);
    matcher.resolvedArtist = id;
    return tracks.some((track) => {
      if (!track.artistIds.has(id)) return false;
      const match = matcher.score(track);
      return (
        match !== null &&
        match.title >= 0.97 &&
        match.artist >= 0.9 &&
        (query.duration === null || (match.durationDifference ?? Infinity) <= 2)
      );
    });
  }
  private albumAffinity(wanted: Title, album: Record<string, any>) {
    if (!integer(album.id) || album.id <= 0) return 0;
    let best = 0;
    for (const name of names(album)) {
      const title = new Title(albumText(name));
      if (wanted.ratingConflictsWith(title)) continue;
      if (wanted.complete.matches(title.complete) >= 2) return 3;
      if (wanted.version !== title.version) continue;
      best = Math.max(
        best,
        wanted.name.matches(title.name) >= 2
          ? 2
          : wanted.canCompareBase(title)
            ? 1
            : 0,
      );
    }
    return best;
  }
  private albumArtists(album: Record<string, any>) {
    return new Set(
      [
        album.artist?.id,
        ...maps(album.artists).map((artist) => artist.id),
      ].filter((id): id is number => integer(id) && id > 0),
    );
  }
  private albumTracks(
    album: Record<string, any>,
    response: Record<string, any>,
  ) {
    return this.tracks(
      maps(response.songs).map((song) => ({
        ...song,
        al: {
          ...album,
          ...(isMap(response.album) ? response.album : {}),
          ...(isMap(song.al ?? song.album) ? (song.al ?? song.album) : {}),
        },
      })),
    );
  }
  private async recoverAlbumArtist(
    query: SongQuery,
    candidates: Record<string, any>[],
    albums: Record<string, any>[],
    elapsed: Deadline,
  ): Promise<Catalog | null> {
    if (!query.album || candidates.length < 2) return null;
    const wanted = new Title(albumText(query.album)),
      releases = new Map<number, Record<string, any>>();
    let strength = 2;
    for (const album of albums) {
      const affinity = this.albumAffinity(wanted, album),
        owners = this.albumArtists(album);
      if (
        affinity < strength ||
        !candidates.some((artist) => owners.has(artist.id))
      )
        continue;
      if (affinity > strength) releases.clear();
      strength = affinity;
      releases.set(album.id, album);
    }
    // Do not select a winner from a truncated set of namesake releases.
    if (!releases.size || releases.size > 3) return null;
    const winners = new Map<number, Map<number, Track>>();
    for (const album of releases.values()) {
      const response = await this.get(
        "/album",
        { id: String(album.id) },
        elapsed,
      );
      if (!Array.isArray(response?.songs))
        return { tracks: [], incomplete: true, artistId: null };
      const actual = isMap(response.album) ? response.album : null;
      if (actual?.id !== undefined && actual.id !== album.id)
        return { tracks: [], incomplete: true, artistId: null };
      if (actual && this.albumAffinity(wanted, { ...album, ...actual }) < 2)
        continue;
      const owners = this.albumArtists(album),
        confirmed = actual ? this.albumArtists(actual) : new Set<number>(),
        songs = this.albumTracks(album, response);
      for (const artist of candidates) {
        if (
          owners.has(artist.id) &&
          (!confirmed.size || confirmed.has(artist.id)) &&
          this.supportsArtist(query, artist.id, songs)
        ) {
          const tracks = winners.get(artist.id) ?? new Map<number, Track>();
          this.merge(
            tracks,
            songs.filter((track) => track.artistIds.has(artist.id)),
          );
          winners.set(artist.id, tracks);
        }
      }
    }
    if (winners.size !== 1) return null;
    const [id, tracks] = winners.entries().next().value!;
    return {
      tracks: [...tracks.values()],
      incomplete: false,
      artistId: id,
    };
  }
  async artistCatalog(
    id: number,
    elapsed: Deadline,
    query: SongQuery,
    hotTracks: Track[] | null = null,
  ): Promise<Catalog> {
    const response =
        hotTracks === null
          ? await this.get("/artists", { id: String(id) }, elapsed)
          : null,
      songs = hotTracks ?? response?.hotSongs;
    const tracks = hotTracks?.slice() ?? this.tracks(songs),
      matcher = new Matcher(query);
    matcher.resolvedArtist = id;
    let incomplete = !Array.isArray(songs);
    if (!matcher.hasPlausibleIdentity(tracks)) {
      const catalog = await this.get(
        "/artist/songs",
        { id: String(id), order: "hot", limit: "100", offset: "0" },
        elapsed,
      );
      tracks.push(...this.tracks(catalog?.songs));
      incomplete ||= !Array.isArray(catalog?.songs);
    }
    return { tracks, incomplete, artistId: id };
  }
  async catalog(
    query: SongQuery,
    lead: string,
    elapsed: Deadline,
    evidence: Map<number, Track>,
  ): Promise<Catalog> {
    const wanted = new Title(albumText(query.album)),
      albumKeywords = new Set([
        ...(query.album ? [query.album] : []),
        ...(wanted.contentRating ? [wanted.withoutRating] : []),
        ...(wanted.hasQualifier && wanted.version === null
          ? [wanted.baseText]
          : []),
      ]);
    const results = await Promise.all([
      this.catalogSearch(lead, "100", "artists", elapsed),
      ...[...albumKeywords].map((album) =>
        this.catalogSearch(`${album} ${lead}`, "10", "albums", elapsed),
      ),
    ]);
    const artistRows = results[0],
      candidates = this.catalogArtists(lead, artistRows ?? []),
      resolved = await this.resolveCatalogArtist(
        query,
        candidates,
        evidence.values(),
        elapsed,
      ),
      artist = resolved.artist;
    if (!artist) {
      const recovered = await this.recoverAlbumArtist(
        query,
        candidates,
        results.slice(1).flatMap((page) => page ?? []),
        elapsed,
      );
      if (recovered) return recovered;
      return {
        tracks: [],
        incomplete:
          results.some((page) => page === null) || resolved.incomplete,
        artistId: null,
      };
    }
    const id = artist.id as number;
    if (!albumKeywords.size)
      return this.artistCatalog(id, elapsed, query, resolved.hotTracks);
    const preferred = (albums: Record<string, any>[]) => {
      const best = new Map<number, Record<string, any>>();
      let strength = 0;
      for (const album of albums) {
        const score = this.albumAffinity(wanted, album);
        if (score === 0 || score < strength) continue;
        if (score > strength) best.clear();
        best.set(album.id, album);
        strength = score;
      }
      return strength === 1 && best.size > 1
        ? null
        : (best.values().next().value ?? null);
    };
    let album = preferred(
      results
        .slice(1)
        .flatMap((page) => page ?? [])
        .filter(
          (row) =>
            row.artist?.id === id ||
            maps(row.artists).some((artist) => artist.id === id),
        ),
    );
    if (!album) {
      const response = await this.get(
        "/artist/album",
        { id: String(id), limit: "100" },
        elapsed,
      );
      if (!Array.isArray(response?.hotAlbums))
        return { tracks: [], incomplete: true, artistId: id };
      album = preferred(maps(response.hotAlbums));
    }
    if (!album)
      return this.artistCatalog(id, elapsed, query, resolved.hotTracks);
    const response = await this.get(
      "/album",
      { id: String(album.id) },
      elapsed,
    );
    if (!Array.isArray(response?.songs))
      return { tracks: [], incomplete: true, artistId: id };
    const tracks = this.albumTracks(album, response);
    return { tracks, incomplete: false, artistId: id };
  }
}
