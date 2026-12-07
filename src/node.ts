#!/usr/bin/env node
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createReviewApi } from "./service.js";
import { Logger, logOptions, errorFields } from "./logging.js";
import { FileLogSink, fileLogOptions } from "./file-log.js";
import { optionsFromEnv, type Env } from "./config.js";
async function readConfig(): Promise<Record<string, string>> {
  try {
    const source = await readFile("config.conf", "utf8"),
      config: Record<string, string> = {};
    let api = false;
    for (const line of source.split(/\r?\n/)) {
      const text = line.trim();
      if (!text || /^[;#]/.test(text)) continue;
      if (text.startsWith("[")) {
        api = text === "[api]";
        continue;
      }
      const at = text.indexOf("=");
      if (api && at > 0)
        config[text.slice(0, at).trim()] = text.slice(at + 1).trim();
    }
    return config;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}
const config = await readConfig();
const env: Env = {
  ...process.env,
  WYY_API_BASE_URL: process.env.WYY_API_BASE_URL ?? config.wyy_api_base_url,
  API_USERNAME: process.env.API_USERNAME ?? config.username,
  API_PASSWORD: process.env.API_PASSWORD ?? config.password,
};
const options = optionsFromEnv(env);
if (process.env.SONG_ALIASES_FILE?.trim())
  options.aliases = await readFile(
    process.env.SONG_ALIASES_FILE.trim(),
    "utf8",
  );
const logging = logOptions(process.env);
let files: FileLogSink | undefined;
const logger = new Logger(logging, (line, record) => {
  if (record.level === "error") console.error(line);
  else if (record.level === "warn") console.warn(line);
  else console.log(line);
  files?.write(line);
});
const fileOptions = fileLogOptions(process.env);
if (fileOptions) {
  try {
    files = await FileLogSink.create(fileOptions, (event) =>
      logger.write("warn", event),
    );
    logger.write("info", "file_log.enabled", {
      retentionDays: fileOptions.retentionDays,
      maxBytes: fileOptions.maxBytes,
      maxFiles: fileOptions.maxFiles,
    });
  } catch (error) {
    logger.write("warn", "file_log.unavailable", errorFields(error));
  }
}
const api = createReviewApi({ ...options, logger });
const rawPort = process.env.PORT ?? config.default_port ?? "8383",
  port = Number(rawPort);
if (!Number.isInteger(port) || port < 0 || port > 65535)
  throw new Error("Invalid PORT");
const server = createServer(async (req, res) => {
  const controller = new AbortController();
  const disconnected = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.once("close", disconnected);
  try {
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (Array.isArray(value))
        for (const item of value) headers.append(key, item);
      else if (value !== undefined) headers.set(key, value);
    }
    // The public origin is not used for upstream routing or cursor credentials.
    const request = new Request(new URL(req.url ?? "/", "http://localhost"), {
      method: req.method,
      headers,
      signal: controller.signal,
    });
    const response = await api.fetch(request);
    if (res.destroyed) return;
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    if (res.destroyed) return;
    logger.write("error", "server.request_failed", errorFields(error));
    if (!res.headersSent)
      res.writeHead(500, { "Content-Type": "application/json" });
    res.end('{"error":"Internal server error"}');
  } finally {
    res.removeListener("close", disconnected);
  }
});
server.listen(port, "0.0.0.0", () =>
  logger.write("info", "server.started", {
    message: `Server listening on port ${(server.address() as { port: number }).port}`,
    port: (server.address() as { port: number }).port,
    sourceOrder: options.sourceOrder ?? ["netease"],
    minComments: options.minComments,
    requestTimeoutMs: options.requestTimeoutMs,
    sourceTimeoutMs: options.sourceTimeoutMs,
    totalTimeoutMs: options.totalTimeoutMs,
  }),
);
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    server.close(async () => {
      logger.write("info", "server.stopped", { signal });
      try {
        await files?.close();
      } finally {
        process.exit(0);
      }
    });
    setTimeout(() => process.exit(0), 5000).unref();
  });
