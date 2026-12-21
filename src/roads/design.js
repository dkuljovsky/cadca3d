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
// designRoads(terrain, city, { roadWays, decks, nRoad }) runs after smoothRoadBeds() and the
// bridge deck solve, before paintTerrain()/buildTerrainMesh().
import { PATH_CLASSES } from "./ribbons.js";

const DS = 5; // node spacing along a road, m
const W_TIE = 120; // junction / anchor tie weight
const TIE_R = 3.0; // an end this close to another road is a junction
const BED = 0.0;
const BED_T = 0.45; // terrain is graded this far below the designed road base (the ribbon sits on top)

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

export function designRoads(terrain, city, { roadWays, decks, nRoad }) {
  const { nx: NX, nz: NZ, x0, z0, stepX, stepZ, heights } = terrain;
  const classes = city.meta.roadClasses;
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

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
    ways.push({ idx, name, grp, w: Math.min(30, r.w || classes[r.k].width), n: n + 1, v0: N, xs, zs, arc, L });
    N += n + 1;
  });
  if (!ways.length) return null;

  const T = new Float64Array(N); // current terrain height at each node
  const wayOfNode = new Int32Array(N);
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
    const hw = Math.min(30, r.w || classes[r.k].width) / 2;
    const off = PATH_CLASSES.has(classes[r.k].name) ? 0.16 : 0.2;
    anchors.push({ x: r.p[0], z: r.p[1], y: bd.deck[0] - off - BED });
    anchors.push({ x: r.p[m * 2 - 2], z: r.p[m * 2 - 1], y: bd.deck[m - 1] - off - BED });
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
  const PAR_R = 10, W_PAR = 10;
  let nPar = 0;
  for (let wi = 0; wi < ways.length; wi++) {
    const w = ways[wi];
    for (let k = 1; k < w.n - 1; k++) {
      const x = w.xs[k], z = w.zs[k];
      const dx = w.xs[k + 1] - w.xs[k - 1], dz = w.zs[k + 1] - w.zs[k - 1], dl = Math.hypot(dx, dz) || 1;
      const s = nearestSeg(x, z, wi, PAR_R, (wj, kk) => {
        if (wj < wi) return true; // each pair once
        const o = ways[wj];
        const ox = o.xs[kk + 1] - o.xs[kk], oz = o.zs[kk + 1] - o.zs[kk], ol = Math.hypot(ox, oz) || 1;
        return Math.abs((dx * ox + dz * oz) / (dl * ol)) < 0.85;
      });
      if (!s) continue;
      const a = ways[s.wi].v0 + s.k;
      addTerm(w.v0 + k, 1, a, -(1 - s.u), a + 1, -s.u, 0, W_PAR);
      nPar++;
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
  const CLEAR = 6.2; // deck surface to road surface below
  const ub = new Float64Array(N).fill(Infinity);
  for (const w of ways) {
    for (let k = 0; k < w.n; k++) {
      const x = w.xs[k], z = w.zs[k];
      for (const b of bridgeSegs) {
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
  const y = Float64Array.from(T);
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
    for (let it = 0; it < iters; it++) {
      Mx(p, Ap);
      let pAp = 0; for (let i = 0; i < N; i++) pAp += p[i] * Ap[i];
      if (pAp <= 0) break;
      const al = rz / pAp;
      let rr = 0;
      for (let i = 0; i < N; i++) { y[i] += al * p[i]; r[i] -= al * Ap[i]; rr += r[i] * r[i]; }
      if (rr < tol * tol * Math.max(1, rr0)) break;
      let rzn = 0;
      for (let i = 0; i < N; i++) { z[i] = r[i] / diag[i]; rzn += r[i] * z[i]; }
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
        const lim = w.grp.g * ds * (round < 20 ? 0.93 : 0.97), d = y[b] - y[a];
        if (Math.abs(d) > w.grp.g * ds) viol++;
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
    if (round > 5 && viol <= 3 && dyn.c.length === 0) break;
  }
  // final hard clamp of anything still above its clearance bound (tiny residuals)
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
    const hw = w.w / 2 + 7;
    for (let k = 0; k < w.n; k++) {
      const sx = w.xs[k], sz = w.zs[k], target = y[w.v0 + k];
      const dyAbs = Math.abs(target - T[w.v0 + k]);
      const blend = Math.max(8, w.w / 2, 1.8 * dyAbs); // cut/fill side slopes scale with the height change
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
  const CAP_CLEAR = 0.15;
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
  const nS = sY.length;
  const before = new Float32Array(heights);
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
  let capped = 0;
  for (let i = 0; i < heights.length; i++) if (heights[i] < before[i] - 1e-4) capped++;

  // road ramps of the bridge solver are superseded by the designed approach
  let ramps = 0;
  for (const key of [...decks.ramps.keys()]) if (key < nRoad) { decks.ramps.delete(key); ramps++; }

  const viols = [];
  for (const w of ways) for (let k = 0; k < w.n - 1; k++) {
    const ds = w.arc[k + 1] - w.arc[k], g = Math.abs(y[w.v0 + k + 1] - y[w.v0 + k]) / ds;
    if (g > w.grp.g * 1.15) viols.push([+g.toFixed(2), w.idx, w.name, Math.round(w.xs[k]), Math.round(w.zs[k]), +T[w.v0 + k].toFixed(1), +y[w.v0 + k].toFixed(1)]);
  }
  viols.sort((a, b) => b[0] - a[0]);
  return { anchorWorst, viols: viols.slice(0, 25), ways: ways.length, nodes: N, ties: nTies, parallel: nPar, anchors: nAnch, rounds, worstBefore, worst, overFrac: over / tot, graded, rampsRemoved: ramps, capped, profile: (wayIdx) => profiles.get(wayIdx) || null };
}
