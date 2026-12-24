// Parking lots are flat, level surfaces like roads: every lot gets one plane (fitted to the ground
// and to the roads that serve it, tilt clamped), the terrain under and around it is graded to that
// plane, and surfaces.js draws the lot on the plane instead of draping it over the terrain.

import { createTimeSlicer } from "../coop.js";
import { fitLotPlanes, inPoly } from "../roads/lotPlanes.js";

const INSET = 0.03;      // terrain sits this far below the lot surface
const MARGIN = 3.5;      // fully graded margin around the outline (covers the 4 m fine-cell spacing)
const FADE = 9;          // then blend back into the natural terrain over this distance
const sstep = (t) => { t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };

function edgeDist(p, x, z) {
  let best = Infinity;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const ax = p[j], az = p[j + 1], dx = p[i] - ax, dz = p[i + 1] - az, l2 = dx * dx + dz * dz;
    let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = ax + dx * t - x, ez = az + dz * t - z, d = ex * ex + ez * ez;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

export async function levelLots(terrain, city, opts = {}) {
  const lots = city.parkings || [];
  const stats = { lots: 0, nodes: 0, cells: 0, newCells: 0, maxCut: 0 };
  if (!lots.length) return stats;
  const slice = opts.slice || createTimeSlicer();
  const { nx, nz, x0, z0, stepX, stepZ } = terrain;
  const S = terrain.fine ? terrain.fine.S : 3;
  const WF = (nx - 1) * S + 1, WZ = (nz - 1) * S + 1;
  const sx = stepX / S, sz = stepZ / S;

  // roads (ground level) as segments in a hash grid: they pin the lot plane and are never regraded
  const classes = city.meta?.roadClasses || [];
  const rCell = 32, rGrid = new Map();
  for (const r of city.roads || []) {
    if (r.b > 0 || r.tu || !r.p) continue;
    const cls = classes[r.k]; if (!cls) continue;
    const hw = (r.w || cls.width) / 2 + 1.0, p = r.p;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const seg = [p[i], p[i + 1], p[i + 2], p[i + 3], hw];
      const i0 = Math.floor((Math.min(seg[0], seg[2]) - hw) / rCell), i1 = Math.floor((Math.max(seg[0], seg[2]) + hw) / rCell);
      const j0 = Math.floor((Math.min(seg[1], seg[3]) - hw) / rCell), j1 = Math.floor((Math.max(seg[1], seg[3]) + hw) / rCell);
      for (let j = j0; j <= j1; j++) for (let i2 = i0; i2 <= i1; i2++) {
        const k = i2 + "," + j; let a = rGrid.get(k); if (!a) rGrid.set(k, (a = [])); a.push(seg);
      }
    }
  }
  const roadDist = (x, z) => { // metres to the nearest road-corridor edge (negative inside)
    const arr = rGrid.get(Math.floor(x / rCell) + "," + Math.floor(z / rCell));
    if (!arr) return Infinity;
    let best = Infinity;
    for (const s of arr) {
      const dx = s[2] - s[0], dz = s[3] - s[1], l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - s[0]) * dx + (z - s[1]) * dz) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(s[0] + dx * t - x, s[1] + dz * t - z) - s[4];
      if (d < best) best = d;
    }
    return best;
  };

  // ------------------------------------------------------------ 1. plane per lot
  // (the road solver already pulled the aisles inside each lot onto these planes)
  let planes = opts.planes;
  if (!planes) {
    const nodes = [];
    for (const r of city.roads || []) if (!(r.b > 0) && !r.tu && r.p) for (let i = 0; i < r.p.length; i += 2) nodes.push(r.p[i], r.p[i + 1]);
    planes = fitLotPlanes(lots, terrain.heightAt, nodes);
  }
  const models = [];
  for (let li = 0; li < lots.length; li++) {
    const pl = planes[li], p = lots[li].p;
    if (!pl) continue;
    let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] < minX) minX = p[i]; if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minZ) minZ = p[i + 1]; if (p[i + 1] > maxZ) maxZ = p[i + 1];
    }
    lots[li].pl = pl;          // read by surfaces.js
    models.push({ cx: pl[0], cz: pl[1], a: pl[2], b: pl[3], c: pl[4], p, minX, maxX, minZ, maxZ });
  }
  stats.lots = models.length;

  // ------------------------------------------------------------ 2. grade the terrain to the planes
  await slice();
  const target = new Map(); // fine-lattice key -> {w, v}: strongest lot wins
  for (let mi = 0; mi < models.length; mi++) {
    const m = models[mi], reach = MARGIN + FADE;
    const i0 = Math.max(1, Math.floor((m.minX - reach - x0) / sx)), i1 = Math.min(WF - 2, Math.ceil((m.maxX + reach - x0) / sx));
    const j0 = Math.max(1, Math.floor((m.minZ - reach - z0) / sz)), j1 = Math.min(WZ - 2, Math.ceil((m.maxZ + reach - z0) / sz));
    for (let j = j0; j <= j1; j++) {
      const z = z0 + j * sz;
      for (let i = i0; i <= i1; i++) {
        const x = x0 + i * sx;
        const inside = inPoly(m.p, x, z);
        const d = inside ? 0 : edgeDist(m.p, x, z);
        if (d > reach) continue;
        const rd = roadDist(x, z);
        if (rd < 0) {                               // roads keep their design height, but never stick up through the lot
          if (!inside) continue;
          const cap = m.c + m.a * (x - m.cx) + m.b * (z - m.cz) + 0.06, h0 = terrain.heightAt(x, z);
          if (h0 > cap + 0.03) {
            const key = j * WF + i, old = target.get(key);
            if (!old || 1 > old.w) target.set(key, { w: 1, v: cap });
          }
          continue;
        }
        const f = d <= MARGIN ? 1 : 1 - sstep((d - MARGIN) / FADE);
        const fr = !inside && rd < 4 ? sstep(rd / 4) : 1; // outside the lot fade out towards road corridors; inside it the whole lot is levelled
        const w = f * fr;
        if (w < 0.02) continue;
        const h = terrain.heightAt(x, z);
        const pv = m.c + m.a * (x - m.cx) + m.b * (z - m.cz) - INSET;
        const out = h + (pv - h) * w;
        if (Math.abs(out - h) < 0.03) continue;
        const key = j * WF + i, old = target.get(key);
        if (!old || w > old.w) target.set(key, { w, v: out });
        if (Math.abs(out - h) > stats.maxCut) stats.maxCut = Math.abs(out - h);
      }
    }
    if ((mi & 15) === 15) await slice();
  }
  stats.nodes = target.size;

  Object.assign(stats, writeFineNodes(terrain, target));
  return stats;
}

