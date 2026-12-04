import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createReviewApi, type ReviewApi } from "../src/index.js";
import { FixtureTransport } from "./helpers.js";
const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/v1.3.5.json", import.meta.url), "utf8"),
);
const groups = Map.groupBy(fixture.cases as any[], (row) => row.test as string);
for (const [name, cases] of groups)
  test("v1.3.5 regression: " + name, { timeout: 15000 }, async () => {
    const instances = new Map<
      number,
      { api: ReviewApi; transport: FixtureTransport }
    >();
    for (const row of cases) {
      let instance = instances.get(row.instance);
      if (!instance) {
        const transport = new FixtureTransport(fixture.states[row.state]);
        instance = {
          transport,
          api: createReviewApi({
            ...row.config,
            aliases: row.aliases ?? undefined,
            transport,
          }),
        };
        instances.set(row.instance, instance);
      }
      instance.transport.state = fixture.states[row.state];
      instance.transport.calls.length = 0;
      const response = await instance.api.fetch(
        new Request(row.request.url, { headers: row.request.headers }),
      );
      const text = await response.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
      // This historical case finishes recovery at about 6.7 seconds. With
      // the extended budget it now reports the upstream failure, rather
      // than exhausting the old six-second deadline.
      const expected =
        row.test ===
        "shares one deadline across lookup, failed comment page and recovery"
          ? { status: 502, body: { error: "api-enhanced request failed" } }
          : row.expected;
      assert.equal(
        response.status,
        expected.status,
        `call ${row.sequence}: ${text}`,
      );
      assert.deepEqual(body, expected.body, `call ${row.sequence}`);
      // The response can be identical even when comments belong to the wrong song.
      const expectedSource = row.upstream
        ?.filter(
          (r: any) =>
            (r.path === "/comment/new" && r.query.pageSize !== "1") ||
            r.path === "/comment/music",
        )
        .at(-1);
      if (expectedSource) {
        const source = instance.transport.calls
          .filter(
            (r) =>
              (r.path === "/comment/new" && r.query.pageSize !== "1") ||
              r.path === "/comment/music",
          )
          .at(-1);
        assert.equal(
          source?.query.id,
          expectedSource.query.id,
          `source for call ${row.sequence}`,
        );
      }
    }
  });
