// Bridge decks and structure: a "taut string" height solve over chained
// bridge ways (terrain bounds, clearance over lower crossings, approach
// ramps), plus parapets, piers, underside and end caps.

import { frameAt } from "./ribbons.js";
import { createTimeSlicer } from "../coop.js";

// ------------------------------------------------------------------ bridges

const BRIDGE_STYLE = {
  major: {
    thick: 1.0,
    parapet: 1.0,
    edgeW: 0.32,
    pierT: 1.5,
    pierW: 3.2,
    spacing: 30,
    minPierLen: 16,
  },
  minor: {
    thick: 0.8,
    parapet: 0.95,
    edgeW: 0.3,
    pierT: 1.15,
    pierW: 2.4,
    spacing: 22,
    minPierLen: 14,
  },
  path: {
    thick: 0.42,
    parapet: 0.95,
    edgeW: 0.11,
    pierT: 0.7,
    pierW: 1.2,
    spacing: 20,
    minPierLen: 16,
  },
  rail: {
    thick: 0.95,
    parapet: 1.15,
    edgeW: 0.32,
    pierT: 1.6,
    pierW: 2.2,
    spacing: 22,
    minPierLen: 16,
  },
};

/** Typical half-width of the deck per kind (used to probe terrain beside the centreline and crossing extents). */
const BRIDGE_HALF_W = { major: 6, minor: 3.5, path: 1.5, rail: 2.5 };

/** Free height between the surface of the way below and the underside of the bridge above it. */
const CROSS_CLEAR = { path: 2.8, minor: 4.6, major: 5.0, rail: 5.4 };

/** Surface height of a ground road above raw terrain, incl. smoothing/clamp bumps (for crossings). */
const GROUND_TOP = 0.55;

const segIntersect = (ax, az, bx, bz, cx, cz, dx, dz) => {
  const d = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
  if (Math.abs(d) < 1e-9) return null;
  const t = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / d;
  const u = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / d;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u };
};

/**
 * Approach embankments ("ramps"): a short overpass whose ends are pinned to flat ground would have
 * to leap several metres within its own span to clear the road/railway below (tent-shaped deck,
 * 30 % grades). Real bridges stand on long embankments, so the road leading up to a bridge head may
 * rise too: up to RAMP_LEN metres of the approach road become free variables of the same solve.
 */
const RAMP_LEN = 130; // roads
const RAMP_LEN_RAIL = 260; // railways climb gently
const RAMP_LEN_MIN = 60;
/**
 * Without a pull, the taut string runs dead straight from the bridge head to the far end of the
 * ramp and bridges any valley in between with a 15 m tall embankment. A weak spring towards the
 * ground makes the approach road follow the hillside; it only matters where the road would
 * otherwise float far above the terrain (the terrain lower bound still wins).
 */
const RAMP_PULL = 0.12;

/**
 * Computes deck heights for every bridge way (original point order).
 * Returns Map<wayIndex, { deck: Float64Array, first, last, len, small }>, with an extra
 * `.ramps` Map<wayIndex, { y: Float64Array (NaN where the road stays on the ground), from, cut }>
 * for approach roads that climb an embankment (`from` = end of the way at the bridge head,
 * `cut` = vertex index where the road is back on the ground).
 *
 * All bridge ways form one graph, joined at shared nodes. OSM splits viaducts and
 * ramps into many ways, so a node where two or more *bridge* ways meet is a free
 * joint inside the structure; only nodes where a bridge meets a non-bridge way
 * (ground, tunnel) or just ends are pinned to the terrain, unless the bridge needs to climb
 * over something and the approach road can carry an embankment (see RAMP_LEN).
 * Heights are the solution of a "taut string" problem: as straight as possible between the
 * pinned ends, but
 *   - never below the terrain under/next to the deck (side hills, ridges), and
 *   - above every way it crosses that OSM puts on a lower level (`layer`/`bridge`):
 *     ground roads, or lower bridge decks, by a proper clearance.
 * It is solved with projected SOR on all vertices at once, then crests are rounded.
 *
 * `kindOf(i)`, `baseYOf(i)` and optional `halfWOf(i)` take the index of the way in `items`;
 * the half-width lets parallel bridge decks be matched by their actual footprints.
 */
