// Shrinks public/models/trees.glb for delivery.
//
// The GLB is never rendered as-is: treeImpostors.js bakes each model into a
// 512x512 billboard texture at startup. Source textures larger than 1024px
// therefore buy nothing, and PNG foliage compresses poorly. This pipeline
// caps textures at 1024px, re-encodes them as WebP and meshopt-compresses
// the geometry, while preserving the node names ("spruce__Pine", ...) the
// impostor baker relies on. Deliberately avoids gltf-transform's `optimize`
// command: its flatten/join/instance passes would destroy that structure.
//
// Usage: npm run optimize:trees   (also chained after `npm run trees`)
// The pre-optimization file is kept at .cache/trees-unoptimized.glb.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODEL = path.join(ROOT, "public/models/trees.glb");
const BACKUP = path.join(ROOT, ".cache/trees-unoptimized.glb");
const CLI = "@gltf-transform/cli@4.5.0";
const KINDS = ["spruce", "pine", "deciduous", "bush"];

function readGlbJson(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("Not a GLB: " + file);
  let off = 12;
  while (off < buf.readUInt32LE(8)) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    if (type === 0x4e4f534a)
      return JSON.parse(buf.subarray(off + 8, off + 8 + len).toString("utf8"));
    off += 8 + len;
  }
  throw new Error("GLB has no JSON chunk: " + file);
}

function kindCounts(json) {
  const counts = Object.fromEntries(KINDS.map((k) => [k, 0]));
  for (const node of json.nodes || []) {
    const sep = (node.name || "").indexOf("__");
    if (sep > 0 && node.name.slice(0, sep) in counts)
      counts[node.name.slice(0, sep)]++;
  }
  return counts;
}

function run(args) {
  console.log("+ npx", CLI, ...args);
  execFileSync("npx", ["--yes", CLI, ...args], {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

if (!fs.existsSync(MODEL)) {
  console.error("Missing " + MODEL + " — run `npm run trees` first.");
  process.exit(1);
}

const before = fs.statSync(MODEL).size;
const beforeCounts = kindCounts(readGlbJson(MODEL));
fs.mkdirSync(path.dirname(BACKUP), { recursive: true });
fs.copyFileSync(MODEL, BACKUP);

const tmpDir = fs.mkdtempSync(path.join(ROOT, ".cache/trees-opt-"));
try {
  const step1 = path.join(tmpDir, "resized.glb");
  const step2 = path.join(tmpDir, "webp.glb");
  const step3 = path.join(tmpDir, "meshopt.glb");
  run(["resize", MODEL, step1, "--width", "1024", "--height", "1024"]);
  run(["webp", step1, step2, "--quality", "82", "--effort", "80"]);
  run(["meshopt", step2, step3, "--level", "high"]);

  const afterCounts = kindCounts(readGlbJson(step3));
  for (const kind of KINDS) {
    if (afterCounts[kind] !== beforeCounts[kind])
      throw new Error(
        `Node structure changed for ${kind}: ${beforeCounts[kind]} -> ${afterCounts[kind]}; keeping original.`,
      );
  }
  const after = fs.statSync(step3).size;
  if (after >= before) {
    console.log(
      `Optimized file (${(after / 1048576).toFixed(2)} MB) is not smaller; keeping original.`,
    );
  } else {
    fs.copyFileSync(step3, MODEL);
    console.log(
      `trees.glb: ${(before / 1048576).toFixed(2)} MB -> ${(after / 1048576).toFixed(2)} MB ` +
      `(${Math.round((1 - after / before) * 100)}% smaller), ` +
        `variants ${KINDS.map((k) => `${k}=${afterCounts[k]}`).join(", ")}`,
    );
    console.log("Original kept at .cache/trees-unoptimized.glb");
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
