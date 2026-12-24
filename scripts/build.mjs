import { cp, mkdir, rm } from "node:fs/promises";
import { build } from "esbuild";

await rm("public", { recursive: true, force: true });
await mkdir("public");
await build({
  entryPoints: ["src/client/main.ts", "src/client/main.css"],
  bundle: true,
  minify: true,
  outdir: "public",
  // Older cars run an older Chromium.
  target: "chrome79",
  format: "iife",
  loader: { ".woff2": "file" },
  assetNames: "fonts/[name]-[hash]",
});
for (const file of ["index.html", "_headers"]) await cp(`src/client/${file}`, `public/${file}`);
