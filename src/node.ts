#!/usr/bin/env node
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createReviewApi } from "./service.js";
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
const api = createReviewApi({ ...options, log: console.log });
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
    console.error("Request failed");
    if (!res.headersSent)
      res.writeHead(500, { "Content-Type": "application/json" });
    res.end('{"error":"Internal server error"}');
  } finally {
    res.removeListener("close", disconnected);
  }
});
server.listen(port, "0.0.0.0", () =>
  console.log(
    `Server listening on port ${(server.address() as { port: number }).port}`,
  ),
);
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
