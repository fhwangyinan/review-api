import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Matcher } from "../src/matcher.js";
import { Track } from "../src/track.js";
import { ProviderTransport, createReviewApi } from "../src/index.js";
import { splitArtists, artistSeparators } from "../src/names.js";
import { FixtureTransport, sample } from "./helpers.js";
const fixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/compact-collaboration.json", import.meta.url),
    "utf8",
  ),
);
const parse = (raw: any) => Track.fromApi(raw.id, raw.name, raw);
const song = (names: string[], title = "Signal") => ({
  ...sample(8, title),
  ar: names.map((name, i) => ({ id: 100 + i, name })),
});

test("infix collaboration credits normalize compact, mixed-space and fullwidth symbols", () => {
  const track = parse(song(["First", "Second"]));
  for (const artist of [
    "First&Second",
    "First & Second",
    "First& Second",
    "First &Second",
    "First+Second",
    "First + Second",
    "First＋Second",
    "First＆Second",
  ]) {
    const m = new Matcher({
      title: "Signal",
      artist,
      album: "Album",
      duration: 200,
    });
    assert.equal(m.artistScore(track), 1, artist);
    assert.ok(m.score(track), artist);
  }
  const m = new Matcher({
    title: "Signal",
    artist: "王赫野&黄龄",
    album: "过海",
    duration: 227,
  });
  assert.deepEqual(m.artistParts, [["王赫野"], ["黄龄"]]);
  assert.equal(m.catalogArtist, "王赫野&黄龄"); // Do not resolve an ambiguous whole credit as a solo identity.
});

test("compact collaboration credits do not match a missing or different partner", () => {
  for (const artist of ["First&Second", "First+Second"]) {
    const m = new Matcher({
      title: "Signal",
      artist,
      album: "Album",
      duration: 200,
    });
    for (const artists of [
      ["First"],
      ["Second"],
      ["First", "Different"],
      ["Different", "Second"],
    ])
      assert.equal(
        m.score(parse(song(artists))),
        null,
        artist + " vs " + artists.join("/"),
      );
  }
});

test("literal band names and intrinsic prefix/suffix symbols remain intact", () => {
  for (const artist of [
    "Simon&Garfunkel",
    "Simon & Garfunkel",
    "R+R=NOW",
    "R+R",
    "+44",
    "A+",
    "R++X",
  ]) {
    const m = new Matcher({
      title: "Signal",
      artist,
      album: "Album",
      duration: 200,
    });
    assert.equal(m.artistScore(parse(song([artist]))), 1, artist);
    assert.ok(m.score(parse(song([artist]))));
  }
  for (const [artist, other] of [
    ["+44", "44"],
    ["A+", "A"],
    ["R+R", "RR"],
    ["R++X", "RX"],
  ]) {
    const m = new Matcher({
      title: "Signal",
      artist,
      album: "Album",
      duration: 200,
    });
    assert.equal(m.score(parse(song([other]))), null, artist + " vs " + other);
  }
  assert.deepEqual(splitArtists("+44", artistSeparators), [["+44"]]);
  assert.deepEqual(splitArtists("A+", artistSeparators), [["A+"]]);
});

test("compact artist credits still reject conflicting versions and durations", () => {
  const m = new Matcher({
    title: "Signal",
    artist: "First&Second",
    album: "Album",
    duration: 200,
  });
  for (const title of ["Signal (Live)", "Signal (伴奏)", "Signal (Remix)"])
    assert.equal(m.score(parse(song(["First", "Second"], title))), null, title);
  const wrongDuration = { ...song(["First", "Second"]), dt: 240000 };
  assert.equal(m.score(parse(wrongDuration)), null);
});

test("captured provider data accepts the studio collaboration despite a local album-name difference", async () => {
  const transport = new ProviderTransport("qq", "https://qq.test", async () =>
    Response.json(fixture.qq),
  );
  const page = await transport.request(
    "/search",
    { keywords: fixture.query.title, type: "1" },
    AbortSignal.timeout(1000),
  );
  const tracks = page.body.result.songs.map(parse),
    matcher = new Matcher(fixture.query),
    match = matcher.best(tracks, true);
  assert.equal(match.reason, "matched");
  assert.deepEqual(
    match.candidates.map((c) => c.track.id),
    [fixture.expectedId],
  );
  assert.equal(match.candidates[0].artist, 1);
  assert.equal(match.candidates[0].durationDifference, 0);
  assert.equal(match.candidates[0].score, 98);
  for (const t of tracks.filter((t: Track) => t.id !== fixture.expectedId))
    assert.equal(matcher.score(t), null, String(t.id));
});

test("full multi-source lookup reaches QQ comments for the original collaboration and never mixes sources", async () => {
  const calls: URL[] = [];
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(url);
    assert.equal(url.hostname, "qq.test");
    if (url.pathname === "/search") return Response.json(fixture.qq);
    if (url.pathname === "/comment/count")
      return Response.json({ code: 200, count: 20292 });
    assert.equal(url.pathname, "/comment/hot");
    assert.equal(url.searchParams.get("id"), String(fixture.expectedId));
    return Response.json({
      code: 200,
      comments: [
        {
          id: "fixture-comment",
          content: "Replay comment",
          nick: "Listener",
          time: 1700000000,
        },
      ],
      total: 524,
      more: false,
    });
  };
  const api = createReviewApi({
    upstream: "https://ne.test",
    qqUpstream: "https://qq.test",
    kugouUpstream: "https://kg.test",
    sourceOrder: ["netease", "qq", "kugou"],
    transport: new FixtureTransport({ searchTracks: [], cloudTracks: [] }),
    fetcher,
  });
  for (const legacy of [false, true]) {
    const params = new URLSearchParams({
      ...(legacy
        ? {
            song_name: fixture.query.title,
            singer_name: fixture.query.artist,
            album_name: fixture.query.album,
          }
        : fixture.query),
      duration: String(fixture.query.duration),
      limit: "2",
    });
    const response = await api.fetch(
      new Request("https://test/" + (legacy ? "" : "comments") + "?" + params),
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.source, "qq");
    assert.equal(
      (legacy ? body.body : body.comments)[0].commentId,
      "fixture-comment",
    );
  }
  assert.ok(calls.some((c) => c.pathname === "/comment/hot"));
});
