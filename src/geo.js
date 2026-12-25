// @ts-check
// Small 2D-geometry helpers shared by the world builders.
// Rings are flat arrays [x0, z0, x1, z1, ...] whose last point repeats the first.

/**
 * Even-odd point-in-ring test.
 * @param {number} x
 * @param {number} z
 * @param {number[]} p flat ring [x, z, ...]
 * @returns {boolean}
 */
export function pointInPoly(x, z, p) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], zi = p[i + 1];
    const xj = p[j], zj = p[j + 1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Signed area of a ring (positive = counter-clockwise in x/z).
 * @param {number[]} p flat ring [x, z, ...]
 * @returns {number}
 */
export function ringArea(p) {
  let a = 0;
  const n = p.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    a += p[j * 2] * p[i * 2 + 1] - p[i * 2] * p[j * 2 + 1];
  }
  return a / 2;
}

export function polyBBox(p) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 2) {
    const x = p[i], z = p[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

// Spatial hash of polygons: cellKey -> array of polygon indices. Polygons are
// registered in every cell their bounding box overlaps.
export function buildPolyIndex(polys, cell = 200) {
  const grid = new Map();
  const boxes = new Array(polys.length);
  for (let i = 0; i < polys.length; i++) {
    const b = polyBBox(polys[i]);
    boxes[i] = b;
    const cx0 = Math.floor(b.minX / cell), cx1 = Math.floor(b.maxX / cell);
    const cz0 = Math.floor(b.minZ / cell), cz1 = Math.floor(b.maxZ / cell);
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const key = cx + "," + cz;
        let arr = grid.get(key);
        if (!arr) grid.set(key, (arr = []));
        arr.push(i);
      }
    }
  }
  return {
    cell,
    boxes,
    grid,
    candidates(x, z) {
      return grid.get(Math.floor(x / cell) + "," + Math.floor(z / cell));
    },
  };
}

// deterministic pseudo-random in [0,1) from a number
export function hash01(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Tree-clearing discs around towers: observation towers (building
 * footprints + nodes) and communication towers keep a radius free of
 * generated trees and far canopy, so hilltop towers stay visible.
 */
export function towerClearings(city) {
  const out = [];
  for (const t of city.commTowers || []) out.push({ x: t.x, z: t.z, r: 18 });
  for (const t of city.observationTowers || []) out.push({ x: t.x, z: t.z, r: 22 });
  for (const b of city.buildings || []) {
    if (b.lm?.t !== "observation") continue;
    const n = b.p.length / 2 - 1;
    let x = 0, z = 0;
    for (let i = 0; i < n; i++) { x += b.p[i * 2]; z += b.p[i * 2 + 1]; }
    out.push({ x: x / n, z: z / n, r: 22 });
  }
  return out;
}

export function inClearing(clearings, x, z) {
  for (const c of clearings) {
    const dx = x - c.x, dz = z - c.z;
    if (dx * dx + dz * dz < c.r * c.r) return true;
  }
  return false;
}

/**
 * Mean of the distinct vertices of a closed ring (the repeated last point is ignored).
 * @param {number[]} p flat ring [x, z, ...]
 * @returns {[number, number]} [x, z]
 */
export function centroidOf(p) {
  const n = p.length / 2 - 1;
  let x = 0, z = 0;
  for (let i = 0; i < n; i++) { x += p[i * 2]; z += p[i * 2 + 1]; }
  return [x / n, z / n];
}

/**
 * Tree-free corridor under overhead power lines, sized by voltage the
 * way real protective zones are: ~36 m wide for 220 kV+, ~20 m for
 * 110 kV, ~12 m for 35 kV, ~8 m for local distribution. Poles/towers
 * get a small disc. Underground cables clear nothing.
 */
export function powerCorridor(city) {
  const CELL = 48;
  const grid = new Map();
  const add = (ax, az, bx, bz, m) => {
    const seg = { ax, az, bx, bz, m };
    const i0 = Math.floor((Math.min(ax, bx) - m) / CELL);
    const i1 = Math.floor((Math.max(ax, bx) + m) / CELL);
    const j0 = Math.floor((Math.min(az, bz) - m) / CELL);
    const j1 = Math.floor((Math.max(az, bz) + m) / CELL);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const k = i + "," + j;
        let a = grid.get(k);
        if (!a) grid.set(k, (a = []));
        a.push(seg);
      }
  };
  const kvOf = (v) => {
    const n = parseFloat(String(v || "").split(/[;\/]/)[0]);
    return Number.isFinite(n) ? (n > 1000 ? n / 1000 : n) : 0;
  };
  for (const l of city.powerLines || []) {
    if (l.k === "cable" && l.loc !== "overhead") continue;
    const kv = kvOf(l.v);
    const half = kv >= 220 ? 18 : kv >= 110 ? 10 : kv >= 35 ? 6
      : l.k === "line" ? 10 : 4;
    const p = l.p || [];
    for (let i = 0; i + 3 < p.length; i += 2)
      add(p[i], p[i + 1], p[i + 2], p[i + 3], half);
  }
  for (const p of city.powerPoles || [])
    add(p.x, p.z, p.x, p.z, p.k === "tower" ? 7 : 3);
  return { grid, CELL };
}

export function inPowerCorridor(corridor, x, z) {
  if (!corridor) return false;
  const arr = corridor.grid.get(
    Math.floor(x / corridor.CELL) + "," + Math.floor(z / corridor.CELL),
  );
  if (!arr) return false;
  for (const s of arr) {
    const dx = s.bx - s.ax, dz = s.bz - s.az;
    const l2 = dx * dx + dz * dz;
    let t = l2 > 0 ? ((x - s.ax) * dx + (z - s.az) * dz) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = s.ax + dx * t - x, ez = s.az + dz * t - z;
    if (ex * ex + ez * ez <= s.m * s.m) return true;
  }
  return false;
}
