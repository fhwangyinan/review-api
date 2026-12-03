import { build } from "esbuild";

await build({
  entryPoints: ["src/node.ts"],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  outfile: ".container-build/server.mjs",
  minify: true,
  charset: "utf8",
  legalComments: "external",
  logLevel: "info",
});
