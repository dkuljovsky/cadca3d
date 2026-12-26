// Network-wide road design: one vertical profile for every ground road, solved together so that
//   * grades stay within what a car can drive (per road class),
//   * junctions share one height (roads that meet are tied together),
//   * bridge heads are met exactly (the approach climbs to the deck at a legal grade, building an
//     embankment where needed) and roads passing under a bridge keep their clearance,
//   * the profile is smooth (no LiDAR bumps, no dips at culverts) and stays close to the real
//     terrain wherever that is allowed.
// The terrain is then graded to this profile (cuts and fills), so the ribbons draped on it, and
// later vehicles driving on it, all see the same surface.
//
// Pure numeric core of designRoads(); runs in a Web Worker (design.worker.js) so the solver
// never blocks the main thread. Expects the same (terrain, city, { roadWays, decks, nRoad })
// shape as designRoads(); returns raw typed arrays + profile metadata instead of closures.
// @ts-check
import { PATH_CLASSES } from "./ribbons.js";
import { clamp, smooth } from "../utils/math.js";
import { roadWidthOf } from "./roadWidth.js";
import { fitLotPlanes, nodeInLot as lotInPoly, LOT_ROAD_BUF } from "./lotPlanes.js";

const DS = 5; // node spacing along a road, m
const W_TIE = 120; // junction / anchor tie weight
const TIE_R = 3.0; // an end this close to another road is a junction
const BED = 0.0;
/** @typedef {import("../types.js").TerrainLike} TerrainLike */
/** @typedef {import("../types.js").City} City */
/** @typedef {import("../types.js").RoadPre} RoadPre */
/** @typedef {import("../types.js").FineTerrain} FineTerrain */
/** @typedef {import("../types.js").LotPlane} LotPlane */

const FINE_S = 3; // road-refined terrain cells are split S x S
const BED_T = -0.08; // terrain is graded to design + 0.08: just under the drawn surface (design + yOff 0.16..0.22), so no skirt/pedestal on flat ground

const GROUPS = {
  // lambda (curvature) is 1; wt is the pull towards the existing terrain; g is the grade limit
  motorway: { wt: 1 / 4000, g: 0.055 },
  trunk: { wt: 1 / 3000, g: 0.06 },
  motorway_link: { wt: 1 / 1500, g: 0.075 },
  trunk_link: { wt: 1 / 1500, g: 0.075 },
  primary: { wt: 1 / 1000, g: 0.075 },
  primary_link: { wt: 1 / 800, g: 0.08 },
  secondary: { wt: 1 / 600, g: 0.09 },
  secondary_link: { wt: 1 / 600, g: 0.09 },
  tertiary: { wt: 1 / 400, g: 0.1 },
  tertiary_link: { wt: 1 / 400, g: 0.1 },
  unclassified: { wt: 1 / 250, g: 0.13 },
  residential: { wt: 1 / 200, g: 0.13 },
  living_street: { wt: 1 / 200, g: 0.13 },
  service: { wt: 1 / 150, g: 0.14 },
};

/**
 * Solve one vertical profile for every ground road of the network, then grade the terrain to it.
 *
 * Phases: (1) resample ways into 5 m nodes, (2) assemble least-squares terms (curvature, pull to terrain,
 * junction / overlap / parallel / parking-lot ties, bridge-head anchors), (3) iterate the grade limits and
 * clearances with conjugate gradients, (4) pin feeder roads to the major road they join, (5) cut / fill the
 * terrain to the profile and refine the cells along roads.
 *
 * NOTE: the CG solve is capped by an iteration budget and does not reach its tolerance, so the result
 * depends on the exact order of floating point operations. Changing the solver changes the roads.
 *
 * @param {TerrainLike} terrain coarse height field; `terrain.heights` is graded IN PLACE
 * @param {City} city only `meta.roadClasses` and `parkings` are read
 * @param {RoadPre} pre ground + bridge ways and the solved bridge decks
 * @param {((fraction: number) => void) | null} [onProgress] called with 0..1 after every solver round
 * @returns {Object | null} null when there are no ground roads; otherwise
 *   `{ heights, fine, fineRef, y, wayProfiles, lotPlanes, ...stats }` (typed arrays, transferable from a Worker)
 */
/** Resample a polyline into nodes about DS metres apart. @returns {{xs: Float64Array, zs: Float64Array, arc: Float64Array, n: number, L: number} | null} */
function resampleWay(p) {
  const m = p.length / 2;
  const cum = [0];
  for (let i = 1; i < m; i++) cum.push(cum[i - 1] + Math.hypot(p[i * 2] - p[i * 2 - 2], p[i * 2 + 1] - p[i * 2 - 1]));
  const L = cum[m - 1];
  if (L < 2) return null;
  const n = Math.max(1, Math.round(L / DS));
  const xs = new Float64Array(n + 1), zs = new Float64Array(n + 1), arc = new Float64Array(n + 1);
  let j = 0;
  for (let k = 0; k <= n; k++) {
    const s = (L * k) / n;
    while (j < m - 2 && cum[j + 1] < s) j++;
    const seg = cum[j + 1] - cum[j] || 1, t = (s - cum[j]) / seg;
    xs[k] = p[j * 2] + (p[j * 2 + 2] - p[j * 2]) * t;
    zs[k] = p[j * 2 + 1] + (p[j * 2 + 3] - p[j * 2 + 1]) * t;
    arc[k] = s;
  }
  return { xs, zs, arc, n: n + 1, L };
}

/**
 * Vertical profile of ONE chain of nodes: least squares of (pull to terrain `tg`, curvature, pins to given levels,
 * clearance caps) with grade limits enforced by growing penalties. Every round is solved EXACTLY with a banded
 * LDL^T factorisation (half bandwidth 2), so unlike the network CG solve this one converges.
 * @param {number} n nodes
 * @param {Float64Array} tg terrain height per node
 * @param {number} wt weight of the pull to the terrain
 * @param {Float64Array} pinW weight of the level pin per node (0 = none)
 * @param {Float64Array} pinY pinned level per node
 * @param {Float64Array} ubw upper bound per node (Infinity = none)
 * @param {(k: number) => number} maxRise largest allowed |y[k+1] - y[k]|
 * @returns {Float64Array}
 */
function solveChain(n, tg, wt, pinW, pinY, ubw, maxRise) {
  const y = Float64Array.from(tg);
  if (n < 2) return y;
  const a0 = new Float64Array(n), a1 = new Float64Array(n), a2 = new Float64Array(n), b = new Float64Array(n);
  const d = new Float64Array(n), l1 = new Float64Array(n), l2 = new Float64Array(n), z = new Float64Array(n);
  const ROUNDS = 10;
  for (let round = 0; round < ROUNDS; round++) {
    a0.fill(0); a1.fill(0); a2.fill(0); b.fill(0);
    for (let k = 0; k < n; k++) {
      a0[k] += wt; b[k] += wt * tg[k];
      if (pinW[k] > 0) { a0[k] += pinW[k]; b[k] += pinW[k] * pinY[k]; }
      if (y[k] > ubw[k]) { a0[k] += 200; b[k] += 200 * ubw[k]; }
    }
    for (let k = 1; k < n - 1; k++) { // curvature (1, -2, 1)
      a0[k - 1] += 1; a0[k] += 4; a0[k + 1] += 1;
      a1[k - 1] -= 2; a1[k] -= 2; a2[k - 1] += 1;
    }
    const Wg = 4 * Math.pow(1.6, round);
    const lastRound = round === ROUNDS - 1;
    for (let k = 0; k < n - 1; k++) {
      const lim = maxRise(k) * (lastRound ? 0.98 : 0.93), dy = y[k + 1] - y[k];
      if (Math.abs(dy) > lim) {
        const dd = Math.sign(dy) * lim;
        a0[k] += Wg; a0[k + 1] += Wg; a1[k] -= Wg; b[k + 1] += Wg * dd; b[k] -= Wg * dd;
      }
    }
    for (let i = 0; i < n; i++) { // LDL^T
      let di = a0[i];
      if (i >= 1) di -= l1[i - 1] * l1[i - 1] * d[i - 1];
      if (i >= 2) di -= l2[i - 2] * l2[i - 2] * d[i - 2];
      if (!(di > 1e-12)) di = 1e-12;
      d[i] = di;
      if (i + 1 < n) l1[i] = (a1[i] - (i >= 1 ? l2[i - 1] * l1[i - 1] * d[i - 1] : 0)) / di;
      if (i + 2 < n) l2[i] = a2[i] / di;
    }
    for (let i = 0; i < n; i++) {
      let v = b[i];
      if (i >= 1) v -= l1[i - 1] * z[i - 1];
      if (i >= 2) v -= l2[i - 2] * z[i - 2];
      z[i] = v;
    }
    for (let i = 0; i < n; i++) z[i] /= d[i];
    for (let i = n - 1; i >= 0; i--) {
      let v = z[i];
      if (i + 1 < n) v -= l1[i] * z[i + 1];
      if (i + 2 < n) v -= l2[i] * z[i + 2];
      z[i] = v;
    }
    y.set(z);
  }
  for (let k = 0; k < n; k++) if (y[k] > ubw[k]) y[k] = ubw[k];
  return y;
}

