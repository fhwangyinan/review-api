import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { access } from "node:fs/promises";
import { once } from "node:events";

assert.equal("ＡＢＣ".normalize("NFKC"), "ABC");
const key = Buffer.from("0123456789abcdef");
const cipher = createCipheriv("aes-128-ecb", key, null);
const encrypted = Buffer.concat([cipher.update("加密检查"), cipher.final()]);
const decipher = createDecipheriv("aes-128-ecb", key, null);
assert.equal(
  Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(),
  "加密检查",
);

const upstream = createServer((request, response) => {
  response.setHeader("Content-Type", "application/json");
  response.end(
    JSON.stringify(
      request.url.startsWith("/search")
        ? {
            code: 200,
            result: {
              songs: [
                {
                  id: 8,
                  name: "測試曲目",
                  ar: [{ id: 12, name: "测试艺人" }],
                  dt: 200400,
                },
              ],
            },
          }
        : {
            code: 200,
            data: {
              comments: [
                { commentId: 42, content: "[大笑]", time: 1700000000000 },
              ],
              totalCount: 25,
              hasMore: true,
            },
          },
    ),
  );
});
upstream.listen(0, "127.0.0.1");
await once(upstream, "listening");
let entry = "/app/server.mjs";
try {
  await access(entry);
} catch {
  entry = "/app/dist/node.js";
}
const child = spawn(process.execPath, [entry], {
  env: {
    ...process.env,
    PORT: "0",
    WYY_API_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    API_USERNAME: "",
    API_PASSWORD: "",
    SONG_ALIASES_JSON: "",
    SONG_ALIASES_FILE: "",
    REVIEW_API_MAP_EMOJI: "true",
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
  const first = await fetch(`http://127.0.0.1:${port}/comments?${params}`);
  assert.equal(first.status, 200);
  const body = await first.json();
  assert.equal(body.comments[0].content, "😆");
  assert.equal(body.total, 25);
  assert.match(body.nextCursor, /^v1\./);
  params.set("page", "2");
  params.set("cursor", body.nextCursor);
  const next = await fetch(`http://127.0.0.1:${port}/comments?${params}`);
  assert.equal(next.status, 200);
  assert.equal((await next.json()).total, 25);
} finally {
  child.kill("SIGTERM");
  if (child.exitCode === null && child.signalCode === null)
    await once(child, "exit");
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
  "Runtime passed: Unicode, AES, comment matching, emoji, pagination, DNS and HTTPS certificates",
);
