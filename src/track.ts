import {
  albumText,
  catalogText,
  Name,
  artistNames,
  creditForms,
  isMap,
  names,
  nfkc,
} from "./names.js";
import {
  Title,
  albumVersion,
  location,
  versions,
  versionLabel,
  year,
  type Rating,
  type Version,
} from "./title.js";
export interface SongQuery {
  title: string;
  artist: string;
  album: string;
  duration: number | null;
}
export interface AliasEntry {
  titles: string[];
  artists: string[];
  albums: string[];
}
export class SongAliases {
  readonly byId = new Map<number, AliasEntry>();
  constructor(source?: string | Record<string, unknown>) {
    if (source === undefined) return;
    const data = typeof source === "string" ? JSON.parse(source) : source;
    if (!isMap(data)) throw new TypeError("Expected aliases keyed by song ID");
    for (const [key, value] of Object.entries(data)) {
      const id = /^\+?\d+$/.test(key) ? Number(key) : NaN;
      if (!Number.isSafeInteger(id) || id <= 0 || !isMap(value))
        throw new TypeError("Invalid alias entry for song ID " + key);
      const list = (field: string): string[] => {
        const items = value[field];
        if (items == null) return [];
        if (
          !Array.isArray(items) ||
          items.some((item) => typeof item !== "string")
        )
          throw new TypeError(`The ${field} field must be a list of strings`);
        return items.map((item) => item.trim()).filter(Boolean);
      };
      this.byId.set(id, {
        titles: list("titles"),
        artists: list("artists"),
        albums: list("albums"),
      });
    }
  }
}
export const integer = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value);
export const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
export const maps = (value: unknown): Record<string, any>[] =>
  Array.isArray(value) ? value.filter(isMap) : [];
