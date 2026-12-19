// Downloads a region PBF extract (with parallel range requests) into .cache/
// Usage: node scripts/download-pbf.mjs [url] [outFile]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.resolve(__dirname, "../.cache");

const url = process.argv[2] || "https://download.openstreetmap.fr/extracts/europe/slovakia/zilinsky-latest.osm.pbf";
const out = process.argv[3] || path.join(CACHE_DIR, "zilinsky.osm.pbf");

fs.mkdirSync(CACHE_DIR, { recursive: true });

const head = await fetch(url, { method: "HEAD" });
if (!head.ok) throw new Error(`HEAD ${head.status}`);
const total = Number(head.headers.get("content-length"));
const acceptRanges = head.headers.get("accept-ranges") === "bytes";
console.log(`[dl] ${(total / 1e6).toFixed(1)} MB, ranges: ${acceptRanges}`);

const CHUNK = 4 * 1024 * 1024;
const CONC = 6;
const fd = fs.openSync(out, "w");
fs.ftruncateSync(fd, total);

let next = 0, done = 0;
const t0 = Date.now();
const parts = Math.ceil(total / CHUNK);

(async () => {
  await Promise.all(Array.from({ length: CONC }, async () => {
    while (next < parts) {
      const i = next++;
      const start = i * CHUNK;
      const end = Math.min(total - 1, start + CHUNK - 1);
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const res = await fetch(url, {
            headers: acceptRanges ? { Range: `bytes=${start}-${end}` } : {},
            signal: AbortSignal.timeout(120_000),
          });
          if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
          const buf = Buffer.from(await res.arrayBuffer());
          fs.writeSync(fd, buf, 0, buf.length, acceptRanges ? start : 0);
          break;
        } catch (e) {
          if (attempt === 3) throw e;
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        }
      }
      done++;
      const sec = (Date.now() - t0) / 1000;
      console.log(`[dl] ${done}/${parts} chunks · ${(done * CHUNK / 1e6 / sec).toFixed(1)} MB/s · ${sec.toFixed(0)}s`);
    }
  }));
  fs.closeSync(fd);
  console.log(`[dl] done → ${out}`);
})().catch((e) => { console.error(e); process.exit(1); });
