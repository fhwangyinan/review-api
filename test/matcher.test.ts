import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Matcher } from "../src/matcher.js";
import { Track } from "../src/track.js";
import { createReviewApi } from "../src/index.js";
import { FixtureTransport, sample } from "./helpers.js";

const fixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/annotated-release.json", import.meta.url),
    "utf8",
  ),
);
const tracks = fixture.songs.map((song: any) =>
  Track.fromApi(song.id, song.name, song),
);
const query = {
  title: "乱世巨星",
  artist: "陈小春",
  album: "97古惑仔战无不胜",
  duration: 199,
};

test("groups a supported annotated title with its unannotated release", () => {
  const matcher = new Matcher(query);
  assert.deepEqual(
    tracks.map((track: Track) => matcher.score(track)?.score.toFixed(1)),
    ["98.6", "98.0"],
  );
  assert.equal(matcher.sameCommentGroup(tracks[0], tracks[1]), true);
  assert.equal(matcher.sameCommentGroup(tracks[1], tracks[0]), true);
  for (const input of [tracks, tracks.toReversed()]) {
    const result = matcher.best(input);
    assert.equal(result.reason, "matched");
    assert.deepEqual(
      result.candidates.map((c) => c.track.id),
      [193373, 2003570901],
    );
  }
});

test("selects comments by count after grouping supported annotated releases", async () => {
  for (const totals of [
    fixture.commentTotals,
    { 193373: 10, 2003570901: 5000 },
  ]) {
    const transport = new FixtureTransport({
      searchTracks: fixture.songs,
      detailTracks: fixture.songs,
      commentTotals: totals,
      commentPage: { comments: [{ commentId: 42 }], hasMore: false },
    });
    const logs: string[] = [];
    const api = createReviewApi({
      transport,
      log: (message) => logs.push(message),
    });
    const response = await api.fetch(
      new Request(
        "https://review.test/comments?" +
          new URLSearchParams({
            ...query,
            duration: String(query.duration),
          }),
      ),
    );
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as any).comments.length, 1);
    const probes = transport.calls.filter(
      (r) => r.path === "/comment/new" && r.query.pageSize === "1",
    );
    assert.deepEqual(probes.map((r) => r.query.id).sort(), [
      "193373",
      "2003570901",
    ]);
    const source = transport.calls.find(
      (r) => r.path === "/comment/new" && r.query.pageSize !== "1",
    );
    assert.equal(
      source?.query.id,
      totals[193373] > totals[2003570901] ? "193373" : "2003570901",
    );
    assert.equal(
      logs.some((message) => message.includes("ambiguous_recording")),
      false,
    );
  }
});

test("annotation grouping requires independent title support and preserves conflicts", () => {
  const annotated = {
    ...sample(1, "Signal (Original soundtrack)"),
    al: { id: 20, name: "Album" },
    cp: 1,
    no: 1,
    cd: "1",
  };
  const plain = { ...sample(2), al: { id: 21, name: "Compilation" }, cp: 2 };
  const parsed = (song: any) => Track.fromApi(song.id, song.name, song);
  const matcher = new Matcher({
    title: "Signal",
    artist: "Artist",
    album: "Album",
    duration: 200,
  });
  const a = parsed(annotated);
  assert.equal(matcher.sameCommentGroup(a, parsed(plain)), true);
  for (const q of [
    { ...matcher.query, album: "" },
    { ...matcher.query, album: "Wrong album" },
    { ...matcher.query, duration: null },
    { ...matcher.query, duration: 210 },
  ])
    assert.equal(new Matcher(q).sameCommentGroup(a, parsed(plain)), false);
  for (const changed of [
    { ...plain, name: "Different song" },
    { ...plain, name: "Signal (Another take)" },
    { ...plain, name: "Signal (Live)" },
    { ...plain, name: "Signal (Remix)" },
    { ...plain, name: "Signal (Taylor's Version)" },
    { ...plain, name: "Signal (Clean)" },
    { ...plain, ar: [{ id: 99, name: "Artist" }] },
    { ...plain, dt: 204000 },
    { ...plain, al: annotated.al, no: 2, cd: "1" },
  ]) {
    assert.equal(
      matcher.sameCommentGroup(a, parsed(changed)),
      false,
      JSON.stringify(changed),
    );
    assert.equal(
      matcher.sameCommentGroup(parsed(changed), a),
      false,
      JSON.stringify(changed),
    );
  }
});
