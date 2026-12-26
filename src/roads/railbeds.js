// Final railway bed pass: smooths/grades the terrain under every ground rail and
// keeps it below fixed rail geometry (bridge decks and bridge approach ramps)
// that was solved before the road grading. Also stores the final rail surface
// profile (`pre.railDesign`) so buildRoads draws ground tracks on exactly the
// graded bed instead of re-draping over whatever terrain pass ran last.
// @ts-check
import { createTimeSlicer } from "../coop.js";
import { writeFineNodes } from "../nature/lots.js";
import { createProfiler } from "./profile.js";
import { roadWidthOf } from "./roadWidth.js";
import { smooth } from "../utils/math.js";

const RAIL_BED = 0.17; // ballast surface sits this far above the graded terrain (matches baseYOf "rail")
const GRADE_HW = 4.6; // flat graded formation half width (covers fine cells touching the ballast)
const CAP_CLEAR = 0.08; // hard clearance between terrain and a drawn rail surface
const SIDE_SLOPE = 1.8; // side blend grows with height difference (m per m)
const BLEND_MIN = 4;
const BLEND_MAX = 20;

/**
 * Grade terrain to smooth rail beds, cap terrain below fixed rail decks/ramps and
 * store rail profiles on `pre.railDesign`.
 * @param {any} terrain
 * @param {any} city
 * @param {any} pre result of prepareBridgeDecks (+ road design)
 * @param {{ slice?: () => Promise<void> | void }} [opts]
 */
