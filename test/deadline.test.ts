import { test } from "node:test";
import assert from "node:assert/strict";
import { createReviewApi } from "../src/index.js";
import { FixtureTransport, sample } from "./helpers.js";

for (const [elapsed, status] of [
  [6500, 200],
  [12001, 504],
])
  test(`comment response after ${elapsed} ms respects the shared query budget`, async (t) => {
    // Advance the monotonic clock without waiting in real time. The custom
    // transport returns even after its signal deadline, so the service must
    // still enforce the overall budget when the response arrives.
    let now = 0;
    t.mock.method(performance, "now", () => now);
    const transport = new FixtureTransport({
      searchTracks: [sample(8)],
      commentPage: {
        comments: [{ commentId: 42 }],
        totalCount: 1,
        hasMore: false,
      },
    });
    const request = transport.request.bind(transport);
    t.mock.method(
      transport,
      "request",
      async (...args: Parameters<typeof request>) => {
        now += args[0] === "/search" ? 2000 : elapsed - 2000;
        return request(...args);
      },
    );
    const response = await createReviewApi({ transport }).fetch(
      new Request("https://review.test/comments?title=Signal&artist=Artist"),
    );
    assert.equal(response.status, status);
    const body = (await response.json()) as any;
    if (status === 200) assert.deepEqual(body.comments, [{ commentId: 42 }]);
    else assert.equal(body.error, "Comment request deadline exceeded");
    assert.deepEqual(
      transport.calls.map((call) => call.path),
      ["/search", "/comment/new"],
    );
  });

test("source recovery shares the configured source deadline", async (t) => {
  let now = 0,
    searches = 0,
    pages = 0;
  t.mock.method(performance, "now", () => now);
  const copies = [sample(8), sample(9)];
  const transport = new FixtureTransport({
    searchTracks: [copies[0]],
    cloudTracks: copies,
    commentTotals: { 8: 0, 9: 1 },
    commentPage: { comments: [{ commentId: 42 }], hasMore: false },
  });
  const request = transport.request.bind(transport);
  t.mock.method(
    transport,
    "request",
    async (...args: Parameters<typeof request>) => {
      if (args[0] === "/search") now += searches++ === 0 ? 2000 : 1800;
      if (args[0] === "/comment/new") {
        now += pages++ === 0 ? 4500 : 1800;
        transport.state.searchTracks = copies;
      }
      return request(...args);
    },
  );
  const response = await createReviewApi({
    transport,
    sourceTimeoutMs: 10000,
  }).fetch(
    new Request(
      "https://review.test/comments?title=Signal&artist=Artist&duration=200",
    ),
  );
  assert.equal(now, 10100);
  assert.equal(response.status, 504);
  assert.equal(
    ((await response.json()) as any).error,
    "Comment request deadline exceeded",
  );
  assert.deepEqual(
    transport.calls
      .filter((call) => call.path === "/comment/new")
      .map((call) => call.query.id),
    ["8", "9"],
  );
});
