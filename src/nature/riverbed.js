// Rivers, streams and ponds: real channels instead of a painted line.
//
// The LiDAR terrain is poor under water (the baked-in carve is only ~1 m deep and, on the 12 m grid,
// barely visible), so after the road design has settled the terrain this pass digs the channels:
//
//   * every water feature gets a water level L (a smooth field derived from the surrounding banks,
//     so the surface follows the valley instead of the LiDAR noise),
//   * the bed is a U-shaped cross-section below L (depth by river size) with banks that climb
//     steeply above L, and the water edge is hidden a little inside the bank, so the water always
//     fills the whole channel up to the shore,
//   * the work is done on the 3x3 sub-lattice of road-refined cells (terrain.setFine), extra cells
//     are refined where needed, so a 13 m river is resolved by a few sub-nodes,
//   * road corridors (everything except bridges and tunnels) are protected: roads were graded
//     earlier and keep their bed; rivers pass under them as culverts.
//
// carveWater() returns { stats, polys: [{ levelAt }], lines: [{ pts:[x,z,L,...], hw }] }; water.js draws
// the water surface at exactly these levels.

import { createTimeSlicer } from "../coop.js";

const MARGIN = 0.8; // the visible water edge lies this far inside the nominal shore
const BANK_SLOPE = 0.6; // rise per metre above the shore line
const REACH = 12; // the bank profile blends back into natural ground over this distance

const sstep = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function ringStats(p) {
  const n = p.length / 2;
  let a = 0, per = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    a += p[j * 2] * p[i * 2 + 1] - p[i * 2] * p[j * 2 + 1];
    per += Math.hypot(p[i * 2] - p[j * 2], p[i * 2 + 1] - p[j * 2 + 1]);
  }
  return { area: Math.abs(a) / 2, per, signed: a / 2 };
}

