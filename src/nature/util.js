// Shared helpers for the nature builders: polygon triangulation, centroid,
// point-to-segment distance, building-footprint tests and a deterministic RNG.

import * as THREE from "three";
import { pointInPoly } from "../geo.js";

export function triangulateRing(p) {
  const n = p.length / 2 - 1;
  if (n < 3) return null;
  const contour = [];
  for (let i = 0; i < n; i++) contour.push(new THREE.Vector2(p[i * 2], p[i * 2 + 1]));
  try {
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    return faces && faces.length ? { contour, faces } : null;
  } catch {
    return null;
  }
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function polyCentroid(p) {
  let sx = 0, sz = 0, n = p.length / 2;
  // last point may repeat first
  const m = n > 1 && p[0] === p[p.length - 2] && p[1] === p[p.length - 1] ? n - 1 : n;
  for (let i = 0; i < m; i++) { sx += p[i * 2]; sz += p[i * 2 + 1]; }
  return [sx / m, sz / m];
}

export function distToSegSq(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + dx * t - px, ez = az + dz * t - pz;
  return ex * ex + ez * ez;
}

export function insideBuildingFootprint(x, z, s) {
  if (!pointInPoly(x, z, s.p)) return false;
  const holes = s.holes;
  if (holes) for (let i = 0; i < holes.length; i++) if (pointInPoly(x, z, holes[i])) return false;
  return true;
}
