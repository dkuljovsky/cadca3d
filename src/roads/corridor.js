// Corridor levels for elevated roads.
//
// Parallel motorway ways (dual carriageways, ramps, links) overlap in plan. If
// each way smooths its own ground profile, neighbouring ways end up metres
// apart and their ribbons cross. Here all elevated ways share one level: the
// highest ground nearby is gathered across every elevated way into a single 2D
// field, smoothed, and sampled by each way. Overlapping ways therefore read the
// same value at the same place.

import { frameAt } from "./ribbons.js";

const CELL = 8;        // field cell size (m)
const BLUR_R = 5;      // smoothing radius in cells (~40 m)
const DILATE_R = 2;    // fill gaps between way vertices before blurring

/** Separable box blur of a W×H float field (clamped edges), returns a new array. */
function boxBlur(src, W, H, r) {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      let s = 0, c = 0;
      for (let q = Math.max(0, x - r); q <= Math.min(W - 1, x + r); q++) { s += src[row + q]; c++; }
      tmp[row + x] = s / c;
    }
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      let s = 0, c = 0;
      for (let q = Math.max(0, y - r); q <= Math.min(H - 1, y + r); q++) { s += tmp[q * W + x]; c++; }
      out[y * W + x] = s / c;
    }
  }
  return out;
}

/** Separable max filter of a W×H float field with a sentinel for empty cells. */
function maxFilter(src, W, H, r, sentinel) {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      let mx = sentinel;
      for (let q = Math.max(0, x - r); q <= Math.min(W - 1, x + r); q++) if (src[row + q] > mx) mx = src[row + q];
      tmp[row + x] = mx;
    }
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      let mx = sentinel;
      for (let q = Math.max(0, y - r); q <= Math.min(H - 1, y + r); q++) if (tmp[q * W + x] > mx) mx = tmp[q * W + x];
      out[y * W + x] = mx;
    }
  }
  return out;
}

/**
 * @param {Array<{p:number[], k:number, w?:number|null, tu?:number}>} ways subdivided road ways
 * @param {Array<{name:string,width:number}>} classes road class table
 * @param {Map<number, unknown>} decks bridge decks by way index (bridges are skipped)
 * @param {{heightAt:(x:number,z:number)=>number}} terrain
 * @returns {Map<number, Float64Array>} way index -> per-vertex level
 */
export function computeElevatedLevels(ways, classes, decks, terrain) {
  const out = new Map();
  const items = [];
  ways.forEach((r, idx) => {
    const cls = classes[r.k];
    if (!cls || r.tu || decks.get(idx)) return;
    if (cls.name !== "motorway" && cls.name !== "motorway_link") return;
    if (r.p.length < 4) return;
    items.push({ idx, p: r.p, hw: (r.w || cls.width) / 2 });
  });
  if (!items.length) return out;

  // Ground reference per vertex: the highest of centre and both edges.
  const verts = []; // { x, z, g, level }
  for (const it of items) {
    const m = it.p.length / 2;
    for (let i = 0; i < m; i++) {
      const f = frameAt(it.p, i, m);
      verts.push({
        x: f.x,
        z: f.z,
        g:
          Math.max(
            terrain.heightAt(f.x, f.z),
            terrain.heightAt(f.x + f.nx * it.hw, f.z + f.nz * it.hw),
            terrain.heightAt(f.x - f.nx * it.hw, f.z - f.nz * it.hw),
          ) + 0.2,
        level: 0,
      });
    }
  }

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const v of verts) {
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.z < minZ) minZ = v.z;
    if (v.z > maxZ) maxZ = v.z;
  }
  const W = Math.ceil((maxX - minX) / CELL) + 3;
  const H = Math.ceil((maxZ - minZ) / CELL) + 3;

  // Rasterise the corridor maximum, then blur it (weighted so empty cells
  // outside the corridor don't drag the level down).
  const SENT = -1e9;
  let field = new Float32Array(W * H).fill(SENT);
  const mask = new Float32Array(W * H);
  for (const v of verts) {
    const cx = Math.floor((v.x - minX) / CELL) + 1;
    const cz = Math.floor((v.z - minZ) / CELL) + 1;
    const k = cz * W + cx;
    if (v.g > field[k]) field[k] = v.g;
  }
  for (let i = 0; i < mask.length; i++) mask[i] = field[i] > SENT ? 1 : 0;
  field = maxFilter(field, W, H, DILATE_R, SENT);
  for (let i = 0; i < field.length; i++) if (field[i] <= SENT) field[i] = 0;
  const maskD = maxFilter(mask, W, H, DILATE_R, 0);
  let wsum = boxBlur(maskD, W, H, BLUR_R);
  let vsum = boxBlur(field, W, H, BLUR_R);
  for (let i = 0; i < field.length; i++) wsum[i] = wsum[i] > 1e-6 ? vsum[i] / wsum[i] : SENT;
  // Conservative max over the neighbourhood: ways on opposite sides of the
  // corridor then read the same value instead of their side of the gradient.
  wsum = maxFilter(wsum, W, H, 2, SENT);

  // Bilinear sample of the shared field at each vertex.
  const sample = (x, z) => {
    const fx = Math.min(W - 1.001, Math.max(0, (x - minX) / CELL + 1));
    const fz = Math.min(H - 1.001, Math.max(0, (z - minZ) / CELL + 1));
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz;
    const k = iz * W + ix;
    const a = wsum[k], b = wsum[k + 1], c = wsum[k + W], d = wsum[k + W + 1];
    let sum = 0, cnt = 0;
    for (const [v, wgt] of [[a, (1 - tx) * (1 - tz)], [b, tx * (1 - tz)], [c, (1 - tx) * tz], [d, tx * tz]]) {
      if (v > SENT) { sum += v * wgt; cnt += wgt; }
    }
    return cnt > 1e-6 ? sum / cnt : SENT;
  };
  for (const v of verts) v.level = sample(v.x, v.z);

  // Gather back per way (order matches items), lightly smoothed for safety.
  let q = 0;
  for (const it of items) {
    const m = it.p.length / 2;
    const ys = new Float64Array(m);
    for (let i = 0; i < m; i++) ys[i] = verts[q++].level;
    for (let pass = 0; pass < 30; pass++) {
      const prev = Float64Array.from(ys);
      for (let i = 1; i < m - 1; i++)
        ys[i] = prev[i - 1] * 0.25 + prev[i] * 0.5 + prev[i + 1] * 0.25;
    }
    out.set(it.idx, ys);
  }
  return out;
}
