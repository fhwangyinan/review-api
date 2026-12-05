import {
  Name,
  albumText,
  artistNames,
  artistSeparators,
  creditForms,
  explicitArtistSeparators,
  fold,
  nfkc,
  similarity,
  splitArtists,
} from "./names.js";
import {
  Title,
  albumVersion,
  containsAll,
  location,
  versions,
  words,
  year,
  type Version,
  type Rating,
} from "./title.js";
import { Track, equal, type SongQuery } from "./track.js";
export interface Candidate {
  track: Track;
  score: number;
  title: number;
  artist: number;
  album: number;
  durationDifference: number | null;
  albumVersionFallback: boolean;
}
export interface Match {
  candidates: Candidate[];
  confident: boolean;
  needsCatalog: boolean;
  reason: string;
  leaders: Candidate[];
}
/** One metadata artist can satisfy at most one queried performer, even when it has several aliases. */
function assignCredits(scores: number[][], threshold: number): number[] {
  const owners = new Array<number>(scores[0]?.length ?? 0).fill(-1);
  const visit = (row: number, seen: Set<number>): boolean => {
    const columns = scores[row]
      .map((score, index) => ({ score, index }))
      .sort((a, b) => b.score - a.score);
    for (const { score, index } of columns) {
      if (score < threshold || seen.has(index)) continue;
      seen.add(index);
      if (owners[index] === -1 || visit(owners[index], seen)) {
        owners[index] = row;
        return true;
      }
    }
    return false;
  };
  for (let row = 0; row < scores.length; row++) visit(row, new Set());
  const assigned = new Array<number>(scores.length).fill(-1);
  owners.forEach((row, column) => {
    if (row >= 0) assigned[row] = column;
  });
  return assigned;
}
export class Matcher {
  readonly searchTitle: string;
  readonly titleInfo: Title;
  readonly albumTitle: Title;
  readonly artistCredit: string;
  readonly explicitArtists: string[][];
  readonly artistParts: string[][];
  readonly literalArtists: Name[];
  readonly artistPartOptions: string[][][];
  readonly normalizedAlbum: string;
  readonly translatedAlbum: RegExpExecArray | null;
  readonly albumVersionHint: Version | null;
  readonly version: Version | null;
  readonly rating: Rating | null;
  readonly locationHint: Name | null;
  readonly searchRanks = new Map<number, number>();
  readonly catalogTracks = new Set<number>();
  resolvedArtist: number | null = null;
  constructor(readonly query: SongQuery) {
    const credit = /\s*\[([^\[\]]+)\]\s*$/.exec(query.title),
      creditName = credit?.[1] ?? "",
      creditTokens = words(creditName.toLowerCase()),
      compact = fold(query.artist.toLowerCase());
    const sameGroup =
      creditTokens.length >= 3 &&
      compact.startsWith(creditTokens.slice(0, -1).join(""));
    this.searchTitle =
      credit &&
      query.artist &&
      (new Name(query.artist).matches(new Name(creditName)) >= 2 || sameGroup)
        ? query.title.slice(0, credit.index).trimEnd()
        : query.title;
    this.titleInfo = new Title(this.searchTitle);
    this.albumTitle = new Title(albumText(query.album));
    this.artistCredit = nfkc(query.artist).trim();
    this.explicitArtists = splitArtists(
      this.artistCredit,
      explicitArtistSeparators,
    );
    this.artistParts = splitArtists(this.artistCredit, artistSeparators);
    // Keep complete alternative parses for literal band names within a collaboration.
    // Every parse must still account for the entire credit using distinct identities.
    const options = [
      this.artistParts,
      this.explicitArtists,
      splitArtists(this.artistCredit, artistSeparators, false),
    ];
    this.artistPartOptions = options.filter(
      (parts, index) =>
        parts.length > 1 &&
        !options.slice(0, index).some((other) => equal(other, parts)),
    );
    this.literalArtists = (
      this.artistParts.length > 1
        ? [this.artistCredit]
        : artistNames(this.artistCredit)
    )
      .flatMap(creditForms)
      .map((name) => new Name(name));
    this.normalizedAlbum = nfkc(query.album).toLowerCase().trim();
    this.translatedAlbum =
      /\s*\(([\u3400-\u9fff][\u3400-\u9fff\s·]+)\)\s*$/.exec(
        this.normalizedAlbum,
      );
    this.albumVersionHint = albumVersion(query.album, this.albumTitle);
    const all = new Set([
      ...this.titleInfo.versions,
      ...this.albumTitle.versions,
      ...(this.albumVersionHint ? [this.albumVersionHint] : []),
    ]);
    this.version = versions.find((value) => all.has(value)) ?? null;
    this.rating = this.titleInfo.contentRating ?? this.albumTitle.contentRating;
    this.locationHint =
      this.titleInfo.liveLocation ??
      this.albumTitle.liveLocation ??
      location(this.albumTitle.baseText);
  }
  get title() {
    return this.titleInfo.name;
  }
  get leadArtist() {
    return this.artistParts[0]?.[1] ?? this.artistParts[0]?.[0] ?? "";
  }
  get catalogArtist() {
    return this.artistParts.length > 1 && this.explicitArtists.length < 2
      ? this.artistCredit
      : this.leadArtist;
  }
  get creditSearchKeywords() {
    return this.artistParts.length > 1
      ? `${this.searchTitle} ${this.artistParts.map((names) => names[0]).join(" ")}`
      : null;
  }
  get relaxedSearchTitle() {
    return this.titleInfo.contentRating
      ? this.titleInfo.withoutRating
      : this.titleInfo.hasQualifier && this.version === null
        ? this.titleInfo.baseText
        : null;
  }
  get radioKeywords() {
    return this.version === "radio"
      ? `${this.searchTitle} ${this.leadArtist}`.trim()
      : `${this.searchTitle} (Radio Edit) ${this.leadArtist}`.trim();
  }
  noteSearch(tracks: Track[]) {
    tracks.forEach((track, index) =>
      this.searchRanks.set(
        track.id,
        Math.min(index, this.searchRanks.get(track.id) ?? index),
      ),
    );
  }
  directAlbumMatch(track: Track) {
    return track.albumTitles.reduce(
      (best, title) =>
        Math.max(best, this.albumTitle.complete.matches(title.complete)),
      0,
    );
  }
  albumMatch(track: Track, title: number, artist: number): number {
    const direct = this.directAlbumMatch(track),
      actual = track.albumInfo;
    if (direct >= 2) return direct;
    if (
      title >= 0.96 &&
      artist >= 0.93 &&
      this.version === this.trackVersion(track) &&
      !this.albumTitle.ratingConflictsWith(actual)
    ) {
      if (
        this.albumTitle.name.matches(actual.name) >= 2 ||
        (this.albumTitle.canCompareBase(actual) &&
          (this.durationDifference(track) ?? Infinity) <= 2)
      )
        return 2;
    }
    const translation = this.translatedAlbum;
    if (!translation || this.albumTitle.version !== null) return direct;
    const shortName = this.normalizedAlbum
      .slice(0, translation.index)
      .trimEnd();
    if (
      new Name(shortName).matches(track.titleInfo[0].name) < 2 ||
      new Name(translation[1]).bestMatch(track.titles) < 2
    )
      return direct;
    const album = nfkc([...track.albums][0] ?? "")
      .toLowerCase()
      .trim();
    return album === shortName ||
      (album.startsWith(shortName) &&
        /^[\s:/–—-]/.test(album.slice(shortName.length)))
      ? 2
      : direct;
  }
  radioSearchUseful(tracks: Iterable<Track>) {
    return (
      this.version === "radio" ||
      (this.version === null &&
        this.query.duration !== null &&
        !!this.query.artist &&
        [...tracks].some(
          (track) =>
            (track.duration ?? 0) - this.query.duration! >= 45 &&
            this.titleScore(track) >= 0.94 &&
            this.artistScore(track) >= 0.9,
        ))
    );
  }
  sameNamedRelease(track: Track) {
    return this.albumTitle.complete.matches(track.albumInfo.complete) >= 2;
  }
  trackVersion(track: Track) {
    return (
      track.version ??
      (this.sameNamedRelease(track) ? this.albumVersionHint : null)
    );
  }
  canRelaxAlbumVersion(track: Track, artist: number) {
    return (
      this.titleInfo.version === null &&
      this.albumVersionHint !== null &&
      this.trackVersion(track) === null &&
      artist >= 0.97 &&
      (this.durationDifference(track) ?? Infinity) <= 2 &&
      this.titleInfo.name.matches(track.titleInfo[0].name) >= 2
    );
  }
  titleScore(track: Track, artist = 0, albumVersionFallback = false): number {
    const primary = track.titleInfo[0],
      albumTitle = track.albumInfo,
      primaryVersion = this.trackVersion(track);
    const wanted = new Set<Version>([
      ...this.albumTitle.versions,
      ...this.titleInfo.versions,
      ...(this.albumVersionHint ? [this.albumVersionHint] : []),
    ]);
    const actual = new Set<Version>([
      ...track.versions,
      ...(this.sameNamedRelease(track) && this.albumVersionHint
        ? [this.albumVersionHint]
        : []),
    ]);
    if (!albumVersionFallback && wanted.size) {
      if (!containsAll(actual, wanted)) return 0;
      if (
        !containsAll(wanted, actual) &&
        (this.titleInfo.versions.size > 0 ||
          [...actual].some(
            (attribute) => !wanted.has(attribute) && attribute !== "acoustic",
          ) ||
          (this.durationDifference(track) ?? Infinity) > 2)
      )
        return 0;
    }
    if (
      this.rating !== null &&
      track.rating !== null &&
      this.rating !== track.rating
    )
      return 0;
    const difference = this.durationDifference(track);
    const isNearbyRadio =
      this.version === null &&
      primaryVersion === "radio" &&
      difference !== null &&
      difference <= 5;
    const acousticOnLive =
      this.titleInfo.version === null &&
      this.albumVersionHint === "live" &&
      primaryVersion === "acoustic" &&
      this.sameNamedRelease(track) &&
      difference !== null &&
      difference <= 2;
    const wantedVersion = albumVersionFallback
      ? null
      : isNearbyRadio || acousticOnLive
        ? primaryVersion
        : this.version;
    if (
      wanted.size === 0 &&
      primaryVersion !== null &&
      primaryVersion !== wantedVersion
    )
      return 0;
    const detail = albumVersionFallback
      ? null
      : (this.titleInfo.editionDetail ??
        (this.albumTitle.version === wantedVersion
          ? this.albumTitle.editionDetail
          : null));
    const liveYear =
      this.titleInfo.years.get("live") ??
      this.albumTitle.years.get("live") ??
      (this.version === "live"
        ? (year.exec(this.albumTitle.baseText)?.[0] ?? null)
        : null);
    const locationHint = albumVersionFallback ? null : this.locationHint;
    let best = 0;
    for (const [index, candidate] of track.titleInfo.entries()) {
      const version = candidate.version ?? primaryVersion;
      if (
        (wanted.size === 0 && version !== wantedVersion) ||
        this.titleInfo.ratingConflictsWith(candidate) ||
        this.albumTitle.ratingConflictsWith(candidate)
      )
        continue;
      if (detail) {
        const label =
          primary.editionDetail ??
          candidate.editionDetail ??
          albumTitle.editionDetail;
        if (!label || detail.matches(label) < 2) continue;
      }
      if (
        wantedVersion === "live" &&
        liveYear !== null &&
        liveYear !== (candidate.year ?? track.liveYear)
      )
        continue;
      if (locationHint) {
        const loc = candidate.liveLocation ?? track.liveLocation;
        if (!loc || locationHint.matches(loc) === 0) continue;
      }
      const direct = this.title.matches(candidate.name),
        canUseBase =
          this.titleInfo.canCompareBase(candidate) &&
          artist >= 0.93 &&
          difference !== null &&
          difference <= 2 &&
          this.directAlbumMatch(track) >= 2;
      const strength =
        direct > 0
          ? similarity(direct)
          : canUseBase
            ? 0.96
            : this.titleInfo.hasSameQualifiers(candidate)
              ? this.title.titleSimilarity(candidate.name)
              : 0;
      best = Math.max(best, index === 0 ? strength : strength * 0.98);
    }
    return best;
  }
  artistScore(track: Track): number {
    if (!this.artistParts.length) return 0;
    const credits = track.artistNames,
      lead = this.resolvedArtist;
    if (lead !== null && track.hasArtistIds && !track.artistIds.has(lead))
      return 0;
    const whole = this.literalArtists.reduce(
      (best, name) => Math.max(best, name.bestMatch(credits)),
      0,
    );
    if (whole > 0)
      return (
        similarity(whole) *
        (track.artistCreditCount > Math.max(1, this.explicitArtists.length)
          ? 0.92
          : 1)
      );
    const grouped = track.artistCredits.map(
      (credit) =>
        new Set([...credit.names].flatMap(artistNames).flatMap(creditForms)),
    );
    const scoreParts = (parts: string[][]) =>
      parts.map((names, row) =>
        grouped.map((group, column) =>
          row === 0 && lead !== null && track.artistCredits[column].id === lead
            ? 1
            : Math.max(
                ...names.map((name) =>
                  similarity(new Name(name).bestMatch(group)),
                ),
              ),
        ),
      );
    const scores = scoreParts(this.artistParts);
    let assigned: number[] = [];
    let best = 0;
    for (const parts of this.artistPartOptions.length
      ? this.artistPartOptions
      : [this.artistParts]) {
      const matrix = parts === this.artistParts ? scores : scoreParts(parts);
      for (const threshold of [1, 0.97, 0.85]) {
        const current = assignCredits(matrix, threshold);
        if (parts === this.artistParts) assigned = current;
        if (current.every((column) => column >= 0)) {
          best = Math.max(
            best,
            Math.min(...current.map((column, row) => matrix[row][column])) *
              (track.artistCreditCount > matrix.length ? 0.92 : 1),
          );
          break;
        }
      }
    }
    if (best > 0) return best;
    const matched = assigned.filter((column) => column >= 0).length;
    // Some official singles omit one additional guest. Require independent release
    // and duration evidence, rather than accepting any partial multi-artist credit.
    return this.explicitArtists.length >= 2 &&
      this.artistParts.length >= 3 &&
      assigned[0] >= 0 &&
      matched >= 2 &&
      matched === this.artistParts.length - 1 &&
      matched === track.artistCredits.length &&
      track.artistIds.size === track.artistCredits.length &&
      this.directAlbumMatch(track) >= 2 &&
      (track.studioRelease ||
        track.albumInfo.name.matches(track.titleInfo[0].name) >= 2) &&
      (this.durationDifference(track) ?? Infinity) <= 2 &&
      this.titleScore(track, 0.92) >= 0.97
      ? 0.92
      : 0;
  }
  durationDifference(track: Track) {
    return this.query.duration === null || track.duration === null
      ? null
      : Math.abs(this.query.duration - track.duration);
  }
  durationResidual(track: Track) {
    const input = this.query.duration,
      duration = track.duration;
    if (input === null || duration === null) return null;
    const precision = Number.isInteger(input)
      ? duration < input
        ? 0.5
        : 1
      : 0.15;
    return Math.max(0, Math.abs(input - duration) - precision);
  }
  durationScore(track: Track) {
    const difference = this.durationResidual(track);
    return difference === null ? 0 : Math.exp(-Math.pow(difference / 6, 2));
  }
  detailPriority(track: Track) {
    const artist = this.artistScore(track),
      title = this.titleScore(
        track,
        artist,
        this.canRelaxAlbumVersion(track, artist),
      );
    return (
      title * 35 +
      artist * 30 +
      similarity(this.albumMatch(track, title, artist)) * 5 +
      this.durationScore(track) * 30
    );
  }
  detailOrder(tracks: Iterable<Track>): number[] {
    const priorities = new Map(
        [...tracks].map((track) => [track, this.detailPriority(track)]),
      ),
      ranked = [...priorities.keys()].sort(
        (a, b) =>
          priorities.get(b)! - priorities.get(a)! ||
          this.compareCatalogOrder(a, b),
      );
    if (ranked.length <= 24) return ranked.map((track) => track.id);
    const groups = this.groupRecordings(ranked, (track) => track);
    return [
      ...groups.map((group) => group[0].id),
      ...groups.flatMap((group) => group.slice(1).map((track) => track.id)),
    ];
  }
  score(track: Track): Candidate | null {
    const artist = this.artistScore(track),
      albumVersionFallback = this.canRelaxAlbumVersion(track, artist),
      title = this.titleScore(track, artist, albumVersionFallback),
      hasArtist = this.artistParts.length > 0;
    if (title < (hasArtist ? 0.85 : 0.97) || (hasArtist && artist < 0.86))
      return null;
    const album = this.albumMatch(track, title, artist),
      difference = this.durationDifference(track),
      input = this.query.duration,
      recognized = track.titleInfo.some(
        (candidate) => this.titleInfo.name.matches(candidate.name) > 0,
      );
    if (
      title < 0.94 &&
      !recognized &&
      (artist < 0.97 || (difference ?? Infinity) > 2)
    )
      return null;
    if (
      this.albumTitle.hasQualifier &&
      album < 2 &&
      this.albumTitle.base.matches(track.albumInfo.base) >= 2
    )
      return null;
    if (difference !== null && difference > Math.max(12, input! * 0.08))
      return null;
    if (
      input !== null &&
      difference === null &&
      (title < 0.96 || artist < 0.96 || (!!this.query.album && album < 2))
    )
      return null;
    const weight =
      35 +
      (hasArtist ? 30 : 0) +
      (input !== null ? 30 : 0) +
      (this.query.album ? 5 : 0);
    const points =
      35 * title +
      30 * artist +
      30 *
        (input !== null && difference === null
          ? 0.5
          : this.durationScore(track)) +
      5 * similarity(album);
    const trackTitle = track.titleInfo[0],
      trackAlbum = track.albumInfo;
    const dedicatedRadio =
      trackTitle.version === "radio" &&
      trackAlbum.version === "radio" &&
      trackAlbum.name.matches(trackTitle.name) >= 2;
    const versionEvidence =
      (this.titleInfo.version !== null &&
        this.titleInfo.version === trackTitle.version) ||
      (dedicatedRadio && album < 2 && this.version === null)
        ? 4
        : 0;
    const ratingEvidence =
      this.rating !== null && this.rating === track.rating ? 3 : 0;
    const lengthEvidence =
      title >= 0.97 && artist >= 0.97 && this.durationResidual(track) === 0
        ? 3
        : 0;
    const labelEvidence =
      (this.titleInfo.hasQualifier &&
        this.titleInfo.complete.matches(trackTitle.complete) >= 2) ||
      ((this.albumTitle.hasQualifier || this.albumVersionHint !== null) &&
        album === 3)
        ? 3
        : 0;
    const score =
      (points / weight) * 100 +
      versionEvidence +
      ratingEvidence +
      lengthEvidence +
      labelEvidence;
    return score < 82
      ? null
      : {
          track,
          score,
          title,
          artist,
          album,
          durationDifference: difference,
          albumVersionFallback,
        };
  }
  sameCommentGroup(first: Track, other: Track): boolean {
    const version = this.trackVersion(first);
    if (
      version !== this.trackVersion(other) ||
      first.versions.size !== other.versions.size ||
      !containsAll(first.versions, other.versions)
    )
      return false;
    const a = first.titleInfo[0],
      b = other.titleInfo[0],
      firstLabel = a.editionDetail ?? first.albumInfo.editionDetail,
      otherLabel = b.editionDetail ?? other.albumInfo.editionDetail;
    const firstLocation = first.liveLocation,
      otherLocation = other.liveLocation,
      firstYear = first.liveYear,
      otherYear = other.liveYear;
    if (firstLabel && otherLabel && firstLabel.matches(otherLabel) < 2)
      return false;
    if (
      version === "live" &&
      ((firstLocation &&
        otherLocation &&
        firstLocation.matches(otherLocation) < 2) ||
        (firstYear !== null && otherYear !== null && firstYear !== otherYear))
    )
      return false;
    if (
      first.rating !== null &&
      other.rating !== null &&
      first.rating !== other.rating
    )
      return false;
    const fr = first.recording,
      or = other.recording;
    if (fr && equal(fr, or)) return true;
    const fa = first.albumInfo,
      oa = other.albumInfo;
    if (
      fa.hasQualifier &&
      oa.hasQualifier &&
      fa.base.matches(oa.base) >= 2 &&
      !fa.hasSameQualifiers(oa) &&
      !fa.canCompareBase(oa)
    )
      return false;
    if (
      first.artistIds.size === 0 ||
      first.artistIds.size !== other.artistIds.size ||
      !containsAll(first.artistIds, other.artistIds)
    )
      return false;
    if (
      fr &&
      or &&
      equal(fr.audio, or.audio) &&
      fr.durationMs === or.durationMs &&
      a.canCompareBase(b)
    )
      return true;
    // A title annotation accepted with independent query evidence must not
    // become a recording conflict solely because the other release omits it.
    const supportedBase =
      a.canCompareBase(b) &&
      this.titleScore(first, this.artistScore(first)) >= 0.96 &&
      this.titleScore(other, this.artistScore(other)) >= 0.96;
    if (
      first.rating !== other.rating ||
      (a.name.matches(b.name) < 2 && !supportedBase)
    )
      return false;
    if (
      version !== null &&
      version !== "radio" &&
      (!a.hasSameQualifiers(b) || !firstLabel !== !otherLabel)
    )
      return false;
    if (
      version === "live" &&
      (!firstLocation || !otherLocation) &&
      fa.complete.matches(oa.complete) < 2
    )
      return false;
    if (first.duration === null || other.duration === null) return false;
    const gap = Math.abs(first.duration - other.duration);
    if (gap > 1.5) return false;
    const sameRelease =
      first.albumId !== null && other.albumId !== null
        ? first.albumId === other.albumId
        : fa.name.matches(oa.name) >= 2;
    if (
      sameRelease &&
      first.releaseSlot &&
      other.releaseSlot &&
      !equal(first.releaseSlot, other.releaseSlot)
    )
      return false;
    if (
      first.rightsHolder !== null &&
      first.rightsHolder === other.rightsHolder
    )
      return true;
    const compatible =
      this.query.duration === null
        ? gap <= 0.5 &&
          (first.rightsHolder === null || other.rightsHolder === null)
        : (this.durationDifference(first) ?? Infinity) <= 2 &&
          (this.durationDifference(other) ?? Infinity) <= 2;
    return (
      (version === null || version === "radio") &&
      first.identity !== null &&
      first.identity.artistIds === other.identity?.artistIds &&
      compatible
    );
  }
  groupRecordings<T>(ranked: T[], trackOf: (value: T) => Track): T[][] {
    const groups: T[][] = [];
    for (const entry of ranked) {
      const group = groups.find((group) =>
        group.every((member) =>
          this.sameCommentGroup(trackOf(member), trackOf(entry)),
        ),
      );
      if (group) group.push(entry);
      else groups.push([entry]);
    }
    return groups;
  }
  compareCatalogOrder(a: Track, b: Track) {
    return (
      (b.popularity ?? 0) - (a.popularity ?? 0) ||
      (this.searchRanks.get(a.id) ?? 999) -
        (this.searchRanks.get(b.id) ?? 999) ||
      a.id - b.id
    );
  }
  canonicalRelease(candidate: Candidate) {
    const track = candidate.track;
    if (
      candidate.title < 0.97 ||
      candidate.artist < 0.9 ||
      track.version !== null ||
      track.rating !== null
    )
      return false;
    if (this.catalogTracks.has(track.id)) return true;
    if (track.rightsHolder === null || track.artistIds.size === 0) return false;
    return (
      track.studioRelease ||
      (track.releaseSlot?.track === 1 &&
        track.albumInfo.name.matches(track.titleInfo[0].name) >= 2)
    );
  }
  best(source: Iterable<Track>, allowCatalogPreference = false): Match {
    const tracks = [...source];
    let ranked = tracks
      .map((track) => this.score(track))
      .filter((candidate): candidate is Candidate => candidate !== null);
    if (
      ranked.some(
        (candidate) => candidate.title >= 0.97 && candidate.artist >= 0.97,
      )
    )
      ranked = ranked.filter((candidate) => candidate.title >= 0.94);
    if (
      this.albumVersionHint !== null &&
      ranked.some(
        (candidate) =>
          !candidate.albumVersionFallback &&
          (candidate.durationDifference ?? Infinity) <= 3,
      )
    )
      ranked = ranked.filter((candidate) => !candidate.albumVersionFallback);
    if (
      this.version === null &&
      ranked.some(
        (candidate) =>
          candidate.track.version === null &&
          candidate.title >= 0.94 &&
          candidate.artist >= 0.9 &&
          (candidate.durationDifference ?? Infinity) <= 2,
      ) &&
      !this.radioSearchUseful(tracks)
    )
      ranked = ranked.filter(
        (candidate) => candidate.track.version !== "radio",
      );
    ranked.sort(
      (a, b) => b.score - a.score || this.compareCatalogOrder(a.track, b.track),
    );
    if (ranked.length === 0) {
      const plausible = tracks.filter((track) => {
        const artist = this.artistScore(track);
        return (
          (!this.query.artist || artist >= 0.86) &&
          this.titleScore(track, artist) >= 0.86
        );
      });
      const conflict =
        this.query.duration !== null &&
        plausible.length > 0 &&
        plausible.every(
          (track) =>
            (this.durationDifference(track) ?? 0) >
            Math.max(12, this.query.duration! * 0.08),
        );
      const hasBase = tracks.some(
        (track) =>
          (!this.query.artist || this.artistScore(track) >= 0.86) &&
          this.titleInfo.base.matches(track.titleInfo[0].base) >= 2,
      );
      return {
        candidates: [],
        confident: false,
        needsCatalog: true,
        reason: conflict
          ? "duration_mismatch"
          : plausible.length
            ? "below_threshold"
            : hasBase
              ? "version_conflict"
              : "no_candidate",
        leaders: [],
      };
    }
    const groups = this.groupRecordings(ranked, (candidate) => candidate.track),
      leader = groups[0][0],
      contenders = [
        groups[0],
        ...groups
          .slice(1)
          .filter((group) => leader.score - group[0].score < 2.5),
      ];
    let winner = groups[0],
      preference = "matched";
    if (contenders.length > 1) {
      const onlyFallbacks = contenders.every(
        (group) => group[0].albumVersionFallback,
      );
      const canonical =
        allowCatalogPreference &&
        this.rating === null &&
        ((this.version === null && !this.query.album) || onlyFallbacks)
          ? contenders.filter((group) =>
              group.some((candidate) => this.canonicalRelease(candidate)),
            )
          : [];
      if (canonical.length === 1) {
        winner = canonical[0];
        preference = "catalog_preference";
      } else
        return {
          candidates: [],
          confident: false,
          needsCatalog: true,
          reason: "ambiguous_recording",
          leaders: contenders.slice(0, 3).map((group) => group[0]),
        };
    }
    const top = winner[0],
      needsCatalog =
        !!this.query.album &&
        (top.album < 2 || (this.albumTitle.hasQualifier && top.album < 3));
    const confident =
      winner.length === 1 &&
      contenders.length === 1 &&
      (this.version === "radio" || !this.radioSearchUseful(tracks)) &&
      !needsCatalog &&
      top.score >= 90 &&
      top.title >= 0.96 &&
      top.artist >= 0.9 &&
      (this.rating === null || top.track.rating === this.rating) &&
      (this.query.duration === null ||
        (top.durationDifference !== null && top.durationDifference <= 5));
    return {
      candidates: winner,
      confident,
      needsCatalog,
      reason: top.albumVersionFallback ? "album_version_fallback" : preference,
      leaders: [top],
    };
  }
  hasPlausibleIdentity(tracks: Iterable<Track>) {
    return [...tracks].some((track) => {
      const artist = this.artistScore(track);
      return (
        (!this.query.artist || artist >= 0.86) &&
        this.titleScore(track, artist) >= 0.86
      );
    });
  }
}
