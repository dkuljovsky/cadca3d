// Assembles and writes the baked dataset consumed at runtime: city.json with
// meta (projection, terrain grid, class tables) plus every feature layer, and
// derives the spawn point / look target the player starts from.

import fs from "node:fs";
import path from "node:path";
import { pointInPolyFlat } from "./geo.mjs";

export const round1 = (v) => Math.round(v * 10) / 10;

export const ATTRIBUTION =
  "© OpenStreetMap contributors (ODbL); elevation: ÚGKK SR DMR 5.0 (CC BY 4.0)";

/** Densest cluster of building centroids; used as the town core when no spawn hint is given. */
export function densestCluster(buildings, cell = 100) {
  const cells = new Map();
  for (const b of buildings) {
    const p = b.p || [];
    const n = Math.max(1, Math.floor(p.length / 2) - 1);
    let cx = 0,
      cz = 0;
    for (let i = 0; i < n; i++) {
      cx += p[i * 2];
      cz += p[i * 2 + 1];
    }
    cx /= n;
    cz /= n;
    const key = Math.floor(cx / cell) + "," + Math.floor(cz / cell);
    let a = cells.get(key);
    if (!a) cells.set(key, (a = []));
    a.push([cx, cz]);
  }
  let best = null;
  for (const a of cells.values()) {
    if (!best || a.length > best.length) best = a;
  }
  if (!best) return [0, 0];
  return [
    best.reduce((s, p) => s + p[0], 0) / best.length,
    best.reduce((s, p) => s + p[1], 0) / best.length,
  ];
}

/**
 * Spawn point: the open street vertex nearest `hint` (a vertex not inside any
 * building footprint), falling back to the nearest vertex of any kind.
 */
export function pickSpawn(roadWays, buildings, hint) {
  const CELL = 64;
  const grid = new Map();
  for (let bi = 0; bi < buildings.length; bi++) {
    const p = buildings[bi].p;
    let minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      const x = p[i],
        z = p[i + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const rec = { p, holes: buildings[bi].holes || null };
    for (
      let cz = Math.floor(minZ / CELL);
      cz <= Math.floor(maxZ / CELL);
      cz++
    ) {
      for (
        let cx = Math.floor(minX / CELL);
        cx <= Math.floor(maxX / CELL);
        cx++
      ) {
        const key = cx + "," + cz;
        let a = grid.get(key);
        if (!a) grid.set(key, (a = []));
        a.push(rec);
      }
    }
  }
  const blocked = (x, z) => {
    const a = grid.get(Math.floor(x / CELL) + "," + Math.floor(z / CELL));
    if (!a) return false;
    for (const s of a) {
      if (!pointInPolyFlat(x, z, s.p)) continue;
      if (s.holes && s.holes.some((h) => pointInPolyFlat(x, z, h))) continue;
      return true;
    }
    return false;
  };

  let nearest = null,
    nearestD = Infinity;
  let open = null,
    openD = Infinity;
  for (const r of roadWays) {
    const p = r.p;
    for (let i = 0; i < p.length; i += 2) {
      const x = p[i],
        z = p[i + 1];
      const d = (x - hint[0]) ** 2 + (z - hint[1]) ** 2;
      if (d < nearestD) {
        nearestD = d;
        nearest = [x, z];
      }
      if (d < openD && !blocked(x, z)) {
        openD = d;
        open = [x, z];
      }
    }
  }
  return (open || nearest || hint).map(round1);
}

/** Write a file via a temp sibling + rename, so readers never see a partial file. */
export function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
  return file;
}

/** Write the full city dataset. Returns the file path. */
export function writeCityJson(outDir, city) {
  return writeFileAtomic(path.join(outDir, "city.json"), JSON.stringify(city));
}
