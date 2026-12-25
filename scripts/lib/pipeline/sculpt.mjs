// Terrain sculpting: grades road/rail beds and carves water channels into
// the elevation grid before it is baked to terrain.bin.

import { NX, NZ } from "../config.mjs";
import { ROAD_CLASSES } from "../classify.mjs";
import { ringArea } from "../geo.mjs";
import { createProfiler } from "../../road-profile.mjs";

export function sculptTerrain(grid, { roads, rails, waters, waterLines, x0, z0, stepX, stepZ }) {
  const orig = new Float32Array(grid);
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const smooth = (t) => {
    t = clamp(t, 0, 1);
    return t * t * (3 - 2 * t);
  };
  const sampleOrig = (x, z) => {
    const fx = clamp((x - x0) / stepX, 0, NX - 1.001),
      fz = clamp((z - z0) / stepZ, 0, NZ - 1.001);
    const ix = fx | 0,
      iz = fz | 0,
      tx = fx - ix,
      tz = fz - iz;
    const i = iz * NX + ix;
    const a = orig[i],
      b = orig[i + 1],
      c = orig[i + NX],
      d = orig[i + NX + 1];
    return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
  };
  const segDist2 = (px, pz, ax, az, bx, bz) => {
    const dx = bx - ax,
      dz = bz - az;
    const l2 = dx * dx + dz * dz;
    let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = ax + dx * t - px,
      ez = az + dz * t - pz;
    return ex * ex + ez * ez;
  };

  // -- 1. graded road/rail beds
  const gradeInf = new Float32Array(grid.length);
  const gradeScore = new Float32Array(grid.length);
  const gradeY = new Float32Array(grid.length);
  const gradeLine = (p, width, bed, prof = null) => {
    const hw = width / 2;
    const blend = Math.max(6, hw);
    const reach = hw + blend;
    const put = (sx, sz, arc) => {
      // smooth design profile when given (see road-profile.mjs), raw LiDAR otherwise
      const y = (prof ? prof(arc) : sampleOrig(sx, sz)) - bed;
      const i0 = Math.max(0, Math.floor((sx - reach - x0) / stepX));
      const i1 = Math.min(NX - 1, Math.ceil((sx + reach - x0) / stepX));
      const j0 = Math.max(0, Math.floor((sz - reach - z0) / stepZ));
      const j1 = Math.min(NZ - 1, Math.ceil((sz + reach - z0) / stepZ));
      for (let j = j0; j <= j1; j++) {
        const nz = z0 + j * stepZ;
        for (let i = i0; i <= i1; i++) {
          const nx = x0 + i * stepX;
          const d = Math.hypot(nx - sx, nz - sz);
          if (d > reach) continue;
          const inf = d <= hw ? 1 : smooth(1 - (d - hw) / blend);
          if (inf <= 0) continue;
          const key = j * NX + i;
          const score = inf - d * 1e-4;
          if (score > gradeScore[key]) {
            gradeScore[key] = score;
            gradeInf[key] = inf;
            gradeY[key] = y;
          }
        }
      }
    };
    const n = p.length / 2;
    let arc = 0;
    for (let s = 0; s < n - 1; s++) {
      const ax = p[s * 2],
        az = p[s * 2 + 1],
        bx = p[s * 2 + 2],
        bz = p[s * 2 + 3];
      const segLen = Math.hypot(bx - ax, bz - az);
      const steps = Math.max(1, Math.ceil(segLen / 3));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        put(ax + (bx - ax) * t, az + (bz - az) * t, arc + segLen * t);
      }
      arc += segLen;
    }
  };
  // Smooth vertical profiles: roads/rails no longer copy every LiDAR bump, and passing
  // under a bridge they run straight through instead of climbing the DTM's interpolated fill.
  const NON_PROFILED = new Set([9, 13, 14]); // pedestrian, steps, track keep raw terrain; footway/path/cycleway get a graded bed like roads
  // Low-pass radius of the design grade, and the disc radius used to pin way
  // ends: big roads are smoothed hard and pinned to a wide terrain average so
  // neighbouring ways agree; small roads stay close to the ground.
  const profileRadius = (k) =>
    [0, 1, 15, 16].includes(k) ? 120 : [2, 3, 17, 18].includes(k) ? 80 : [10, 11, 12].includes(k) ? 25 : 40;
  const profileTarget = (k) =>
    [0, 1, 15, 16].includes(k) ? 250 : [2, 3, 17, 18].includes(k) ? 120 : [10, 11, 12].includes(k) ? 20 : 30;
  const bridgeFootprints = [
    ...roads
      .filter((r) => r.b > 0 && !r.tu)
      .map((r) => ({
        p: r.p,
        halfW: Math.min(30, r.w || ROAD_CLASSES[r.k][1]) / 2,
      })),
    ...rails
      .filter((r) => r.b > 0 && !r.tu)
      .map((r) => ({ p: r.p, halfW: 2.5 })),
  ];
  const profiler = createProfiler({ sampleOrig, bridges: bridgeFootprints });
  for (const r of roads) {
    if (r.b > 0 || r.tu) continue; // bridges/tunnels must not shape surface terrain
    const cls = ROAD_CLASSES[r.k];
    const prof = NON_PROFILED.has(r.k)
      ? null
      : profiler.profile(r.p, profileRadius(r.k), profileTarget(r.k));
    gradeLine(r.p, Math.min(30, r.w || cls[1]), 0.3, prof);
  }
  for (const r of rails) {
    if (r.b > 0 || r.tu) continue;
    gradeLine(r.p, 3.2, 0.1, profiler.profile(r.p, 80, 150));
  }
  // -- 2. water channels
  const waterLow = new Float32Array(grid.length);
  const lower = (key, v) => {
    if (v > waterLow[key]) waterLow[key] = v;
  };

  // streams / rivers mapped as centre lines
  const inRing = (x, z, p) => {
    let inside = false;
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      const xi = p[i],
        zi = p[i + 1],
        xj = p[j],
        zj = p[j + 1];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi)
        inside = !inside;
    }
    return inside;
  };
  for (const wl of waterLines) {
    const p = wl.p;
    const halfW = Math.max(1.3, wl.w) / 2;
    // Bed slightly below water surface (water surface is rendered ~0.35m above
    // the carved bed). Keep this shallow so rivers read as water, not canyons.
    const depth = clamp(0.55 + wl.w * 0.05, 0.65, 1.25);
    const full = halfW + 1.0,
      reach = halfW + 10;
    let minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      minX = Math.min(minX, p[i]);
      maxX = Math.max(maxX, p[i]);
      minZ = Math.min(minZ, p[i + 1]);
      maxZ = Math.max(maxZ, p[i + 1]);
    }
    const i0 = Math.max(0, Math.floor((minX - reach - x0) / stepX));
    const i1 = Math.min(NX - 1, Math.ceil((maxX + reach - x0) / stepX));
    const j0 = Math.max(0, Math.floor((minZ - reach - z0) / stepZ));
    const j1 = Math.min(NZ - 1, Math.ceil((maxZ + reach - z0) / stepZ));
    for (let j = j0; j <= j1; j++) {
      const nz = z0 + j * stepZ;
      for (let i = i0; i <= i1; i++) {
        const nx = x0 + i * stepX;
        let d2 = Infinity;
        for (let s = 0; s < p.length - 2; s += 2) {
          const dd = segDist2(nx, nz, p[s], p[s + 1], p[s + 2], p[s + 3]);
          if (dd < d2) d2 = dd;
        }
        const d = Math.sqrt(d2);
        if (d >= reach) continue;
        // Flat-bottom channel so the water surface sits level across the river.
        const f = d <= full ? 1 : smooth(1 - (d - full) / (reach - full));
        lower(j * NX + i, depth * f);
      }
    }
  }

  // rivers / ponds mapped as polygons
  for (const ring of waters) {
    const area = Math.abs(ringArea(ring));
    const depth = clamp(0.85 + Math.sqrt(area) * 0.003, 0.9, 1.4);
    const feather = 12;
    let minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    for (let i = 0; i < ring.length; i += 2) {
      minX = Math.min(minX, ring[i]);
      maxX = Math.max(maxX, ring[i]);
      minZ = Math.min(minZ, ring[i + 1]);
      maxZ = Math.max(maxZ, ring[i + 1]);
    }
    const i0 = Math.max(0, Math.floor((minX - feather - x0) / stepX));
    const i1 = Math.min(NX - 1, Math.ceil((maxX + feather - x0) / stepX));
    const j0 = Math.max(0, Math.floor((minZ - feather - z0) / stepZ));
    const j1 = Math.min(NZ - 1, Math.ceil((maxZ + feather - z0) / stepZ));
    const m = ring.length;
    for (let j = j0; j <= j1; j++) {
      const nz = z0 + j * stepZ;
      for (let i = i0; i <= i1; i++) {
        const nx = x0 + i * stepX;
        let d2 = Infinity;
        for (let s = 0; s < m; s += 2) {
          const dd = segDist2(
            nx,
            nz,
            ring[s],
            ring[s + 1],
            ring[(s + 2) % m],
            ring[(s + 3) % m],
          );
          if (dd < d2) d2 = dd;
        }
        const d = Math.sqrt(d2);
        const inside = inRing(nx, nz, ring);
        let fac = 0;
        // Flat-bottom bed so the water surface reads level across the river.
        // Banks feather smoothly to avoid a hard cliff.
        if (inside) fac = 1.0;
        else if (d < feather) fac = 0.5 * (1 - smooth(d / feather));
        if (fac > 0) lower(j * NX + i, depth * fac);
      }
    }
  }

  // -- 3. apply: water channels first, then graded road/rail corridors on top
  //    so roads stay level across streams (culvert-like) instead of dipping in
  let graded = 0,
    carved = 0,
    deepest = 0;
  for (let i = 0; i < grid.length; i++) {
    let v = orig[i];
    if (waterLow[i] > 0) {
      v -= waterLow[i];
      carved++;
      if (waterLow[i] > deepest) deepest = waterLow[i];
    }
    if (gradeInf[i] > 0) {
      v = orig[i] + (gradeY[i] - orig[i]) * gradeInf[i];
      graded++;
    }
    grid[i] = v;
  }
  return { graded, carved, deepest: +deepest.toFixed(2) };
}