/** target: Map(fineLatticeKey = j*WF+i -> {v}) ; writes the heights into the terrain's fine cells (creating them). */
export function writeFineNodes(terrain, target) {
  const stats = { cells: 0, newCells: 0 };
  const { nx, nz, x0, z0, stepX, stepZ } = terrain;
  const S = terrain.fine ? terrain.fine.S : 3;
  const WF = (nx - 1) * S + 1;
  const oldFine = terrain.fine, oldRef = terrain.fineRef;
  const S1 = S + 1, cellSize = S1 * S1;
  const ref = oldRef ? new Int32Array(oldRef) : new Int32Array(nx * nz);
  let n = oldFine ? oldFine.n : 0;
  const origN = n;
  const needCells = (FI, FJ, fn) => {
    const cis = FI % S === 0 ? [FI / S - 1, FI / S] : [(FI / S) | 0];
    const cjs = FJ % S === 0 ? [FJ / S - 1, FJ / S] : [(FJ / S) | 0];
    for (const cj of cjs) for (const ci of cis) if (ci >= 0 && cj >= 0 && ci < nx - 1 && cj < nz - 1) fn(ci, cj);
  };
  for (const key of target.keys()) {
    const FI = key % WF, FJ = (key - FI) / WF;
    needCells(FI, FJ, (ci, cj) => { const k = cj * nx + ci; if (!ref[k]) ref[k] = ++n; });
  }
  stats.newCells = n - origN; stats.cells = n;
  const H = new Float32Array(n * cellSize);
  if (oldFine) H.set(oldFine.H.subarray(0, origN * cellSize));
  for (let cj = 0; cj < nz - 1; cj++) for (let ci = 0; ci < nx - 1; ci++) {
    const r = ref[cj * nx + ci];
    if (!r || r <= origN) continue;
    for (let b = 0; b <= S; b++) for (let a = 0; a <= S; a++)
      H[(r - 1) * cellSize + b * S1 + a] = terrain.heightAt(x0 + (ci + a / S) * stepX, z0 + (cj + b / S) * stepZ);
  }
  for (const [key, { v }] of target) {
    const FI = key % WF, FJ = (key - FI) / WF;
    needCells(FI, FJ, (ci, cj) => {
      const r = ref[cj * nx + ci];
      H[(r - 1) * cellSize + (FJ - cj * S) * S1 + (FI - ci * S)] = v;
    });
    if (FI % S === 0 && FJ % S === 0) terrain.heights[(FJ / S) * nx + FI / S] = v;
  }
  terrain.setFine({ S, n, H }, ref);
  return stats;
}
