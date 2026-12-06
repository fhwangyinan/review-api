import {
  mkdir,
  open,
  readdir,
  stat,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
export interface FileLogOptions {
  directory: string;
  retentionDays: number;
  maxBytes: number;
  maxFiles: number;
}
export function fileLogOptions(
  env: Record<string, string | undefined>,
): FileLogOptions | null {
  const directory = env.REVIEW_API_LOG_DIR?.trim();
  if (!directory) return null;
  const integer = (key: string, fallback: number, max: number) => {
    const raw = env[key]?.trim();
    const n = raw ? Number(raw) : fallback;
    if (
      (raw && !/^\d+$/.test(raw)) ||
      !Number.isSafeInteger(n) ||
      n < 1 ||
      n > max
    )
      throw new TypeError(`Invalid ${key}`);
    return n;
  };
  return {
    directory: resolve(directory),
    retentionDays: integer("REVIEW_API_LOG_RETENTION_DAYS", 7, 3650),
    maxBytes: integer("REVIEW_API_LOG_MAX_SIZE_MB", 10, 1024) * 1024 * 1024,
    maxFiles: integer("REVIEW_API_LOG_MAX_FILES", 20, 1000),
  };
}
/** One writer per directory; UTC daily/size rotation, bounded asynchronous queue and periodic cleanup. */
export class FileLogSink {
  private handle?: FileHandle;
  private current = "";
  private day = "";
  private bytes = 0;
  private lastWrittenAt = 0;
  private sequence = 0;
  private readonly suffix = `${process.pid}-${randomUUID().slice(0, 8)}`;
  private queue = Promise.resolve();
  private queuedBytes = 0;
  private closed = false;
  private timer?: ReturnType<typeof setInterval>;
  private failed = false;
  private dropped = 0;
  private constructor(
    readonly options: FileLogOptions,
    private readonly report: (event: string) => void,
    private readonly now: () => number,
  ) {}
  static async create(
    options: FileLogOptions,
    report: (event: string) => void = () => {},
    now: () => number = Date.now,
  ) {
    const sink = new FileLogSink(options, report, now);
    await mkdir(options.directory, { recursive: true, mode: 0o700 });
    await sink.prune();
    sink.timer = setInterval(
      () => sink.enqueue(async () => sink.prune()),
      60000,
    );
    sink.timer.unref();
    return sink;
  }
  private enqueue(work: () => Promise<void>) {
    this.queue = this.queue.then(work).catch(() => {
      if (!this.failed) {
        this.failed = true;
        try {
          this.report("file_log.write_failed");
        } catch {}
      }
    });
  }
  write(line: string) {
    if (this.closed || this.failed) return;
    const data = line + "\n",
      size = Buffer.byteLength(data),
      at = this.now();
    if (size > this.options.maxBytes || this.queuedBytes + size > 1024 * 1024) {
      if (this.dropped++ === 0) {
        try {
          this.report("file_log.queue_full");
        } catch {}
      }
      return;
    }
    this.queuedBytes += size;
    this.enqueue(async () => {
      try {
        const day = new Date(at).toISOString().slice(0, 10);
        if (
          !this.handle ||
          this.day !== day ||
          this.bytes + size > this.options.maxBytes
        ) {
          await this.handle?.close();
          this.handle = undefined;
          this.current = `review-api-${day}-${this.suffix}-${String(++this.sequence).padStart(6, "0")}.log`;
          this.handle = await open(
            join(this.options.directory, this.current),
            "ax",
            0o600,
          );
          this.day = day;
          this.bytes = 0;
        }
        await this.handle.writeFile(data);
        this.bytes += size;
        this.lastWrittenAt = this.now();
        await this.pruneIfNeeded();
      } finally {
        this.queuedBytes -= size;
      }
    });
  }
  private lastPruned = "";
  private async pruneIfNeeded() {
    if (this.lastPruned !== this.current) {
      await this.prune();
      this.lastPruned = this.current;
    }
  }
  async prune() {
    const cutoff = this.now() - this.options.retentionDays * 86400000;
    const entries = await readdir(this.options.directory, {
      withFileTypes: true,
    });
    const files = [] as { name: string; mtime: number }[];
    for (const entry of entries) {
      if (
        !entry.isFile() ||
        !/^review-api-\d{4}-\d{2}-\d{2}-\d+-[a-f0-9]{8}-\d{6,}\.log$/.test(
          entry.name,
        )
      )
        continue;
      let info;
      try {
        info = await stat(join(this.options.directory, entry.name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      const modified =
        entry.name === this.current ? this.lastWrittenAt : info.mtimeMs;
      if (modified <= cutoff) {
        if (entry.name === this.current) {
          await this.handle?.close();
          this.handle = undefined;
          this.current = "";
          this.bytes = 0;
        }
        await this.remove(entry.name);
      } else files.push({ name: entry.name, mtime: info.mtimeMs });
    }
    files.sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name));
    let extra = files.length - this.options.maxFiles;
    for (const file of files) {
      if (extra <= 0) break;
      if (file.name === this.current) continue;
      await this.remove(file.name);
      extra--;
    }
  }
  private async remove(name: string) {
    try {
      await unlink(join(this.options.directory, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  async flush() {
    await this.queue;
    if (this.dropped) {
      try {
        this.report(`file_log.dropped count=${this.dropped}`);
      } catch {}
      this.dropped = 0;
    }
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await this.flush();
    await this.handle?.close();
    this.handle = undefined;
  }
}