export async function bridgeDecks(items, kindOf, baseYOf, terrain, halfWOf = null) {
  const slice = createTimeSlicer();
  const nItems = items.length;
  const isBridge = (it) => it.b > 0 && !it.tu;
  const keyOf = (x, z) => Math.round(x * 10) + "," + Math.round(z * 10);
  const endKey = (it, e) => {
    const p = it.p;
    return e === 0
      ? keyOf(p[0], p[1])
      : keyOf(p[p.length - 2], p[p.length - 1]);
  };

  // ---- ground ends per node (those pin the deck), tunnel mouths
  const groundEnds = new Set();
  const tunnelAt = new Set();
  const gAt = new Map(); // key -> [{ i, e }] for ground (non-tunnel) ways
  for (let i = 0; i < nItems; i++) {
    if ((i & 31) === 31) await slice();
    const it = items[i];
    if (isBridge(it)) continue;
    for (let e = 0; e < 2; e++) {
      const k = endKey(it, e);
      groundEnds.add(k);
      if (it.tu) tunnelAt.add(k);
      else {
        let a = gAt.get(k);
        if (!a) gAt.set(k, (a = []));
        a.push({ i, e });
      }
    }
  }

  // ---- variables (growable); bridge deck vertices, endpoints shared per node
  const pullW = [], // optional weak spring towards a target height (ground-following approach ramps)
    pullT = [];
  const nbr = [],
    yArr = [],
    anchoredArr = [],
    lbArr = [];
  const newVar = (y0 = 0) => {
    nbr.push([]);
    yArr.push(y0);
    anchoredArr.push(0);
    lbArr.push(-Infinity);
    pullW.push(0);
    pullT.push(0);
    return nbr.length - 1;
  };
  const link = (a, b, h) => {
    const w = 1 / Math.max(0.05, h);
    nbr[a].push(b, w);
    nbr[b].push(a, w);
  };
  const varOf = new Array(nItems).fill(null);
  const sOf = new Array(nItems).fill(null);
  const nodeVar = new Map();
  const nodeBase = new Map();
  const nodeBridgeEnds = new Map();
  const nodeWays = new Map();
  for (let i = 0; i < nItems; i++) {
    if ((i & 15) === 15) await slice();
    const it = items[i];
    if (!isBridge(it)) continue;
    const p = it.p,
      m = p.length / 2;
    const ids = new Int32Array(m);
    const s = new Float64Array(m);
    const base = baseYOf(i);
    for (let k = 0; k < m; k++) {
      const x = p[k * 2],
        z = p[k * 2 + 1];
      if (k === 0 || k === m - 1) {
        const key = keyOf(x, z);
        nodeBridgeEnds.set(key, (nodeBridgeEnds.get(key) || 0) + 1);
        let w = nodeWays.get(key);
        if (!w) nodeWays.set(key, (w = []));
        w.push(i);
        let v = nodeVar.get(key);
        if (v === undefined) {
          v = newVar(terrain.heightAt(x, z) + base);
          nodeVar.set(key, v);
          nodeBase.set(key, terrain.heightAt(x, z) + base);
        }
        ids[k] = v;
      } else {
        ids[k] = newVar();
      }
      if (k > 0) {
        const h = Math.hypot(x - p[k * 2 - 2], z - p[k * 2 - 1]);
        s[k] = s[k - 1] + h;
        link(ids[k - 1], ids[k], h);
      }
    }
    varOf[i] = ids;
    sOf[i] = s;
  }
  if (nodeVar.size === 0) {
    const empty = new Map();
    empty.ramps = new Map();
    empty.pathRamps = new Map();
    return empty;
  }

  // ---- crossings with ways on a lower level (geometry only)
  const CELL = 40;
  const grid = new Map();
  const allSegs = [];
  for (let i = 0; i < nItems; i++) {
    if ((i & 15) === 15) await slice();
    const it = items[i];
    if (it.tu) continue;
    const p = it.p;
    for (let k = 0; k < p.length / 2 - 1; k++) {
      const sg = {
        w: i,
        k,
        ax: p[k * 2],
        az: p[k * 2 + 1],
        bx: p[k * 2 + 2],
        bz: p[k * 2 + 3],
      };
      allSegs.push(sg);
      const cx0 = Math.floor(Math.min(sg.ax, sg.bx) / CELL),
        cx1 = Math.floor(Math.max(sg.ax, sg.bx) / CELL);
      const cz0 = Math.floor(Math.min(sg.az, sg.bz) / CELL),
        cz1 = Math.floor(Math.max(sg.az, sg.bz) / CELL);
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cx + "," + cz;
          let a = grid.get(key);
          if (!a) grid.set(key, (a = []));
          a.push(sg);
        }
      }
    }
  }
  const rawCross = [];
  const seen = new Set();
  let segCount = 0;
  for (const A of allSegs) {
    if ((segCount++ & 7) === 0) await slice();
    const ita = items[A.w];
    if (!isBridge(ita)) continue;
    const sA = sOf[A.w],
      LA = sA[sA.length - 1];
    const levelA = ita.b;
    const cx0 = Math.floor(Math.min(A.ax, A.bx) / CELL),
      cx1 = Math.floor(Math.max(A.ax, A.bx) / CELL);
    const cz0 = Math.floor(Math.min(A.az, A.bz) / CELL),
      cz1 = Math.floor(Math.max(A.az, A.bz) / CELL);
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const cell = grid.get(cx + "," + cz);
        if (!cell) continue;
        for (const X of cell) {
          if (X.w === A.w) continue;
          const itx = items[X.w];
          const levelX = isBridge(itx) ? itx.b : 0;
          if (levelX >= levelA) continue;
          const id = A.w + ":" + A.k + ":" + X.w + ":" + X.k;
          if (seen.has(id)) continue;
          const hit = segIntersect(
            A.ax,
            A.az,
            A.bx,
            A.bz,
            X.ax,
            X.az,
            X.bx,
            X.bz,
          );
          if (!hit) continue;
          seen.add(id);
          const cxp = A.ax + (A.bx - A.ax) * hit.t,
            czp = A.az + (A.bz - A.az) * hit.t;
          const px = itx.p; // junctions (shared nodes) are not crossings
          if (Math.hypot(cxp - px[0], czp - px[1]) < 2.5) continue;
          if (
            Math.hypot(cxp - px[px.length - 2], czp - px[px.length - 1]) < 2.5
          )
            continue;
          const sc = sA[A.k] + (sA[A.k + 1] - sA[A.k]) * hit.t;
          if (sc < 3 || sc > LA - 3) continue;
          const kindX = kindOf(X.w),
            kindA = kindOf(A.w);
          const dxA = A.bx - A.ax,
            dzA = A.bz - A.az,
            dxX = X.bx - X.ax,
            dzX = X.bz - X.az;
          const sin =
            Math.abs(dxA * dzX - dzA * dxX) /
            (Math.hypot(dxA, dzA) * Math.hypot(dxX, dzX) || 1);
          rawCross.push({
            A: A.w,
            k: A.k,
            X: X.w,
            xk: X.k,
            u: hit.u,
            sc,
            levelX,
            ext: Math.min(
              25,
              Math.max(
                3,
                ((BRIDGE_HALF_W[kindX] || 3.5) + 2) / Math.max(0.25, sin),
              ),
            ),
            off:
              (CROSS_CLEAR[kindX] || 4.6) +
              (BRIDGE_STYLE[kindA] || BRIDGE_STYLE.minor).thick,
            ground:
              levelX === 0 ? terrain.heightAt(cxp, czp) + GROUND_TOP : null,
          });
        }
      }
    }
  }

  // ---- which bridge structures need to climb (connected via free joints)
  const parent = Array.from({ length: nItems }, (_, i) => i);
  const find = (a) => {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]];
    return a;
  };
  for (const [key, ways] of nodeWays) {
    if (nodeBridgeEnds.get(key) < 2) continue;
    for (let q = 1; q < ways.length; q++) parent[find(ways[q])] = find(ways[0]);
  }
  const climbing = new Set(rawCross.map((c) => find(c.A)));

  // ---- approach ramps at the pinned heads of climbing structures
  const sameClass = (j, rail) => {
    const k = kindOf(j);
    return rail ? k === "rail" : k === "minor" || k === "major";
  };
  const rampWays = new Map(); // way -> { ids, from, cut }
  const rampedHeads = new Set();
  const rampLb = (v, p, k, m, kind, base) => {
    const f = frameAt(p, k, m),
      hw = (BRIDGE_HALF_W[kind] || 3.5) * 0.7;
    const need =
      Math.max(
        terrain.heightAt(f.x, f.z),
        terrain.heightAt(f.x + f.nx * hw, f.z + f.nz * hw),
        terrain.heightAt(f.x - f.nx * hw, f.z - f.nz * hw),
      ) + base;
    if (need > lbArr[v]) lbArr[v] = need;
  };
  const walkRamp = (i, e, nearVar, remaining, rail) => {
    if (rampWays.has(i)) return;
    const it = items[i],
      p = it.p,
      m = p.length / 2,
      base = baseYOf(i),
      kind = kindOf(i);
    const ids = new Int32Array(m).fill(-1);
    const order = [];
    for (let q = 0; q < m; q++) order.push(e === 0 ? q : m - 1 - q);
    ids[order[0]] = nearVar;
    rampLb(nearVar, p, order[0], m, kind, base);
    const entry = { ids, from: e, cut: order[m - 1] };
    rampWays.set(i, entry);
    let arc = 0,
      prev = nearVar;
    for (let q = 1; q < m; q++) {
      const k = order[q],
        kp = order[q - 1];
      const h = Math.hypot(p[k * 2] - p[kp * 2], p[k * 2 + 1] - p[kp * 2 + 1]);
      arc += h;
      const gy = terrain.heightAt(p[k * 2], p[k * 2 + 1]) + base;
      if (q === m - 1) {
        // this ground way runs into the head of another bridge: join the two (one embankment between them)
        const farKey = endKey(it, 1 - e);
        const hv = nodeVar.get(farKey);
        if (
          hv !== undefined &&
          nodeBridgeEnds.get(farKey) === 1 &&
          !tunnelAt.has(farKey) &&
          !rampedHeads.has(farKey)
        ) {
          ids[k] = hv;
          link(prev, hv, h);
          rampLb(hv, p, k, m, kind, base);
          entry.cut = k;
          rampedHeads.add(farKey);
          for (const g of (gAt.get(farKey) || []).filter(
            (g) => sameClass(g.i, rail) && g.i !== i,
          )) {
            walkRamp(
              g.i,
              g.e,
              hv,
              remaining > RAMP_LEN_MIN ? remaining : RAMP_LEN,
              rail,
            );
          }
          return;
        }
      }
      const v = newVar(gy);
      pullW[v] = RAMP_PULL;
      pullT[v] = gy;
      ids[k] = v;
      link(prev, v, h);
      prev = v;
      if (arc >= remaining) {
        anchoredArr[v] = 1;
        entry.cut = k;
        return;
      }
      if (q === m - 1) {
        // far end of this way: carry on through a plain two-way node, otherwise back on the ground here
        const farKey = endKey(it, 1 - e);
        const nxt = (gAt.get(farKey) || []).filter((g) => sameClass(g.i, rail));
        const other =
          nxt.length === 2 &&
          !nodeBridgeEnds.has(farKey) &&
          !tunnelAt.has(farKey)
            ? nxt.find((g) => g.i !== i)
            : null;
        if (other && !rampWays.has(other.i)) {
          rampLb(v, p, k, m, kind, base);
          walkRamp(other.i, other.e, v, remaining - arc, rail);
          return;
        }
        anchoredArr[v] = 1;
        entry.cut = k;
        return;
      }
      rampLb(v, p, k, m, kind, base);
    }
  };
  for (let i = 0; i < nItems; i++) {
    if ((i & 7) === 7) await slice();
    if (!varOf[i] || !climbing.has(find(i)) || kindOf(i) === "path") continue;
    const rail = kindOf(i) === "rail";
    for (let e = 0; e < 2; e++) {
      const key = endKey(items[i], e);
      if (
        nodeBridgeEnds.get(key) !== 1 ||
        rampedHeads.has(key) ||
        tunnelAt.has(key)
      )
        continue;
      const list = (gAt.get(key) || []).filter((g) => sameClass(g.i, rail));
      if (list.length < 1 || list.length > 2) continue;
      rampedHeads.add(key);
      for (const g of list) {
        if (rampWays.has(g.i)) continue; // already carries (or joins) another head's embankment
        walkRamp(
          g.i,
          g.e,
          nodeVar.get(key),
          rail ? RAMP_LEN_RAIL : RAMP_LEN,
          rail,
        );
      }
    }
  }

  // ---- pin the remaining heads to the terrain; set terrain lower bounds on the deck
  for (const [key, v] of nodeVar) {
    if (rampedHeads.has(key)) continue;
    if (groundEnds.has(key) || nodeBridgeEnds.get(key) < 2) {
      anchoredArr[v] = 1;
      yArr[v] = nodeBase.get(key);
    }
  }
  for (let i = 0; i < nItems; i++) {
    await slice();
    const ids = varOf[i];
    if (!ids) continue;
    const p = items[i].p,
      m = ids.length,
      s = sOf[i],
      L = s[m - 1];
    const kind = kindOf(i),
      base = baseYOf(i);
    const hw = (BRIDGE_HALF_W[kind] || 3.5) * 0.7;
    const taper = Math.min(8, L * 0.25); // abutments: first/last metres at a pinned end may sink into the bank
    const startPinned = anchoredArr[ids[0]],
      endPinned = anchoredArr[ids[m - 1]];
    for (let k = 0; k < m; k++) {
      const v = ids[k];
      if (anchoredArr[v]) continue;
      if ((startPinned && s[k] < taper) || (endPinned && s[k] > L - taper))
        continue;
      const f = frameAt(p, k, m);
      const gmax = Math.max(
        terrain.heightAt(f.x, f.z),
        terrain.heightAt(f.x + f.nx * hw, f.z + f.nz * hw),
        terrain.heightAt(f.x - f.nx * hw, f.z - f.nz * hw),
      );
      // A deck spans between its abutments: it must not sag into a
      // riverbed/valley the terrain dips into mid-span (water crossings
      // have no crossing way below to enforce clearance).
      const chord = yArr[ids[0]] + (yArr[ids[m - 1]] - yArr[ids[0]]) * (L > 0 ? s[k] / L : 0);
      const need = Math.max(gmax + 0.12, chord - 0.2);
      if (need > lbArr[v]) lbArr[v] = need;
      if (yArr[v] < need) yArr[v] = need;
    }
  }

  // ---- crossing constraints on vertices
  const crossings = [];
  const ABUT = 12;
  let crossCount = 0;
  for (const c of rawCross) {
    if ((crossCount++ & 31) === 0) await slice();
    const idsA = varOf[c.A],
      mA = idsA.length,
      sA = sOf[c.A],
      LA = sA[mA - 1];
    if (
      (anchoredArr[idsA[0]] && c.sc < ABUT) ||
      (anchoredArr[idsA[mA - 1]] && c.sc > LA - ABUT)
    )
      continue; // at a pinned abutment: no clearance to enforce
    const lo = anchoredArr[idsA[0]] ? 6 : -Infinity,
      hi = anchoredArr[idsA[mA - 1]] ? LA - 6 : Infinity;
    const vars = [];
    for (let k = 0; k < mA; k++) {
      if (
        (Math.abs(sA[k] - c.sc) <= c.ext || k === c.k || k === c.k + 1) &&
        sA[k] >= lo &&
        sA[k] <= hi
      )
        vars.push(idsA[k]);
    }
    // the partner below is a bridge deck, or a ground road that climbs an embankment itself: use its solved height
    const idsX = varOf[c.X] || (rampWays.get(c.X) && rampWays.get(c.X).ids);
    if (idsX && idsX[c.xk] >= 0 && idsX[c.xk + 1] >= 0) {
      crossings.push({
        vars,
        off: c.off,
        ground: c.ground,
        x0: idsX[c.xk],
        x1: idsX[c.xk + 1],
        u: c.u,
      });
    } else
      crossings.push({
        vars,
        off: c.off,
        ground: c.ground,
        x0: -1,
        x1: -1,
        u: 0,
      });
  }

  // ---- projected SOR: taut string over the obstacles
  // Bridge-over-bridge clearances use the *previous pass's* heights of the lower deck.
  // (Solving them simultaneously can run away, because the upper deck pulls the lower one
  // up through shared joints.) Pass 0 only sees ground; each later pass lifts the upper decks
  // above the lower decks as they came out of the last pass. A few passes settle it.
  const nv = nbr.length;
  const y = Float64Array.from(yArr);
  const anchored = Uint8Array.from(anchoredArr);
  const lb = Float64Array.from(lbArr);
  const free = [];
  for (let v = 0; v < nv; v++) if (!anchored[v]) free.push(v);
  const OMEGA = 1.7,
    PASSES = 4;
  const need = new Float64Array(crossings.length);
  let yLow = null;
  const relax = (v, w) => {
    const nb = nbr[v];
    let sw = pullW[v],
      sy = pullW[v] * pullT[v];
    for (let q = 0; q < nb.length; q += 2) {
      sw += nb[q + 1];
      sy += nb[q + 1] * y[nb[q]];
    }
    return sw === 0 ? y[v] : y[v] + w * (sy / sw - y[v]);
  };
  for (let pass = 0; pass < PASSES; pass++) {
    await slice();
    for (let c = 0; c < crossings.length; c++) {
      const cr = crossings[c];
      let nd = cr.ground !== null ? cr.ground + cr.off : -Infinity;
      if (cr.x0 >= 0 && yLow)
        nd = Math.max(
          nd,
          yLow[cr.x0] + (yLow[cr.x1] - yLow[cr.x0]) * cr.u + cr.off,
        );
      need[c] = nd;
    }
    const lbc = Float64Array.from(lb); // terrain bound + clearance over what is below
    for (let c = 0; c < crossings.length; c++) {
      const nd = need[c],
        vs = crossings[c].vars;
      for (let q = 0; q < vs.length; q++) if (nd > lbc[vs[q]]) lbc[vs[q]] = nd;
    }
    for (let a = 0; a < free.length; a++)
      if (y[free[a]] < lbc[free[a]]) y[free[a]] = lbc[free[a]];
    for (let iter = 0; iter < 4000; iter++) {
      let maxd = 0;
      for (let a = 0; a < free.length; a++) {
        const v = free[a];
        let ny = relax(v, OMEGA);
        if (ny < lbc[v]) ny = lbc[v];
        const d = Math.abs(ny - y[v]);
        if (d > maxd) maxd = d;
        y[v] = ny;
      }
      if (maxd < 0.002) break;
      if ((iter & 1) === 1) await slice();
    }
    // round the crests (the string has sharp kinks where it rests on an obstacle); never below the bounds
    for (let r = 0; r < 6; r++) {
      await slice();
      for (let a = 0; a < free.length; a++) {
        const v = free[a];
        const ny = relax(v, 0.5);
        y[v] = ny < lbc[v] ? lbc[v] : ny;
      }
    }
    yLow = Float64Array.from(y);
  }

  // Parallel bridges (road + pedestrian side by side) are one structure
  // in reality and share a deck level; solved independently the path
  // deck settles lower. Raise path deck vertices to the neighbouring
  // road/rail deck height, then smooth along the way.
  const sharedPath = new Uint8Array(nItems);
  {
    const pts = [];
    for (let i = 0; i < nItems; i++) {
      const ids = varOf[i];
      if (!ids) continue;
      const p = items[i].p,
        m = ids.length;
      for (let k = 0; k < m; k++) {
        const f = frameAt(p, k, m);
        pts.push({
          w: i,
          v: ids[k],
          x: p[k * 2],
          z: p[k * 2 + 1],
          tx: f.nz,
          tz: -f.nx,
          layer: items[i].b,
          kind: kindOf(i),
        });
      }
    }
    const PC = 16, pGrid = new Map();
    for (const q of pts) {
      const key = Math.floor(q.x / PC) + "," + Math.floor(q.z / PC);
      let a = pGrid.get(key);
      if (!a) pGrid.set(key, (a = []));
      a.push(q);
    }
    // Road bridges that split at a shared node into the same route (`ref`) and run side by side
    // must share that deck's level; otherwise their overlapping ribbons settle at different
    // heights and show a step. Skip end-to-end continuations leaving the node in opposite
    // directions, and only lift a way fully covered by the other's footprint.
    const sameRoute = new Map(); // pair key -> strongest outward-direction dot at the shared node
    for (const [key, waysAt] of nodeWays) {
      if (waysAt.length < 2) continue;
      const dirs = [];
      for (const i of waysAt) {
        const it = items[i], p = it.p, m = p.length / 2;
        for (let e = 0; e < 2; e++) {
          if (endKey(it, e) !== key) continue;
          const k = e === 0 ? 0 : m - 1, o = e === 0 ? 1 : m - 2;
          const dx = p[o * 2] - p[k * 2], dz = p[o * 2 + 1] - p[k * 2 + 1];
          const l = Math.hypot(dx, dz) || 1;
          dirs.push({ i, ox: dx / l, oz: dz / l });
        }
      }
      for (let a = 0; a < dirs.length; a++)
        for (let b = a + 1; b < dirs.length; b++) {
          const ia = dirs[a].i, ib = dirs[b].i;
          if (ia === ib) continue;
          const dot = dirs[a].ox * dirs[b].ox + dirs[a].oz * dirs[b].oz;
          if (dot < 0.3) continue;
          if (kindOf(ia) === "path" || kindOf(ib) === "path" || kindOf(ia) === "rail" || kindOf(ib) === "rail") continue;
          if (items[ia].b !== items[ib].b) continue;
          const ref = items[ia].ref;
          if (!ref || ref !== items[ib].ref) continue;
          const lo = Math.min(ia, ib), hi = Math.max(ia, ib);
          const pk = lo + ":" + hi;
          if (!sameRoute.has(pk) || dot > sameRoute.get(pk)) sameRoute.set(pk, dot);
        }
    }
    const halfW = (i) => (halfWOf ? halfWOf(i) : BRIDGE_HALF_W[kindOf(i)] || 3.5);
    const y0 = Float64Array.from(y);
    const projectToWay = (x, z, o) => {
      const p = items[o].p, ids = varOf[o];
      let best = Infinity, h = 0;
      for (let k = 0; k + 1 < ids.length; k++) {
        const ax = p[k * 2], az = p[k * 2 + 1], bx = p[k * 2 + 2], bz = p[k * 2 + 3];
        const sx = bx - ax, sz = bz - az, l2 = sx * sx + sz * sz || 1;
        let t = ((x - ax) * sx + (z - az) * sz) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(ax + sx * t - x, az + sz * t - z);
        if (d < best) {
          best = d;
          h = y0[ids[k]] + (y0[ids[k + 1]] - y0[ids[k]]) * t;
        }
      }
      return { d: best, h };
    };
    const coveredBy = (i, o) => {
      const p = items[i].p, lim = halfW(i) + halfW(o);
      for (let k = 0; k < p.length / 2; k++)
        if (projectToWay(p[k * 2], p[k * 2 + 1], o).d >= lim) return false;
      return true;
    };
    for (const pk of sameRoute.keys()) {
      const [a, b] = pk.split(":").map(Number);
      const lift = (i, o) => {
        const p = items[i].p, ids = varOf[i];
        for (let k = 0; k < p.length / 2; k++) {
          const v = ids[k];
          if (anchored[v]) continue;
          const up = projectToWay(p[k * 2], p[k * 2 + 1], o).h;
          if (up > y[v] + 1e-6) y[v] = up;
        }
      };
      if (coveredBy(a, b)) lift(a, b);
      if (coveredBy(b, a)) lift(b, a);
    }
    // Road bridges that run side by side on the same OSM level (opposite one-way ramps, say) are one
    // structure even without a shared node: their footprints touch, so they must share a deck level.
    {
      const tied = new Set();
      for (const q of pts) {
        if (q.kind === "path" || q.kind === "rail" || anchored[q.v]) continue;
        const cx = Math.floor(q.x / PC), cz = Math.floor(q.z / PC);
        let best = y[q.v];
        for (let dz = -1; dz <= 1; dz++)
          for (let dx = -1; dx <= 1; dx++)
            for (const o of pGrid.get(cx + dx + "," + (cz + dz)) || []) {
              if (o.w === q.w || o.kind === "path" || o.kind === "rail" || o.layer !== q.layer) continue;
              if (Math.abs(o.tx * q.tx + o.tz * q.tz) < 0.9) continue;
              if (Math.hypot(o.x - q.x, o.z - q.z) > halfW(q.w) + halfW(o.w) + 1) continue;
              if (y[o.v] > best) best = y[o.v];
              tied.add(q.w);
            }
        y[q.v] = best;
      }
      // smooth the raised ways along their length so the lift has no steps
      for (const i of tied) {
        const ids = varOf[i];
        for (let pass = 0; pass < 8; pass++) {
          const orig = Array.from(ids, (v) => y[v]);
          for (let k = 1; k < ids.length - 1; k++)
            if (!anchored[ids[k]] && orig[k] >= y0[ids[k]]) y[ids[k]] = Math.max(y0[ids[k]], (orig[k - 1] + orig[k] * 2 + orig[k + 1]) / 4);
        }
      }
    }
    for (const q of pts) {
      if (q.kind !== "path" || anchored[q.v]) continue;
      let best = y[q.v], tied = false;
      const cx = Math.floor(q.x / PC), cz = Math.floor(q.z / PC);
      for (let dz = -1; dz <= 1; dz++)
        for (let dx = -1; dx <= 1; dx++)
          for (const o of pGrid.get(cx + dx + "," + (cz + dz)) || []) {
            if (o.w === q.w || o.kind === "path") continue;
            // Only share a deck with a bridge on the same OSM level that runs
            // alongside this path. A footbridge crossing under a higher
            // viaduct (different layer, crossing angle) must stay below it.
            if (o.layer !== q.layer) continue;
            if (Math.abs(o.tx * q.tx + o.tz * q.tz) < 0.7) continue;
            if (Math.hypot(o.x - q.x, o.z - q.z) > 14) continue;
            tied = true;
            if (y[o.v] > best) best = y[o.v];
          }
      if (tied) sharedPath[q.w] = 1;
      y[q.v] = best;
    }
    // smooth path decks along their way so the raise has no steps
    for (let i = 0; i < nItems; i++) {
      const ids = varOf[i];
      if (!ids || kindOf(i) !== "path") continue;
      const orig = ids.map((v) => y[v]);
      for (let k = 1; k < ids.length - 1; k++)
        if (!anchored[ids[k]])
          y[ids[k]] = (orig[k - 1] + orig[k] * 2 + orig[k + 1]) / 4;
    }
  }

  // Footbridges are flat decks with ramps/stairs at the ends, but the
  // taut-string solve gives them a sagging/tent profile between the
  // clearance points over road and rail. Flatten path decks to a
  // plateau at their high point, ramping down only near pinned ends.
  for (let i = 0; i < nItems; i++) {
    const ids = varOf[i];
    if (!ids || kindOf(i) !== "path" || sharedPath[i]) continue;
    const m = ids.length, sArr = sOf[i], L = sArr[m - 1];
    if (L < 15) continue;
    const it = items[i];
    const hasSteps = (key) =>
      (gAt.get(key) || []).some((g) => items[g.i].isSteps);
    const liftStart = hasSteps(endKey(it, 0));
    const liftEnd = hasSteps(endKey(it, 1));
    // Array.from: Int32Array.map() would truncate the solved heights to ints.
    const sorted = Array.from(ids, (v) => y[v]).sort((a, b) => a - b);
    if (liftStart && liftEnd) {
      // Stair-connected footbridge: one flat deck at the highest solved point;
      // the adjoining stairs carry the climb down to the ground.
      const plateau = sorted[sorted.length - 1];
      for (let k = 0; k < m; k++) y[ids[k]] = Math.max(y[ids[k]], plateau);
      continue;
    }
    const plateau = sorted[Math.floor(sorted.length * 0.9)];
    const ramp = Math.min(9, L * 0.22);
    for (let k = 0; k < m; k++) {
      if (anchored[ids[k]]) continue;
      const dEnd = Math.min(sArr[k], L - sArr[k]);
      const t = Math.min(1, dEnd / ramp);
      const ease = t * t * (3 - 2 * t);
      y[ids[k]] = Math.max(y[ids[k]], y[ids[k]] + (plateau - y[ids[k]]) * ease);
    }
  }

  // Footbridge stairs: the flat deck ends above the terrain, so the attached
  // steps have to climb from the ground up to the deck head. Built as a
  // separate ramp map because designRoads() clears the road ramp map.
  const pathRamps = new Map();
  for (let i = 0; i < nItems; i++) {
    const ids = varOf[i];
    if (!ids || kindOf(i) !== "path") continue;
    const it = items[i], p = it.p, m = ids.length;
    for (let e = 0; e < 2; e++) {
      const key = endKey(it, e);
      const headIdx = e === 0 ? 0 : m - 1;
      const headY = y[ids[headIdx]];
      const hx = p[headIdx * 2], hz = p[headIdx * 2 + 1];
      if (headY - (terrain.heightAt(hx, hz) + baseYOf(i)) < 0.3) continue;
      for (const g of gAt.get(key) || []) {
        if (!items[g.i].isSteps || pathRamps.has(g.i)) continue;
        const gp = items[g.i].p, gm = gp.length / 2, base = baseYOf(g.i);
        const order = [];
        for (let q = 0; q < gm; q++) order.push(g.e === 0 ? q : gm - 1 - q);
        const far = order[gm - 1];
        const farY = terrain.heightAt(gp[far * 2], gp[far * 2 + 1]) + base;
        const yy = new Float64Array(gm);
        let arc = 0, total = 0;
        const seg = new Float64Array(gm);
        for (let q = 1; q < gm; q++) {
          const a = order[q - 1], b = order[q];
          const h = Math.hypot(
            gp[b * 2] - gp[a * 2],
            gp[b * 2 + 1] - gp[a * 2 + 1],
          );
          seg[q] = h;
          total += h;
        }
        yy[order[0]] = headY;
        for (let q = 1; q < gm; q++) {
          arc += seg[q];
          const t = total > 0 ? arc / total : 1;
          yy[order[q]] = headY + (farY - headY) * t;
        }
        pathRamps.set(g.i, { y: yy, from: g.e, cut: far });
      }
    }
  }

  // ---- result per way
  const result = new Map();
  for (let i = 0; i < nItems; i++) {
    if ((i & 31) === 31) await slice();
    const ids = varOf[i];
    if (!ids) continue;
    const it = items[i],
      m = ids.length;
    const deck = new Float64Array(m);
    for (let k = 0; k < m; k++) deck[k] = y[ids[k]];
    const len = sOf[i][m - 1];
    const startFree = nodeBridgeEnds.get(endKey(it, 0)) >= 2;
    const endFree = nodeBridgeEnds.get(endKey(it, 1)) >= 2;
    const kind = kindOf(i);
    const isMajor = kind === "major" || kind === "rail";
    const small = it.b <= 1 && len < 35 && !isMajor && !startFree && !endFree;
    result.set(i, { deck, first: !startFree, last: !endFree, len, small });
  }
  const approaches = new Map(); // ground way -> [{ from, y, cut }]
  const addApproach = (i, from, yv, cut) => {
    let a = approaches.get(i);
    if (!a) approaches.set(i, (a = []));
    if (a.some((q) => q.from === from)) return;
    a.push({ from, y: yv, cut });
  };
  // Dual carriageways (a few metres apart) are solved as independent strings and can settle at
  // quite different heights on a hillside, so their embankments cut through each other. Blend
  // the heights of ramp vertices that lie next to a vertex of another ramp.
  const rampPts = [];
  for (const [i, r] of rampWays) {
    const p = items[i].p;
    for (let k = 0; k < r.ids.length; k++) {
      const v = r.ids[k];
      if (v >= 0 && pullW[v] > 0) rampPts.push({ w: i, v, x: p[k * 2], z: p[k * 2 + 1] });
    }
  }
  const RC = 10, rampGrid = new Map();
  for (const q of rampPts) {
    const key = Math.floor(q.x / RC) + "," + Math.floor(q.z / RC);
    let a = rampGrid.get(key);
    if (!a) rampGrid.set(key, (a = []));
    a.push(q);
  }
  const blended = new Map();
  let rampCount = 0;
  for (const q of rampPts) {
    if ((rampCount++ & 63) === 0) await slice();
    let sum = y[q.v], n = 1;
    const cx = Math.floor(q.x / RC), cz = Math.floor(q.z / RC);
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++)
        for (const o of rampGrid.get(cx + dx + "," + (cz + dz)) || []) {
          if (o.w === q.w || Math.hypot(o.x - q.x, o.z - q.z) > 9) continue;
          sum += y[o.v];
          n++;
        }
    blended.set(q.v, sum / n);
  }
  for (const [v, yb] of blended) y[v] = yb;
  for (const [i, r] of rampWays) {
    await slice();
    const yy = new Float64Array(r.ids.length);
    for (let k = 0; k < yy.length; k++)
      yy[k] = r.ids[k] >= 0 ? y[r.ids[k]] : NaN;
    addApproach(i, r.from, yy, r.cut);
  }

  // ---- abutment ramps: wherever a lifted deck end meets a ground way, the
  // ground road climbs to the deck height and settles back to the terrain over
  // an approach, so bridge and surface road join without a vertical step.
  let abCount = 0;
  for (const [key, ways] of nodeWays) {
    if ((abCount++ & 15) === 0) await slice();
    const v = nodeVar.get(key);
    if (v === undefined) continue;
    const nodeY = y[v];
    const gList = gAt.get(key);
    if (!gList || !gList.length) continue;
    const rail = kindOf(ways[0]) === "rail";
    for (const g of gList) {
      if (!sameClass(g.i, rail)) continue;
      const it = items[g.i], p = it.p, m = p.length / 2, base = baseYOf(g.i);
      const order = [];
      for (let q = 0; q < m; q++) order.push(g.e === 0 ? q : m - 1 - q);
      const headY = nodeY;
      const groundY = terrain.heightAt(p[order[0] * 2], p[order[0] * 2 + 1]) + base;
      const dy = headY - groundY;
      if (dy < 0.3) continue; // deck already at the ground: nothing to ramp
      const rampLen = Math.min(260, Math.max(60, dy * 25)); // ~4 % approach grade
      const yy = new Float64Array(m).fill(NaN);
      yy[order[0]] = headY;
      let arc = 0, cut = m - 1;
      for (let q = 1; q < m; q++) {
        const k = order[q], kp = order[q - 1];
        arc += Math.hypot(p[k * 2] - p[kp * 2], p[k * 2 + 1] - p[kp * 2 + 1]);
        const ty = terrain.heightAt(p[k * 2], p[k * 2 + 1]) + base;
        const tt = Math.min(1, arc / rampLen);
        const s = tt * tt * (3 - 2 * tt);
        yy[k] = Math.max(headY + (ty - headY) * s, ty);
        cut = k;
        if (tt >= 1) break;
      }
      addApproach(g.i, g.e, yy, cut);
    }
  }

  // Merge the approaches per ground way: a way can sit between two bridges, so
  // both ends may climb; compose them (max of both, terrain in between).
  const ramps = new Map();
  let apCount = 0;
  for (const [i, list] of approaches) {
    if ((apCount++ & 15) === 0) await slice();
    if (list.length === 1) {
      ramps.set(i, list[0]);
      continue;
    }
    const p = items[i].p, m = p.length / 2, base = baseYOf(i);
    const yy = new Float64Array(m);
    for (let k = 0; k < m; k++) {
      let v = terrain.heightAt(p[k * 2], p[k * 2 + 1]) + base;
      for (const a of list) if (!Number.isNaN(a.y[k]) && a.y[k] > v) v = a.y[k];
      yy[k] = v;
    }
    ramps.set(i, { y: yy, from: 0, cut: m - 1 });
  }
  result.ramps = ramps;
  result.pathRamps = pathRamps;
  return result;
}