export const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
type Identity = { title: string; artistIds: string };
type Recording = { identity: Identity; durationMs: number; audio: unknown };
export interface ArtistCredit {
  id: number | null;
  names: Set<string>;
}
function mergeArtistCredits(
  primary: ArtistCredit[],
  previous: ArtistCredit[],
): ArtistCredit[] {
  const matches = (a: ArtistCredit, b: ArtistCredit) =>
    a.id !== null && b.id !== null
      ? a.id === b.id
      : [...a.names].some((name) => new Name(name).bestMatch(b.names) >= 2);
  return primary.map((credit) => {
    const compatible = previous.filter((old) => matches(credit, old));
    const old =
      compatible.length === 1 &&
      primary.filter((other) => matches(other, compatible[0])).length === 1
        ? compatible[0]
        : null;
    return {
      id: credit.id,
      names: new Set([...credit.names, ...(old?.names ?? [])]),
    };
  });
}
interface TrackData {
  albumId: number | null;
  id: number;
  titles: Set<string>;
  artists: Set<string>;
  albums: Set<string>;
  duration: number | null;
  recording: Recording | null;
  popularity: number | null;
  identity: Identity | null;
  rightsHolder: number | null;
  releaseSlot: { disc: number; track: number } | null;
  artistIds: Set<number>;
  hasArtistIds: boolean;
  artistCreditCount: number;
  artistCredits: ArtistCredit[];
  studioRelease: boolean;
  liveRelease: boolean;
}
export class Track implements TrackData {
  albumId!: number | null;
  id!: number;
  titles!: Set<string>;
  artists!: Set<string>;
  albums!: Set<string>;
  duration!: number | null;
  recording!: Recording | null;
  popularity!: number | null;
  identity!: Identity | null;
  rightsHolder!: number | null;
  releaseSlot!: { disc: number; track: number } | null;
  artistIds!: Set<number>;
  hasArtistIds!: boolean;
  artistCreditCount!: number;
  artistCredits!: ArtistCredit[];
  studioRelease!: boolean;
  liveRelease!: boolean;
  private _titleInfo?: Title[];
  private _albumTitles?: Title[];
  private _artistNames?: Set<string>;
  private _versions?: Set<Version>;
  private _albumInfo?: Title;
  constructor(data: TrackData) {
    Object.assign(this, data);
  }
  get titleInfo() {
    return (this._titleInfo ??= Array.from(
      this.titles,
      (name) => new Title(name),
    ));
  }
  get albumTitles() {
    return (this._albumTitles ??= Array.from(
      this.albums,
      (name) => new Title(albumText(name)),
    ));
  }
  get albumInfo() {
    return (this._albumInfo ??= this.albumTitles[0] ?? new Title(""));
  }
  get rating(): Rating | null {
    return this.titleInfo[0].contentRating ?? this.albumInfo.contentRating;
  }
  get versions() {
    return (this._versions ??= new Set<Version>([
      ...this.titleInfo[0].versions,
      ...this.albumInfo.versions,
      ...(albumVersion([...this.albums][0] ?? "", this.albumInfo)
        ? [albumVersion([...this.albums][0] ?? "", this.albumInfo)!]
        : []),
      ...(this.liveRelease ? ["live" as const] : []),
    ]));
  }
  get version(): Version | null {
    return versions.find((value) => this.versions.has(value)) ?? null;
  }
  get liveLocation() {
    return (
      this.titleInfo[0].liveLocation ??
      this.albumInfo.liveLocation ??
      location(this.albumInfo.baseText)
    );
  }
  get liveYear() {
    return (
      this.titleInfo[0].years.get("live") ??
      this.albumInfo.years.get("live") ??
      year.exec(this.albumInfo.baseText)?.[0] ??
      null
    );
  }
  get artistNames() {
    return (this._artistNames ??= new Set(
      [
        ...this.artists,
        ...this.artistCredits.flatMap((credit) => [...credit.names]),
      ]
        .flatMap(artistNames)
        .flatMap(creditForms),
    ));
  }
  static fromApi(
    id: number,
    name: string,
    song: Record<string, any>,
    alias?: AliasEntry,
  ): Track {
    name = catalogText(name);
    const artists = maps(song.ar ?? song.artists),
      credited = artists.filter(
        (artist) =>
          names(artist).length > 0 || (integer(artist.id) && artist.id > 0),
      );
    const credits = new Map<number | string, ArtistCredit>();
    for (const artist of credited) {
      const id = integer(artist.id) && artist.id > 0 ? artist.id : null;
      const variants = names(artist);
      const key = id ?? nfkc(variants[0]).toLowerCase();
      const existing = credits.get(key);
      if (existing) for (const value of variants) existing.names.add(value);
      else credits.set(key, { id, names: new Set(variants) });
    }
    const rawDuration = [song.dt, song.duration].find(
        (value) => finite(value) && value > 0,
      ),
      duration = finite(rawDuration) && rawDuration > 0 ? rawDuration : null;
    const popularity = song.pop ?? song.popularity,
      rights = song.cp ?? song.copyrightId,
      album = song.al ?? song.album;
    const ids = artists.map((artist) => artist.id).filter(integer);
    const identity =
      artists.length > 0 &&
      ids.length === artists.length &&
      ids.every((id) => id > 0)
        ? {
            title: nfkc(name).trim().toLowerCase(),
            artistIds: [...new Set(ids)].sort((a, b) => a - b).join(","),
          }
        : null;
    const encoding = (data: any) =>
      isMap(data) &&
      integer(data.size) &&
      data.size > 0 &&
      finite(data.vd) &&
      data.vd !== 0
        ? { bytes: data.size, volume: data.vd }
        : null;
    const high = encoding(song.h),
      medium = encoding(song.m),
      fileId = isMap(song.hMusic)
        ? song.hMusic.id
        : isMap(song.h)
          ? song.h.fid
          : null;
    const audio =
      integer(fileId) && fileId > 0
        ? { fileId }
        : high
          ? integer(song.sq?.size) && song.sq.size > 0
            ? { high, losslessBytes: song.sq.size }
            : medium
              ? { high, medium }
              : null
          : null;
    const rawDisc = song.cd ?? song.disc,
      disc = integer(rawDisc)
        ? rawDisc
        : parseInteger(String(rawDisc ?? "").trim());
    const type = isMap(album)
        ? String(album.type ?? "")
            .trim()
            .toLowerCase()
        : "",
      subtype = isMap(album)
        ? String(album.subType ?? "")
            .trim()
            .toLowerCase()
        : "";
    return new Track({
      albumId:
        isMap(album) && integer(album.id) && album.id > 0 ? album.id : null,
      id,
      titles: new Set([name, ...names(song), ...(alias?.titles ?? [])]),
      artists: new Set([...credited.flatMap(names), ...(alias?.artists ?? [])]),
      albums: new Set([...names(album), ...(alias?.albums ?? [])]),
      duration: duration === null ? null : duration / 1000,
      recording:
        duration !== null && identity && audio
          ? { identity, durationMs: duration, audio }
          : null,
      popularity: finite(popularity) ? popularity : null,
      identity,
      rightsHolder: integer(rights) && rights > 0 ? rights : null,
      releaseSlot:
        disc !== null && disc > 0 && integer(song.no) && song.no > 0
          ? { disc, track: song.no }
          : null,
      artistIds: new Set(ids.filter((id) => id > 0)),
      hasArtistIds: ids.some((id) => id > 0),
      artistCreditCount: credits.size,
      artistCredits: [...credits.values()],
      studioRelease:
        ["ep", "single", "单曲", "ep/single"].includes(type) ||
        ["studio", "studio album", "录音室版"].includes(subtype),
      liveRelease: !!subtype && versionLabel(subtype)?.kind === "live",
    });
  }
  withDetails(detail: Track): Track {
    return new Track({
      albumId: detail.albumId ?? this.albumId,
      id: this.id,
      titles: new Set([...detail.titles, ...this.titles]),
      artists: detail.hasArtistIds
        ? detail.artists
        : new Set([...detail.artists, ...this.artists]),
      albums: new Set([...detail.albums, ...this.albums]),
      duration: detail.duration ?? this.duration,
      recording: detail.recording ?? this.recording,
      popularity: detail.popularity ?? this.popularity,
      identity: detail.identity ?? this.identity,
      rightsHolder: detail.rightsHolder ?? this.rightsHolder,
      releaseSlot: detail.releaseSlot ?? this.releaseSlot,
      artistIds: detail.hasArtistIds ? detail.artistIds : this.artistIds,
      hasArtistIds: detail.hasArtistIds || this.hasArtistIds,
      artistCreditCount: detail.hasArtistIds
        ? detail.artistCreditCount
        : Math.max(this.artistCreditCount, detail.artistCreditCount),
      artistCredits:
        detail.hasArtistIds ||
        (!this.hasArtistIds &&
          detail.artistCredits.length >= this.artistCredits.length)
          ? mergeArtistCredits(detail.artistCredits, this.artistCredits)
          : mergeArtistCredits(this.artistCredits, detail.artistCredits),
      studioRelease: detail.studioRelease || this.studioRelease,
      liveRelease: detail.liveRelease || this.liveRelease,
    });
  }
}
export function parseInteger(value: string): number | null {
  if (!/^[+-]?\d+$/.test(value.trim())) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}
