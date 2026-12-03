import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
for (const entry of [
  {
    name: "source",
    args: [
      "--import",
      resolve("node_modules/tsx/dist/loader.mjs"),
      resolve("src/node.ts"),
    ],
  },
  { name: "container bundle", args: [resolve(".container-build/server.mjs")] },
]) {
  test(
    `Node ${entry.name} starts with environment configuration and serves the same comments API`,
    { timeout: 15000 },
    async () => {
      const upstream = createServer((req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify(
            req.url?.startsWith("/search")
              ? {
                  code: 200,
                  result: {
                    songs: [
                      { id: 8, name: "Signal", artists: [{ name: "Artist" }] },
                    ],
                  },
                }
              : {
                  code: 200,
                  data: {
                    comments: [
                      { commentId: 42, content: "[大笑][打Call][多多亲吻]" },
                    ],
                    totalCount: 1,
                    hasMore: false,
                  },
                },
          ),
        );
      });
      upstream.listen(0, "127.0.0.1");
      await once(upstream, "listening");
      const upstreamPort = (upstream.address() as any).port;
      const cwd = await mkdtemp(join(tmpdir(), "review-node-test-"));
      const child = spawn(process.execPath, entry.args, {
        cwd,
        env: {
          ...process.env,
          PORT: "0",
          WYY_API_BASE_URL: `http://127.0.0.1:${upstreamPort}`,
          API_USERNAME: "",
          API_PASSWORD: "",
          SONG_ALIASES_FILE: "",
          SONG_ALIASES_JSON: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (value) => (stderr += String(value)));
      try {
        const port = await new Promise<number>((accept, reject) => {
          const timer = setTimeout(
            () => reject(new Error("Startup timeout: " + stderr)),
            5000,
          );
          child.stdout.on("data", (value) => {
            const match = /Server listening on port (\d+)/.exec(String(value));
            if (match) {
              clearTimeout(timer);
              accept(Number(match[1]));
            }
          });
          child.once("exit", (code) => {
            clearTimeout(timer);
            reject(new Error("Exited " + code + ": " + stderr));
          });
        });
        const response = await fetch(
          `http://127.0.0.1:${port}/comments?title=Signal&artist=Artist`,
        );
        assert.equal(response.status, 200);
        const data = (await response.json()) as any;
        assert.equal(data.comments[0].content, "😆📣😘");
        assert.equal(
          (await fetch(`http://127.0.0.1:${port}/missing`)).status,
          404,
        );
      } finally {
        child.kill("SIGTERM");
        if (child.exitCode === null) await once(child, "exit");
        await new Promise<void>((resolve) => upstream.close(() => resolve()));
        await rm(cwd, { recursive: true, force: true });
      }
    },
  );
}
