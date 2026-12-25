// @ts-check
// One plane per parking lot (pure maths, shared by the road solver and the terrain grading):
// the best-fit plane through the ground in the lot and the road nodes inside it, tilt clamped.
// [cx, cz, a, b, c]: height(x,z) = c + a*(x-cx) + b*(z-cz)

import { pointInPoly } from "../geo.js";

/** @typedef {import("../types.js").Parking} Parking */
/** @typedef {import("../types.js").LotPlane} LotPlane */

export const LOT_MAX_TILT = 0.06;

/**
 * Even-odd point-in-ring test (same maths as geo.js pointInPoly, argument order p, x, z).
 * @param {number[]} p flat ring [x, z, ...]
 * @param {number} x
 * @param {number} z
 * @returns {boolean}
 */
export const inPoly = (p, x, z) => pointInPoly(x, z, p);

/**
 * Distance from a point to the outline of a ring.
 * @param {number[]} p flat ring [x, z, ...]
 * @param {number} x
 * @param {number} z
 * @returns {number} metres
 */
export function edgeDist(p, x, z) {
  let best = Infinity;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const ax = p[j], az = p[j + 1], dx = p[i] - ax, dz = p[i + 1] - az, l2 = dx * dx + dz * dz;
    let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = ax + dx * t - x, ez = az + dz * t - z, d = ex * ex + ez * ez;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}
/** a road node belongs to the lot when it is inside it or within a road's half width of its outline */
export const LOT_ROAD_BUF = 4;
/**
 * @param {number[]} p lot ring
 * @param {number} x
 * @param {number} z
 * @returns {boolean} inside the lot or within LOT_ROAD_BUF of its outline
 */
export function nodeInLot(p, x, z) { return inPoly(p, x, z) || edgeDist(p, x, z) <= LOT_ROAD_BUF; }

/**
 * Best-fit plane per parking lot (tilt clamped to LOT_MAX_TILT).
 * @param {Parking[]} parkings city.parkings
 * @param {(x: number, z: number) => number} heightAt terrain height sampler
 * @param {ArrayLike<number>} roadNodes flat [x, z, ...] of ground road nodes
 * @returns {(LotPlane | null)[]} one entry per lot (null = lot skipped: too small or too little data)
 */
export function fitLotPlanes(parkings, heightAt, roadNodes) {
  const CELL = 64, grid = new Map();
  const info = parkings.map((lot, li) => {
    const p = lot.p;
    if (!p || p.length < 6) return null;
    let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] < minX) minX = p[i]; if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minZ) minZ = p[i + 1]; if (p[i + 1] > maxZ) maxZ = p[i + 1];
    }
    if ((maxX - minX) * (maxZ - minZ) < 20) return null;
    for (let j = Math.floor((minZ - LOT_ROAD_BUF) / CELL); j <= Math.floor((maxZ + LOT_ROAD_BUF) / CELL); j++)
      for (let i = Math.floor((minX - LOT_ROAD_BUF) / CELL); i <= Math.floor((maxX + LOT_ROAD_BUF) / CELL); i++) {
        const k = i + "," + j; let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(li);
      }
    return { p, minX, maxX, minZ, maxZ, roads: [] };
  });
  for (let q = 0; q < roadNodes.length; q += 2) {
    const x = roadNodes[q], z = roadNodes[q + 1];
    const a = grid.get(Math.floor(x / CELL) + "," + Math.floor(z / CELL));
    if (!a) continue;
    for (const li of a) {
      const m = info[li];
      if (x < m.minX - LOT_ROAD_BUF || x > m.maxX + LOT_ROAD_BUF || z < m.minZ - LOT_ROAD_BUF || z > m.maxZ + LOT_ROAD_BUF || !nodeInLot(m.p, x, z)) continue;
      m.roads.push(x, z);
    }
  }
  return info.map((m) => {
    if (!m) return null;
    const cx = (m.minX + m.maxX) / 2, cz = (m.minZ + m.maxZ) / 2;
    const step = Math.max(2.5, Math.min(8, Math.sqrt(((m.maxX - m.minX) * (m.maxZ - m.minZ)) / 400)));
    let sw = 0, swx = 0, swz = 0, swh = 0, sxx = 0, sxz = 0, szz = 0, sxh = 0, szh = 0;
    const add = (x, z, w) => {
      const h = heightAt(x, z), dx = x - cx, dz = z - cz;
      sw += w; swx += w * dx; swz += w * dz; swh += w * h;
      sxx += w * dx * dx; sxz += w * dx * dz; szz += w * dz * dz; sxh += w * dx * h; szh += w * dz * h;
    };
    for (let z = m.minZ; z <= m.maxZ; z += step) for (let x = m.minX; x <= m.maxX; x += step) if (inPoly(m.p, x, z)) add(x, z, 1);
    for (let q = 0; q < m.roads.length; q += 2) add(m.roads[q], m.roads[q + 1], 4);
    if (sw < 4) return null;
    const mx = swx / sw, mz = swz / sw, mh = swh / sw;
    const Cxx = sxx / sw - mx * mx, Cxz = sxz / sw - mx * mz, Czz = szz / sw - mz * mz;
    const Cxh = sxh / sw - mx * mh, Czh = szh / sw - mz * mh;
    const det = Cxx * Czz - Cxz * Cxz;
    let a = 0, b = 0;
    if (Math.abs(det) > 1e-6) { a = (Cxh * Czz - Czh * Cxz) / det; b = (Czh * Cxx - Cxh * Cxz) / det; }
    const tilt = Math.hypot(a, b);
    if (tilt > LOT_MAX_TILT) { a *= LOT_MAX_TILT / tilt; b *= LOT_MAX_TILT / tilt; }
    return [cx, cz, a, b, mh - a * mx - b * mz];
  });
}