export async function settleRailBeds(terrain, city, pre, opts = {}) {
  const slice = opts.slice || createTimeSlicer();
  const railWays = pre?.railWays;
  const decks = pre?.decks;
  if (!railWays || !decks) return null;
  const roadWays = pre.roadWays || [];
  const nRoad = pre.nRoad ?? roadWays.length;
  const classes = city.meta.roadClasses;
  const { nx, nz, x0, z0, stepX, stepZ, heights } = terrain;
  const stats = { ways: 0, graded: 0, capped: 0 };

  // ------------------------------------------------------------ road footprint grid
  // Used for two things: never rewrite the carriageway bed under a ground rail
  // (except the hard cap pass below), and keep ground rails that cross a road at
  // grade slightly above the road surface.
  const ROAD_CELL = 64;
  const roadGrid = new Map();
  const addRoadSegment = (ax, az, bx, bz, hw) => {
    const pad = hw + 8;
    const i0 = Math.floor((Math.min(ax, bx) - pad) / ROAD_CELL),
      i1 = Math.floor((Math.max(ax, bx) + pad) / ROAD_CELL);
    const j0 = Math.floor((Math.min(az, bz) - pad) / ROAD_CELL),
      j1 = Math.floor((Math.max(az, bz) + pad) / ROAD_CELL);
    const seg = [ax, az, bx, bz, hw];
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const key = i + "," + j;
        let arr = roadGrid.get(key);
        if (!arr) roadGrid.set(key, (arr = []));
        arr.push(seg);
      }
  };
  for (let ri = 0; ri < (city.roads || []).length; ri++) {
    if ((ri & 1023) === 0) await slice();
    const r = city.roads[ri];
    if (!r.p || r.tu || r.b > 0) continue;
    const cls = classes[r.k];
    if (!cls) continue;
    const w = roadWidthOf(r, cls, classes);
    const hw = Math.min(8, w) / 2 + 0.5;
    for (let i = 0; i + 3 < r.p.length; i += 2)
      addRoadSegment(r.p[i], r.p[i + 1], r.p[i + 2], r.p[i + 3], hw);
  }
  const roadEdgeDist = (x, z) => {
    const arr = roadGrid.get(
      Math.floor(x / ROAD_CELL) + "," + Math.floor(z / ROAD_CELL),
    );
    if (!arr) return Infinity;
    let best = Infinity;
    for (let q = 0; q < arr.length; q++) {
      const s = arr[q];
      const dx = s[2] - s[0],
        dz = s[3] - s[1],
        l2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - s[0]) * dx + (z - s[1]) * dz) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(s[0] + dx * t - x, s[1] + dz * t - z) - s[4];
      if (d < best) best = d;
    }
    return best;
  };

  // Road bridge deck clearance is only a ceiling for our own fills: rail
  // grading must not raise terrain through a road bridge, but pre-existing
  // terrain under a deck is left alone (not our pass's business).
  const RB_CELL = 48;
  const rbGrid = new Map();
  for (const [di, bd] of decks) {
    if (di >= nRoad || !bd || !bd.deck) continue;
    const w = roadWays[di];
    if (!w || w.tu || !w.p) continue;
    const cls = classes[w.k];
    if (!cls) continue;
    const hw = Math.min(30, roadWidthOf(w, cls, classes)) / 2 + 1.5;
    const m = w.p.length / 2;
    if (m < 2 || bd.deck.length < m) continue;
    const ex0 = w.p[0],
      ez0 = w.p[1],
      ex1 = w.p[(m - 1) * 2],
      ez1 = w.p[(m - 1) * 2 + 1];
    for (let i = 0; i + 1 < m; i++) {
      const ax = w.p[i * 2],
        az = w.p[i * 2 + 1],
        bx = w.p[i * 2 + 2],
        bz = w.p[i * 2 + 3];
      const seg = { ax, az, bx, bz, ya: bd.deck[i], yb: bd.deck[i + 1], hw, ex0, ez0, ex1, ez1 };
      const pad = hw + 1;
      const i0 = Math.floor((Math.min(ax, bx) - pad) / RB_CELL),
        i1 = Math.floor((Math.max(ax, bx) + pad) / RB_CELL);
      const j0 = Math.floor((Math.min(az, bz) - pad) / RB_CELL),
        j1 = Math.floor((Math.max(az, bz) + pad) / RB_CELL);
      for (let j = j0; j <= j1; j++)
        for (let i2 = i0; i2 <= i1; i2++) {
          const key = i2 + "," + j;
          let arr = rbGrid.get(key);
          if (!arr) rbGrid.set(key, (arr = []));
          arr.push(seg);
        }
    }
  }
  const roadBridgeCap = (x, z) => {
    const arr = rbGrid.get(
      Math.floor(x / RB_CELL) + "," + Math.floor(z / RB_CELL),
    );
    if (!arr) return Infinity;
    let best = Infinity;
    for (let q = 0; q < arr.length; q++) {
      const s = arr[q];
      const dx = s.bx - s.ax,
        dz = s.bz - s.az,
        l2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - s.ax) * dx + (z - s.az) * dz) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(s.ax + dx * t - x, s.az + dz * t - z);
      if (d > s.hw) continue;
      const y = s.ya + (s.yb - s.ya) * t;
      const dEnd = Math.min(
        Math.hypot(x - s.ex0, z - s.ez0),
        Math.hypot(x - s.ex1, z - s.ez1),
      );
      const cap = y - Math.min(1.2, 0.12 + dEnd * (1.08 / 12));
      if (cap < best) best = cap;
    }
    return best;
  };

  // ------------------------------------------------------------ fixed rail vertices
  const keyOf = (x, z) => Math.round(x * 10) + "," + Math.round(z * 10);
  const infos = new Array(railWays.length);
  const fixedAnchors = new Map(); // rounded node -> fixed rail surface y
  for (let idx = 0; idx < railWays.length; idx++) {
    if ((idx & 31) === 0) await slice();
    const r = railWays[idx];
    if (r.tu) continue;
    const bd = decks.get(nRoad + idx);
    const rp = bd ? null : decks.ramps?.get(nRoad + idx);
    const m = r.p.length / 2;
    const y = new Float64Array(m).fill(NaN);
    const fixed = new Uint8Array(m);
    let a = 0,
      b = -1;
    if (bd) {
      for (let k = 0; k < m; k++) {
        y[k] = bd.deck[k];
        fixed[k] = 1;
      }
    } else if (rp) {
      a = rp.from === 0 ? 0 : rp.cut;
      b = rp.from === 0 ? rp.cut : m - 1;
      for (let k = a; k <= b; k++) {
        const v = rp.y[k];
        if (Number.isFinite(v)) {
          y[k] = v;
          fixed[k] = 1;
        }
      }
    }
    infos[idx] = { r, y, fixed, a, b, bd, rp, m };
    stats.ways++;
    for (let k = 0; k < m; k++) {
      if (!fixed[k]) continue;
      const key = keyOf(r.p[k * 2], r.p[k * 2 + 1]);
      const old = fixedAnchors.get(key);
      if (old === undefined || y[k] > old) fixedAnchors.set(key, y[k]);
    }
  }

  // ------------------------------------------------------------ ground rail profiles
  // Reuse the road profile smoother on the already-graded terrain; its endpoint
  // node targets keep ways meeting at rail junctions continuous, then fixed
  // bridge/ramp heads override the ends with a short fade.
  const sampleOrig = (x, z) => terrain.heightAt(x, z) + RAIL_BED;
  const bridges = [
    ...roadWays
      .filter((r) => r.b > 0 && !r.tu)
      .map((r) => ({
        p: r.p,
        halfW: Math.min(30, r.w || classes[r.k].width) / 2,
      })),
    ...railWays
      .filter((r) => r.b > 0 && !r.tu)
      .map((r) => ({ p: r.p, halfW: 2.5 })),
  ];
  const profiler = createProfiler({ sampleOrig, bridges });
  const FADE = 60;

  for (let idx = 0; idx < railWays.length; idx++) {
    const info = infos[idx];
    if (!info || info.bd) continue;
    const { r, y, fixed, m, rp } = info;
    if (m < 2) {
      for (let k = 0; k < m; k++)
        if (!Number.isFinite(y[k])) y[k] = terrain.heightAt(r.p[k * 2], r.p[k * 2 + 1]) + RAIL_BED;
      continue;
    }
    // The ground slice of an approach way includes the shared fixed boundary
    // vertex (where it meets the ramp), so the profile joins it seamlessly.
    let seqStart, seqEnd;
    if (rp) {
      if (rp.from === 0) {
        seqStart = info.b;
        seqEnd = m - 1;
      } else {
        seqStart = 0;
        seqEnd = info.a;
      }
    } else {
      seqStart = 0;
      seqEnd = m - 1;
    }
    if (seqEnd <= seqStart) {
      for (let k = 0; k < m; k++)
        if (!Number.isFinite(y[k])) y[k] = terrain.heightAt(r.p[k * 2], r.p[k * 2 + 1]) + RAIL_BED;
      continue;
    }
    const arc = new Float64Array(m);
    for (let k = 1; k < m; k++)
      arc[k] =
        arc[k - 1] +
        Math.hypot(
          r.p[k * 2] - r.p[(k - 1) * 2],
          r.p[k * 2 + 1] - r.p[(k - 1) * 2 + 1],
        );
    const prof = profiler.profile(r.p, 80, 150);
    const fixedStart = fixed[seqStart] === 1;
    const fixedEnd = fixed[seqEnd] === 1;
    const keyS = keyOf(r.p[seqStart * 2], r.p[seqStart * 2 + 1]);
    const keyE = keyOf(r.p[seqEnd * 2], r.p[seqEnd * 2 + 1]);
    const anchorS = fixedStart
      ? y[seqStart]
      : fixedAnchors.has(keyS)
        ? fixedAnchors.get(keyS)
        : prof(arc[seqStart]);
    const anchorE = fixedEnd
      ? y[seqEnd]
      : fixedAnchors.has(keyE)
        ? fixedAnchors.get(keyE)
        : prof(arc[seqEnd]);
    const pS = prof(arc[seqStart]),
      pE = prof(arc[seqEnd]);
    const cA = anchorS - pS,
      cB = anchorE - pE;
    const total = arc[seqEnd] - arc[seqStart];
    for (let k = seqStart; k <= seqEnd; k++) {
      if (fixed[k]) continue;
      const s = arc[k] - arc[seqStart];
      const wA = Math.max(0, 1 - s / FADE),
        wB = Math.max(0, 1 - (total - s) / FADE);
      y[k] = prof(arc[k]) + cA * wA + cB * wB;
    }
    if (fixedStart) y[seqStart] = anchorS;
    if (fixedEnd) y[seqEnd] = anchorE;

    // At-grade road crossings: the rail must sit above the road surface the
    // road design already graded. Mark a lower bound around the crossing and
    // diffuse a smooth bump into the surrounding profile.
    const nSeq = seqEnd - seqStart + 1;
    const LB = new Float64Array(nSeq).fill(-Infinity);
    let anyLB = false;
    for (let p = 0; p < nSeq; p++) {
      const k = seqStart + p;
      if (fixed[k]) continue;
      const x = r.p[k * 2],
        z = r.p[k * 2 + 1];
      const k0 = Math.max(seqStart, k - 1),
        k1 = Math.min(seqEnd, k + 1);
      let tx = r.p[k1 * 2] - r.p[k0 * 2],
        tz = r.p[k1 * 2 + 1] - r.p[k0 * 2 + 1];
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      const nxr = -tz,
        nzr = tx;
      let near = false,
        maxH = terrain.heightAt(x, z);
      for (const off of [-1.5, 0, 1.5]) {
        const px = x + nxr * off,
          pz = z + nzr * off;
        if (roadEdgeDist(px, pz) < 5) near = true;
        const hh = terrain.heightAt(px, pz);
        if (hh > maxH) maxH = hh;
      }
      if (near) {
        LB[p] = maxH + RAIL_BED;
        anyLB = true;
      }
    }
    if (anyLB) {
      for (let pass = 0; pass < 4; pass++) {
        const prev = Float64Array.from(y.subarray(seqStart, seqEnd + 1));
        for (let p = 0; p < nSeq; p++) {
          const k = seqStart + p;
          if (fixed[k]) continue;
          if (p === 0) y[k] = Math.max(anchorS, LB[0]);
          else if (p === nSeq - 1) y[k] = Math.max(anchorE, LB[nSeq - 1]);
          else {
            let v = prev[p - 1] * 0.25 + prev[p] * 0.5 + prev[p + 1] * 0.25;
            if (LB[p] > v) v = LB[p];
            y[k] = v;
          }
        }
      }
    }
    for (let k = seqStart; k <= seqEnd; k++)
      if (!Number.isFinite(y[k]))
        y[k] = terrain.heightAt(r.p[k * 2], r.p[k * 2 + 1]) + RAIL_BED;
  }

  // Store profiles at once (buildRoads reads them after this pass).
  const railDesign = new Map();
  for (let idx = 0; idx < railWays.length; idx++) {
    const info = infos[idx];
    if (!info) continue;
    for (let k = 0; k < info.m; k++)
      if (!Number.isFinite(info.y[k]))
        info.y[k] =
          terrain.heightAt(info.r.p[k * 2], info.r.p[k * 2 + 1]) + RAIL_BED;
    railDesign.set(idx, info.y);
  }
  pre.railDesign = railDesign;

  // ------------------------------------------------------------ grade terrain under rails
  const S = terrain.fine ? terrain.fine.S : 3;
  const WF = (nx - 1) * S + 1,
    WZ = (nz - 1) * S + 1;
  const sx = stepX / S,
    sz = stepZ / S;
  const cand = new Map(); // fine node key -> { d, v, w }
  const putCand = (key, d, v, w) => {
    const old = cand.get(key);
    if (old && old.d <= d) return;
    cand.set(key, { d, v, w });
  };
  for (let idx = 0; idx < railWays.length; idx++) {
    if ((idx & 7) === 0) await slice();
    const info = infos[idx];
    if (!info || info.bd) continue; // decks are elevated: cap only
    const { r, y, m } = info;
    for (let i = 0; i + 1 < m; i++) {
      const ax = r.p[i * 2],
        az = r.p[i * 2 + 1],
        bx = r.p[i * 2 + 2],
        bz = r.p[i * 2 + 3];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-4) continue;
      const steps = Math.max(1, Math.ceil(len / 2));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const x = ax + (bx - ax) * t,
          z = az + (bz - az) * t;
        const yBed = y[i] + (y[i + 1] - y[i]) * t - RAIL_BED;
        const dyS = yBed - terrain.heightAt(x, z);
        const blend = Math.max(
          BLEND_MIN,
          Math.min(BLEND_MAX, SIDE_SLOPE * Math.abs(dyS)),
        );
        const reach = GRADE_HW + blend;
        const i0 = Math.max(0, Math.floor((x - reach - x0) / sx)),
          i1 = Math.min(WF - 1, Math.ceil((x + reach - x0) / sx));
        const j0 = Math.max(0, Math.floor((z - reach - z0) / sz)),
          j1 = Math.min(WZ - 1, Math.ceil((z + reach - z0) / sz));
        for (let j = j0; j <= j1; j++) {
          const pz = z0 + j * sz;
          for (let ii = i0; ii <= i1; ii++) {
            const px = x0 + ii * sx;
            const d = Math.hypot(px - x, pz - z);
            if (d > reach) continue;
            const w =
              d <= GRADE_HW ? 1 : smooth(1 - (d - GRADE_HW) / blend);
            if (w <= 0.01) continue;
            putCand(j * WF + ii, d, yBed, w);
          }
        }
      }
    }
  }
  const target = new Map();
  for (const [key, c] of cand) {
    const FI = key % WF,
      FJ = (key - FI) / WF;
    const x = x0 + FI * sx,
      z = z0 + FJ * sz;
    // Keep the whole carriageway/road bed (and any fine cell whose corners
    // could interpolate across it: half a fine cell diagonal ~3.1 m).
    if (roadEdgeDist(x, z) <= 3.4) continue;
    const h = terrain.heightAt(x, z);
    let nv = h + (c.v - h) * c.w;
    if (nv > h + 0.01) {
      const cap = roadBridgeCap(x, z);
      if (cap < nv) {
        if (h >= cap) continue; // already under a deck: don't raise or cut it here
        nv = cap;
      }
    }
    if (Math.abs(nv - h) < 0.02) continue;
    target.set(key, { v: nv });
  }
  stats.graded = target.size;
  if (target.size) writeFineNodes(terrain, target);

  // ------------------------------------------------------------ hard cap under rail geometry
  // The graded bed is below every drawn rail, but fine interpolation, road
  // crossings and later-by-height tables can still leave a spot poking up.
  // Lower (never raise) the fine cell corners around every violation: rail
  // decks use the same clearance ramp as the road bridge caps.
  const caps = []; // { x, z, cap }
  const addCapSamples = (p, ys, isDeck, hw, ex0, ez0, ex1, ez1) => {
    const m = p.length / 2;
    for (let i = 0; i + 1 < m; i++) {
      const ax = p[i * 2],
        az = p[i * 2 + 1],
        bx = p[i * 2 + 2],
        bz = p[i * 2 + 3];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-4) continue;
      const steps = Math.max(1, Math.ceil(len / 1.5));
      const dx = (bx - ax) / len,
        dz = (bz - az) / len;
      const nxv = -dz,
        nzv = dx;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const x = ax + (bx - ax) * t,
          z = az + (bz - az) * t;
        const yRail = ys[i] + (ys[i + 1] - ys[i]) * t;
        let cap;
        if (isDeck) {
          const dEnd = Math.min(
            Math.hypot(x - ex0, z - ez0),
            Math.hypot(x - ex1, z - ez1),
          );
          const clear = Math.min(1.2, 0.12 + dEnd * (1.08 / 12));
          cap = yRail - clear;
        } else cap = yRail - CAP_CLEAR;
        for (const off of [-hw, 0, hw]) {
          const px = x + nxv * off,
            pz = z + nzv * off;
          if (terrain.heightAt(px, pz) > cap + 1e-4)
            caps.push({ x: px, z: pz, cap });
        }
      }
    }
  };
  for (let idx = 0; idx < railWays.length; idx++) {
    if ((idx & 15) === 0) await slice();
    const info = infos[idx];
    if (!info) continue;
    const { r, y } = info;
    const m = r.p.length / 2;
    addCapSamples(
      r.p,
      y,
      !!info.bd,
      info.bd ? 2.5 : 1.0,
      r.p[0],
      r.p[1],
      r.p[(m - 1) * 2],
      r.p[(m - 1) * 2 + 1],
    );
  }
  if (caps.length) {
    const capTarget = new Map();
    const cornerVal = (FI, FJ) => {
      const key = FJ * WF + FI;
      const t = capTarget.get(key);
      return t ? t.v : terrain.heightAt(x0 + FI * sx, z0 + FJ * sz);
    };
    // terrain.heightAt() uses one diagonal per cell: adjust only the three
    // contributing corners, in proportion to their interpolation weight, so
    // a violation at the rail edge does not drag the whole 4 m cell down.
    for (let pass = 0; pass < 3; pass++) {
      for (const c of caps) {
        let fI = (c.x - x0) / sx,
          fJ = (c.z - z0) / sz;
        if (fI <= 0 || fJ <= 0 || fI >= WF - 1 || fJ >= WZ - 1) continue;
        const fi = Math.floor(fI),
          fj = Math.floor(fJ);
        const u = fI - fi,
          v = fJ - fj;
        const corners =
          u + v <= 1
            ? [
                [fi, fj, 1 - u - v],
                [fi + 1, fj, u],
                [fi, fj + 1, v],
              ]
            : [
                [fi + 1, fj + 1, u + v - 1],
                [fi, fj + 1, 1 - u],
                [fi + 1, fj, 1 - v],
              ];
        let cur = 0,
          w2 = 0;
        for (const [ci, cj, w] of corners) {
          cur += w * cornerVal(ci, cj);
          w2 += w * w;
        }
        const excess = cur - c.cap;
        if (excess <= 1e-4 || w2 <= 1e-9) continue;
        for (const [ci, cj, w] of corners) {
          if (w <= 1e-6) continue;
          const key = cj * WF + ci;
          const base = cornerVal(ci, cj);
          capTarget.set(key, { v: base - (excess * w) / w2 });
        }
      }
    }
    stats.capped = capTarget.size;
    if (capTarget.size) writeFineNodes(terrain, capTarget);
  }
  return stats;
}
