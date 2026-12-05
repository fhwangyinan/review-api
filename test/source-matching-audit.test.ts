import { test } from "node:test";
import assert from "node:assert/strict";
import { createReviewApi, ProviderTransport } from "../src/index.js";
import { Matcher } from "../src/matcher.js";
import { Track, type SongQuery } from "../src/track.js";
import { catalogText, splitArtists, artistSeparators } from "../src/names.js";
import { type CommentSource } from "../src/source-router.js";
import { FixtureTransport, sample } from "./helpers.js";

type Artist = { id?: number; name: string; alias?: string[] };
type Case = {
  name: string;
  query?: Partial<SongQuery>;
  title?: string;
  artists?: Artist[];
  alias?: string[];
  album?: string;
  duration?: number;
  accepted: boolean;
};
const query: SongQuery = {
  title: "Signal",
  artist: "First&Second",
  album: "Album",
  duration: 200,
};
const artists: Artist[] = [
  { id: 12, name: "First" },
  { id: 13, name: "Second" },
];
const cases: Case[] = [
  {
    name: "mixed explicit and compact separators",
    query: { artist: "First&Second、Third" },
    artists: [...artists, { id: 14, name: "Third" }],
    accepted: true,
  },
  {
    name: "mixed separators do not permit a missing third artist",
    query: { artist: "First&Second、Third" },
    accepted: false,
  },
  {
    name: "literal band within a collaborative credit",
    query: { artist: "R+R=NOW & Second" },
    artists: [{ id: 12, name: "R+R=NOW" }, artists[1]],
    accepted: true,
  },
  {
    name: "compact literal band within explicit collaboration",
    query: { artist: "Simon&Garfunkel、Second" },
    artists: [{ id: 12, name: "Simon&Garfunkel" }, artists[1]],
    accepted: true,
  },

  { name: "compact collaborative credit", accepted: true },
  {
    name: "fullwidth and mixed spaces",
    query: { artist: "First ＆Second" },
    accepted: true,
  },
  {
    name: "reordered collaborative credit",
    artists: [...artists].reverse(),
    accepted: true,
  },
  {
    name: "album is weak evidence",
    album: "Another Compilation",
    accepted: true,
  },
  {
    name: "zero artist IDs retain names",
    artists: artists.map((a) => ({ ...a, id: 0 })),
    accepted: true,
  },
  {
    name: "missing artist IDs retain names",
    artists: artists.map(({ name }) => ({ name })),
    accepted: true,
  },
  {
    name: "search highlighting is display markup",
    title: "<em>Signal</em>",
    artists: artists.map((a) => ({
      ...a,
      name: `<em class='highlight'>${a.name}</em>`,
    })),
    accepted: true,
  },
  {
    name: "explicit song alias survives adaptation",
    title: "サイン",
    alias: ["Signal"],
    accepted: true,
  },
  {
    name: "explicit performer alias survives adaptation",
    artists: [{ id: 12, name: "最初", alias: ["First"] }, artists[1]],
    accepted: true,
  },
  {
    name: "parenthetical bilingual performer alias",
    query: { artist: "First&第二(Second)" },
    accepted: true,
  },
  {
    name: "one performer cannot satisfy two partners via aliases",
    artists: [
      { id: 12, name: "First", alias: ["Second"] },
      { id: 13, name: "Other" },
    ],
    accepted: false,
  },
  {
    name: "overlapping aliases find a distinct assignment",
    artists: [
      { id: 12, name: "First", alias: ["Second"] },
      { id: 13, name: "First" },
    ],
    accepted: true,
  },
  {
    name: "trailing alias does not represent the entire collaboration",
    query: { artist: "First&第二(Second)" },
    artists: [artists[1]],
    accepted: false,
  },
  { name: "missing first performer", artists: [artists[1]], accepted: false },
  { name: "missing second performer", artists: [artists[0]], accepted: false },
  {
    name: "different second performer",
    artists: [artists[0], { id: 14, name: "Other" }],
    accepted: false,
  },
  {
    name: "duplicate identity is not two performers",
    artists: [
      { id: 12, name: "First" },
      { id: 12, name: "Second" },
    ],
    accepted: false,
  },
  {
    name: "bullet-separated missing partner",
    query: { artist: "First•Second" },
    artists: [artists[0]],
    accepted: false,
  },
  {
    name: "three-way generic partial credit is insufficient",
    query: { artist: "First、Second、Third" },
    accepted: false,
  },
  {
    name: "longer duration is a different recording",
    duration: 240,
    accepted: false,
  },
  {
    name: "live version does not become studio",
    title: "Signal (Live)",
    accepted: false,
  },
  {
    name: "instrumental version does not become vocal",
    title: "Signal (Instrumental)",
    accepted: false,
  },
  {
    name: "remix version does not become original",
    title: "Signal (Remix)",
    accepted: false,
  },
  {
    name: "highlight removal preserves version labels",
    title: "<em>Signal</em> (<em>Live</em>)",
    accepted: false,
  },
  {
    name: "explicit alias cannot override primary recording version",
    title: "Signal (Live)",
    alias: ["Signal"],
    accepted: false,
  },
  {
    name: "content rating remains compatible",
    title: "Signal (Explicit)",
    accepted: true,
  },
  {
    name: "intrinsic band symbols remain literal",
    query: { artist: "R+R=NOW" },
    artists: [{ id: 12, name: "R+R=NOW" }],
    accepted: true,
  },
  {
    name: "escaped ampersand in a literal band name",
    query: { artist: "Simon & Garfunkel" },
    artists: [{ id: 12, name: "Simon &amp; Garfunkel" }],
    accepted: true,
  },
  {
    name: "numeric entities do not corrupt the title",
    title: "Sign&#97;l",
    accepted: true,
  },
];
function canonical(c: Case) {
  return {
    ...sample(8, c.title ?? "Signal"),
    ar: c.artists ?? artists,
    al: { id: 3, name: c.album ?? "Album" },
    dt: (c.duration ?? 200) * 1000,
    alias: c.alias,
  };
}
function native(source: CommentSource, song: ReturnType<typeof canonical>) {
  if (source === "netease") return song;
  if (source === "qq")
    return {
      id: song.id,
      title: song.name,
      name: "Signal", // Short title must never erase the full title's edition.
      singer: song.ar,
      album: { id: song.al.id, title: song.al.name },
      interval: song.dt / 1000,
      alias: song.alias,
    };
  return {
    MixSongID: String(song.id),
    SongName: song.name,
    Singers: song.ar,
    AlbumID: String(song.al.id),
    AlbumName: song.al.name,
    Duration: song.dt / 1000,
    alias: song.alias,
  };
}
for (const source of ["netease", "qq", "kugou"] as const) {
  for (const c of cases)
    test(`${source}: ${c.name}`, async () => {
      const song = canonical(c),
        comments: URL[] = [];
      const transport = new FixtureTransport({
        searchTracks: [song],
        cloudTracks: [song],
        detailTracks: [song],
        commentPage: {
          comments: [{ commentId: "audit", content: "Comment" }],
          totalCount: 1,
          hasMore: false,
        },
      });
      const fetcher: typeof fetch = async (input) => {
        const url = new URL(String(input));
        assert.equal(url.hostname, source + ".test");
        if (url.pathname === "/search")
          return Response.json(
            source === "qq"
              ? { code: 200, items: [native(source, song)] }
              : {
                  status: 1,
                  error_code: 0,
                  data: { lists: [native(source, song)] },
                },
          );
        comments.push(url);
        assert.equal(
          url.searchParams.get(source === "qq" ? "id" : "mixsongid"),
          "8",
        );
        return Response.json(
          source === "qq"
            ? {
                code: 200,
                comments: [
                  { id: "audit", content: "Comment", time: 1700000000 },
                ],
                total: 1,
                more: false,
              }
            : {
                status: 1,
                err_code: 0,
                list: [{ id: "audit", content: "Comment" }],
                count: 1,
                current_page: 1,
                maxPage: 1,
              },
        );
      };
      const api = createReviewApi({
        sourceOrder: [source],
        upstream: "https://netease.test",
        qqUpstream: "https://qq.test",
        kugouUpstream: "https://kugou.test",
        ...(source === "netease" ? { transport } : {}),
        fetcher,
      });
      const params = new URLSearchParams(
        Object.entries({ ...query, ...c.query }).map(([k, v]) => [
          k,
          String(v),
        ]),
      );
      const response = await api.fetch(
        new Request("https://test/comments?" + params),
      );
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.equal(
        body.comments.length,
        c.accepted ? 1 : 0,
        JSON.stringify(body),
      );
      if (c.accepted) {
        assert.equal(body.source, source);
        assert.equal(body.comments[0].commentId, "audit");
      } else {
        assert.equal(comments.length, 0);
        assert.equal(
          transport.calls.some((r) => r.path.startsWith("/comment/")),
          false,
        );
      }
    });
}

