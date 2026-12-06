import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
  utimes,
  symlink,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileLogSink, fileLogOptions } from "../src/file-log.js";
const directory = () => mkdtemp(join(tmpdir(), "review-log-test-"));

test("file settings are optional, bounded and strictly validated", () => {
  assert.equal(fileLogOptions({}), null);
  const opts = fileLogOptions({ REVIEW_API_LOG_DIR: "./logs" })!;
  assert.equal(opts.retentionDays, 7);
  assert.equal(opts.maxBytes, 10 * 1024 * 1024);
  assert.equal(opts.maxFiles, 20);
  for (const [key, value] of [
    ["REVIEW_API_LOG_RETENTION_DAYS", "0"],
    ["REVIEW_API_LOG_MAX_SIZE_MB", "1.5"],
    ["REVIEW_API_LOG_MAX_FILES", "-1"],
    ["REVIEW_API_LOG_RETENTION_DAYS", "NaN"],
    ["REVIEW_API_LOG_MAX_FILES", "1001"],
  ])
    assert.throws(() =>
      fileLogOptions({ REVIEW_API_LOG_DIR: "logs", [key]: value }),
    );
});

test("UTF-8 log files rotate by size, retain line order and obey file count", async () => {
  const dir = await directory();
  const sink = await FileLogSink.create({
    directory: dir,
    retentionDays: 7,
    maxBytes: 50,
    maxFiles: 3,
  });
  try {
    for (let i = 0; i < 12; i++)
      sink.write(JSON.stringify({ i, text: "测试" }));
    await sink.flush();
    const names = (await readdir(dir)).sort();
    assert.equal(names.length, 3);
    const rows = [];
    for (const name of names) {
      const data = await readFile(join(dir, name), "utf8");
      assert.ok(Buffer.byteLength(data) <= 50);
      rows.push(
        ...data
          .trim()
          .split("\n")
          .map((s) => JSON.parse(s).i),
      );
      const info = await stat(join(dir, name));
      assert.equal(info.mode & 0o777, 0o600);
    }
    assert.deepEqual(rows, [6, 7, 8, 9, 10, 11]);
  } finally {
    await sink.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("UTC day rollover opens a new file without losing queued lines", async () => {
  const dir = await directory();
  let now = Date.parse("2026-12-06T23:59:59Z");
  const sink = await FileLogSink.create(
    { directory: dir, retentionDays: 30, maxBytes: 1024, maxFiles: 20 },
    () => {},
    () => now,
  );
  try {
    sink.write("before");
    now += 2000;
    sink.write("after");
    await sink.flush();
    const names = (await readdir(dir)).sort();
    assert.equal(names.length, 2);
    assert.ok(names[0].includes("2026-12-06"));
    assert.ok(names[1].includes("2026-12-07"));
    assert.equal(await readFile(join(dir, names[0]), "utf8"), "before\n");
    assert.equal(await readFile(join(dir, names[1]), "utf8"), "after\n");
  } finally {
    await sink.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("retention cleans expired files on startup and leaves unrelated files and symlinks alone", async () => {
  const dir = await directory(),
    old = join(dir, "review-api-2026-01-01-123-abcdef12-000001.log"),
    unrelated = join(dir, "notes.txt");
  await writeFile(old, "old");
  await utimes(old, 0, 0);
  await writeFile(unrelated, "keep");
  const link = join(dir, "review-api-2026-01-01-123-abcdef12-000002.log");
  await symlink(unrelated, link);
  const sink = await FileLogSink.create({
    directory: dir,
    retentionDays: 7,
    maxBytes: 1024,
    maxFiles: 20,
  });
  try {
    assert.ok(!(await readdir(dir)).includes(old.split("/").at(-1)!));
    assert.equal(await readFile(unrelated, "utf8"), "keep");
    assert.ok((await readdir(dir)).includes(link.split("/").at(-1)!));
  } finally {
    await sink.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("an idle current file also expires and subsequent writes resume in a new file", async () => {
  const dir = await directory();
  let now = Date.now();
  const sink = await FileLogSink.create(
    { directory: dir, retentionDays: 1, maxBytes: 1024, maxFiles: 20 },
    () => {},
    () => now,
  );
  try {
    sink.write("old current");
    await sink.flush();
    now += 2 * 86400000;
    await sink.prune();
    assert.equal((await readdir(dir)).length, 0);
    sink.write("new");
    await sink.flush();
    const names = await readdir(dir);
    assert.equal(names.length, 1);
    assert.equal(await readFile(join(dir, names[0]), "utf8"), "new\n");
  } finally {
    await sink.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("disk errors and a throwing warning reporter do not reject flush or shutdown", async () => {
  const dir = await directory(),
    events: string[] = [];
  const sink = await FileLogSink.create(
    { directory: dir, retentionDays: 7, maxBytes: 1024, maxFiles: 20 },
    (e) => {
      events.push(e);
      throw Error("report failure");
    },
  );
  await rm(dir, { recursive: true, force: true });
  sink.write("will fail");
  await sink.flush();
  sink.write("ignored after failure");
  await sink.close();
  assert.deepEqual(events, ["file_log.write_failed"]);
});

test("bounded queue pressure drops file copies rather than blocking or rejecting requests", async () => {
  const dir = await directory(),
    events: string[] = [];
  const sink = await FileLogSink.create(
    {
      directory: dir,
      retentionDays: 7,
      maxBytes: 2 * 1024 * 1024,
      maxFiles: 20,
    },
    (e) => events.push(e),
  );
  try {
    sink.write("X".repeat(1024 * 1024));
    sink.write("kept");
    await sink.flush();
    assert.ok(events.includes("file_log.queue_full"));
    assert.ok(events.some((e) => e.startsWith("file_log.dropped")));
    const names = await readdir(dir);
    assert.equal(await readFile(join(dir, names[0]), "utf8"), "kept\n");
  } finally {
    await sink.close();
    await rm(dir, { recursive: true, force: true });
  }
});