// Footpaths are solved after (and independently of) the roads: they follow the ground closely, are tied to the road
// level wherever they run beside / across a carriageway, and the terrain is then graded to them like to a road.
const PATH_GROUPS = {
  footway: { wt: 1 / 40, g: 0.2 },
  pedestrian: { wt: 1 / 40, g: 0.12 },
  cycleway: { wt: 1 / 60, g: 0.1 },
  path: { wt: 1 / 25, g: 0.3 },
};

export function designRoadsCore(terrain, city, { roadWays, decks, nRoad }, onProgress = null) {
  const { nx: NX, nz: NZ, x0, z0, stepX, stepZ, heights } = terrain;
  const classes = city.meta.roadClasses;

  // ------------------------------------------------------------ ways -> nodes
  const ways = [];
  let N = 0;
  roadWays.forEach((r, idx) => {
    if (r.b > 0 || r.tu || !r.p || r.p.length < 4) return;
    const name = classes[r.k].name;
    const grp = GROUPS[name];
    if (!grp || PATH_CLASSES.has(name)) return;
    const p = r.p, m = p.length / 2;
    const cum = [0];
    for (let i = 1; i < m; i++) cum.push(cum[i - 1] + Math.hypot(p[i * 2] - p[i * 2 - 2], p[i * 2 + 1] - p[i * 2 - 1]));
    const L = cum[m - 1];
    if (L < 2) return;
    const n = Math.max(1, Math.round(L / DS));
    const xs = new Float64Array(n + 1), zs = new Float64Array(n + 1), arc = new Float64Array(n + 1);
    let j = 0;
    for (let k = 0; k <= n; k++) {
      const s = (L * k) / n;
      while (j < m - 2 && cum[j + 1] < s) j++;
      const seg = cum[j + 1] - cum[j] || 1, t = (s - cum[j]) / seg;
      xs[k] = p[j * 2] + (p[j * 2 + 2] - p[j * 2]) * t;
      zs[k] = p[j * 2 + 1] + (p[j * 2 + 3] - p[j * 2 + 1]) * t;
      arc[k] = s;
    }
    ways.push({ idx, dual: !!r.ow && (name === 'motorway' || name === 'trunk' || name.endsWith('_link')), name, grp, w: Math.min(30, roadWidthOf(r, classes[r.k], classes)), n: n + 1, v0: N, xs, zs, arc, L });
    N += n + 1;
  });
  if (!ways.length) return null;

  let T = new Float64Array(N); // current terrain height at each node
  let wayOfNode = new Int32Array(N);
  ways.forEach((w, wi) => {
    for (let k = 0; k < w.n; k++) { T[w.v0 + k] = terrain.heightAt(w.xs[k], w.zs[k]); wayOfNode[w.v0 + k] = wi; }
  });

  // ------------------------------------------------------------ spatial index of way segments
  const CELL = 12;
  const grid = new Map();
  const gkey = (cx, cz) => cx * 73856093 ^ cz * 19349663;
  const segs = []; // {wi,k}
  ways.forEach((w, wi) => {
    for (let k = 0; k < w.n - 1; k++) {
      const id = segs.length;
      segs.push([wi, k]);
      const x0s = Math.min(w.xs[k], w.xs[k + 1]), x1s = Math.max(w.xs[k], w.xs[k + 1]);
      const z0s = Math.min(w.zs[k], w.zs[k + 1]), z1s = Math.max(w.zs[k], w.zs[k + 1]);
      for (let cx = Math.floor((x0s - TIE_R) / CELL); cx <= Math.floor((x1s + TIE_R) / CELL); cx++)
        for (let cz = Math.floor((z0s - TIE_R) / CELL); cz <= Math.floor((z1s + TIE_R) / CELL); cz++) {
          const key = gkey(cx, cz);
          let a = grid.get(key);
          if (!a) grid.set(key, (a = []));
          a.push(id);
        }
    }
  });
  const nearestSeg = (x, z, skipWay, rad, skipFn) => {
    let best = null, bd = rad;
    const a = grid.get(gkey(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!a) return null;
    for (const id of a) {
      const [wi, k] = segs[id];
      if (wi === skipWay) continue;
      const w = ways[wi];
      const sx = w.xs[k + 1] - w.xs[k], sz = w.zs[k + 1] - w.zs[k], l2 = sx * sx + sz * sz;
      let u = l2 > 0 ? ((x - w.xs[k]) * sx + (z - w.zs[k]) * sz) / l2 : 0;
      u = clamp(u, 0, 1);
      const d = Math.hypot(w.xs[k] + sx * u - x, w.zs[k] + sz * u - z);
      if (d < bd && !(skipFn && skipFn(wi, k, u))) { bd = d; best = { wi, k, u, d }; }
    }
    return best;
  };

  // ------------------------------------------------------------ terms
  const terms = { va: [], vb: [], vc: [], ca: [], cb: [], cc: [], t: [], w: [] };
  const addTerm = (va, ca, vb, cb, vc, cc, t, w) => {
    terms.va.push(va); terms.ca.push(ca);
    terms.vb.push(vb); terms.cb.push(cb);
    terms.vc.push(vc); terms.cc.push(cc);
    terms.t.push(t); terms.w.push(w);
  };
  for (const w of ways) {
    for (let k = 0; k < w.n; k++) {
      const v = w.v0 + k;
      addTerm(v, 1, -1, 0, -1, 0, T[v], w.grp.wt);
      if (k > 0 && k < w.n - 1) addTerm(v - 1, 1, v, -2, v + 1, 1, 0, 1);
    }
  }
  let nTies = 0, nAnch = 0;
  const addTie = (v, x, z, wi, k, u) => {
    // y[v] = (1-u) y[a] + u y[a+1]
    const a = ways[wi].v0 + k;
    addTerm(v, 1, a, -(1 - u), a + 1, -u, 0, W_TIE);
    nTies++;
  };
  // bridge / tunnel heads are anchors (bridge decks are solved before; the approach adapts to them)
  const anchors = []; // {x,z,y}
  const bridgeSegs = []; // for clearance: {ax,az,bx,bz,ya,yb,hw,lenToEnd...}
  roadWays.forEach((r, idx) => {
    if (!(r.b > 0) || r.tu || !r.p || r.p.length < 4) return;
    const bd = decks.get(idx);
    if (!bd) return;
    const m = r.p.length / 2;
    const hw = Math.min(30, roadWidthOf(r, classes[r.k], classes)) / 2;
    // Paths are not part of this road solve (their ground ways are draped separately), so their
    // bridge heads must not pin a nearby carriageway approach; they still need clearance below.
    if (!PATH_CLASSES.has(classes[r.k].name)) {
      const off = 0.2;
      anchors.push({ x: r.p[0], z: r.p[1], y: bd.deck[0] - off - BED });
      anchors.push({ x: r.p[m * 2 - 2], z: r.p[m * 2 - 1], y: bd.deck[m - 1] - off - BED });
    }
    for (let i = 0; i < m - 1; i++)
      bridgeSegs.push({ ax: r.p[i * 2], az: r.p[i * 2 + 1], bx: r.p[i * 2 + 2], bz: r.p[i * 2 + 3], ya: bd.deck[i], yb: bd.deck[i + 1], hw, m, i, ex0: r.p[0], ez0: r.p[1], ex1: r.p[m * 2 - 2], ez1: r.p[m * 2 - 1] });
  });
  const anchorNear = (x, z) => {
    let best = null, bd = TIE_R;
    for (const a of anchors) { const d = Math.hypot(a.x - x, a.z - z); if (d < bd) { bd = d; best = a; } }
    return best;
  };
  for (const w of ways) {
    for (const k of [0, w.n - 1]) {
      const v = w.v0 + k, x = w.xs[k], z = w.zs[k];
      const an = anchorNear(x, z);
      if (an) { addTerm(v, 1, -1, 0, -1, 0, an.y, W_TIE); nAnch++; continue; }
      const s = nearestSeg(x, z, -1, TIE_R, (wi, kk, u) => wi === ways.indexOf(w));
      if (s) addTie(v, x, z, s.wi, s.k, s.u);
    }
  }
  // parallel roads (dual carriageways, ramps running next to the main line) must stay level with
  // each other: a soft tie between nodes of different ways that run side by side
  const PAR_R = 10, W_PAR = 10, PAR_FAR = 36, W_PAR_FAR = 5; // the two carriageways of a motorway stay level with each other
  let nPar = 0;
  for (let wi = 0; wi < ways.length; wi++) {
    const w = ways[wi];
    for (let k = 1; k < w.n - 1; k++) {
      const x = w.xs[k], z = w.zs[k];
      const dx = w.xs[k + 1] - w.xs[k - 1], dz = w.zs[k + 1] - w.zs[k - 1], dl = Math.hypot(dx, dz) || 1;
      const s = nearestSeg(x, z, wi, w.dual ? PAR_FAR : PAR_R, (wj, kk) => {
        if (wj < wi) return true; // each pair once
        const o = ways[wj];
        const ox = o.xs[kk + 1] - o.xs[kk], oz = o.zs[kk + 1] - o.zs[kk], ol = Math.hypot(ox, oz) || 1;
        return Math.abs((dx * ox + dz * oz) / (dl * ol)) < 0.85;
      });
      if (!s || (s.d > PAR_R && !ways[s.wi].dual)) continue;
      const a = ways[s.wi].v0 + s.k;
      addTerm(w.v0 + k, 1, a, -(1 - s.u), a + 1, -s.u, 0, s.d > PAR_R ? W_PAR_FAR : W_PAR);
      nPar++;
    }
  }
  // roads whose footprints overlap (merges, hairpins next to a main road, crossings at grade) share one
  // surface there whatever their direction, otherwise one of them is buried or floats
  const OVL_R = 4.5, W_OVL = 40, OVL_MAX = 10, OVL_F = 1, OVL_PAD = 1;
  let nOvl = 0;
  for (let wi = 0; wi < ways.length; wi++) {
    const w = ways[wi];
    for (let k = 1; k < w.n - 1; k++) {
      const s = nearestSeg(w.xs[k], w.zs[k], wi, OVL_MAX, (wj) => wj < wi);
      // footprints (not just centre lines) must share one surface: reach = half widths + margin
      if (!s || s.d > Math.min(OVL_MAX, Math.max(OVL_R, (w.w + ways[s.wi].w) / 2 * OVL_F + OVL_PAD))) continue;
      const a = ways[s.wi].v0 + s.k;
      addTerm(w.v0 + k, 1, a, -(1 - s.u), a + 1, -s.u, 0, W_OVL);
      nOvl++;
    }
  }

  // parking lots: every road node inside a lot is pulled onto the lot's plane (flat, level aisles)
  const W_LOT = 60;
  const lotPlanes = fitLotPlanes(city.parkings || [], terrain.heightAt, (() => {
    const a = [];
    for (const w of ways) for (let k = 0; k < w.n; k++) a.push(w.xs[k], w.zs[k]);
    return a;
  })());
  let nLot = 0;
  if (city.parkings && city.parkings.length) {
    const LC = 64, lg = new Map();
    city.parkings.forEach((lot, li) => {
      if (!lotPlanes[li]) return;
      let bx0 = 1e9, bx1 = -1e9, bz0 = 1e9, bz1 = -1e9;
      for (let i = 0; i < lot.p.length; i += 2) { bx0 = Math.min(bx0, lot.p[i]); bx1 = Math.max(bx1, lot.p[i]); bz0 = Math.min(bz0, lot.p[i + 1]); bz1 = Math.max(bz1, lot.p[i + 1]); }
      for (let j = Math.floor((bz0 - LOT_ROAD_BUF) / LC); j <= Math.floor((bz1 + LOT_ROAD_BUF) / LC); j++) for (let i = Math.floor((bx0 - LOT_ROAD_BUF) / LC); i <= Math.floor((bx1 + LOT_ROAD_BUF) / LC); i++) {
        const k = i + "," + j; let a = lg.get(k); if (!a) lg.set(k, (a = [])); a.push(li);
      }
    });
    for (const w of ways) for (let k = 0; k < w.n; k++) {
      const x = w.xs[k], z = w.zs[k], a = lg.get(Math.floor(x / LC) + "," + Math.floor(z / LC));
      if (!a) continue;
      for (const li of a) {
        if (!lotInPoly(city.parkings[li].p, x, z)) continue;
        const pl = lotPlanes[li];
        addTerm(w.v0 + k, 1, -1, 0, -1, 0, pl[4] + pl[2] * (x - pl[0]) + pl[3] * (z - pl[1]), W_LOT);
        nLot++;
        break;
      }
    }
  }
  // interior nodes of a way sitting on another way's end (T junctions where the side road ends on this
  // road are already handled from the side road); nodes next to an anchor follow it too
  for (const a of anchors) {
    const s = nearestSeg(a.x, a.z, -1, TIE_R);
    if (!s) continue;
    const w = ways[s.wi], v = w.v0 + s.k + (s.u > 0.5 ? 1 : 0);
    addTerm(v, 1, -1, 0, -1, 0, a.y, W_TIE);
    nAnch++;
  }

  // ------------------------------------------------------------ clearance under bridges
  const CLEAR = 5.9; // deck surface to road design level below (deck off 5.6 + road yOff 0.2 + margin)
  let ub = new Float64Array(N).fill(Infinity);
  // bridge segments in a coarse grid (each registered in every cell its padded bounding box touches), so a node only
  // tests the few bridges near it instead of all of them
  const BC = 64, bGrid = new Map();
  bridgeSegs.forEach((b, bi) => {
    const pad = b.hw + 3;
    const cx0 = Math.floor((Math.min(b.ax, b.bx) - pad) / BC), cx1 = Math.floor((Math.max(b.ax, b.bx) + pad) / BC);
    const cz0 = Math.floor((Math.min(b.az, b.bz) - pad) / BC), cz1 = Math.floor((Math.max(b.az, b.bz) + pad) / BC);
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
      const key = cx + "," + cz;
      let list = bGrid.get(key);
      if (!list) bGrid.set(key, (list = []));
      list.push(bi);
    }
  });
  for (const w of ways) {
    for (let k = 0; k < w.n; k++) {
      const x = w.xs[k], z = w.zs[k];
      const near = bGrid.get(Math.floor(x / BC) + "," + Math.floor(z / BC));
      if (!near) continue;
      for (const bi of near) {
        const b = bridgeSegs[bi];
        if (x < Math.min(b.ax, b.bx) - b.hw - 3 || x > Math.max(b.ax, b.bx) + b.hw + 3 || z < Math.min(b.az, b.bz) - b.hw - 3 || z > Math.max(b.az, b.bz) + b.hw + 3) continue;
        const sx = b.bx - b.ax, sz = b.bz - b.az, l2 = sx * sx + sz * sz;
        const u = l2 > 0 ? clamp(((x - b.ax) * sx + (z - b.az) * sz) / l2, 0, 1) : 0;
        const d = Math.hypot(b.ax + sx * u - x, b.az + sz * u - z);
        if (d > b.hw + 1.5) continue;
        // near the bridge's own ends the road is the approach, not an underpass
        if ((b.i <= 3 && Math.hypot(b.ex0 - x, b.ez0 - z) < 16) || (b.i >= b.m - 5 && Math.hypot(b.ex1 - x, b.ez1 - z) < 16)) continue;
        const yDeck = b.ya + (b.yb - b.ya) * u;
        const v = w.v0 + k;
        // only a real underpass: the existing ground is well below the deck
        if (T[v] < yDeck - 3) ub[v] = Math.min(ub[v], yDeck - CLEAR);
      }
    }
  }

  // ------------------------------------------------------------ solver
  const nT0 = terms.va.length;
  const va = Int32Array.from(terms.va), vb = Int32Array.from(terms.vb), vc = Int32Array.from(terms.vc);
  const ca = Float64Array.from(terms.ca), cb = Float64Array.from(terms.cb), cc = Float64Array.from(terms.cc);
  const tg = Float64Array.from(terms.t), wt = Float64Array.from(terms.w);

  // dynamic terms (grade limit, clearance) are rebuilt every round
  let dyn = { a: [], b: [], d: [], w: [], c: [], ct: [], cw: [] };
  let y = Float64Array.from(T);
  const diag = new Float64Array(N);
  const rhs = new Float64Array(N);
  const Mx = (x, out) => {
    out.fill(0);
    for (let t = 0; t < nT0; t++) {
      let s = ca[t] * x[va[t]];
      if (vb[t] >= 0) s += cb[t] * x[vb[t]];
      if (vc[t] >= 0) s += cc[t] * x[vc[t]];
      const f = wt[t] * s;
      out[va[t]] += f * ca[t];
      if (vb[t] >= 0) out[vb[t]] += f * cb[t];
      if (vc[t] >= 0) out[vc[t]] += f * cc[t];
    }
    for (let e = 0; e < dyn.a.length; e++) {
      const f = dyn.w[e] * (x[dyn.b[e]] - x[dyn.a[e]]);
      out[dyn.b[e]] += f; out[dyn.a[e]] -= f;
    }
    for (let e = 0; e < dyn.c.length; e++) out[dyn.c[e]] += dyn.cw[e] * x[dyn.c[e]];
  };
  const buildSystem = () => {
    diag.fill(0); rhs.fill(0);
    for (let t = 0; t < nT0; t++) {
      const w = wt[t];
      diag[va[t]] += w * ca[t] * ca[t];
      rhs[va[t]] += w * tg[t] * ca[t];
      if (vb[t] >= 0) { diag[vb[t]] += w * cb[t] * cb[t]; rhs[vb[t]] += w * tg[t] * cb[t]; }
      if (vc[t] >= 0) { diag[vc[t]] += w * cc[t] * cc[t]; rhs[vc[t]] += w * tg[t] * cc[t]; }
    }
    for (let e = 0; e < dyn.a.length; e++) {
      const w = dyn.w[e];
      diag[dyn.a[e]] += w; diag[dyn.b[e]] += w;
      rhs[dyn.b[e]] += w * dyn.d[e]; rhs[dyn.a[e]] -= w * dyn.d[e];
    }
    for (let e = 0; e < dyn.c.length; e++) { diag[dyn.c[e]] += dyn.cw[e]; rhs[dyn.c[e]] += dyn.cw[e] * dyn.ct[e]; }
  };
  const cg = (iters, tol) => {
    const r = new Float64Array(N), z = new Float64Array(N), p = new Float64Array(N), Ap = new Float64Array(N);
    Mx(y, Ap);
    let rz = 0;
    for (let i = 0; i < N; i++) { r[i] = rhs[i] - Ap[i]; z[i] = r[i] / diag[i]; p[i] = z[i]; rz += r[i] * z[i]; }
    let rr0 = 0; for (let i = 0; i < N; i++) rr0 += r[i] * r[i];
    const stop = tol * tol * Math.max(1, rr0);
    for (let it = 0; it < iters; it++) {
      Mx(p, Ap);
      let pAp = 0; for (let i = 0; i < N; i++) pAp += p[i] * Ap[i];
      if (pAp <= 0) break;
      const al = rz / pAp;
      // one fused pass: x/residual update, |r|^2, preconditioned residual and r.z (each sum keeps its index order)
      let rr = 0, rzn = 0;
      for (let i = 0; i < N; i++) {
        y[i] += al * p[i];
        const ri = r[i] - al * Ap[i];
        r[i] = ri; rr += ri * ri;
        const zi = ri / diag[i];
        z[i] = zi; rzn += ri * zi;
      }
      if (rr < stop) break;
      const be = rzn / rz; rz = rzn;
      for (let i = 0; i < N; i++) p[i] = z[i] + be * p[i];
    }
  };

  let rounds = 0, worstBefore = 0;
  for (let round = 0; round < 24; round++) {
    rounds = round + 1;
    const dyn2 = { a: [], b: [], d: [], w: [], c: [], ct: [], cw: [] };
    let viol = 0, worst = 0;
    const Wg = 4 * Math.pow(1.45, round);
    for (const w of ways) {
      for (let k = 0; k < w.n - 1; k++) {
        const a = w.v0 + k, b = a + 1, ds = w.arc[k + 1] - w.arc[k];
        const gk = w.grp.g;
        const lim = gk * ds * (round < 20 ? 0.93 : 0.97), d = y[b] - y[a];
        if (Math.abs(d) > gk * ds) viol++;
        worst = Math.max(worst, Math.abs(d) / ds);
        if (Math.abs(d) > lim) { dyn2.a.push(a); dyn2.b.push(b); dyn2.d.push(Math.sign(d) * lim); dyn2.w.push(Wg); }
      }
    }
    for (let v = 0; v < N; v++) if (y[v] > ub[v]) { dyn2.c.push(v); dyn2.ct.push(ub[v]); dyn2.cw.push(Wg * 2); }
    if (round === 0) worstBefore = worst;
    // keep earlier constraints that are still close to active: accumulate (monotone tightening)
    dyn = dyn2;
    buildSystem();
    cg(round < 3 ? 800 : 400, 1e-9);
    onProgress?.((round + 1) / 24);
    if (round > 5 && viol <= 3 && dyn.c.length === 0) break;
  }
  // final hard clamp of anything still above its clearance bound (tiny residuals)
  for (let v = 0; v < N; v++) if (y[v] > ub[v]) y[v] = ub[v];

  // Feeder roads join a major road AT ITS LEVEL: inside the major carriageway (plus a short blend) a lower-class
  // road takes the major road's height; beyond it the grade limit takes over again (slope-limiting sweeps from the
  // pinned nodes). The terrain is then cut/graded for the feeder, instead of the feeder being lifted above it.
  const FEED_EXTRA = 12;
  let nFeed = 0;
  for (let wi = 0; wi < ways.length; wi++) {
    const w = ways[wi];
    const pin = new Uint8Array(w.n);
    let any = false;
    for (let k = 0; k < w.n; k++) {
      const s = nearestSeg(w.xs[k], w.zs[k], wi, 16, (wj) => !(ways[wj].grp.g < w.grp.g));
      if (!s) continue;
      const m = ways[s.wi], hwM = m.w / 2;
      if (s.d > hwM + FEED_EXTRA) continue;
      const ym = y[m.v0 + s.k] * (1 - s.u) + y[m.v0 + s.k + 1] * s.u;
      const t = s.d <= hwM ? 1 : smooth(1 - (s.d - hwM) / FEED_EXTRA);
      const v = w.v0 + k;
      y[v] += (Math.min(ym, ub[v]) - y[v]) * t;
      if (t >= 0.999) { pin[k] = 1; any = true; nFeed++; }
    }
    if (!any) continue;
    // between two pinned nodes the road has to climb whatever the grade limit says: spread the unavoidable
    // excess evenly over the span instead of letting the sweeps below dump it as a step next to one pin
    const spread = new Float64Array(w.n).fill(1);
    let prev = -1;
    for (let k = 0; k < w.n; k++) {
      if (!pin[k]) continue;
      if (prev >= 0 && k - prev > 1) {
        const need = Math.abs(y[w.v0 + k] - y[w.v0 + prev]) / (w.arc[k] - w.arc[prev]);
        const f = need / (w.grp.g * 0.97);
        if (f > 1) for (let q = prev; q < k; q++) spread[q] = f * 1.02;
      }
      prev = k;
    }
    const lim = (k) => w.grp.g * (w.arc[k + 1] - w.arc[k]) * 0.97 * spread[k];
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 1; k < w.n; k++) if (!pin[k]) { const l = lim(k - 1), a0 = y[w.v0 + k - 1]; y[w.v0 + k] = clamp(y[w.v0 + k], a0 - l, a0 + l); }
      for (let k = w.n - 2; k >= 0; k--) if (!pin[k]) { const l = lim(k), a1 = y[w.v0 + k + 1]; y[w.v0 + k] = clamp(y[w.v0 + k], a1 - l, a1 + l); }
    }
  }
  for (let v = 0; v < N; v++) if (y[v] > ub[v]) y[v] = ub[v];

  // anchor residuals (how well bridge heads are met)
  const anchorRes = [];
  for (let t = 0; t < nT0; t++) if (vb[t] < 0 && wt[t] === W_TIE) anchorRes.push([+(y[va[t]] - tg[t]).toFixed(2), va[t], +tg[t].toFixed(1)]);
  anchorRes.sort((a, b) => Math.abs(b[0]) - Math.abs(a[0]));
  const anchorWorst = anchorRes.slice(0, 12).map(([d, v, tt]) => { const w = ways[wayOfNode[v]]; const k = v - w.v0; return [d, w.idx, w.name, Math.round(w.xs[k]), Math.round(w.zs[k]), tt]; });

  // ------------------------------------------------------------ statistics
  let worst = 0, over = 0, tot = 0;
  for (const w of ways) for (let k = 0; k < w.n - 1; k++) {
    const ds = w.arc[k + 1] - w.arc[k], g = Math.abs(y[w.v0 + k + 1] - y[w.v0 + k]) / ds;
    tot += ds; if (g > w.grp.g * 1.05) over += ds; worst = Math.max(worst, g);
  }

  // ------------------------------------------------------------ footpaths (after the roads, which stay untouched)
  let nPathWays = 0;
  {
    const pathAnchors = [];
    roadWays.forEach((r, idx) => {
      if (!(r.b > 0) || r.tu || !r.p || r.p.length < 4) return;
      const nm = classes[r.k].name;
      const bd = decks.get(idx);
      if (!PATH_CLASSES.has(nm) || !bd) return;
      const m = r.p.length / 2;
      pathAnchors.push({ x: r.p[0], z: r.p[1], y: bd.deck[0] - 0.16 }, { x: r.p[m * 2 - 2], z: r.p[m * 2 - 1], y: bd.deck[m - 1] - 0.16 });
    });
    const roadWayCount = ways.length;
    const pws = []; // {w, tgt, wk}
    let N2 = N;
    roadWays.forEach((r, idx) => {
      if (r.b > 0 || r.tu || !r.p || r.p.length < 4) return;
      const name = classes[r.k].name;
      const grp = PATH_GROUPS[name];
      if (!grp) return;
      const rs = resampleWay(r.p);
      if (!rs) return;
      const w = { idx, dual: false, isPath: true, sw: !!r.sw, name, grp, w: Math.min(8, roadWidthOf(r, classes[r.k], classes)), n: rs.n, v0: N2, xs: rs.xs, zs: rs.zs, arc: rs.arc, L: rs.L };
      N2 += rs.n;
      pws.push(w);
    });
    if (pws.length) {
      const yR = y; // road solution
      const nT = new Float64Array(N2), nY = new Float64Array(N2), nUb = new Float64Array(N2).fill(Infinity), nWon = new Int32Array(N2);
      nT.set(T); nY.set(yR); nUb.set(ub); nWon.set(wayOfNode);
      for (const w of pws) {
        const n = w.n;
        const tg = new Float64Array(n), pinW = new Float64Array(n), pinY = new Float64Array(n);
        for (let k = 0; k < n; k++) {
          const x = w.xs[k], z = w.zs[k];
          tg[k] = terrain.heightAt(x, z);
          // nearest road segment (wide search: the grid only registers segments with a 3 m margin per cell)
          let s = null;
          {
            const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
            let bd = 16;
            for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
              const arr = grid.get(gkey(ci + di, cj + dj));
              if (!arr) continue;
              for (const id of arr) {
                const [wi, kk] = segs[id], rw = ways[wi];
                const sx = rw.xs[kk + 1] - rw.xs[kk], sz = rw.zs[kk + 1] - rw.zs[kk], l2 = sx * sx + sz * sz;
                const u = l2 > 0 ? clamp(((x - rw.xs[kk]) * sx + (z - rw.zs[kk]) * sz) / l2, 0, 1) : 0;
                const dd = Math.hypot(rw.xs[kk] + sx * u - x, rw.zs[kk] + sz * u - z);
                if (dd < bd) { bd = dd; s = { wi, k: kk, u, d: dd }; }
              }
            }
          }
          if (s) {
            const m = ways[s.wi], hwM = m.w / 2;
            const reach = w.sw ? hwM + 5 : hwM + 3;
            if (s.d <= reach) {
              const t = s.d <= hwM + 0.5 ? 1 : smooth(1 - (s.d - hwM - 0.5) / (reach - hwM - 0.5));
              pinW[k] = (w.sw ? 400 : 120) * t;
              pinY[k] = yR[m.v0 + s.k] * (1 - s.u) + yR[m.v0 + s.k + 1] * s.u;
            }
          }
          if (k === 0 || k === n - 1) {
            let best = null, bd2 = TIE_R;
            for (const a of pathAnchors) { const d = Math.hypot(a.x - x, a.z - z); if (d < bd2) { bd2 = d; best = a; } }
            if (best) { pinW[k] = Math.max(pinW[k], 120); pinY[k] = best.y; }
          }
        }
        // clearance under bridges (same rule as for the roads)
        const ubw = new Float64Array(n).fill(Infinity);
        for (let k = 0; k < n; k++) {
          const x = w.xs[k], z = w.zs[k];
          const near = bGrid.get(Math.floor(x / BC) + "," + Math.floor(z / BC));
          if (!near) continue;
          for (const bi of near) {
            const b = bridgeSegs[bi];
            const sx = b.bx - b.ax, sz = b.bz - b.az, l2 = sx * sx + sz * sz;
            const u = l2 > 0 ? clamp(((x - b.ax) * sx + (z - b.az) * sz) / l2, 0, 1) : 0;
            const d = Math.hypot(b.ax + sx * u - x, b.az + sz * u - z);
            if (d > b.hw + 1.5) continue;
            if ((b.i <= 3 && Math.hypot(b.ex0 - x, b.ez0 - z) < 16) || (b.i >= b.m - 5 && Math.hypot(b.ex1 - x, b.ez1 - z) < 16)) continue;
            const yDeck = b.ya + (b.yb - b.ya) * u;
            if (tg[k] < yDeck - 3) ubw[k] = Math.min(ubw[k], yDeck - 3.2);
          }
        }
        const yw = solveChain(n, tg, w.grp.wt, pinW, pinY, ubw, (k) => w.grp.g * (w.arc[k + 1] - w.arc[k]));
        for (let k = 0; k < n; k++) { nT[w.v0 + k] = tg[k]; nY[w.v0 + k] = yw[k]; nUb[w.v0 + k] = ubw[k]; nWon[w.v0 + k] = ways.length; }
        ways.push(w);
      }
      N = N2; T = nT; y = nY; ub = nUb; wayOfNode = nWon;
      nPathWays = pws.length;
    }
  }

  // ------------------------------------------------------------ profile lookup + terrain grading
  const profileOf = (w) => (arcv) => {
    const k = clamp(Math.floor((arcv / w.L) * (w.n - 1)), 0, w.n - 2);
    const t = clamp((arcv - w.arc[k]) / ((w.arc[k + 1] - w.arc[k]) || 1), 0, 1);
    return y[w.v0 + k] * (1 - t) + y[w.v0 + k + 1] * t;
  };

  const profiles = new Map();
  for (const w of ways) profiles.set(w.idx, profileOf(w));

  const orig = new Float32Array(heights);
  const inf = new Float32Array(heights.length), sw = new Float32Array(heights.length), swy = new Float64Array(heights.length);
  for (const w of ways) {
    const prof = profileOf(w);
    const hw = w.isPath ? w.w / 2 + 1.5 : w.w / 2 + 7;
    for (let k = 0; k < w.n; k++) {
      const sx = w.xs[k], sz = w.zs[k], target = y[w.v0 + k];
      const dyAbs = Math.abs(target - T[w.v0 + k]);
      const blend = w.isPath ? Math.min(7, Math.max(3, 1.8 * dyAbs)) : Math.max(8, w.w / 2, 1.8 * dyAbs); // cut/fill side slopes scale with the height change
      const reach = hw + blend;
      const i0 = Math.max(0, Math.floor((sx - reach - x0) / stepX)), i1 = Math.min(NX - 1, Math.ceil((sx + reach - x0) / stepX));
      const j0 = Math.max(0, Math.floor((sz - reach - z0) / stepZ)), j1 = Math.min(NZ - 1, Math.ceil((sz + reach - z0) / stepZ));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(x0 + i * stepX - sx, z0 + j * stepZ - sz);
        if (d > reach) continue;
        const wgt = d <= hw ? 1 : smooth(1 - (d - hw) / blend);
        if (wgt <= 0) continue;
        const key = j * NX + i;
        // nearer roads dominate the node's target (two roads on a steep slope must not average)
        const wn = wgt / (1 + (d / 5) * (d / 5));
        sw[key] += wn; swy[key] += wn * (target - BED_T);
        if (wgt > inf[key]) inf[key] = wgt;
      }
    }
    void prof;
  }
  let graded = 0;
  for (let i = 0; i < heights.length; i++) {
    if (inf[i] <= 0) continue;
    const gy = swy[i] / sw[i], dy = clamp(gy - orig[i], -14, 12);
    heights[i] = orig[i] + dy * inf[i];
    graded++;
  }

  // Hard guarantee: no road surface may ever sit below the terrain. The road (centre line and edges,
  // every ~1.5 m) is sampled; wherever the bilinear terrain is above the designed surface the four
  // surrounding grid nodes are pushed down by the minimum-norm amount (projection), repeated until
  // all samples are satisfied. Last pass is a plain min-cap, so the result is always clip-free.
  const CAP_CLEAR = -0.08; // terrain may reach design + 0.08 (ribbon is drawn at design + 0.16..0.22)
  const sCell = [], sFx = [], sFz = [], sY = [];
  for (const w of ways) {
    const hwR = w.w / 2 + 0.4;
    for (let k = 0; k < w.n - 1; k++) {
      const ax = w.xs[k], az = w.zs[k], bx = w.xs[k + 1], bz = w.zs[k + 1];
      const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz) || 1;
      const nx_ = -dz / len, nz_ = dx / len;
      const ya = y[w.v0 + k], yb = y[w.v0 + k + 1];
      const steps = Math.max(1, Math.ceil(len / 1.5));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps, px = ax + dx * t, pz = az + dz * t, ymax = ya + (yb - ya) * t - CAP_CLEAR;
        for (let o = -2; o <= 2; o++) {
          const fi = (px + nx_ * hwR * (o / 2) - x0) / stepX, fj = (pz + nz_ * hwR * (o / 2) - z0) / stepZ;
          const i = Math.floor(fi), j = Math.floor(fj);
          if (i < 0 || j < 0 || i >= NX - 1 || j >= NZ - 1) continue;
          sCell.push(j * NX + i); sFx.push(fi - i); sFz.push(fj - j); sY.push(ymax);
        }
      }
    }
  }
  // Terrain must also stay clear of bridge decks: ground roads beside or below a bridge pull the terrain up
  // (embankment fill), and where the deck is lower than that fill the soil would stick through the lanes.
  // These samples are hard caps only (projection / min-cap); they never pull the terrain up.
  const nR = sY.length;
  const BRIDGE_CLEAR = 1.2, ABUT_FREE = 12;
  for (const b of bridgeSegs) {
    const dx = b.bx - b.ax, dz = b.bz - b.az, len = Math.hypot(dx, dz) || 1;
    const nx_ = -dz / len, nz_ = dx / len, hwB = b.hw + 1.5;
    const steps = Math.max(1, Math.ceil(len / 1.5));
    for (let q = 0; q <= steps; q++) {
      const t = q / steps, px = b.ax + dx * t, pz = b.az + dz * t;
      // clearance grows from 0.12 m at an abutment to BRIDGE_CLEAR 12 m inside the span
      const dEnd = Math.min(Math.hypot(px - b.ex0, pz - b.ez0), Math.hypot(px - b.ex1, pz - b.ez1));
      const ymax = b.ya + (b.yb - b.ya) * t - Math.min(BRIDGE_CLEAR, 0.12 + dEnd * ((BRIDGE_CLEAR - 0.12) / ABUT_FREE));
      for (let o = -2; o <= 2; o++) {
        const fi = (px + nx_ * hwB * (o / 2) - x0) / stepX, fj = (pz + nz_ * hwB * (o / 2) - z0) / stepZ;
        const i = Math.floor(fi), j = Math.floor(fj);
        if (i < 0 || j < 0 || i >= NX - 1 || j >= NZ - 1) continue;
        sCell.push(j * NX + i); sFx.push(fi - i); sFz.push(fj - j); sY.push(ymax);
      }
    }
  }
  const nS = sY.length;
  const before = new Float32Array(heights);
  // Least-squares fit of the terrain nodes to the road surface. A road with a constant cross level and
  // a constant slope is a plane, which the triangles represent exactly, so after this the terrain
  // under the road follows the road (steep or not) instead of the road needing an embankment skirt.
  // (Conflicts between two roads sharing a cell are compromised here; the pass below keeps it clip-free.)
  {
    const nodeId = new Int32Array(heights.length).fill(-1);
    const nodes = [];
    for (let s = 0; s < nR; s++) {
      const c = sCell[s];
      for (const k of [c, c + 1, c + NX, c + NX + 1]) if (nodeId[k] < 0) { nodeId[k] = nodes.length; nodes.push(k); }
    }
    const M = nodes.length;
    const sI = new Int32Array(nR * 4), sW = new Float32Array(nR * 4), sT = new Float32Array(nS);
    for (let s = 0; s < nR; s++) {
      const c = sCell[s], fx = sFx[s], fz = sFz[s], lo = fx + fz <= 1;
      sI[s * 4] = nodeId[c]; sI[s * 4 + 1] = nodeId[c + 1]; sI[s * 4 + 2] = nodeId[c + NX]; sI[s * 4 + 3] = nodeId[c + NX + 1];
      sW[s * 4] = lo ? 1 - fx - fz : 0; sW[s * 4 + 1] = lo ? fx : 1 - fz; sW[s * 4 + 2] = lo ? fz : 1 - fx; sW[s * 4 + 3] = lo ? 0 : fx + fz - 1;
      sT[s] = sY[s] + CAP_CLEAR - BED_T;
    }
    const MU = 1.0;
    const h0 = new Float64Array(M), h = new Float64Array(M), diag = new Float64Array(M).fill(MU);
    for (let n = 0; n < M; n++) h0[n] = h[n] = heights[nodes[n]];
    for (let s = 0; s < nR * 4; s++) diag[sI[s]] += sW[s] * sW[s];
    const apply = (v, out) => {
      for (let n = 0; n < M; n++) out[n] = MU * v[n];
      for (let s = 0; s < nR; s++) {
        const o = s * 4;
        const r = sW[o] * v[sI[o]] + sW[o + 1] * v[sI[o + 1]] + sW[o + 2] * v[sI[o + 2]] + sW[o + 3] * v[sI[o + 3]];
        out[sI[o]] += sW[o] * r; out[sI[o + 1]] += sW[o + 1] * r; out[sI[o + 2]] += sW[o + 2] * r; out[sI[o + 3]] += sW[o + 3] * r;
      }
    };
    const b = new Float64Array(M);
    for (let n = 0; n < M; n++) b[n] = MU * h0[n];
    for (let s = 0; s < nR; s++) { const o = s * 4, t = sT[s]; b[sI[o]] += sW[o] * t; b[sI[o + 1]] += sW[o + 1] * t; b[sI[o + 2]] += sW[o + 2] * t; b[sI[o + 3]] += sW[o + 3] * t; }
    const Ah = new Float64Array(M), r = new Float64Array(M), z = new Float64Array(M), pv = new Float64Array(M), Ap = new Float64Array(M);
    apply(h, Ah);
    let rz = 0;
    for (let n = 0; n < M; n++) { r[n] = b[n] - Ah[n]; z[n] = r[n] / diag[n]; pv[n] = z[n]; rz += r[n] * z[n]; }
    const rz0 = rz;
    for (let it = 0; it < 80 && rz > rz0 * 1e-8; it++) {
      apply(pv, Ap);
      let pAp = 0; for (let n = 0; n < M; n++) pAp += pv[n] * Ap[n];
      const al = rz / pAp; let rzn = 0;
      for (let n = 0; n < M; n++) { h[n] += al * pv[n]; r[n] -= al * Ap[n]; z[n] = r[n] / diag[n]; rzn += r[n] * z[n]; }
      const be = rzn / rz; rz = rzn;
      for (let n = 0; n < M; n++) pv[n] = z[n] + be * pv[n];
    }
    for (let n = 0; n < M; n++) heights[nodes[n]] = h[n];
  }
  for (let pass = 0; pass < 12; pass++) {
    let moved = 0;
    for (let s = 0; s < nS; s++) {
      const c = sCell[s], fx = sFx[s], fz = sFz[s];
      // same triangulation as terrain.heightAt: (a,b,c) below the anti-diagonal, (b,c,d) above
      const lo = fx + fz <= 1;
      const w00 = lo ? 1 - fx - fz : 0, w10 = lo ? fx : 1 - fz, w01 = lo ? fz : 1 - fx, w11 = lo ? 0 : fx + fz - 1;
      const h = heights[c] * w00 + heights[c + 1] * w10 + heights[c + NX] * w01 + heights[c + NX + 1] * w11;
      const ex = h - sY[s];
      if (ex <= 0) continue;
      const nrm = w00 * w00 + w10 * w10 + w01 * w01 + w11 * w11;
      const f = (ex * 1.02) / nrm;
      heights[c] -= f * w00; heights[c + 1] -= f * w10; heights[c + NX] -= f * w01; heights[c + NX + 1] -= f * w11;
      moved++;
    }
    if (!moved) break;
  }
  // safety net: anything still above its surface gets its nodes min-capped
  for (let s = 0; s < nS; s++) {
    const c = sCell[s], fx = sFx[s], fz = sFz[s];
    const lo = fx + fz <= 1;
    const h = lo ? heights[c] + (heights[c + 1] - heights[c]) * fx + (heights[c + NX] - heights[c]) * fz
      : heights[c + NX + 1] + (heights[c + NX] - heights[c + NX + 1]) * (1 - fx) + (heights[c + 1] - heights[c + NX + 1]) * (1 - fz);
    if (h > sY[s]) for (const k of (lo ? [c, c + 1, c + NX] : [c + 1, c + NX, c + NX + 1])) if (heights[k] > sY[s]) heights[k] = sY[s];
  }
  // ---------------------------------------------------------------- refined cells along the roads
  // The 13 m grid cannot hold two roads at different levels (or a steep road with a cross slope), which
  // is what forced embankment skirts. Cells touched by a road get S x S sub-cells whose heights are
  // fitted to the road surface (least squares, then clip-free projection). Sub-nodes on the border to
  // an unrefined cell stay on the coarse edge, so the mesh has no cracks.
  const S = FINE_S, S1 = S + 1;
  const refCell = new Uint8Array(NX * NZ);
  const markCell = (x, z) => {
    const i = Math.floor((x - x0) / stepX), j = Math.floor((z - z0) / stepZ);
    if (i >= 0 && j >= 0 && i < NX - 1 && j < NZ - 1) refCell[j * NX + i] = 1;
  };
  for (const w of ways) {
    const hwM = w.w / 2 + 4;
    for (let k = 0; k < w.n - 1; k++) {
      const ax = w.xs[k], az = w.zs[k], bx = w.xs[k + 1], bz = w.zs[k + 1];
      const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz) || 1, nx_ = -dz / len, nz_ = dx / len;
      const steps = Math.max(1, Math.ceil(len / 3));
      for (let s = 0; s <= steps; s++) {
        const px = ax + dx * (s / steps), pz = az + dz * (s / steps);
        markCell(px, pz); markCell(px + nx_ * hwM, pz + nz_ * hwM); markCell(px - nx_ * hwM, pz - nz_ * hwM);
      }
    }
  }
  for (let q = nR; q < nS; q++) refCell[sCell[q]] = 1; // bridge cap samples need their cells refined too
  const fineRef = new Int32Array(NX * NZ);
  let nFine = 0;
  let fineOut = null;
  for (let k = 0; k < refCell.length; k++) if (refCell[k]) fineRef[k] = ++nFine;
  if (nFine > 0) {
    const WF = (NX - 1) * S + 1, HF = (NZ - 1) * S + 1;
    const nodeId = new Int32Array(WF * HF).fill(-1);
    const nodeKey = [];
    const cellOf = (ci, cj) => (ci < 0 || cj < 0 || ci >= NX - 1 || cj >= NZ - 1 ? 0 : refCell[cj * NX + ci]);
    for (let cj = 0; cj < NZ - 1; cj++) for (let ci = 0; ci < NX - 1; ci++) {
      if (!refCell[cj * NX + ci]) continue;
      for (let b = 0; b <= S; b++) for (let a = 0; a <= S; a++) {
        const key = (cj * S + b) * WF + ci * S + a;
        if (nodeId[key] < 0) { nodeId[key] = nodeKey.length; nodeKey.push(key); }
      }
    }
    const M = nodeKey.length;
    const fH = new Float64Array(M), fH0 = new Float64Array(M), fixed = new Uint8Array(M);
    for (let n = 0; n < M; n++) {
      const key = nodeKey[n], FI = key % WF, FJ = (key - FI) / WF;
      fH[n] = fH0[n] = terrain.heightAt(x0 + (FI / S) * stepX, z0 + (FJ / S) * stepZ);
      const cis = FI % S === 0 ? [FI / S - 1, FI / S] : [Math.floor(FI / S)];
      const cjs = FJ % S === 0 ? [FJ / S - 1, FJ / S] : [Math.floor(FJ / S)];
      for (const cj of cjs) for (const ci of cis) {
        if (ci < 0 || cj < 0 || ci >= NX - 1 || cj >= NZ - 1) continue; // map edge: leave as is
        if (!refCell[cj * NX + ci]) fixed[n] = 1;
      }
    }
    // fine sample weights
    const fI = new Int32Array(nS * 4), fW = new Float32Array(nS * 4), fT = new Float32Array(nS);
    for (let s = 0; s < nS; s++) {
      const c = sCell[s], ci = c % NX, cj = (c - ci) / NX;
      let u = sFx[s] * S, v = sFz[s] * S, a = Math.min(S - 1, u | 0), b = Math.min(S - 1, v | 0);
      u -= a; v -= b;
      const k0 = (cj * S + b) * WF + ci * S + a, lo = u + v <= 1;
      fI[s * 4] = nodeId[k0]; fI[s * 4 + 1] = nodeId[k0 + 1]; fI[s * 4 + 2] = nodeId[k0 + WF]; fI[s * 4 + 3] = nodeId[k0 + WF + 1];
      fW[s * 4] = lo ? 1 - u - v : 0; fW[s * 4 + 1] = lo ? u : 1 - v; fW[s * 4 + 2] = lo ? v : 1 - u; fW[s * 4 + 3] = lo ? 0 : u + v - 1;
      fT[s] = sY[s] + CAP_CLEAR - BED_T;
    }
    // least squares over the free sub-nodes (fixed ones act as constants)
    const MU2 = 0.3;
    const diag = new Float64Array(M).fill(MU2);
    for (let s = 0; s < nR * 4; s++) diag[fI[s]] += fW[s] * fW[s];
    const applyF = (v, out) => {
      for (let n = 0; n < M; n++) out[n] = fixed[n] ? v[n] : MU2 * v[n];
      for (let s = 0; s < nR; s++) {
        const o = s * 4;
        let r = 0;
        for (let q = 0; q < 4; q++) { const n = fI[o + q]; if (!fixed[n]) r += fW[o + q] * v[n]; }
        for (let q = 0; q < 4; q++) { const n = fI[o + q]; if (!fixed[n]) out[n] += fW[o + q] * r; }
      }
    };
    const bb = new Float64Array(M);
    for (let n = 0; n < M; n++) bb[n] = fixed[n] ? fH[n] : MU2 * fH0[n];
    for (let s = 0; s < nR; s++) {
      const o = s * 4; let fixedPart = 0;
      for (let q = 0; q < 4; q++) if (fixed[fI[o + q]]) fixedPart += fW[o + q] * fH[fI[o + q]];
      const t = fT[s] - fixedPart;
      for (let q = 0; q < 4; q++) { const n = fI[o + q]; if (!fixed[n]) bb[n] += fW[o + q] * t; }
    }
    // (fixed nodes: identity rows, handled by zeroing their search direction)
    const dg = (n) => (fixed[n] ? 1 : diag[n]);
    const Ah = new Float64Array(M), r = new Float64Array(M), z = new Float64Array(M), pv = new Float64Array(M), Ap = new Float64Array(M);
    const hv = new Float64Array(fH);
    applyF(hv, Ah);
    let rz = 0;
    for (let n = 0; n < M; n++) { r[n] = fixed[n] ? 0 : bb[n] - Ah[n]; z[n] = r[n] / dg(n); pv[n] = z[n]; rz += r[n] * z[n]; }
    const rz0 = rz || 1;
    for (let it = 0; it < 120 && rz > rz0 * 1e-8; it++) {
      applyF(pv, Ap);
      let pAp = 0; for (let n = 0; n < M; n++) { if (fixed[n]) Ap[n] = 0; pAp += pv[n] * Ap[n]; }
      const al = rz / (pAp || 1); let rzn = 0;
      for (let n = 0; n < M; n++) { if (fixed[n]) continue; hv[n] += al * pv[n]; r[n] -= al * Ap[n]; z[n] = r[n] / dg(n); rzn += r[n] * z[n]; }
      const be = rzn / rz; rz = rzn;
      for (let n = 0; n < M; n++) pv[n] = fixed[n] ? 0 : z[n] + be * pv[n];
    }
    // never above the surface (projection on free nodes, then min-cap)
    const evalS = (s) => fW[s * 4] * hv[fI[s * 4]] + fW[s * 4 + 1] * hv[fI[s * 4 + 1]] + fW[s * 4 + 2] * hv[fI[s * 4 + 2]] + fW[s * 4 + 3] * hv[fI[s * 4 + 3]];
    for (let pass = 0; pass < 12; pass++) {
      let moved = 0;
      for (let s = 0; s < nS; s++) {
        const ex = evalS(s) - sY[s];
        if (ex <= 0) continue;
        const o = s * 4; let nrm = 0;
        for (let q = 0; q < 4; q++) if (!fixed[fI[o + q]]) nrm += fW[o + q] * fW[o + q];
        if (nrm < 1e-6) continue;
        const f = (ex * 1.02) / nrm;
        for (let q = 0; q < 4; q++) if (!fixed[fI[o + q]]) hv[fI[o + q]] -= f * fW[o + q];
        moved++;
      }
      if (!moved) break;
    }
    for (let s = 0; s < nS; s++) {
      if (evalS(s) > sY[s]) for (let q = 0; q < 4; q++) { const n = fI[s * 4 + q]; if (!fixed[n] && hv[n] > sY[s]) hv[n] = sY[s]; }
    }
    // store per cell
    const H = new Float32Array(nFine * S1 * S1);
    for (let cj = 0; cj < NZ - 1; cj++) for (let ci = 0; ci < NX - 1; ci++) {
      const r1 = fineRef[cj * NX + ci]; if (!r1) continue;
      for (let b = 0; b <= S; b++) for (let a = 0; a <= S; a++) H[(r1 - 1) * S1 * S1 + b * S1 + a] = hv[nodeId[(cj * S + b) * WF + ci * S + a]];
    }
    fineOut = { S, n: nFine, H };
  }
  let capped = 0;
  for (let i = 0; i < heights.length; i++) if (heights[i] < before[i] - 1e-4) capped++;

  const viols = [];
  for (const w of ways) for (let k = 0; k < w.n - 1; k++) {
    const ds = w.arc[k + 1] - w.arc[k], g = Math.abs(y[w.v0 + k + 1] - y[w.v0 + k]) / ds;
    if (g > w.grp.g * 1.15) viols.push([+g.toFixed(2), w.idx, w.name, Math.round(w.xs[k]), Math.round(w.zs[k]), +T[w.v0 + k].toFixed(1), +y[w.v0 + k].toFixed(1)]);
  }
  viols.sort((a, b) => b[0] - a[0]);
  const wayProfiles = ways.map((w) => ({ idx: w.idx, v0: w.v0, n: w.n, arc: w.arc, L: w.L }));
  return {
    pathWays: nPathWays, anchorWorst, viols: viols.slice(0, 25), ways: ways.length, nodes: N, ties: nTies, parallel: nPar,
    overlap: nOvl, anchors: nAnch, rounds, worstBefore, nFeed, worst, overFrac: over / tot, graded, capped,
    lotPlanes, lotNodes: nLot, fineCells: nFine, heights, fine: fineOut, fineRef: nFine > 0 ? fineRef : null, y, wayProfiles,
  };
}