test("artist aliases containing separators stay within one bracketed identity", () => {
  for (const artist of [
    "First (Uno & One)/Second",
    "First (Uno/One)&Second",
    "First [Uno/One]&Second",
  ]) {
    assert.equal(splitArtists(artist, artistSeparators).length, 2, artist);
  }
  const track = Track.fromApi(8, "Signal", {
    ...sample(8),
    ar: [
      { id: 12, name: "First" },
      { id: 13, name: "Second", alias: ["Other&Alias"] },
    ],
  });
  assert.equal(
    new Matcher({ ...query, artist: "First/Second (Other&Alias)" }).artistScore(
      track,
    ),
    1,
  );
});

test("detail enrichment retains aliases within a stable identity without inventing identities", () => {
  const row = (ar: Artist[]) =>
    Track.fromApi(8, "Signal", { ...sample(8), ar });
  const first = row([{ id: 12, name: "First", alias: ["Uno"] }, artists[1]]);
  const enriched = first.withDetails(row(artists));
  assert.equal(
    new Matcher({ ...query, artist: "Uno&Second" }).artistScore(enriched),
    1,
  );
  const conflict = first.withDetails(
    row([{ id: 14, name: "Different" }, artists[1]]),
  );
  assert.equal(new Matcher(query).artistScore(conflict), 0);
  const withoutIds = row(artists.map((a) => ({ ...a, id: 0 })));
  assert.equal(withoutIds.hasArtistIds, false);
  assert.equal(withoutIds.identity, null);
  assert.equal(withoutIds.recording, null);
  assert.equal(withoutIds.artistCredits.length, 2);
  const duplicate = row([
    { id: 12, name: "First" },
    { id: 12, name: "Uno" },
  ]);
  assert.equal(duplicate.artistCreditCount, 1);
  assert.equal(duplicate.identity?.artistIds, "12");
});

