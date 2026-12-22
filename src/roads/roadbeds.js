// Runtime road-bed smoothing. Grades terrain.heights along every ground road/rail to a smooth
// design profile (see profile.js), so ribbons draped on the terrain no longer copy LiDAR bumps
// and the approaches to bridges are smooth. Must run after createTerrain() and before
// paintTerrain()/buildTerrainMesh().
import { createProfiler } from "./profile.js";
import { createTimeSlicer } from "../coop.js";

const PATHS = new Set([9, 10, 11, 12, 13, 14]);
const BIG = new Set([0, 1, 15, 16]);
const MID = new Set([2, 3, 17, 18]);

export async function smoothRoadBeds(terrain, city) {
  const slice = createTimeSlicer();
  const { nx: NX, nz: NZ, x0, z0, stepX, stepZ, heights } = terrain;
  const orig = new Float32Array(heights);
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  const sampleOrig = (x, z) => {
    const fx = clamp((x - x0) / stepX, 0, NX - 1.001), fz = clamp((z - z0) / stepZ, 0, NZ - 1.001);
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz, i = iz * NX + ix;
    const a = orig[i], b = orig[i + 1], c = orig[i + NX], d = orig[i + NX + 1];
    return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
  };
  const classes = city.meta.roadClasses;
  const roads = city.roads || [], rails = city.rails || [];
  const bridges = [
    ...roads.filter((r) => r.b > 0 && !r.tu).map((r) => ({ p: r.p, halfW: Math.min(30, r.w || classes[r.k].width) / 2 })),
    ...rails.filter((r) => r.b > 0 && !r.tu).map((r) => ({ p: r.p, halfW: 2.5 })),
  ];
  const profiler = createProfiler({ sampleOrig, bridges });
  const inf = new Float32Array(heights.length), sw = new Float32Array(heights.length), swy = new Float64Array(heights.length);

  const grade = async (p, width, bed, prof) => {
    const hw = width / 2 + 7, blend = Math.max(8, width / 2), reach = hw + blend; // +7: every grid node touching the carriageway is flat
    const put = (sx, sz, arc) => {
      const y = prof(arc) - bed;
      const i0 = Math.max(0, Math.floor((sx - reach - x0) / stepX)), i1 = Math.min(NX - 1, Math.ceil((sx + reach - x0) / stepX));
      const j0 = Math.max(0, Math.floor((sz - reach - z0) / stepZ)), j1 = Math.min(NZ - 1, Math.ceil((sz + reach - z0) / stepZ));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(x0 + i * stepX - sx, z0 + j * stepZ - sz);
        if (d > reach) continue;
        const w = d <= hw ? 1 : smooth(1 - (d - hw) / blend);
        if (w <= 0) continue;
        // overlapping ways (dual carriageways) share grid nodes: average their profiles
        // instead of letting the nearest win, which made a zig-zag along both roads
        const key = j * NX + i;
        sw[key] += w; swy[key] += w * y;
        if (w > inf[key]) inf[key] = w;
      }
    };
    let arc = 0;
    for (let s = 0; s < p.length / 2 - 1; s++) {
      const ax = p[s * 2], az = p[s * 2 + 1], bx = p[s * 2 + 2], bz = p[s * 2 + 3];
      const L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(L / 3));
      for (let k = 0; k <= n; k++) {
        put(ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n, arc + (L * k) / n);
        if ((k & 7) === 7) await slice();
      }
      arc += L;
      await slice();
    }
  };

  for (let ri = 0; ri < roads.length; ri++) {
    await slice();
    const r = roads[ri];
    if (r.b > 0 || r.tu || !r.p || r.p.length < 4) continue;
    const k = r.k, cls = classes[k];
    if (cls.name === "steps") continue;
    const path = PATHS.has(k);
    const rad = path ? 18 : BIG.has(k) ? 120 : MID.has(k) ? 80 : 40;
    const tgt = path ? 12 : BIG.has(k) ? 30 : MID.has(k) ? 20 : 12;
    // terrain graded to profile+0.08 (bed=-0.08) so it sits just under the drawn surface (yOff 0.16), matching road designCore
    await grade(r.p, Math.min(30, r.w || cls.width), path ? -0.08 : 0.3, profiler.profile(r.p, rad, tgt));
  }
  for (let ri = 0; ri < rails.length; ri++) {
    await slice();
    const r = rails[ri];
    if (r.b > 0 || r.tu || !r.p || r.p.length < 4) continue;
    await grade(r.p, 3.2, 0.1, profiler.profile(r.p, 80, 150));
  }
  let n = 0;
  const STEP = 65536;
  for (let i0 = 0; i0 < heights.length; i0 += STEP) {
    const i1 = Math.min(heights.length, i0 + STEP);
    for (let i = i0; i < i1; i++) {
      if (inf[i] <= 0) continue;
      const gy = swy[i] / sw[i], dy = gy - orig[i];
      if (dy < -6 || dy > 3) continue; // leave river channels / steep cuts alone
      heights[i] = orig[i] + dy * inf[i];
      n++;
    }
    await slice();
  }
  return n;
}
