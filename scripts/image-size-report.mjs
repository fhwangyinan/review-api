import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile } from "node:fs/promises";

const [archive, architecture] = process.argv.slice(2);
if (!archive || !["amd64", "arm64"].includes(architecture)) {
  throw new Error("Usage: image-size-report.mjs ARCHIVE amd64|arm64");
}
const readTarJson = (entry) =>
  JSON.parse(
    execFileSync("tar", ["-xOf", archive, entry], {
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    }),
  );
const blobPath = (digest) => "blobs/" + digest.replace(":", "/");
const index = readTarJson("index.json");
const findManifest = (descriptor) => {
  const value = readTarJson(blobPath(descriptor.digest));
  if (value.manifests) {
    for (const child of value.manifests) {
      if (
        child.platform &&
        (child.platform.os !== "linux" ||
          child.platform.architecture !== architecture)
      )
        continue;
      const found = findManifest(child);
      if (found) return found;
    }
    return null;
  }
  if (!value.layers) return null;
  const config = readTarJson(blobPath(value.config.digest));
  return config.os === "linux" && config.architecture === architecture
    ? value
    : null;
};
const manifest = index.manifests.map(findManifest).find(Boolean);
assert.ok(manifest, "Missing requested platform");
const bytes = manifest.layers.reduce((total, layer) => total + layer.size, 0);
const result = {
  architecture,
  compressedLayerBytes: bytes,
  compressedLayerMB: Number((bytes / 1e6).toFixed(2)),
  compressedLayerMiB: Number((bytes / 2 ** 20).toFixed(2)),
  layerBytes: manifest.layers.map((layer) => layer.size),
};
console.log(JSON.stringify(result));
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    `\n| ${architecture} | ${result.compressedLayerMB} MB | ${result.compressedLayerMiB} MiB |\n`,
  );
}