/**
 * Adds concrete bridge parts (parapets, underside, end caps, piers) to `st` = { pos, idx }.
 * `opts.capStart/capEnd` say whether the polyline end is a real bridge end (not a
 * joint inside a chained bridge) where an end cap and piers are appropriate.
 */
export function addBridgeStructure(st, pts, deckY, width, kind, opts, terrain) {
  const S = BRIDGE_STYLE[kind];
  const n = pts.length / 2;
  const f = new Array(n);
  for (let i = 0; i < n; i++) f[i] = frameAt(pts, i, n);

  // edge point at cross-section side (sign +1 = left, -1 = right) and inset from the outer edge
  const edge = (i, sign, inset) => {
    const q = f[i];
    const hw = Math.max(0.05, (width / 2) * q.scale - inset);
    return [q.x + q.nx * sign * hw, q.z + q.nz * sign * hw];
  };
  const quad = (a, b, c, d) => {
    const o = st.pos.length / 3;
    st.pos.push(
      a[0],
      a[1],
      a[2],
      b[0],
      b[1],
      b[2],
      c[0],
      c[1],
      c[2],
      d[0],
      d[1],
      d[2],
    );
    st.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  };
  const T = S.thick,
    P = S.parapet;

  // parapets + fascia along both edges
  for (const sign of [1, -1]) {
    for (let i = 0; i < n - 1; i++) {
      const y0 = deckY[i],
        y1 = deckY[i + 1];
      const o0 = edge(i, sign, 0),
        o1 = edge(i + 1, sign, 0);
      // where this edge crosses another bridge's roadway, drop the parapet:
      // joined bridges would otherwise show walls running over each other
      if (opts.parapetClear) {
        const mx = (o0[0] + o1[0]) / 2,
          mz = (o0[1] + o1[1]) / 2;
        if (!opts.parapetClear(mx, mz, (y0 + y1) / 2 + P * 0.5)) continue;
      }
      const i0 = edge(i, sign, S.edgeW),
        i1 = edge(i + 1, sign, S.edgeW);
      // outer face (deck bottom → top of parapet)
      quad(
        [o0[0], y0 - T, o0[1]],
        [o1[0], y1 - T, o1[1]],
        [o1[0], y1 + P, o1[1]],
        [o0[0], y0 + P, o0[1]],
      );
      // inner face (deck surface → top of parapet)
      quad(
        [i0[0], y0, i0[1]],
        [i1[0], y1, i1[1]],
        [i1[0], y1 + P, i1[1]],
        [i0[0], y0 + P, i0[1]],
      );
      // top cap
      quad(
        [o0[0], y0 + P, o0[1]],
        [o1[0], y1 + P, o1[1]],
        [i1[0], y1 + P, i1[1]],
        [i0[0], y0 + P, i0[1]],
      );
    }
  }
  // underside
  for (let i = 0; i < n - 1; i++) {
    const l0 = edge(i, 1, 0),
      r0 = edge(i, -1, 0),
      l1 = edge(i + 1, 1, 0),
      r1 = edge(i + 1, -1, 0);
    quad(
      [l0[0], deckY[i] - T, l0[1]],
      [r0[0], deckY[i] - T, r0[1]],
      [r1[0], deckY[i + 1] - T, r1[1]],
      [l1[0], deckY[i + 1] - T, l1[1]],
    );
  }
  // end caps at real bridge ends
  const cap = (i) => {
    const l = edge(i, 1, 0),
      r = edge(i, -1, 0),
      y = deckY[i];
    if (opts.parapetClear && !opts.parapetClear((l[0] + r[0]) / 2, (l[1] + r[1]) / 2, y)) return;
    quad(
      [l[0], y - T, l[1]],
      [r[0], y - T, r[1]],
      [r[0], y, r[1]],
      [l[0], y, l[1]],
    );
  };
  if (opts.capStart) cap(0);
  if (opts.capEnd) cap(n - 1);

  // piers
  const s = [0];
  for (let i = 1; i < n; i++)
    s.push(
      s[i - 1] +
        Math.hypot(
          pts[i * 2] - pts[(i - 1) * 2],
          pts[i * 2 + 1] - pts[(i - 1) * 2 + 1],
        ),
    );
  const L = s[n - 1];
  if (L >= S.minPierLen && !opts.noPiers) {
    const k = Math.max(1, Math.round((L - 4) / S.spacing));
    for (let m = 1; m <= k; m++) {
      const target = (L * m) / (k + 1);
      let i = 0;
      while (i < n - 2 && s[i + 1] < target) i++;
      const segL = s[i + 1] - s[i] || 1e-6;
      const tt = (target - s[i]) / segL;
      const x = pts[i * 2] + (pts[(i + 1) * 2] - pts[i * 2]) * tt;
      const z = pts[i * 2 + 1] + (pts[(i + 1) * 2 + 1] - pts[i * 2 + 1]) * tt;
      const top = deckY[i] + (deckY[i + 1] - deckY[i]) * tt - T + 0.05;
      const bottom = Math.min(top - 0.4, terrain.heightAt(x, z) - 1.6);
      if (top - bottom < 0.7) continue;
      const tx = (pts[(i + 1) * 2] - pts[i * 2]) / segL,
        tz = (pts[(i + 1) * 2 + 1] - pts[i * 2 + 1]) / segL;
      const nx = -tz,
        nz = tx;
      const pw = Math.max(
        0.35,
        Math.min(S.pierW, (width / 2) * (kind === "path" ? 0.72 : 0.62)),
      );
      const ht = S.pierT / 2;
      // a pier standing in another road's surface is skipped
      if (opts.pierClear && !opts.pierClear(x, z, Math.max(pw, ht) + 0.6))
        continue;
      const corner = (st2, sn) => [
        x + tx * ht * st2 + nx * pw * sn,
        z + tz * ht * st2 + nz * pw * sn,
      ];
      const c1 = corner(1, 1),
        c2 = corner(1, -1),
        c3 = corner(-1, -1),
        c4 = corner(-1, 1);
      for (const [a, b] of [
        [c1, c2],
        [c2, c3],
        [c3, c4],
        [c4, c1],
      ]) {
        quad(
          [a[0], bottom, a[1]],
          [b[0], bottom, b[1]],
          [b[0], top, b[1]],
          [a[0], top, a[1]],
        );
      }
    }
  }
}
