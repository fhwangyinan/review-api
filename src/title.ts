import { Name, nfkc, simplified } from "./names.js";
export const versions = [
  "live",
  "remix",
  "acoustic",
  "instrumental",
  "cover",
  "rerecording",
  "remaster",
  "demo",
  "radio",
  "spedUp",
  "slowed",
  "drumless",
] as const;
export type Version = (typeof versions)[number];
export type Rating = "clean" | "explicit";
const aliases: Record<Version, string[]> = {
  live: ["live", "现场", "演唱会", "ライブ", "라이브"],
  remix: ["remix", "mix", "混音", "リミックス", "리믹스"],
  acoustic: ["acoustic", "unplugged", "不插电", "アコースティック", "어쿠스틱"],
  instrumental: [
    "instrumental",
    "karaoke",
    "伴奏",
    "纯音乐",
    "钢琴版",
    "インスト",
    "カラオケ",
    "반주",
  ],
  cover: ["cover", "翻唱", "カバー", "커버"],
  rerecording: ["re recorded", "rerecorded", "re recording", "rerecording"],
  remaster: ["remaster", "remastered", "重制", "リマスター", "리마스터"],
  demo: ["demo", "小样", "デモ", "데모"],
  radio: ["radio edit", "radio version", "电台剪辑", "电台版"],
  spedUp: ["sped up", "加速版"],
  slowed: ["slowed", "慢速版", "降速版"],
  drumless: ["drumless"],
};
export const creditWords = /[\p{L}\p{N}]+/gu;
export const year = /\b(?:19|20)\d{2}\b/;
const bracketSuffix = /\s*(?:\(([^()]*)\)|\[([^\[\]]*)\]|【([^】]*)】)\s*$/;
const dashSuffix = /\s[-–—]\s+((?:(?!\s[-–—]\s)[^\[\]()【】])+)\s*$/;
const editionSuffix =
  /\s*([现現][场場]版|演唱[会會]版|混音版|翻唱版|伴奏版|[纯純]音[乐樂]版|不插[电電]版|重[制製]版|小[样樣]版|ライブ版|라이브 버전|\bradio edit|\bsped[ -]up(?: version)?|\bslowed(?:[ -]down)?(?: version)?)\s*$/;
const guestCredit =
  /\s*(?:\((?:feat\.?|ft\.?|featuring)\s+[^()]+\)|\[(?:feat\.?|ft\.?|featuring)\s+[^\[\]]+\])\s*$/;
