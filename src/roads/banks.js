// The terrain always adapts to the road. Wherever the ground beside a designed road falls away below the
// road bed, it is filled up with an embankment (1 : 2 side slope) instead of leaving a drop that has to be
// hidden behind a skirt wall. Fills never rise into another road's footprint (they are capped just above
// that road's bed), and cuts are not touched (the road design already clips the terrain down to the bed).

// @ts-check
import { createTimeSlicer } from "../coop.js";
import { writeFineNodes } from "../nature/lots.js";
import { roadWidthOf } from "./roadWidth.js";

const BED = 0.08;          // terrain under the road surface sits this far above the design height (see designCore)
const SLOPE = 0.5;         // embankment: 0.5 m of height per metre of distance (1 : 2)
const EDGE_PAD = 0.6;      // the road's own fine-cell fit covers hw + 0.4
const MAX_FILL = 9;        // never raise a node by more than this
const STEP = 2.5;          // sample spacing along the road

/**
 * Raise terrain beside designed ground roads into 1:2 embankments (never into another road's footprint, never
 * through a road), so no skirt wall is needed where the ground falls away from the road bed.
 * @param {import("../types.js").TerrainLike} terrain graded in place (fine cells)
 * @param {import("../types.js").City} city
 * @param {{ profile: (wayIdx: number) => import("../types.js").RoadProfile | null }} design result of designRoads
 * @param {import("../types.js").RoadPre} pre
 * @param {{ slice?: () => Promise<void> | void }} [opts] time slicer so the main thread stays responsive
 * @returns {Promise<Object>} statistics (samples, nodes, cells, newCells, maxFill, ...)
 */
