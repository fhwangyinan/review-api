import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";

const toolsDirectory = process.argv[2];
if (!toolsDirectory)
  throw new Error("Pass the isolated directory containing @vercel/node");
const require = createRequire(join(resolve(toolsDirectory), "package.json"));
const builder = require("@vercel/node");
const { glob } = require("@vercel/build-utils");
const root = process.cwd();
const config = JSON.parse(await readFile("vercel.json", "utf8"));
assert.equal(config.framework, null);
assert.equal(config.installCommand, "npm ci");
assert.equal(config.buildCommand, "npm run build");
assert.equal(config.outputDirectory, "public");
assert.deepEqual(config.rewrites, [
  { source: "/(.*)", destination: "/api/index" },
]);
const temporary = await mkdtemp(join(tmpdir(), "review-vercel-check-"));
const workPath = join(temporary, "source");
const outputPath = join(temporary, "function");
let devServer;
const upstream = createServer((request, response) => {
  response.setHeader("Content-Type", "application/json");
  const url = new URL(request.url, "http://upstream.test");
  response.end(
    JSON.stringify(
      url.pathname === "/search" || url.pathname === "/cloudsearch"
        ? {
            code: 200,
            result: {
              songs: [
                {
                  id: 8,
                  name: "測試曲目",
                  artists: [{ id: 12, name: "测试艺人" }],
                  dt: 200000,
                },
              ],
            },
          }
        : url.pathname === "/comment/music"
          ? {
              code: 200,
              total: 1,
              hotComments: [
                {
                  content: "[微笑]",
                  user: { nickname: "Listener" },
                  time: 1700000000000,
                  commentId: 42,
                },
              ],
              comments: [],
            }
          : {
              code: 200,
              data: {
                comments: [{ content: "[微笑][YYDS]", time: 1700000000000 }],
                totalCount: 25,
                hasMore: true,
              },
            },
    ),
  );
});
try {
  // Builder inputs and outputs are isolated from the checkout and each other.
  await mkdir(workPath, { recursive: true });
  for (const path of ["api", "dist", "package.json"])
    await cp(join(root, path), join(workPath, path), { recursive: true });
  await cp(
    join(root, "node_modules/wanakana"),
    join(workPath, "node_modules/wanakana"),
    { recursive: true },
  );
  const files = {
    ...(await glob("api/**", workPath)),
    ...(await glob("dist/**", workPath)),
    ...(await glob("package.json", workPath)),
  };
  const result = await builder.build({
    files,
    entrypoint: "api/index.mjs",
    workPath,
    config: {
      zeroConfig: true,
      projectSettings: { installCommand: "", buildCommand: "node -e 0" },
    },
    meta: { skipDownload: true },
    considerBuildCommand: true,
  });
  assert.equal(result.output.type, "Lambda");
  assert.equal(result.output.runtime, "nodejs22.x");
  for (const path of [
    "api/index.mjs",
    "dist/vercel.js",
    "dist/hosted.js",
    "dist/data/phrases-s2t.json",
    "dist/data/hangul.json",
  ])
    assert.ok(
      result.output.files[path],
      `Missing traced runtime file: ${path}`,
    );
  for (const [path, file] of Object.entries(result.output.files)) {
    const destination = join(outputPath, path);
    await mkdir(dirname(destination), { recursive: true });
    await pipeline(await file.toStreamAsync(), createWriteStream(destination));
  }
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  devServer = await builder.startDevServer({
    entrypoint: result.output.handler,
    workPath: outputPath,
    files: await glob("**", outputPath),
    config: {},
    meta: {
      env: {
        WYY_API_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
        API_USERNAME: "",
        API_PASSWORD: "",
        SONG_ALIASES_JSON: "",
        REVIEW_API_MAP_EMOJI: "true",
        CURSOR_SECRET: "vercel-build-test",
      },
    },
  });
  const params = new URLSearchParams({
    title: "测试曲目",
    artist: "测试艺人",
    duration: "200",
    sort: "latest",
  });
  const endpoint = `http://127.0.0.1:${devServer.port}`;
  const response = await fetch(`${endpoint}/comments?${params}`, {
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.equal(body.comments[0].content, "🙂🏆");
  assert.match(body.nextCursor, /^v1\./);
  params.set("page", "2");
  params.set("cursor", body.nextCursor);
  assert.equal((await fetch(`${endpoint}/comments?${params}`)).status, 200);
  const legacy = await fetch(
    `${endpoint}/?${new URLSearchParams({ song_name: "測試曲目", singer_name: "测试艺人" })}`,
  );
  assert.equal(legacy.status, 200);
  assert.equal((await legacy.json()).body[0].content, "🙂");
  assert.equal((await fetch(`${endpoint}/comments`)).status, 400);
  assert.equal((await fetch(`${endpoint}/missing`)).status, 404);
  console.log(
    "Vercel official builder and runtime passed: Node.js 22, traced data, query routing, comments, emoji, signed pagination, legacy interface and no-store",
  );
} finally {
  if (devServer) await devServer.shutdown();
  if (upstream.listening)
    await new Promise((resolve) => upstream.close(resolve));
  await rm(temporary, { recursive: true, force: true });
}
