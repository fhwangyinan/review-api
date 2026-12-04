import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createReviewApi } from "../src/index.js";
import { FixtureTransport, sample } from "./helpers.js";

const fixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/catalog-album-recovery.json", import.meta.url),
    "utf8",
  ),
);
const query = {
  title: "Signal",
  artist: "Artist",
  album: "Album",
  duration: "200",
};
const album = (id = 101, artistId = 1) => ({
  id,
  name: "Album",
  artist: { id: artistId, name: "Artist" },
});
const track = (id = 8, artistId = 1, albumId = 101) => ({
  ...sample(id),
  ar: [{ id: artistId, name: "Artist" }],
  al: { id: albumId, name: "Album" },
});
function state() {
  return {
    searchTracks: [] as any[],
    catalogArtists: Array.from({ length: 5 }, (_, index) => ({
      id: index + 1,
      name: index === 0 ? "Artist" : `Account ${index}`,
      alias: ["Artist"],
    })),
    catalogAlbums: [album()],
    releaseTracks: { "101": [track()] } as Record<string, any[]>,
    releaseMetadata: { "101": album() } as Record<string, any>,
    commentPage: {
      comments: [{ commentId: 42 }],
      totalCount: 1,
      hasMore: false,
    },
  };
}
async function lookup(s: Record<string, any>, params = query) {
  const transport = new FixtureTransport(s);
  const response = await createReviewApi({ transport }).fetch(
    new Request("https://review.test/comments?" + new URLSearchParams(params)),
  );
  return {
    transport,
    status: response.status,
    body: (await response.json()) as any,
  };
}
const commentSources = (transport: FixtureTransport) =>
  transport.calls
    .filter((c) => c.path === "/comment/new" && c.query.pageSize !== "1")
    .map((c) => c.query.id);
const albumsRead = (transport: FixtureTransport) =>
  transport.calls.filter((c) => c.path === "/album").map((c) => c.query.id);

test("recovers the original through its album despite many matching artist aliases", async () => {
  for (const duration of [undefined, "253"]) {
    const params: Record<string, string> = {
      title: "兰亭序",
      artist: "周杰伦",
      album: "魔杰座",
    };
    if (duration) params.duration = duration;
    const result = await lookup(
      {
        ...fixture,
        cloudTracks: fixture.searchTracks,
        detailTracks: fixture.searchTracks,
        commentPage: { comments: [{ commentId: 42 }], hasMore: false },
      },
      params as typeof query,
    );
    assert.equal(result.status, 200);
    assert.equal(result.body.comments.length, 1);
    assert.equal(result.body.total, fixture.commentTotals[185701]);
    assert.deepEqual(commentSources(result.transport), ["185701"]);
    assert.deepEqual(albumsRead(result.transport), ["18877"]);
    assert.equal(
      result.transport.calls.some(
        (c) => c.path === "/artists" || c.path === "/artist/album",
      ),
      false,
    );
  }
});

test("album recovery requires song, artist ID, version and duration evidence", async () => {
  for (const song of [
    { ...track(), name: "Different song" },
    { ...track(), ar: [{ id: 99, name: "Artist" }] },
    { ...track(), ar: [{ id: 0, name: "Artist" }] },
    { ...track(), name: "Signal (Live)" },
    { ...track(), name: "Signal (Remix)" },
    { ...track(), dt: 230000 },
  ]) {
    const s = state();
    s.releaseTracks[101] = [song];
    const result = await lookup(s);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.comments, [], JSON.stringify(song));
    assert.deepEqual(commentSources(result.transport), []);
  }
});

test("unrelated or weak album hints do not resolve artist identity", async () => {
  for (const hint of [
    album(101, 99),
    { ...album(), name: "Other album" },
    { ...album(), name: "Album (Extra)" },
    { ...album(), name: "Album (Live)" },
  ]) {
    const s = state();
    s.catalogAlbums = [hint];
    const result = await lookup(s);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.comments, []);
    assert.deepEqual(albumsRead(result.transport), []);
    assert.deepEqual(commentSources(result.transport), []);
  }
});

test("duplicate album hits are read once and optional album metadata can be absent", async () => {
  for (const omitMetadata of [false, true]) {
    const s = state();
    s.catalogAlbums.push(album());
    if (omitMetadata) delete s.releaseMetadata[101];
    const result = await lookup(s);
    assert.equal(result.status, 200);
    assert.deepEqual(commentSources(result.transport), ["8"]);
    assert.deepEqual(albumsRead(result.transport), ["101"]);
  }
});

test("two verified namesake artists remain unresolved", async () => {
  const s = state();
  s.catalogAlbums.push(album(102, 2));
  s.releaseTracks[102] = [track(9, 2, 102)];
  s.releaseMetadata[102] = album(102, 2);
  const result = await lookup(s);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.comments, []);
  assert.deepEqual(albumsRead(result.transport), ["101", "102"]);
  assert.deepEqual(commentSources(result.transport), []);
});

test("multiple matching releases of one artist retain comment source selection", async () => {
  const s = state();
  s.catalogAlbums.push(album(102));
  s.releaseTracks[102] = [track(9, 1, 102)];
  s.releaseMetadata[102] = album(102);
  const result = await lookup({ ...s, commentTotals: { 8: 10, 9: 50 } });
  assert.equal(result.status, 200);
  assert.equal(result.body.total, 50);
  assert.deepEqual(commentSources(result.transport), ["9"]);
});

test("an unverified rival album is not ignored after an upstream failure", async () => {
  const s = state();
  s.catalogAlbums.push(album(102, 2));
  const result = await lookup({ ...s, releaseStatuses: { 102: 503 } });
  assert.equal(result.status, 502);
  assert.deepEqual(commentSources(result.transport), []);
});

test("conflicting returned album metadata cannot establish identity", async () => {
  for (const metadata of [
    album(101, 99),
    { ...album(), name: "Other album" },
  ]) {
    const s = state();
    s.releaseMetadata[101] = metadata;
    const result = await lookup(s);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.comments, []);
    assert.deepEqual(commentSources(result.transport), []);
  }
  const s = state();
  s.releaseMetadata[101] = album(999);
  const malformed = await lookup(s);
  assert.equal(malformed.status, 502);
  assert.deepEqual(commentSources(malformed.transport), []);
});

test("album disambiguation never scans an unbounded set or picks its first few entries", async () => {
  const s = state();
  s.catalogAlbums = Array.from({ length: 4 }, (_, i) => album(101 + i, 1 + i));
  const result = await lookup(s);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.comments, []);
  assert.deepEqual(albumsRead(result.transport), []);
});

test("album hints cannot override an artist identified by strong song evidence", async () => {
  const s = state();
  s.searchTracks = [
    { ...track(9, 2, 102), al: { id: 102, name: "Other album" } },
  ];
  const result = await lookup(s);
  assert.equal(result.status, 200);
  assert.deepEqual(commentSources(result.transport), ["9"]);
  assert.deepEqual(albumsRead(result.transport), []);
});