export async function fillRoadBanks(terrain, city, design, pre, opts = {}) {
  const slice = opts.slice || createTimeSlicer();
  const stats = { samples: 0, nodes: 0, cells: 0, newCells: 0, maxFill: 0 };
  const classes = city.meta.roadClasses;
  const { nx, nz, x0, z0, stepX, stepZ } = terrain;
  const S = terrain.fine ? terrain.fine.S : 3;
  const WF = (nx - 1) * S + 1, WZ = (nz - 1) * S + 1;
  const sx = stepX / S, sz = stepZ / S;

  // ---- samples along every designed ground road
  const X = [], Z = [], Y = [], HW = [], SRC = [], TX = [], TZ = [];
  const CELL = 16, grid = new Map();
  const addGrid = (idx, x, z) => {
    const k = Math.floor(x / CELL) + "," + Math.floor(z / CELL);
    let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(idx);
  };
  for (let i = 0; i < city.roads.length; i++) {
    const r = city.roads[i];
    if (r.b > 0 || r.tu) continue;
    const prof = design.profile(i);
    const q = pre.roadWays[i] && pre.roadWays[i].p;
    if (!prof || !q) continue;
    const hw = roadWidthOf(r, classes[r.k], classes) / 2;
    let acc = 0, next = 0;
    for (let j = 0; j + 1 < q.length / 2; j++) {
      const ax = q[j * 2], az = q[j * 2 + 1], bx = q[j * 2 + 2], bz = q[j * 2 + 3], len = Math.hypot(bx - ax, bz - az);
      for (; next <= acc + len; next += STEP) {
        const t = len > 0 ? (next - acc) / len : 0, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
        X.push(x); Z.push(z); Y.push(prof(next) + BED); HW.push(hw); SRC.push(i);
        TX.push(len > 0 ? (bx - ax) / len : 1); TZ.push(len > 0 ? (bz - az) / len : 0);
        addGrid(X.length - 1, x, z);
      }
      acc += len;
    }
    if ((i & 255) === 255) await slice();
  }
  stats.samples = X.length;

  // ---- candidate fill heights on the fine lattice
  const cand = new Map(); // key -> { v, src }
  for (let s = 0; s < X.length; s++) {
    const hw = HW[s] + EDGE_PAD, reach = hw + MAX_FILL / SLOPE;
    const i0 = Math.max(1, Math.floor((X[s] - reach - x0) / sx)), i1 = Math.min(WF - 2, Math.ceil((X[s] + reach - x0) / sx));
    const j0 = Math.max(1, Math.floor((Z[s] - reach - z0) / sz)), j1 = Math.min(WZ - 2, Math.ceil((Z[s] + reach - z0) / sz));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(x0 + i * sx - X[s], z0 + j * sz - Z[s]);
      const v = Y[s] - SLOPE * Math.max(0, d - hw); // flat under the road, then a 1 : 2 embankment
      const key = j * WF + i, old = cand.get(key);
      if (old && old.v >= v) continue;
      cand.set(key, { v, src: SRC[s] });
    }
    if ((s & 2047) === 2047) await slice();
  }

  // ---- keep what really needs filling, never into another road's footprint
  const target = new Map();
  let n = 0;
  for (const [key, c] of cand) {
    const i = key % WF, j = (key - i) / WF, x = x0 + i * sx, z = z0 + j * sz;
    const h = terrain.heightAt(x, z);
    if (c.v < h + 0.06) continue;
    let v = Math.min(c.v, h + MAX_FILL), blocked = false;
    // never above ANY road's bed inside that road's footprint; a little above it just outside (other roads only)
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const a2 = grid.get(Math.floor(x / CELL) + di + "," + (Math.floor(z / CELL) + dj));
      if (!a2) continue;
      for (const q of a2) {
        const d = Math.hypot(x - X[q], z - Z[q]);
        if (d <= HW[q] + EDGE_PAD) { if (v > Y[q]) v = Y[q]; }
        else if (SRC[q] !== c.src && d <= HW[q] + 4.6 && v > Y[q] + 0.05) v = Y[q] + 0.05;
      }
    }
    if (blocked || v < h + 0.06) continue;
    target.set(key, { v, h });
    n++;
    if (v - h > stats.maxFill) stats.maxFill = v - h;
  }
  stats.nodes = n;
  if (!n) return stats;
  Object.assign(stats, writeFineNodes(terrain, target));

  // ---- clip-free guarantee: a raised node must never lift the terrain through a road surface (the 4 m fine
  // cells interpolate between a raised outer node and the road's own node). Lower the raised nodes around any
  // violation and repeat; nodes that fall back to their original height simply stay unraised.
  for (let pass = 0; pass < 8; pass++) {
    const lower = new Map();
    for (let s = 0; s < X.length; s++) {
      for (const o of [-0.95, 0, 0.95]) {
        const px = X[s] - TZ[s] * HW[s] * o, pz = Z[s] + TX[s] * HW[s] * o;
        const ex = terrain.heightAt(px, pz) - (Y[s] + 0.01);
        if (ex <= 0) continue;
        const fi = Math.floor((px - x0) / sx), fj = Math.floor((pz - z0) / sz);
        for (let b = 0; b <= 1; b++) for (let a2 = 0; a2 <= 1; a2++) {
          const key = (fj + b) * WF + fi + a2;
          if ((lower.get(key) || 0) < ex) lower.set(key, ex);
        }
      }
    }
    if (!lower.size) break;
    for (const [key, ex] of lower) {
      let t = target.get(key);
      if (!t) { // not one of our fills: a plain cut (lowering is always clip-free)
        const k2 = key % WF, h0 = terrain.heightAt(x0 + k2 * sx, z0 + ((key - k2) / WF) * sz);
        target.set(key, (t = { v: h0, h: -1e9, cut: true }));
        t.v = h0 - ex - 0.02;
        continue;
      }
      let nv = t.v - ex - 0.02;
      if (!t.cut) { if (t.v > t.h + 0.02) nv = Math.max(t.h, nv); else t.cut = true; } // at its original height and still too high: cut
      t.v = nv;
    }
    stats.passes = pass + 1;
    Object.assign(stats, writeFineNodes(terrain, target));
  }
  return stats;
}
