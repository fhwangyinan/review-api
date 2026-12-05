import { toRomaji } from "wanakana";
import t2s from "./data/t2s.json" with { type: "json" };
import s2t from "./data/s2t.json" with { type: "json" };
import pt2s from "./data/phrases-t2s.json" with { type: "json" };
import ps2t from "./data/phrases-s2t.json" with { type: "json" };
import hangul from "./data/hangul.json" with { type: "json" };
export const containsKana = /[\u3041-\u30ff]/;
export const containsHangul = /[\uac00-\ud7a3]/;
const containsHan = /[\u3007\u3400-\u9fff\uf900-\ufad9\u{20000}-\u{323af}]/u;
const phraseMax = (map: Record<string, string>) =>
  Object.keys(map).reduce((max, key) => Math.max(max, [...key].length), 0);
const tMax = phraseMax(pt2s),
  sMax = phraseMax(ps2t);
function convert(
  text: string,
  chars: Record<string, string>,
  phrases: Record<string, string>,
  max: number,
): string {
  if (!containsHan.test(text)) return text;
  const runes = [...text];
  let result = "";
  for (let i = 0; i < runes.length;) {
    let found = false;
    for (let n = Math.min(max, runes.length - i); n >= 2; n--) {
      const word = runes.slice(i, i + n).join(""),
        replacement = Object.hasOwn(phrases, word) ? phrases[word] : undefined;
      if (replacement) {
        result += replacement.trim();
        i += n;
        found = true;
        break;
      }
    }
    if (!found) {
      const char = runes[i++];
      result += chars[char] ?? char;
    }
  }
  return result;
}
export const simplified = (text: string) => convert(text, t2s, pt2s, tMax);
export const traditional = (text: string) => convert(text, s2t, ps2t, sMax);
const romajiOptions = { customRomajiMapping: { ゎ: "wa" } };
export function romaji(text: string): string {
  // Match kana_kit's katakana long-vowel treatment before the shared Hepburn map.
  const chars = [...text],
    result: string[] = [];
  let previous = "";
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i],
      code = char.codePointAt(0)!;
    if (
      char === "・" ||
      (char === "ー" && i === 0) ||
      ["ヶ", "ヵ"].includes(char)
    ) {
      result.push(char);
      continue;
    }
    if (previous && char === "ー" && i > 0) {
      const vowel = toRomaji(previous, romajiOptions).at(-1)!;
      if (/^[ァ-ヶ]$/.test(chars[i - 1]) && vowel === "o") {
        result.push("お");
        continue;
      }
      if (previous === "ゎ") {
        result.pop();
        result.push("わ", "あ");
        continue;
      }
      result.push(
        (
          { a: "あ", i: "い", u: "う", e: "え", o: "う" } as Record<
            string,
            string
          >
        )[vowel] ?? "ー",
      );
      continue;
    }
    if (code >= 0x30a1 && code <= 0x30fa) {
      previous = String.fromCodePoint(code - 0x60);
      result.push(previous);
      continue;
    }
    previous = "";
    result.push(char);
  }
  return toRomaji(result.join(""), romajiOptions);
}
// Sound-change rules and tables adapted from hangul_utils 1.0.2.
export function romanizeHangul(text: string): string {
  const {
    choseongs: c,
    jungseongs: v,
    jongseongs: f,
    romanChoseongs: rc,
    romanJungseongs: rv,
    romanJongseongs: rf,
  } = hangul;
  type Syllable = { c: string; v: string; f: string };
  const decode = (ch: string): Syllable | null => {
    const n = ch.charCodeAt(0) - 0xac00;
    return n >= 0 && n < 11172
      ? {
          c: c[Math.floor(n / 588)],
          v: v[Math.floor((n % 588) / 28)],
          f: f[n % 28],
        }
      : null;
  };
  const syllables = [...text].map((char) => ({ char, value: decode(char) }));
  for (let i = 0; i < syllables.length - 1; i++) {
    const a = syllables[i].value,
      b = syllables[i + 1].value;
    if (!a || !b || !a.f) continue;
    if (b.c === "ㅇ" && ["ㅑ", "ㅕ", "ㅛ", "ㅠ", "ㅒ", "ㅖ"].includes(b.v))
      b.c = a.f === "ㄹ" ? "ㄹ" : "ㄴ";
    if (["ㄱ", "ㄷ", "ㅂ"].includes(a.f) && ["ㄴ", "ㅁ"].includes(b.c))
      a.f = ["ㅇ", "ㄴ", "ㅁ"][["ㄱ", "ㄷ", "ㅂ"].indexOf(a.f)];
    if (["ㅁ", "ㅇ"].includes(a.f) && b.c === "ㄹ") b.c = "ㄴ";
    if (["ㄱ", "ㄷ", "ㅂ"].includes(a.f) && b.c === "ㄹ") {
      a.f = ["ㅇ", "ㄴ", "ㅁ"][["ㄱ", "ㄷ", "ㅂ"].indexOf(a.f)];
      b.c = "ㄴ";
    }
    if (a.f === "ㄴ" && b.c === "ㄹ") a.f = "ㄹ";
    if (a.f === "ㄹ" && b.c === "ㄴ") b.c = "ㄹ";
    if (a.f === "ㅌ" && b.c === "ㅇ" && b.v === "ㅣ") {
      a.f = "";
      b.c = "ㅊ";
    }
    if (a.f === "ㄷ" && b.c === "ㅇ" && b.v === "ㅣ") {
      a.f = "";
      b.c = "ㅈ";
    }
    if (a.f === "ㅎ" && ["ㄱ", "ㄷ", "ㅂ", "ㅈ"].includes(b.c)) {
      a.f = "";
      b.c = ["ㅋ", "ㅌ", "ㅍ", "ㅊ"][["ㄱ", "ㄷ", "ㅂ", "ㅈ"].indexOf(b.c)];
    }
  }
  return syllables
    .map(({ char, value: a }, i) => {
      if (!a) {
        const index = c.indexOf(char);
        return index >= 0 ? rc[index] : char;
      }
      let onset = rc[c.indexOf(a.c)];
      if (a.c === "ㄹ" && syllables[i - 1]?.value?.f === "ㄹ") onset = "l";
      return onset + rv[v.indexOf(a.v)] + rf[f.indexOf(a.f)];
    })
    .join("");
}
export const nfkc = (text: string) => text.normalize("NFKC");
export const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/[\p{P}\p{Z}\s]+/gu, "");
export const similarity = (strength: number) =>
  strength === 3 ? 1 : strength === 2 ? 0.97 : strength === 1 ? 0.88 : 0;
