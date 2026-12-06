import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { access } from "node:fs/promises";
import { once } from "node:events";

assert.equal("ＡＢＣ".normalize("NFKC"), "ABC");
let selected = "netease";
const calls = [];
const song = {
  id: 8,
  name: "測試曲目",
  ar: [{ id: 12, name: "测试艺人" }],
  dt: 200400,
};
const upstream = createServer((request, response) => {
  const url = new URL(request.url, "http://fixture.test");
  calls.push(url.pathname);
  let body;
  if (url.pathname.startsWith("/qq/")) {
    body = url.pathname.endsWith("/comment/count")
      ? { code: 200, count: 250 }
      : url.pathname.endsWith("/search")
        ? {
            code: 200,
            items: ["qq", "threshold"].includes(selected)
              ? [
                  {
                    id: 8,
                    title: song.name,
                    interval: 200.4,
                    singer: [{ id: 12, name: "测试艺人" }],
                  },
                ]
              : [],
          }
        : {
            code: 200,
            comments: [
              {
                id: `qq-${url.searchParams.get("offset")}`,
                content: "[微笑]",
                nick: "Listener",
                time: 1700000000,
              },
            ],
            total: 25,
            more: true,
            nextCursor: "seq-" + (Number(url.searchParams.get("offset")) + 20),
          };
  } else if (url.pathname.startsWith("/kugou/")) {
    body = url.pathname.endsWith("/search")
      ? {
          status: 1,
          data: {
            lists: [
              {
                MixSongID: "8",
                SongName: song.name,
                Duration: 200.4,
                Singers: [{ id: 12, name: "测试艺人" }],
              },
            ],
          },
        }
      : {
          status: 1,
          count: 25,
          current_page: Number(url.searchParams.get("page")),
          maxPage: 2,
          list: [
            {
              id: Number(url.searchParams.get("page")),
              content: "[微笑]",
              user_name: "Listener",
              addtime: "2026-01-01 09:00:00",
              like: { count: 5 },
            },
          ],
        };
  } else if (["/search", "/cloudsearch"].includes(url.pathname)) {
    body = {
      code: 200,
      result: {
        songs: ["netease", "threshold"].includes(selected) ? [song] : [],
        artists: [],
        albums: [],
      },
    };
  } else {
    body = {
      code: 200,
      data: {
        comments: [
          { commentId: 42, content: "[大笑][微笑][YYDS]", time: 1700000000000 },
        ],
        totalCount: 25,
        hasMore: true,
      },
    };
  }
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(body));
});
upstream.listen(0, "127.0.0.1");
await once(upstream, "listening");
const base = `http://127.0.0.1:${upstream.address().port}`;
let entry = process.env.REVIEW_CONTAINER_TEST_ENTRY ?? "/app/server.mjs";
try {
  await access(entry);
} catch {
  entry = "/app/dist/node.js";
}
try {
  for (const source of [
    "legacy-single",
    "netease",
    "qq",
    "kugou",
    "threshold",
  ]) {
    selected = source === "legacy-single" ? "netease" : source;
    calls.length = 0;
    const expectedSource = source === "threshold" ? "qq" : selected;
    const child = spawn(process.execPath, [entry], {
      env: {
        ...process.env,
        PORT: "0",
        WYY_API_BASE_URL: base,
        QQ_API_BASE_URL: base + "/qq",
        KUGOU_API_BASE_URL: base + "/kugou",
        API_USERNAME: "",
        API_PASSWORD: "",
        SONG_ALIASES_JSON: "",
        SONG_ALIASES_FILE: "",
        REVIEW_API_MAP_EMOJI: "true",
        REVIEW_API_LOG_DIR: "",
        // The last scenario exercises the default threshold and QQ's independent count.
        REVIEW_API_MIN_COMMENTS: source === "threshold" ? "" : "0",
        ...(source === "legacy-single"
          ? {}
          : { REVIEW_API_SOURCE_ORDER: "netease,qq,kugou" }),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    try {
      const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Startup timeout: " + stderr)),
          15000,
        );
        child.stdout.on("data", (chunk) => {
          const match = /Server listening on port (\d+)/.exec(String(chunk));
          if (match) {
            clearTimeout(timer);
            resolve(Number(match[1]));
          }
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error("Server exited " + code + ": " + stderr));
        });
      });
      const params = new URLSearchParams({
        title: "测试曲目",
        artist: "测试艺人",
        duration: "200",
      });
      const call = async () => {
        const r = await fetch(`http://127.0.0.1:${port}/comments?${params}`);
        assert.equal(r.status, 200);
        return r.json();
      };
      const first = await call();
      assert.equal(
        first.comments[0].content,
        selected === "netease" ? "😆🙂🏆" : "🙂",
      );
      assert.equal(first.total, 25);
      assert.match(
        first.nextCursor,
        source === "legacy-single" ? /^v1\./ : /^ms1\./,
      );
      if (source !== "legacy-single")
        assert.equal(first.source, expectedSource);
      if (selected === "netease")
        assert.ok(
          calls.every(
            (path) => !path.startsWith("/qq/") && !path.startsWith("/kugou/"),
          ),
        );
      if (expectedSource === "qq")
        assert.ok(calls.every((path) => !path.startsWith("/kugou/")));
      const count = calls.length;
      params.set("page", "2");
      params.set("cursor", first.nextCursor);
      const second = await call();
      assert.equal(second.total, 25);
      if (source !== "legacy-single")
        assert.equal(second.source, expectedSource);
      if (["qq", "kugou"].includes(expectedSource)) {
        assert.notEqual(
          first.comments[0].commentId,
          second.comments[0].commentId,
        );
        assert.ok(
          calls
            .slice(count)
            .every((path) =>
              path.startsWith(expectedSource === "qq" ? "/qq/" : "/kugou/"),
            ),
        );
      }
    } finally {
      child.kill("SIGTERM");
      if (child.exitCode === null && child.signalCode === null)
        await once(child, "exit");
    }
  }
} finally {
  await new Promise((resolve) => upstream.close(resolve));
}

let tlsError;
for (let attempt = 0; attempt < 3; attempt++) {
  try {
    const response = await fetch("https://registry.npmjs.org/-/ping", {
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, 200);
    await response.json();
    tlsError = undefined;
    break;
  } catch (error) {
    tlsError = error;
  }
}
if (tlsError) throw tlsError;
console.log(
  "Runtime passed: Unicode, single source, prioritized fallback, comment-count threshold, source-isolated pagination, emoji, DNS and HTTPS certificates",
);
