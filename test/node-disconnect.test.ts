import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { within } from "../src/transport.js";

function deferred() {
  let done!: () => void;
  const promise = new Promise<void>((r) => (done = r));
  return { promise, done };
}
test(
  "Node HTTP disconnect cancels speculative upstream traffic",
  { timeout: 12000 },
  async () => {
    const qqStarted = deferred(),
      qqClosed = deferred(),
      finishCloud = deferred();
    const upstream = createServer(async (req, res) => {
      const url = new URL(req.url!, "http://fixture.test");
      if (url.pathname === "/qq/search") {
        res.once("close", qqClosed.done);
        qqStarted.done();
        return;
      }
      if (
        url.pathname === "/cloudsearch" &&
        url.searchParams.get("type") === "1"
      )
        await finishCloud.promise;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          code: 200,
          result: { songs: [], artists: [], albums: [] },
        }),
      );
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const upstreamURL =
      "http://127.0.0.1:" + (upstream.address() as { port: number }).port;
    const child = spawn(
      process.execPath,
      [resolve(".container-build/server.mjs")],
      {
        env: {
          ...process.env,
          PORT: "0",
          WYY_API_BASE_URL: upstreamURL,
          QQ_API_BASE_URL: upstreamURL + "/qq",
          REVIEW_API_SOURCE_ORDER: "netease,qq",
          REVIEW_API_PREFETCH: "true",
          API_USERNAME: "",
          API_PASSWORD: "",
          SONG_ALIASES_JSON: "",
          SONG_ALIASES_FILE: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stderr = "";
    child.stderr.on("data", (c) => (stderr += String(c)));
    const controller = new AbortController();
    try {
      const port = await within(
        new Promise<string>((resolve, reject) => {
          child.stdout.on("data", (chunk) => {
            const match = /port (\d+)/.exec(String(chunk));
            if (match) resolve(match[1]);
          });
          child.once("exit", (code) =>
            reject(Error("Node exited " + code + ": " + stderr)),
          );
        }),
        4000,
      );
      const request = fetch(
        "http://127.0.0.1:" +
          port +
          "/comments?title=Signal&artist=Artist&duration=200",
        { signal: controller.signal },
      );
      const rejected = assert.rejects(request);
      await within(qqStarted.promise, 4000);
      controller.abort();
      await rejected;
      await within(qqClosed.promise, 2000);
    } finally {
      controller.abort();
      finishCloud.done();
      child.kill("SIGTERM");
      if (child.exitCode === null && child.signalCode === null)
        await once(child, "exit");
      upstream.closeAllConnections();
      await new Promise<void>((r) => upstream.close(() => r()));
    }
  },
);