const nameKeys = new Map<string, ReadonlyMap<string, number>>();
export class Name {
  readonly keys: ReadonlyMap<string, number>;
  constructor(source: string) {
    const cached = nameKeys.get(source);
    if (cached) {
      this.keys = cached;
      return;
    }
    const normalized = nfkc(source).toLowerCase();
    const kana = [...normalized]
      .map((char) => {
        const n = char.codePointAt(0)!;
        return n >= 0x30a1 && n <= 0x30f6
          ? String.fromCodePoint(n - 0x60)
          : char;
      })
      .join("");
    const direct = fold(kana),
      keys = new Map<string, number>();
    const add = (key: string, strength: number) => {
      if (key && !keys.has(key)) keys.set(key, strength);
    };
    if (direct) {
      add(direct, 3);
      if (containsKana.test(kana)) add(fold(romaji(kana)), 1);
      if (containsHangul.test(kana)) add(fold(romanizeHangul(kana)), 1);
      if (containsHan.test(kana)) add(fold(simplified(kana)), 2);
    }
    this.keys = keys;
    if (nameKeys.size >= 2048) nameKeys.delete(nameKeys.keys().next().value!);
    nameKeys.set(source, keys);
  }
  matches(other: Name): number {
    let best = 0;
    for (const [key, strength] of this.keys)
      best = Math.max(best, Math.min(strength, other.keys.get(key) ?? 0));
    return best;
  }
  bestMatch(names: Iterable<string>): number {
    let best = 0;
    for (const name of names)
      best = Math.max(best, this.matches(new Name(name)));
    return best;
  }
  titleSimilarity(other: Name): number {
    const strength = this.matches(other);
    if (strength) return similarity(strength);
    const a = [...(this.keys.keys().next().value ?? "")],
      b = [...(other.keys.keys().next().value ?? "")];
    const length = Math.max(a.length, b.length);
    if (
      Math.min(a.length, b.length) < 4 ||
      length > 128 ||
      Math.abs(a.length - b.length) > Math.max(1, length * 0.2)
    )
      return 0;
    let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 0; i < a.length; i++) {
      const row = [i + 1];
      for (let j = 0; j < b.length; j++)
        row.push(
          Math.min(
            row[j] + 1,
            previous[j + 1] + 1,
            previous[j] + (a[i] === b[j] ? 0 : 1),
          ),
        );
      previous = row;
    }
    return 1 - previous[b.length] / length;
  }
}
export function names(value: unknown): string[] {
  if (!isMap(value)) return [];
  return [
    "name",
    "alia",
    "alias",
    "aliases",
    "tns",
    "transNames",
    "transName",
    "trans",
  ]
    .flatMap((field) =>
      typeof value[field] === "string"
        ? [value[field] as string]
        : Array.isArray(value[field])
          ? (value[field] as unknown[]).filter(
              (s): s is string => typeof s === "string",
            )
          : [],
    )
    .map(catalogText)
    .filter(Boolean);
}
/** Decode display escaping and the search highlighter, preserving edition annotations. */
export function catalogText(value: string): string {
  const entities: Record<string, string> = {
    amp: "&",
    quot: '"',
    apos: "'",
    lt: "<",
    gt: ">",
    nbsp: " ",
  };
  return value
    .replace(/&(?:amp|quot|apos|lt|gt|nbsp|#\d+|#x[0-9a-f]+);/gi, (entity) => {
      const key = entity.slice(1, -1).toLowerCase();
      if (Object.hasOwn(entities, key)) return entities[key];
      const n = key.startsWith("#x")
        ? Number.parseInt(key.slice(2), 16)
        : Number(key.slice(1));
      return Number.isInteger(n) &&
        n >= 32 &&
        n <= 0x10ffff &&
        !(n >= 0xd800 && n <= 0xdfff)
        ? String.fromCodePoint(n)
        : entity;
    })
    .replace(/<\/?em(?:\s+[^>]*)?>/gi, "")
    .trim();
}
export function isMap(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function artistNames(value: string): string[] {
  const name = nfkc(value).trim();
  if (!name) return [];
  const extra =
    /^(.+?)\s*\(([^()]+)\)$/.exec(name) ??
    /^([\u3400-\u9fff\uac00-\ud7a3]{2,})\s*([A-Za-z][A-Za-z .!\x27-]+)$/.exec(
      name,
    );
  return extra ? [name, extra[1].trim(), extra[2].trim()] : [name];
}
export const explicitArtistSeparators =
  /[;、|•●∙‧▪×\r\n]|\s+(?:feat\.?|ft\.?|featuring|with|vs\.?)\s+/i;
export const artistSeparators = new RegExp(
  explicitArtistSeparators.source + "|[/,]|\\s+(?:[&+·・]|and|x)\\s+",
  "i",
);
export const creditForms = (name: string) => [
  name,
  nfkc(name).replace(new RegExp(artistSeparators.source, "gi"), " ").trim(),
];
export function splitArtists(
  value: string,
  separator: RegExp,
  compactSymbols = true,
): string[][] {
  const text = compactSymbols
    ? value
        // Normalize complete infix credits, preserving intrinsic leading/trailing
        // symbols such as +44 and A+. Whole-name matching still uses the original.
        .replace(/(?<=[^\s&+])\s*([&+])\s*(?=[^\s&+])/g, " $1 ")
    : value;
  const closing: Record<string, string> = {
    "(": ")",
    "[": "]",
    "{": "}",
    "【": "】",
  };
  const stack: string[] = [],
    parts: string[] = [];
  let scanned = 0,
    start = 0;
  for (const match of text.matchAll(
    new RegExp(
      separator.source,
      separator.flags.includes("g") ? separator.flags : separator.flags + "g",
    ),
  )) {
    while (scanned < match.index!) {
      const char = text[scanned++];
      if (Object.hasOwn(closing, char)) stack.push(closing[char]);
      else if (stack.at(-1) === char) stack.pop();
    }
    if (!stack.length) {
      parts.push(text.slice(start, match.index));
      start = match.index! + match[0].length;
    }
  }
  parts.push(text.slice(start));
  return parts.map(artistNames).filter((names) => names.length > 0);
}
export function albumText(value: string): string {
  return nfkc(value).replace(
    /^([一二三四五六七八九]?十[一二三四五六七八九]?)(?=[\u3400-\u9fff])/,
    (word) => {
      const digits = "〇一二三四五六七八九",
        [a, b] = word.split("十");
      return String(
        10 * (a ? digits.indexOf(a) : 1) + (b ? digits.indexOf(b) : 0),
      );
    },
  );
}