test("a zero primary duration does not mask a valid fallback duration", () => {
  const track = Track.fromApi(8, "Signal", {
    ...sample(8),
    dt: 0,
    duration: 200000,
  });
  assert.equal(track.duration, 200);
});

test("display cleanup only decodes text and search highlighting", () => {
  assert.equal(
    catalogText("&lt;em&gt;A&amp;B&lt;/em&gt; (Live)"),
    "A&B (Live)",
  );
  assert.equal(catalogText("A <b>Live</b>"), "A <b>Live</b>");
  assert.equal(
    catalogText("A&#0;&#xD800;&#x110000;"),
    "A&#0;&#xD800;&#x110000;",
  );
});

async function providerRows(source: "qq" | "kugou", raw: Record<string, any>) {
  const transport = new ProviderTransport(
    source,
    "https://upstream.test",
    async () =>
      Response.json(
        source === "qq"
          ? { code: 200, items: [raw] }
          : { status: 1, data: { lists: [raw] } },
      ),
  );
  const page = await transport.request(
    "/search",
    { keywords: "Signal", type: "1" },
    AbortSignal.timeout(1000),
  );
  return page.body.result.songs.map((s: any) =>
    Track.fromApi(s.id, s.name, s),
  ) as Track[];
}

test("native suffixes preserve recording boundaries even when the base title contains the label", async () => {
  for (const [name, suffix, expected] of [
    ["Signal", "Live", "Signal (Live)"],
    ["Signal (Live)", "(Live)", "Signal (Live)"],
    ["Live Forever", "Live", "Live Forever (Live)"],
    ["Signal", " [Remix] ", "Signal (Remix)"],
    ["Signal", "(Companion Edition)", "Signal (Companion Edition)"],
  ]) {
    const [track] = await providerRows("kugou", {
      ...native("kugou", canonical({ name: "suffix", accepted: false })),
      SongName: name,
      Suffix: suffix,
    });
    assert.equal([...track.titles][0], expected);
  }
  const [track] = await providerRows("kugou", {
    ...native("kugou", canonical({ name: "suffix", accepted: false })),
    Suffix: "Live",
  });
  assert.equal(new Matcher(query).score(track), null);
});

test("native artist fallback keeps textual credits without assigning mismatched singer IDs", async () => {
  const raw = native("kugou", canonical({ name: "fallback", accepted: true }));
  const [track] = await providerRows("kugou", {
    ...raw,
    Singers: [{ id: 12 }, { id: 13 }],
    SingerName: "First、Second",
  });
  assert.equal(new Matcher(query).artistScore(track), 1);
  assert.deepEqual([...track.artistIds], [12, 13]);
  const [unknown] = await providerRows("kugou", {
    ...raw,
    Singers: [],
    SingerName: "First、Second",
    SingerId: [12],
  });
  assert.equal(new Matcher(query).artistScore(unknown), 1);
  assert.equal(unknown.hasArtistIds, false);
});

for (const code of ["FAIL", true, " ", 1])
  test(`invalid business error code is never successful empty data: ${JSON.stringify(code)}`, async () => {
    const transport = new ProviderTransport(
      "kugou",
      "https://upstream.test",
      async (input) =>
        Response.json(
          new URL(String(input)).pathname === "/search"
            ? { status: 1, error_code: code, data: { lists: [] } }
            : { status: 1, err_code: code, list: [] },
        ),
    );
    for (const [path, params] of [
      ["/search", { keywords: "Signal", type: "1" }],
      ["/comment/new", { id: "8", sortType: "2", pageNo: "1", pageSize: "20" }],
    ] as [string, Record<string, string>][]) {
      const response = await transport.request(
        path,
        params,
        AbortSignal.timeout(1000),
      );
      assert.equal(response.code, 502);
    }
  });
