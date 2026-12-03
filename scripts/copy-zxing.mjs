#!/usr/bin/env node
// Copies the barcode decoder (ZXing compiled to WebAssembly) into public/, so phones without a
// built-in barcode reader (iPhone Safari) load it from this app instead of a third-party CDN.
// Runs before `npm run dev` and `npm run build`; the file is versioned, so it can be cached for good.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// The zxing-wasm that barcode-detector itself uses (its package.json isn't exported, so walk up
// from one of its entry points).
const fromDetector = createRequire(createRequire(import.meta.url).resolve("barcode-detector/ponyfill"));
let pkgDir = dirname(fromDetector.resolve("zxing-wasm/reader"));
while (!existsSync(join(pkgDir, "package.json")) || JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")).name !== "zxing-wasm") {
  if (dirname(pkgDir) === pkgDir) throw new Error("zxing-wasm isn't installed; run npm install");
  pkgDir = dirname(pkgDir);
}
const { version } = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
const out = join(import.meta.dirname, "..", "public", "zxing");
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, version), { recursive: true });
copyFileSync(join(pkgDir, "dist", "reader", "zxing_reader.wasm"), join(out, version, "zxing_reader.wasm"));
console.log(`Barcode decoder ${version} copied to public/zxing/${version}/`);
