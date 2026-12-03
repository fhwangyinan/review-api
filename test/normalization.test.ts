import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  romaji,
  romanizeHangul,
  simplified,
  traditional,
} from "../src/names.js";
const data = JSON.parse(
  readFileSync(
    new URL("./fixtures/normalization.json", import.meta.url),
    "utf8",
  ),
);
test("matches the kana romanization reference, including long vowels", () => {
  for (const [text, expected] of data.kana)
    assert.equal(romaji(text), expected, text);
  for (const text of data.rejectedKana)
    assert.doesNotThrow(() => romaji(text), text);
});
test("matches reference romanization for all 11172 Korean syllables and sound-change examples", () => {
  for (const [text, expected] of data.hangul)
    assert.equal(romanizeHangul(text), expected, text);
});
test("preserves phrase-aware simplified/traditional conversion", () => {
  for (const [text, simple, trad] of data.chinese) {
    assert.equal(simplified(text), simple, text);
    assert.equal(traditional(text), trad, text);
  }
});