export const words = (value: string) => value.match(creditWords) ?? [];
export function versionLabel(
  source: string,
): { kind: Version; detail: string } | null {
  const text = simplified(nfkc(source).toLowerCase()),
    tokens = words(text).join(" "),
    y = year.exec(tokens),
    leading = y?.index === 0 ? tokens.slice(y[0].length).trimStart() : tokens;
  for (const kind of versions)
    for (const alias of aliases[kind]) {
      const latin = /^[a-z ]+$/.test(alias),
        matches = latin
          ? ` ${tokens} `.includes(` ${alias} `)
          : text.includes(alias);
      if (!matches) continue;
      if (
        kind === "live" &&
        !(latin
          ? leading === alias || leading.startsWith(alias + " ")
          : text.startsWith(alias))
      )
        continue;
      return {
        kind,
        detail: (latin ? tokens : text).replace(alias, "").trim(),
      };
    }
  return /^[\p{L}\p{M}]+['’]s version$/u.test(text)
    ? { kind: "rerecording", detail: "" }
    : null;
}
function ratingLabel(source: string): Rating | null {
  const tokens = words(simplified(nfkc(source).toLowerCase()));
  while (["version", "edit", "lyrics"].includes(tokens.at(-1) ?? ""))
    tokens.pop();
  const aliases: Record<string, Rating> = {
    clean: "clean",
    censored: "clean",
    explicit: "explicit",
    uncensored: "explicit",
  };
  const label = tokens.join(" ");
  return Object.hasOwn(aliases, label) ? aliases[label] : null;
}
export function location(text: string): Name | null {
  const match = /^live (?:at|in|from)\s+(.+)$/.exec(text);
  return match ? new Name(match[1]) : null;
}
export function albumVersion(source: string, title: Title): Version | null {
  if (title.version || !source) return title.version;
  const text = simplified(nfkc(source).toLowerCase());
  return /^live (?:at|in|from)\b|\blive lounge\b|演唱会|现场录音/.test(text)
    ? "live"
    : /\bkaraoke\b|カラオケ|伴奏合集/.test(text)
      ? "instrumental"
      : null;
}
export const containsAll = <T>(set: ReadonlySet<T>, other: ReadonlySet<T>) =>
  [...other].every((value) => set.has(value));
export class Title {
  readonly complete: Name;
  readonly name: Name;
  readonly base: Name;
  readonly baseText: string;
  readonly withoutRating: string;
  readonly qualifiers = new Set<string>();
  readonly versions = new Set<Version>();
  readonly years = new Map<Version, string | null>();
  contentRating: Rating | null = null;
  liveLocation: Name | null = null;
  editionDetail: Name | null = null;
  constructor(source: string) {
    const normalized = nfkc(source)
      .toLowerCase()
      .replace(guestCredit, "")
      .trimEnd();
    this.complete = new Name(normalized);
    let stem = normalized;
    const labels: string[] = [],
      nonRatingLabels: string[] = [];
    for (;;) {
      const suffix =
        bracketSuffix.exec(stem) ??
        dashSuffix.exec(stem) ??
        editionSuffix.exec(stem);
      if (!suffix || suffix.index === 0) break;
      const label = suffix
          .slice(1)
          .find((value) => value !== undefined)!
          .trim(),
        simple = simplified(label),
        rating = ratingLabel(simple);
      if (rating) this.contentRating ??= rating;
      else {
        const edition = versionLabel(simple),
          rawLabel = suffix[0];
        nonRatingLabels.push(rawLabel);
        if (!edition) {
          labels.push(rawLabel);
          const qualifier = new Name(label).keys.keys().next().value;
          if (qualifier) this.qualifiers.add(qualifier);
        } else {
          let attribute: ReturnType<typeof versionLabel> = edition,
            remaining = simple;
          while (attribute) {
            this.versions.add(attribute.kind);
            this.years.set(
              attribute.kind,
              this.years.get(attribute.kind) ??
                year.exec(remaining)?.[0] ??
                null,
            );
            this.liveLocation ??= location(remaining);
            if (attribute.detail === remaining) break;
            remaining = attribute.detail;
            attribute = versionLabel(remaining);
          }
          if (this.versions.has("live"))
            this.liveLocation =
              location("live " + remaining) ?? this.liveLocation;
          if (edition.kind === "remix" || edition.kind === "remaster") {
            const detail = new Name(
              words(remaining)
                .filter((word) => !["version", "edition", "版"].includes(word))
                .join(" "),
            );
            if (detail.keys.size) this.editionDetail = detail;
          }
        }
      }
      stem = stem.slice(0, suffix.index).trimEnd();
    }
    this.baseText = stem;
    this.base = new Name(stem);
    this.name = new Name(stem + labels.reverse().join(""));
    this.withoutRating = stem + nonRatingLabels.reverse().join("");
  }
  get hasQualifier() {
    return this.qualifiers.size > 0;
  }
  get version(): Version | null {
    return versions.find((value) => this.versions.has(value)) ?? null;
  }
  get year() {
    return this.version ? (this.years.get(this.version) ?? null) : null;
  }
  canCompareBase(other: Title) {
    return (
      this.qualifiers.size !== other.qualifiers.size &&
      (containsAll(this.qualifiers, other.qualifiers) ||
        containsAll(other.qualifiers, this.qualifiers)) &&
      this.base.matches(other.base) >= 2
    );
  }
  hasSameQualifiers(other: Title) {
    return (
      this.qualifiers.size === other.qualifiers.size &&
      containsAll(this.qualifiers, other.qualifiers)
    );
  }
  ratingConflictsWith(other: Title) {
    return (
      !!this.contentRating &&
      !!other.contentRating &&
      this.contentRating !== other.contentRating
    );
  }
}