export async function carveWater(terrain, city, opts = {}) {
  const slice = opts.slice || createTimeSlicer();
  const { nx, nz, x0, z0, stepX, stepZ } = terrain;
  const S = terrain.fine ? terrain.fine.S : 3;
  const WF = (nx - 1) * S + 1, WZ = (nz - 1) * S + 1;
  const sx = stepX / S, sz = stepZ / S;
  const nxF = (x) => (x - x0) / sx, nzF = (z) => (z - z0) / sz;
  const stats = { polys: 0, lines: 0, nodes: 0, cells: 0, newCells: 0 };

  // ---------------------------------------------------------------- road protection (hash grid)
  const rCell = 32;
  const rGrid = new Map();
  {
    const classes = city.meta?.roadClasses || [];
    const addSeg = (ax, az, bx, bz, hw) => {
      const i0 = Math.floor((Math.min(ax, bx) - hw - 6) / rCell), i1 = Math.floor((Math.max(ax, bx) + hw + 6) / rCell);
      const j0 = Math.floor((Math.min(az, bz) - hw - 6) / rCell), j1 = Math.floor((Math.max(az, bz) + hw + 6) / rCell);
      const seg = [ax, az, bx, bz, hw];
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const k = i + "," + j; let a = rGrid.get(k); if (!a) rGrid.set(k, (a = [])); a.push(seg);
      }
    };
    const add = (p, hw) => { for (let i = 0; i + 3 < p.length; i += 2) addSeg(p[i], p[i + 1], p[i + 2], p[i + 3], hw); };
    for (const r of city.roads || []) {
      if (r.b > 0 || r.tu) continue;
      const cls = classes[r.k]; if (!cls) continue;
      add(r.p, (r.w || cls.width) / 2 + 1.0);
    }
    for (const r of city.rails || []) { if (r.b > 0 || r.tu) continue; add(r.p, 3.2); }
  }
  // distance (m) to the nearest protected corridor edge (negative = inside); Infinity when none near
  const roadDist = (x, z) => {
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

  // ---------------------------------------------------------------- shared carve buffer
  const carve = new Float32Array(WF * WZ).fill(NaN); // candidate bed height per sub-node
  const putCarve = (key, v) => { const c = carve[key]; if (!(c <= v)) carve[key] = v; };

  // profile height for a sub-node: s = signed distance past the (nominal shore - MARGIN), < 0 = water
  const bedHeight = (h, e, L, D, bankW, reachF = REACH) => {
    const s = e + MARGIN;
    let B;
    if (s < 0) B = L - D * sstep(-s / bankW);
    else B = L + BANK_SLOPE * s;
    const f = e <= 0 ? 1 : 1 - sstep(e / reachF);
    let out = h - f * (h - Math.min(h, B));
    if (s >= 0) out = Math.max(out, h + (L + 0.12 - h) * (1 - sstep(s / 5)) * (h < L + 0.12 ? 1 : 0)); // never leave a dry bank below the water
    return out;
  };

  // ---------------------------------------------------------------- polygons (ponds, wide rivers)
  const waters = city.waters || [];
  const polyModels = new Array(waters.length).fill(null);
  const polyBoxes = new Array(waters.length);
  for (let wi = 0; wi < waters.length; wi++) {
    await slice();
    const ring = waters[wi];
    const { area, per, signed } = ringStats(ring);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < ring.length; i += 2) {
      minX = Math.min(minX, ring[i]); maxX = Math.max(maxX, ring[i]);
      minZ = Math.min(minZ, ring[i + 1]); maxZ = Math.max(maxZ, ring[i + 1]);
    }
    polyBoxes[wi] = [minX, minZ, maxX, maxZ];
    if (area < 30) continue;
    const meanW = (4 * area) / per; // mean width (exact for a strip)
    const D = clamp(1.2 + 0.05 * meanW, 1.5, 3.0);
    const hb = clamp(0.3 + 0.012 * meanW, 0.4, 1.0); // bank height above the water
    const bankW = clamp(meanW / 2 - MARGIN, 1.0, 3.5);

    // shore samples: boundary points every ~6 m, pushed 5 m outwards, bank height there
    const sgn = signed > 0 ? 1 : -1;
    const samp = []; // x, z, h
    const m = ring.length / 2;
    for (let i = 0; i < m; i++) {
      const ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[((i + 1) % m) * 2], bz = ring[((i + 1) % m) * 2 + 1];
      const len = Math.hypot(bx - ax, bz - az); if (len < 0.01) continue;
      const nxn = (bz - az) / len * sgn, nzn = -(bx - ax) / len * sgn; // outward for CCW (area>0)
      const k = Math.max(1, Math.ceil(len / 6));
      for (let q = 0; q < k; q++) {
        const t = (q + 0.5) / k, px = ax + (bx - ax) * t + nxn * 5, pz = az + (bz - az) * t + nzn * 5;
        samp.push(px, pz, terrain.heightAt(px, pz));
      }
    }
    const nS = samp.length / 3; if (!nS) continue;
    const hCell = 40, hash = new Map();
    for (let i = 0; i < nS; i++) {
      const key = Math.floor(samp[i * 3] / hCell) + "," + Math.floor(samp[i * 3 + 1] / hCell);
      let a = hash.get(key); if (!a) hash.set(key, (a = [])); a.push(i);
    }
    let meanAll = 0; for (let i = 0; i < nS; i++) meanAll += samp[i * 3 + 2]; meanAll /= nS;
    const R = 36, R2 = R * R;
    const levelAt = (x, z) => {
      const ci = Math.floor(x / hCell), cj = Math.floor(z / hCell);
      let sw = 0, sh = 0; const near = [];
      for (let j = cj - 1; j <= cj + 1; j++) for (let i = ci - 1; i <= ci + 1; i++) {
        const a = hash.get(i + "," + j); if (!a) continue;
        for (const id of a) {
          const d2 = (samp[id * 3] - x) ** 2 + (samp[id * 3 + 1] - z) ** 2;
          if (d2 >= R2) continue;
          const w = (1 - d2 / R2) ** 2; near.push(id, w); sw += w; sh += w * samp[id * 3 + 2];
        }
      }
      if (sw < 1e-6) return meanAll - hb; // far from any shore (lake centre)
      const mean = sh / sw;
      let sw2 = 0, sh2 = 0; // reject spikes (embankments) above the local mean
      for (let q = 0; q < near.length; q += 2) { const h = samp[near[q] * 3 + 2]; if (h <= mean + 0.5) { sw2 += near[q + 1]; sh2 += near[q + 1] * h; } }
      return (sw2 > 1e-6 ? sh2 / sw2 : mean) - hb;
    };
    polyModels[wi] = { levelAt };
    stats.polys++;

    // lattice window
    const reach = REACH + MARGIN + 1;
    const i0 = Math.max(1, Math.floor(nxF(minX - reach))), i1 = Math.min(WF - 2, Math.ceil(nxF(maxX + reach)));
    const j0 = Math.max(1, Math.floor(nzF(minZ - reach))), j1 = Math.min(WZ - 2, Math.ceil(nzF(maxZ + reach)));
    const W = i1 - i0 + 1, H = j1 - j0 + 1;
    if (W <= 0 || H <= 0) continue;
    const d2a = new Float32Array(W * H).fill(Infinity);
    const inside = new Uint8Array(W * H);
    for (let i = 0; i < m; i++) {
      const ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[((i + 1) % m) * 2], bz = ring[((i + 1) % m) * 2 + 1];
      const ei0 = Math.max(i0, Math.floor(nxF(Math.min(ax, bx) - reach))), ei1 = Math.min(i1, Math.ceil(nxF(Math.max(ax, bx) + reach)));
      const ej0 = Math.max(j0, Math.floor(nzF(Math.min(az, bz) - reach))), ej1 = Math.min(j1, Math.ceil(nzF(Math.max(az, bz) + reach)));
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
      for (let j = ej0; j <= ej1; j++) {
        const z = z0 + j * sz;
        for (let ii = ei0; ii <= ei1; ii++) {
          const x = x0 + ii * sx;
          let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
          const ex = ax + dx * t - x, ez = az + dz * t - z, d2 = ex * ex + ez * ez;
          const k = (j - j0) * W + (ii - i0);
          if (d2 < d2a[k]) d2a[k] = d2;
        }
      }
    }
    // even-odd scanline fill
    const xs = [];
    for (let j = j0; j <= j1; j++) {
      const z = z0 + j * sz; xs.length = 0;
      for (let i = 0, jj = m - 1; i < m; jj = i++) {
        const zi = ring[i * 2 + 1], zj = ring[jj * 2 + 1];
        if ((zi > z) !== (zj > z)) xs.push(ring[i * 2] + ((z - zi) / (zj - zi)) * (ring[jj * 2] - ring[i * 2]));
      }
      xs.sort((a, b) => a - b);
      for (let q = 0; q + 1 < xs.length; q += 2) {
        const a = Math.max(i0, Math.ceil(nxF(xs[q]))), b = Math.min(i1, Math.floor(nxF(xs[q + 1])));
        for (let ii = a; ii <= b; ii++) inside[(j - j0) * W + (ii - i0)] = 1;
      }
      if ((j & 63) === 0) await slice();
    }
    for (let j = j0; j <= j1; j++) {
      const z = z0 + j * sz;
      for (let ii = i0; ii <= i1; ii++) {
        const k = (j - j0) * W + (ii - i0);
        const d2 = d2a[k], ins = inside[k] === 1;
        if (!ins && !(d2 < reach * reach)) continue;
        const e = ins ? -(d2 === Infinity ? 1e4 : Math.sqrt(d2)) : Math.sqrt(d2);
        const x = x0 + ii * sx, h = terrain.heightAt(x, z);
        putCarve(j * WF + ii, bedHeight(h, e, levelAt(x, z), D, bankW));
      }
      if ((j & 31) === 0) await slice();
    }
  }

  // ---------------------------------------------------------------- lines (rivers, streams)
  const waterLines = city.waterLines || [];
  const inPoly = (x, z) => {
    for (let wi = 0; wi < waters.length; wi++) {
      const b = polyBoxes[wi];
      if (!b || x < b[0] || x > b[2] || z < b[1] || z > b[3]) continue;
      const p = waters[wi]; let ins = false;
      for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
        const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
        if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) ins = !ins;
      }
      if (ins) return true;
    }
    return false;
  };
  const lineModels = [];
  const RES = 5;
  for (let li = 0; li < waterLines.length; li++) {
    await slice();
    const wl = waterLines[li], p = wl.p;
    const w = Math.max(1.3, wl.w);
    const hw = Math.max(w / 2, 3.6);
    const big = wl.w >= 8;
    const reachF = big ? REACH : 8;
    const D = big ? clamp(1.0 + 0.15 * (w - 3), 1.6, 2.6) : 1.4;
    const hb = big ? 1.0 : 0.5;
    const bankW = clamp(hw - MARGIN, 1.0, 3.5);
    // resample, split where the water would run under a road or inside a polygon
    const runs = []; let run = [];
    const flush = () => { if (run.length >= 6) runs.push(run); run = []; };
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
      const len = Math.hypot(bx - ax, bz - az), k = Math.max(1, Math.ceil(len / RES));
      for (let q = 0; q < k; q++) {
        const t = q / k, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
        const rd = roadDist(x, z);
        if (rd < 0.5 || inPoly(x, z)) flush(); else run.push(x, z);
      }
    }
    { const x = p[p.length - 2], z = p[p.length - 1]; if (roadDist(x, z) >= 0.5 && !inPoly(x, z)) run.push(x, z); }
    flush();
    for (const r of runs) {
      const n = r.length / 2;
      // bank-derived level at every point (lower of the two sides), then smoothed along the line
      let L = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
        let tx = r[b * 2] - r[a * 2], tz = r[b * 2 + 1] - r[a * 2 + 1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        const nxn = -tz, nzn = tx; let sl = 0, sr = 0;
        for (const off of [hw + 4, hw + 8]) {
          sl += terrain.heightAt(r[i * 2] + nxn * off, r[i * 2 + 1] + nzn * off) * 0.5;
          sr += terrain.heightAt(r[i * 2] - nxn * off, r[i * 2 + 1] - nzn * off) * 0.5;
        }
        L[i] = Math.min(sl, sr) - hb;
      }
      const passes = big ? 24 : 12;
      for (let ps = 0; ps < passes; ps++) {
        const T = new Float32Array(n);
        for (let i = 0; i < n; i++) T[i] = (L[Math.max(0, i - 1)] + 2 * L[i] + L[Math.min(n - 1, i + 1)]) / 4;
        L = T;
      }
      const pts = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { pts[i * 3] = r[i * 2]; pts[i * 3 + 1] = r[i * 2 + 1]; pts[i * 3 + 2] = L[i]; }
      lineModels.push({ pts, hw, w: wl.w });
      stats.lines++;
      // carve in chunks of ≤ ~700 m so the scratch arrays stay small
      for (let c0 = 0; c0 < n - 1;) {
        let c1 = c0 + 1, ext = 0;
        while (c1 < n - 1 && ext < 700) { ext += Math.hypot(r[c1 * 2] - r[(c1 - 1) * 2], r[c1 * 2 + 1] - r[(c1 - 1) * 2 + 1]); c1++; }
        const reach = hw + reachF + MARGIN + 1;
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (let i = c0; i <= c1; i++) { minX = Math.min(minX, r[i * 2]); maxX = Math.max(maxX, r[i * 2]); minZ = Math.min(minZ, r[i * 2 + 1]); maxZ = Math.max(maxZ, r[i * 2 + 1]); }
        const i0 = Math.max(1, Math.floor(nxF(minX - reach))), i1 = Math.min(WF - 2, Math.ceil(nxF(maxX + reach)));
        const j0 = Math.max(1, Math.floor(nzF(minZ - reach))), j1 = Math.min(WZ - 2, Math.ceil(nzF(maxZ + reach)));
        const W = i1 - i0 + 1, H = j1 - j0 + 1;
        if (W > 0 && H > 0) {
          const bd = new Float32Array(W * H).fill(Infinity), bl = new Float32Array(W * H);
          for (let i = c0; i < c1; i++) {
            const ax = r[i * 2], az = r[i * 2 + 1], bx = r[i * 2 + 2], bz = r[i * 2 + 3], La = L[i], Lb = L[i + 1];
            const ei0 = Math.max(i0, Math.floor(nxF(Math.min(ax, bx) - reach))), ei1 = Math.min(i1, Math.ceil(nxF(Math.max(ax, bx) + reach)));
            const ej0 = Math.max(j0, Math.floor(nzF(Math.min(az, bz) - reach))), ej1 = Math.min(j1, Math.ceil(nzF(Math.max(az, bz) + reach)));
            const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
            for (let j = ej0; j <= ej1; j++) {
              const z = z0 + j * sz;
              for (let ii = ei0; ii <= ei1; ii++) {
                const x = x0 + ii * sx;
                let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
                const ex = ax + dx * t - x, ez = az + dz * t - z, d2 = ex * ex + ez * ez;
                const k = (j - j0) * W + (ii - i0);
                if (d2 < bd[k]) { bd[k] = d2; bl[k] = La + (Lb - La) * t; }
              }
            }
          }
          for (let j = j0; j <= j1; j++) {
            const z = z0 + j * sz;
            for (let ii = i0; ii <= i1; ii++) {
              const k = (j - j0) * W + (ii - i0);
              if (!(bd[k] < reach * reach)) continue;
              const e = Math.sqrt(bd[k]) - hw;
              const x = x0 + ii * sx, h = terrain.heightAt(x, z);
              putCarve(j * WF + ii, bedHeight(h, e, bl[k], D, bankW, reachF));
            }
          }
        }
        c0 = c1;
      }
    }
  }

  // ---------------------------------------------------------------- apply (with road protection)
  await slice();
  const changedKeys = [], changedVals = [];
  for (let j = 1; j < WZ - 1; j++) {
    for (let i = 1; i < WF - 1; i++) {
      const v = carve[j * WF + i];
      if (v !== v) continue;
      const x = x0 + i * sx, z = z0 + j * sz, h = terrain.heightAt(x, z);
      if (v > h - 1e-3 && v < h + 1e-3) continue;
      const rd = roadDist(x, z);
      let f = 1;
      if (rd < 5) f = sstep(rd / 5 + 0.0); // 0 at the corridor edge, 1 five metres further
      const out = h + (v - h) * f;
      if (Math.abs(out - h) < 0.04) continue;
      changedKeys.push(j * WF + i); changedVals.push(out);
    }
    if ((j & 63) === 0) await slice();
  }
  stats.nodes = changedKeys.length;

  // ---------------------------------------------------------------- write into fine cells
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
  for (const key of changedKeys) {
    const FI = key % WF, FJ = (key - FI) / WF;
    needCells(FI, FJ, (ci, cj) => { const k = cj * nx + ci; if (!ref[k]) ref[k] = ++n; });
  }
  stats.newCells = n - origN; stats.cells = n;
  const H = new Float32Array(n * cellSize);
  if (oldFine) H.set(oldFine.H.subarray(0, origN * cellSize));
  // initialise the new cells from the current surface
  for (let cj = 0; cj < nz - 1; cj++) for (let ci = 0; ci < nx - 1; ci++) {
    const r = ref[cj * nx + ci];
    if (!r || r <= origN) continue;
    for (let b = 0; b <= S; b++) for (let a = 0; a <= S; a++)
      H[(r - 1) * cellSize + b * S1 + a] = terrain.heightAt(x0 + (ci + a / S) * stepX, z0 + (cj + b / S) * stepZ);
  }
  for (let q = 0; q < changedKeys.length; q++) {
    const key = changedKeys[q], v = changedVals[q];
    const FI = key % WF, FJ = (key - FI) / WF;
    needCells(FI, FJ, (ci, cj) => {
      const r = ref[cj * nx + ci];
      H[(r - 1) * cellSize + (FJ - cj * S) * S1 + (FI - ci * S)] = v;
    });
    if (FI % S === 0 && FJ % S === 0) terrain.heights[(FJ / S) * nx + FI / S] = v;
  }
  terrain.setFine({ S, n, H }, ref);

  return { stats, polys: polyModels, lines: lineModels };
}
