// Roads, footpaths and railways as ribbon meshes draped over the terrain,
// plus elevated bridge decks (parapets, underside, piers) that the player can walk on.

import * as THREE from "three";
import { makeRoadTexture, makePathTexture } from "./textures.js";

const PATH_CLASSES = new Set([
  "footway",
  "path",
  "cycleway",
  "steps",
  "pedestrian",
  "track",
]);
const MAJOR_CLASSES = new Set([
  "motorway",
  "trunk",
  "primary",
  "motorway_link",
  "trunk_link",
  "primary_link",
]);

// ------------------------------------------------------------------ ribbons

// Ground ribbons are lifted a little above the (graded) road bed so terrain
// triangles can never poke through them.
const GROUND_LIFT = 0.1;

/**
 * Inserts intermediate vertices along a flat [x,z,...] polyline so no segment
 * is longer than `maxLen`. Long straight OSM segments would otherwise bridge
 * across terrain hills in a straight line and sink into the ground.
 */
export function subdivideFlat(p, maxLen) {
  const n = p.length / 2;
  let need = false;
  for (let i = 0; i < n - 1; i++) {
    if (
      Math.hypot(p[i * 2 + 2] - p[i * 2], p[i * 2 + 3] - p[i * 2 + 1]) > maxLen
    ) {
      need = true;
      break;
    }
  }
  if (!need) return p;
  const out = [p[0], p[1]];
  for (let i = 0; i < n - 1; i++) {
    const ax = p[i * 2],
      az = p[i * 2 + 1],
      bx = p[i * 2 + 2],
      bz = p[i * 2 + 3];
    const segs = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / maxLen));
    for (let k = 1; k <= segs; k++) {
      out.push(ax + ((bx - ax) * k) / segs, az + ((bz - az) * k) / segs);
    }
  }
  return out;
}

function samplePolyline(p) {
  const n = p.length / 2;
  const s = new Float64Array(n);
  for (let i = 1; i < n; i++)
    s[i] =
      s[i - 1] +
      Math.hypot(p[i * 2] - p[(i - 1) * 2], p[i * 2 + 1] - p[(i - 1) * 2 + 1]);
  const total = s[n - 1];
  const at = (d) => {
    if (d <= 0) return { x: p[0], z: p[1], i: 0, t: 0 };
    if (d >= total)
      return { x: p[(n - 1) * 2], z: p[(n - 1) * 2 + 1], i: n - 2, t: 1 };
    let i = 0;
    while (i < n - 2 && s[i + 1] < d) i++;
    const seg = s[i + 1] - s[i] || 1;
    const t = (d - s[i]) / seg;
    return {
      x: p[i * 2] + (p[(i + 1) * 2] - p[i * 2]) * t,
      z: p[i * 2 + 1] + (p[(i + 1) * 2 + 1] - p[i * 2 + 1]) * t,
      i,
      t,
    };
  };
  return { n, s, total, at };
}

function addSteps(out, p, width, yOff, terrain) {
  const { n, total, at } = samplePolyline(p);
  if (total < 0.4 || n < 2) {
    addRibbon(out, p, width, yOff, 4, terrain);
    return;
  }
  const treadDepth = 0.32;
  const count = Math.max(2, Math.round(total / treadDepth));
  const stepLen = total / count;
  const yStart = terrain.heightAt(p[0], p[1]) + yOff;
  const yEnd = terrain.heightAt(p[(n - 1) * 2], p[(n - 1) * 2 + 1]) + yOff;
  const rise = (yEnd - yStart) / count;
  const hw = width / 2;
  const minClear = 0.08;

  const pushQuad = (a, b, c, d, ua, ub, uc, ud, va, vb, vc, vd) => {
    const o = out.pos.length / 3;
    out.pos.push(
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
    out.uv.push(ua, va, ub, vb, uc, vc, ud, vd);
    out.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  };

  // direction / normal at a point
  const frameAtD = (d) => {
    const d0 = Math.max(0, d - 0.2),
      d1 = Math.min(total, d + 0.2);
    const a = at(d0),
      b = at(d1);
    const dx = b.x - a.x,
      dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    return { nx: -dz / len, nz: dx / len, tx: dx / len, tz: dz / len };
  };

  for (let i = 0; i < count; i++) {
    const d0 = i * stepLen;
    const d1 = (i + 1) * stepLen;
    const p0 = at(d0);
    const p1 = at(d1);
    const f0 = frameAtD(d0);
    const f1 = frameAtD(d1);
    const topY = yStart + (i + 1) * rise;
    const botY = yStart + i * rise;
    const g0 = terrain.heightAt(p0.x, p0.z) + yOff;
    const g1 = terrain.heightAt(p1.x, p1.z) + yOff;
    const gm = terrain.heightAt((p0.x + p1.x) / 2, (p0.z + p1.z) / 2) + yOff;
    const liftLocal = Math.max(
      0.06,
      g0 - botY + 0.06,
      g1 - topY + 0.06,
      gm - (topY + botY) * 0.5 + 0.06,
    );
    const yTop = topY + liftLocal;
    const yBot = botY + liftLocal;

    // tread (top surface) - horizontal
    const l0 = [p0.x + f0.nx * hw, yTop, p0.z + f0.nz * hw];
    const r0 = [p0.x - f0.nx * hw, yTop, p0.z - f0.nz * hw];
    const r1 = [p1.x - f1.nx * hw, yTop, p1.z - f1.nz * hw];
    const l1 = [p1.x + f1.nx * hw, yTop, p1.z + f1.nz * hw];
    const v0 = d0 / 2,
      v1 = d1 / 2;
    pushQuad(l0, r0, r1, l1, 0, 1, 1, 0, v0, v0, v1, v1);

    // riser (front face) - vertical at d0 edge
    // only if there's a visible rise
    if (Math.abs(rise) > 0.01) {
      const rl0 = [p0.x + f0.nx * hw, yBot, p0.z + f0.nz * hw];
      const rr0 = [p0.x - f0.nx * hw, yBot, p0.z - f0.nz * hw];
      const rr0t = [p0.x - f0.nx * hw, yTop, p0.z - f0.nz * hw];
      const rl0t = [p0.x + f0.nx * hw, yTop, p0.z + f0.nz * hw];
      pushQuad(rl0, rr0, rr0t, rl0t, 0, 1, 1, 0, 0, 0, 1, 1);
    }

    // underside / side skirt to avoid floating look (thin sides)
    const sideH = Math.max(Math.abs(rise), 0.08);
    const bl = [p0.x + f0.nx * hw, yTop - sideH - 0.05, p0.z + f0.nz * hw];
    const br = [p0.x - f0.nx * hw, yTop - sideH - 0.05, p0.z - f0.nz * hw];
    const br1 = [p1.x - f1.nx * hw, yTop - sideH - 0.05, p1.z - f1.nz * hw];
    const bl1 = [p1.x + f1.nx * hw, yTop - sideH - 0.05, p1.z + f1.nz * hw];
    // left side
    pushQuad(l0, l1, bl1, bl, 0, 1, 1, 0, 0, 0, 1, 1);
    // right side
    pushQuad(r1, r0, br, br1, 0, 1, 1, 0, 0, 0, 1, 1);
  }
}

/** Left normal (unit) and mitre scale of polyline `p` at vertex i. */
function frameAt(p, i, n) {
  const x = p[i * 2],
    z = p[i * 2 + 1];
  let nx,
    nz,
    scale = 1;
  if (i === 0) {
    const dx = p[2] - x,
      dz = p[3] - z;
    const l = Math.hypot(dx, dz) || 1;
    nx = -dz / l;
    nz = dx / l;
  } else if (i === n - 1) {
    const dx = x - p[(i - 1) * 2],
      dz = z - p[(i - 1) * 2 + 1];
    const l = Math.hypot(dx, dz) || 1;
    nx = -dz / l;
    nz = dx / l;
  } else {
    const ax = x - p[(i - 1) * 2],
      az = z - p[(i - 1) * 2 + 1];
    const bx = p[(i + 1) * 2] - x,
      bz = p[(i + 1) * 2 + 1] - z;
    const la = Math.hypot(ax, az) || 1,
      lb = Math.hypot(bx, bz) || 1;
    const n1x = -az / la,
      n1z = ax / la;
    const n2x = -bz / lb,
      n2z = bx / lb;
    const sx = n1x + n2x,
      sz = n1z + n2z;
    const sl = Math.hypot(sx, sz);
    if (sl < 1e-4) {
      nx = n1x;
      nz = n1z;
    } else {
      nx = sx / sl;
      nz = sz / sl;
      scale = 1 / Math.max(0.45, nx * n1x + nz * n1z);
    }
  }
  return { x, z, nx, nz, scale };
}

/**
 * Appends a ribbon following polyline `p` (flat [x,z,...]) to `out` = { pos, uv, idx }.
 * Left/right edges are offset by ±width/2 (+ lateral `shift`), mitred at bends.
 * With `yFn`, yFn(i) gives the absolute deck height of vertex i (bridges); otherwise
 * the edges are draped on the terrain plus `yOff`.
 */
export function addRibbon(
  out,
  p,
  width,
  yOff,
  texLen,
  terrain,
  shift = 0,
  yFn = null,
  smoothPasses = 0,
  elevated = false,
  walkSegs = null,
  walkHalfW = 0,
  skirtOut = null,
) {
  const n = p.length / 2;
  if (n < 2) return;
  const base = out.pos.length / 3;
  let cum = 0;
  const centerY = walkSegs ? new Float64Array(n) : null;
  const skirtL = skirtOut ? new Array(n) : null;
  const skirtR = skirtOut ? new Array(n) : null;

  // Precompute smoothed centerline heights so roads follow the overall grade
  // instead of every terrain-grid bump.
  let smoothY = null;
  if (!yFn && smoothPasses > 0) {
    smoothY = new Float64Array(n);
    const baseY = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const f = frameAt(p, i, n);
      // Centerline base keeps road ends compatible with bridge deck ends.
      baseY[i] = terrain.heightAt(f.x, f.z) + yOff;
      smoothY[i] = baseY[i];
    }
    if (elevated) {
      // Motorways: heavily smooth and keep above terrain, but do not follow bumps.
      const clear = 0.45;
      for (let i = 0; i < n; i++) smoothY[i] = baseY[i] + clear;
      for (let pass = 0; pass < Math.max(12, smoothPasses * 3); pass++) {
        const prev = Float64Array.from(smoothY);
        for (let i = 1; i < n - 1; i++)
          smoothY[i] = prev[i - 1] * 0.25 + prev[i] * 0.5 + prev[i + 1] * 0.25;
        // keep ends anchored close to terrain connection
        smoothY[0] = baseY[0];
        smoothY[n - 1] = baseY[n - 1];
        for (let i = 0; i < n; i++)
          if (smoothY[i] < baseY[i] + 0.2) smoothY[i] = baseY[i] + 0.2;
      }
      // relax clamp-induced bumps a few times while preserving clearance
      for (let iter = 0; iter < 6; iter++) {
        const prev = Float64Array.from(smoothY);
        for (let i = 1; i < n - 1; i++)
          smoothY[i] = prev[i - 1] * 0.2 + prev[i] * 0.6 + prev[i + 1] * 0.2;
        smoothY[0] = baseY[0];
        smoothY[n - 1] = baseY[n - 1];
        for (let i = 1; i < n - 1; i++)
          if (smoothY[i] < baseY[i] + 0.2) smoothY[i] = baseY[i] + 0.2;
      }
    } else {
      const passes = Math.max(12, smoothPasses * 3);
      // Seed slightly above terrain so smoothing has room to bridge small bumps.
      for (let i = 1; i < n - 1; i++) smoothY[i] = baseY[i] + 0.12;
      smoothY[0] = baseY[0];
      smoothY[n - 1] = baseY[n - 1];
      for (let pass = 0; pass < passes; pass++) {
        const prev = Float64Array.from(smoothY);
        for (let i = 1; i < n - 1; i++)
          smoothY[i] = prev[i - 1] * 0.25 + prev[i] * 0.5 + prev[i + 1] * 0.25;
        smoothY[0] = baseY[0];
        smoothY[n - 1] = baseY[n - 1];
        // never sink below the terrain surface
        for (let i = 1; i < n - 1; i++) if (smoothY[i] < baseY[i]) smoothY[i] = baseY[i];
      }
      // Relaxation passes to soften bumps introduced by terrain-floor clamping.
      for (let iter = 0; iter < 8; iter++) {
        const prev = Float64Array.from(smoothY);
        for (let i = 1; i < n - 1; i++)
          smoothY[i] = Math.max(baseY[i], prev[i - 1] * 0.22 + prev[i] * 0.56 + prev[i + 1] * 0.22);
        smoothY[0] = baseY[0];
        smoothY[n - 1] = baseY[n - 1];
      }
      // Gentle ramp at ends so road/bridge connections don't dip then jump.
      if (n > 3) {
        smoothY[1] = Math.max(baseY[1], smoothY[0] * 0.65 + smoothY[1] * 0.35);
        smoothY[n - 2] = Math.max(baseY[n - 2], smoothY[n - 1] * 0.65 + smoothY[n - 2] * 0.35);
      }
      if (n > 4) {
        smoothY[2] = Math.max(baseY[2], smoothY[1] * 0.35 + smoothY[2] * 0.65);
        smoothY[n - 3] = Math.max(baseY[n - 3], smoothY[n - 2] * 0.35 + smoothY[n - 3] * 0.65);
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const f = frameAt(p, i, n);
    const hw = (width / 2) * f.scale;
    const lx = f.x + f.nx * (shift + hw),
      lz = f.z + f.nz * (shift + hw);
    const rx = f.x + f.nx * (shift - hw),
      rz = f.z + f.nz * (shift - hw);
    let ly, ry, cy;
    if (yFn) {
      const y = yFn(i);
      ly = y;
      ry = y;
      cy = y;
    } else if (smoothY) {
      // Smoothed profile, but never below terrain at center or either edge.
      const edgeClamp = i > 0 && i < n - 1;
      const floor = Math.max(
        terrain.heightAt(f.x, f.z) + yOff,
        terrain.heightAt(lx, lz) + yOff,
        terrain.heightAt(rx, rz) + yOff,
      );
      const y = edgeClamp ? Math.max(smoothY[i], floor) : Math.max(smoothY[i], terrain.heightAt(f.x, f.z) + yOff);
      ly = y;
      ry = y;
      cy = y;
    } else {
      ly = terrain.heightAt(lx, lz) + yOff;
      ry = terrain.heightAt(rx, rz) + yOff;
      cy = terrain.heightAt(f.x, f.z) + yOff;
    }
    if (centerY) centerY[i] = cy;
    if (skirtL) {
      skirtL[i] = [lx, ly, lz];
      skirtR[i] = [rx, ry, rz];
    }

    out.pos.push(lx, ly, lz, rx, ry, rz);
    out.uv.push(0, cum / texLen, 1, cum / texLen);

    if (i > 0) {
      const a = base + (i - 1) * 2,
        b = a + 1,
        c = a + 2,
        d = a + 3;
      out.idx.push(a, b, c, b, d, c);
    }
    if (i < n - 1)
      cum += Math.hypot(p[(i + 1) * 2] - f.x, p[(i + 1) * 2 + 1] - f.z);
  }

  if (walkSegs && centerY) {
    const hw = walkHalfW > 0 ? walkHalfW : width / 2;
    for (let i = 0; i < n - 1; i++) {
      walkSegs.push({
        ax: p[i * 2],
        az: p[i * 2 + 1],
        bx: p[(i + 1) * 2],
        bz: p[(i + 1) * 2 + 1],
        ya: centerY[i],
        yb: centerY[i + 1],
        hw,
      });
    }
  }

  if (skirtOut && skirtL) {
    for (let i = 0; i < n - 1; i++) {
      // Avoid skirts right at road ends where junction connections happen.
      if (i < 1 || i > n - 3) continue;
      const a = skirtL[i],
        b = skirtL[i + 1];
      const ga = terrain.heightAt(a[0], a[2]) - 0.2;
      const gb = terrain.heightAt(b[0], b[2]) - 0.2;
      if (a[1] - ga > 0.45 || b[1] - gb > 0.45) {
        const o = skirtOut.pos.length / 3;
        skirtOut.pos.push(
          a[0],
          a[1],
          a[2],
          b[0],
          b[1],
          b[2],
          b[0],
          gb,
          b[2],
          a[0],
          ga,
          a[2],
        );
        skirtOut.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
        skirtOut.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      }
      const c = skirtR[i],
        d = skirtR[i + 1];
      const gc = terrain.heightAt(c[0], c[2]) - 0.2;
      const gd = terrain.heightAt(d[0], d[2]) - 0.2;
      if (c[1] - gc > 0.45 || d[1] - gd > 0.45) {
        const o = skirtOut.pos.length / 3;
        skirtOut.pos.push(
          d[0],
          d[1],
          d[2],
          c[0],
          c[1],
          c[2],
          c[0],
          gc,
          c[2],
          d[0],
          gd,
          d[2],
        );
        skirtOut.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
        skirtOut.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      }
    }
  }
}

function ribbonGeometry(out) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(out.pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(out.uv, 2));
  geo.setIndex(out.idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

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
const KIND_RANK = { path: 0, minor: 1, major: 2, rail: 3 };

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
 * Computes deck heights for every bridge way (original point order).
 * Returns Map<wayIndex, { deck: Float64Array, first, last, len, small }>.
 *
 * All bridge ways form one graph, joined at shared nodes. OSM splits viaducts and
 * ramps into many ways, so a node where two or more *bridge* ways meet is a free
 * joint inside the structure; only nodes where a bridge meets a non-bridge way
 * (ground, tunnel) or just ends are pinned to the terrain. Heights are the solution
 * of a "taut string" problem: as straight as possible between the pinned ends, but
 *   - never below the terrain under/next to the deck (side hills, ridges), and
 *   - above every way it crosses that OSM puts on a lower level (`layer`/`bridge`):
 *     ground roads, or lower bridge decks, by a proper clearance.
 * It is solved with projected SOR on all deck vertices at once, so a ramp that
 * passes under a viaduct automatically pushes the viaduct up (not the other way round).
 *
 * `kindOf(i)` and `baseYOf(i)` take the index of the way in `items`.
 */
export function bridgeDecks(items, kindOf, baseYOf, terrain) {
  const nItems = items.length;
  const isBridge = (it) => it.b > 0 && !it.tu;
  const keyOf = (x, z) => Math.round(x * 10) + "," + Math.round(z * 10);

  // ---- which nodes touch non-bridge ways (those pin the deck to the ground)
  const groundEnds = new Set();
  for (let i = 0; i < nItems; i++) {
    const it = items[i];
    if (isBridge(it)) continue;
    const p = it.p;
    groundEnds.add(keyOf(p[0], p[1]));
    groundEnds.add(keyOf(p[p.length - 2], p[p.length - 1]));
  }

  // ---- variables: one per deck vertex, endpoints shared per node
  const varOf = new Array(nItems).fill(null);
  const nodeVar = new Map();
  const nodeBridgeEnds = new Map();
  const nodeBase = new Map();
  let nv = 0;
  const yInit = [];
  for (let i = 0; i < nItems; i++) {
    const it = items[i];
    if (!isBridge(it)) continue;
    const p = it.p,
      m = p.length / 2;
    const ids = new Int32Array(m);
    const base = baseYOf(i);
    for (let k = 0; k < m; k++) {
      const x = p[k * 2],
        z = p[k * 2 + 1];
      if (k === 0 || k === m - 1) {
        const key = keyOf(x, z);
        nodeBridgeEnds.set(key, (nodeBridgeEnds.get(key) || 0) + 1);
        let v = nodeVar.get(key);
        if (v === undefined) {
          v = nv++;
          nodeVar.set(key, v);
          nodeBase.set(key, terrain.heightAt(x, z) + base);
          yInit.push(0);
        }
        ids[k] = v;
      } else {
        ids[k] = nv++;
        yInit.push(0);
      }
    }
    varOf[i] = ids;
  }
  if (nv === 0) return new Map();

  const anchored = new Uint8Array(nv);
  const y = new Float64Array(nv);
  const lb = new Float64Array(nv).fill(-Infinity);
  const nbr = Array.from({ length: nv }, () => []); // [var, weight, ...]
  for (const [key, v] of nodeVar) {
    if (groundEnds.has(key) || nodeBridgeEnds.get(key) < 2) {
      anchored[v] = 1;
      y[v] = nodeBase.get(key);
    }
  }

  const sOf = new Array(nItems).fill(null);
  for (let i = 0; i < nItems; i++) {
    const ids = varOf[i];
    if (!ids) continue;
    const it = items[i],
      p = it.p,
      m = ids.length;
    const s = new Float64Array(m);
    for (let k = 1; k < m; k++) {
      const h = Math.hypot(
        p[k * 2] - p[(k - 1) * 2],
        p[k * 2 + 1] - p[(k - 1) * 2 + 1],
      );
      s[k] = s[k - 1] + h;
      const w = 1 / Math.max(0.05, h);
      nbr[ids[k]].push(ids[k - 1], w);
      nbr[ids[k - 1]].push(ids[k], w);
    }
    sOf[i] = s;
    const L = s[m - 1];
    const kind = kindOf(i);
    const hw = (BRIDGE_HALF_W[kind] || 3.5) * 0.7;
    const base = baseYOf(i);
    // abutments: first/last few metres at a pinned end may sink into the bank
    const taper = Math.min(8, L * 0.25);
    const startPinned = anchored[ids[0]],
      endPinned = anchored[ids[m - 1]];
    for (let k = 0; k < m; k++) {
      const v = ids[k];
      if (anchored[v]) continue;
      if ((startPinned && s[k] < taper) || (endPinned && s[k] > L - taper)) {
        if (y[v] === 0) y[v] = terrain.heightAt(p[k * 2], p[k * 2 + 1]) + base;
        continue;
      }
      const f = frameAt(p, k, m);
      const gmax = Math.max(
        terrain.heightAt(f.x, f.z),
        terrain.heightAt(f.x + f.nx * hw, f.z + f.nz * hw),
        terrain.heightAt(f.x - f.nx * hw, f.z - f.nz * hw),
      );
      const need = gmax + 0.12;
      if (need > lb[v]) lb[v] = need;
      if (y[v] === 0) y[v] = Math.max(need, terrain.heightAt(f.x, f.z) + base);
    }
  }
  for (let v = 0; v < nv; v++)
    if (!anchored[v] && y[v] === 0) y[v] = lb[v] > -Infinity ? lb[v] : 0;

  // ---- crossings with ways on a lower level
  const CELL = 40;
  const grid = new Map();
  const allSegs = [];
  for (let i = 0; i < nItems; i++) {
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
  const crossings = []; // { vars:[], off, ground:number | null, x0, x1, u }
  const seen = new Set();
  for (const A of allSegs) {
    const ita = items[A.w];
    if (!isBridge(ita)) continue;
    const sA = sOf[A.w],
      idsA = varOf[A.w],
      pA = ita.p,
      mA = idsA.length;
    const LA = sA[mA - 1];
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
          // junctions (shared nodes) are not crossings
          const px = itx.p;
          if (Math.hypot(cxp - px[0], czp - px[1]) < 2.5) continue;
          if (
            Math.hypot(cxp - px[px.length - 2], czp - px[px.length - 1]) < 2.5
          )
            continue;
          const segLenA = sA[A.k + 1] - sA[A.k];
          const sc = sA[A.k] + segLenA * hit.t;
          // right at a pinned abutment the road below just runs along the bridge head: no clearance to enforce
          const ABUT = 12;
          if (
            (anchored[idsA[0]] && sc < ABUT) ||
            (anchored[idsA[mA - 1]] && sc > LA - ABUT)
          )
            continue;
          const kindX = kindOf(X.w),
            kindA = kindOf(A.w);
          const dxA = A.bx - A.ax,
            dzA = A.bz - A.az,
            dxX = X.bx - X.ax,
            dzX = X.bz - X.az;
          const sin =
            Math.abs(dxA * dzX - dzA * dxX) /
            (Math.hypot(dxA, dzA) * Math.hypot(dxX, dzX) || 1);
          const ext = Math.min(
            25,
            Math.max(
              3,
              ((BRIDGE_HALF_W[kindX] || 3.5) + 2) / Math.max(0.25, sin),
            ),
          );
          const vars = [];
          // never lift vertices in the abutment zone of a pinned end (would create a cliff next to the bank)
          const lo = anchored[idsA[0]] ? 6 : -Infinity,
            hi = anchored[idsA[mA - 1]] ? LA - 6 : Infinity;
          for (let k = 0; k < mA; k++) {
            if (
              (Math.abs(sA[k] - sc) <= ext || k === A.k || k === A.k + 1) &&
              sA[k] >= lo &&
              sA[k] <= hi
            )
              vars.push(idsA[k]);
          }
          const off =
            (CROSS_CLEAR[kindX] || 4.6) +
            (BRIDGE_STYLE[kindA] || BRIDGE_STYLE.minor).thick;
          if (levelX === 0) {
            crossings.push({
              vars,
              off,
              ground: terrain.heightAt(cxp, czp) + GROUND_TOP,
              x0: 0,
              x1: 0,
              u: 0,
            });
          } else {
            const idsX = varOf[X.w];
            crossings.push({
              vars,
              off,
              ground: null,
              x0: idsX[X.k],
              x1: idsX[X.k + 1],
              u: hit.u,
            });
          }
        }
      }
    }
  }

  // ---- projected SOR: taut string over the obstacles
  // Bridge-over-bridge clearances use the *previous pass's* heights of the lower deck.
  // (Solving them simultaneously can run away, because the upper deck pulls the lower one
  // up through shared joints.) Pass 0 only sees ground; each later pass lifts the upper decks
  // above the lower decks as they came out of the last pass. A few passes settle it.
  const free = [];
  for (let v = 0; v < nv; v++) if (!anchored[v]) free.push(v);
  const OMEGA = 1.7,
    PASSES = 4;
  const need = new Float64Array(crossings.length);
  let yLow = null;
  for (let pass = 0; pass < PASSES; pass++) {
    for (let c = 0; c < crossings.length; c++) {
      const cr = crossings[c];
      if (cr.ground !== null) need[c] = cr.ground + cr.off;
      else if (yLow)
        need[c] = yLow[cr.x0] + (yLow[cr.x1] - yLow[cr.x0]) * cr.u + cr.off;
      else need[c] = -Infinity;
    }
    // per-vertex lower bound for this pass: terrain bound + clearance over what is below
    const lbc = Float64Array.from(lb);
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
        const nb = nbr[v];
        let sw = 0,
          sy = 0;
        for (let q = 0; q < nb.length; q += 2) {
          sw += nb[q + 1];
          sy += nb[q + 1] * y[nb[q]];
        }
        if (sw === 0) continue;
        let ny = y[v] + OMEGA * (sy / sw - y[v]);
        if (ny < lbc[v]) ny = lbc[v];
        const d = Math.abs(ny - y[v]);
        if (d > maxd) maxd = d;
        y[v] = ny;
      }
      if (maxd < 0.002) break;
    }
    yLow = Float64Array.from(y);
  }

  // ---- result per way
  const result = new Map();
  for (let i = 0; i < nItems; i++) {
    const ids = varOf[i];
    if (!ids) continue;
    const it = items[i],
      p = it.p,
      m = ids.length;
    const deck = new Float64Array(m);
    for (let k = 0; k < m; k++) deck[k] = y[ids[k]];
    const len = sOf[i][m - 1];
    const startFree = nodeBridgeEnds.get(keyOf(p[0], p[1])) >= 2;
    const endFree =
      nodeBridgeEnds.get(keyOf(p[p.length - 2], p[p.length - 1])) >= 2;
    const kind = kindOf(i);
    const isMajor = kind === "major" || kind === "rail";
    const small = it.b <= 1 && len < 35 && !isMajor && !startFree && !endFree;
    result.set(i, { deck, first: !startFree, last: !endFree, len, small });
  }
  return result;
}

/**
 * Adds concrete bridge parts (parapets, underside, end caps, piers) to `st` = { pos, idx }.
 * `opts.capStart/capEnd` say whether the polyline end is a real bridge end (not a
 * joint inside a chained bridge) where an end cap and piers are appropriate.
 */
function addBridgeStructure(st, pts, deckY, width, kind, opts, terrain) {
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

// ------------------------------------------------------------------ walkable deck query

function addDeckSegments(segs, p, deck, halfW) {
  for (let i = 0; i < p.length / 2 - 1; i++) {
    segs.push({
      ax: p[i * 2],
      az: p[i * 2 + 1],
      bx: p[(i + 1) * 2],
      bz: p[(i + 1) * 2 + 1],
      ya: deck[i],
      yb: deck[i + 1],
      hw: halfW,
    });
  }
}

function makeSegmentIndex(segs) {
  const CELL = 36;
  const grid = new Map();
  for (const s of segs) {
    const pad = s.hw + 0.6;
    const cx0 = Math.floor((Math.min(s.ax, s.bx) - pad) / CELL),
      cx1 = Math.floor((Math.max(s.ax, s.bx) + pad) / CELL);
    const cz0 = Math.floor((Math.min(s.az, s.bz) - pad) / CELL),
      cz1 = Math.floor((Math.max(s.az, s.bz) + pad) / CELL);
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const k = cx + "," + cz;
        let arr = grid.get(k);
        if (!arr) grid.set(k, (arr = []));
        arr.push(s);
      }
    }
  }
  return { grid, CELL };
}

function querySegmentIndex(index, x, z, y, maxBelow) {
  if (!index) return -Infinity;
  const arr = index.grid.get(
    Math.floor(x / index.CELL) + "," + Math.floor(z / index.CELL),
  );
  if (!arr) return -Infinity;
  let best = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i];
    const dx = s.bx - s.ax,
      dz = s.bz - s.az;
    const len2 = dx * dx + dz * dz || 1e-9;
    let t = ((x - s.ax) * dx + (z - s.az) * dz) / len2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const px = s.ax + dx * t,
      pz = s.az + dz * t;
    const ddx = x - px,
      ddz = z - pz;
    if (ddx * ddx + ddz * ddz > (s.hw + 0.3) * (s.hw + 0.3)) continue;
    const dy = s.ya + (s.yb - s.ya) * t;
    // only surfaces at (or just below) the walker's feet count, so you can
    // walk underneath a bridge without being snapped up onto its deck
    if (y >= dy - maxBelow && dy > best) best = dy;
  }
  return best;
}

/** Spatial hash of bridge deck segments; returns bridgeAt(x, z, y) -> deck top or -Infinity. */
function makeBridgeAt(segs) {
  const index = makeSegmentIndex(segs);
  return function bridgeAt(x, z, y = Infinity) {
    return querySegmentIndex(index, x, z, y, 0.75);
  };
}

function makeRoadSurfaceAt(bridgeSegs, groundSegs) {
  const bridgeIdx = bridgeSegs.length ? makeSegmentIndex(bridgeSegs) : null;
  const groundIdx = groundSegs.length ? makeSegmentIndex(groundSegs) : null;
  return function roadSurfaceAt(x, z, y = Infinity) {
    // Bridges: strict threshold so you can walk under them.
    const by = querySegmentIndex(bridgeIdx, x, z, y, 0.75);
    // Ground roads: allow a modest step-up so smoothed roads are walkable.
    const gy = querySegmentIndex(groundIdx, x, z, y, 1.6);
    return by > gy ? by : gy;
  };
}

// ------------------------------------------------------------------ assembly

export function buildRoads(city, terrain, anisotropy = 8) {
  const vehicle = { pos: [], uv: [], idx: [] };
  const paths = { pos: [], uv: [], idx: [] };
  const ballast = { pos: [], uv: [], idx: [] };
  const steel = { pos: [], uv: [], idx: [] };
  const concrete = { pos: [], idx: [] };
  const skirt = { pos: [], uv: [], idx: [] };
  const deckSegs = [];
  const groundSegs = [];
  const classes = city.meta.roadClasses;

  // Subdivide long segments so ground ribbons follow the terrain closely.
  // (Endpoints stay bit-identical, so bridge chain detection still matches.)
  const roadWays = city.roads.map((r) => ({ ...r, p: subdivideFlat(r.p, 5) }));
  const railWays = city.rails.map((r) => ({ ...r, p: subdivideFlat(r.p, 6) }));

  // ---- vehicle roads & paths
  const roadKind = (r) => {
    const n = classes[r.k].name;
    return PATH_CLASSES.has(n)
      ? "path"
      : MAJOR_CLASSES.has(n)
        ? "major"
        : "minor";
  };
  // Uniform base heights so connecting roads/paths don't "jump" at class boundaries.
  const roadBaseY = (r) => (PATH_CLASSES.has(classes[r.k].name) ? 0.16 : 0.2);
  // One vertical solve for roads AND rails together, so decks over/under each other separate properly.
  const nRoad = roadWays.length;
  const decks = bridgeDecks(
    roadWays.concat(railWays),
    (i) => (i < nRoad ? roadKind(roadWays[i]) : "rail"),
    (i) => (i < nRoad ? roadBaseY(roadWays[i]) : 0.17),
    terrain,
  );
  const vehicleOneWay = { pos: [], uv: [], idx: [] };
  const service = { pos: [], uv: [], idx: [] };
  const serviceOneWay = { pos: [], uv: [], idx: [] };

  roadWays.forEach((r, idx) => {
    const cls = classes[r.k];
    if (!cls) return;
    if (r.tu) return; // tunnels are underground: don't draw road surface on terrain
    const isPath = PATH_CLASSES.has(cls.name);
    const isSteps = cls.name === "steps";
    const isService = cls.name === "service";
    const width = r.w || cls.width;
    const oneWay = !!r.ow;
    const out = isPath
      ? paths
      : isService
        ? oneWay
          ? serviceOneWay
          : service
        : oneWay
          ? vehicleOneWay
          : vehicle;
    const bd = decks.get(idx);
    if (bd) {
      addRibbon(
        out,
        r.p,
        width,
        0,
        isPath ? 3 : 12,
        terrain,
        0,
        (i) => bd.deck[i],
      );
      // Small stream crossings get parapets + underside but no piers; only tiny culverts stay a bare deck.
      if (bd.len >= 3.5)
        addBridgeStructure(
          concrete,
          r.p,
          bd.deck,
          width,
          roadKind(r),
          { capStart: bd.first, capEnd: bd.last, noPiers: bd.small },
          terrain,
        );
      addDeckSegments(
        deckSegs,
        r.p,
        bd.deck,
        width / 2 + (isPath ? 0.05 : 0.35),
      );
    } else if (isSteps) {
      const stepYOff = 0.16;
      addSteps(out, r.p, Math.max(1.2, width), stepYOff, terrain);
      for (let i = 0; i < r.p.length / 2 - 1; i++) {
        const ax = r.p[i * 2],
          az = r.p[i * 2 + 1],
          bx = r.p[(i + 1) * 2],
          bz = r.p[(i + 1) * 2 + 1];
        groundSegs.push({
          ax,
          az,
          bx,
          bz,
          ya: terrain.heightAt(ax, az) + stepYOff,
          yb: terrain.heightAt(bx, bz) + stepYOff,
          hw: Math.max(1.2, width) / 2,
        });
      }
    } else {
      // Smooth the height profile so roads/paths follow the grade, not terrain bumps.
      const isMotorway =
        cls.name === "motorway" || cls.name === "motorway_link";
      const smooth = isPath ? 3 : isMotorway ? 10 : 5;
      const yOff = isPath ? 0.16 : isService ? 0.22 : 0.2;
      addRibbon(
        out,
        r.p,
        width,
        yOff,
        isPath ? 3 : 12,
        terrain,
        0,
        null,
        smooth,
        isMotorway,
        groundSegs,
        width / 2,
        skirt,
      );
    }
  });

  // ---- railways (ballast bed + two steel rails, elevated on bridges)
  railWays.forEach((r, idx) => {
    if (r.tu) return; // tunnels are underground
    const bd = decks.get(nRoad + idx);
    if (bd) {
      addRibbon(ballast, r.p, 2.8, 0, 8, terrain, 0, (i) => bd.deck[i]);
      addRibbon(steel, r.p, 0.14, 0, 8, terrain, 0.72, (i) => bd.deck[i] + 0.1);
      addRibbon(
        steel,
        r.p,
        0.14,
        0,
        8,
        terrain,
        -0.72,
        (i) => bd.deck[i] + 0.1,
      );
      if (!bd.small && bd.len >= 3.5)
        addBridgeStructure(
          concrete,
          r.p,
          bd.deck,
          4.2,
          "rail",
          { capStart: bd.first, capEnd: bd.last },
          terrain,
        );
    } else {
      addRibbon(ballast, r.p, 2.8, 0.17, 8, terrain, 0, null, 4);
      addRibbon(steel, r.p, 0.14, 0.27, 8, terrain, 0.72, null, 4);
      addRibbon(steel, r.p, 0.14, 0.27, 8, terrain, -0.72, null, 4);
    }
  });

  const group = new THREE.Group();
  group.name = "roads";

  const roadMat = new THREE.MeshStandardMaterial({
    map: makeRoadTexture(anisotropy),
    roughness: 0.93,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const roadMesh = new THREE.Mesh(ribbonGeometry(vehicle), roadMat);
  roadMesh.receiveShadow = true;
  roadMesh.name = "roads-vehicle";
  group.add(roadMesh);

  const oneWayMat = new THREE.MeshStandardMaterial({
    map: makeRoadTexture(anisotropy, { centerLine: false }),
    roughness: 0.93,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const oneWayMesh = new THREE.Mesh(ribbonGeometry(vehicleOneWay), oneWayMat);
  oneWayMesh.receiveShadow = true;
  oneWayMesh.name = "roads-vehicle-oneway";
  group.add(oneWayMesh);

  const pathMat = new THREE.MeshStandardMaterial({
    map: makePathTexture(anisotropy),
    roughness: 1.0,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const pathMesh = new THREE.Mesh(ribbonGeometry(paths), pathMat);
  pathMesh.receiveShadow = true;
  pathMesh.name = "roads-paths";
  group.add(pathMesh);

  const serviceMat = new THREE.MeshStandardMaterial({
    map: makeRoadTexture(anisotropy),
    roughness: 0.92,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -8,
  });
  const serviceMesh = new THREE.Mesh(ribbonGeometry(service), serviceMat);
  serviceMesh.receiveShadow = true;
  serviceMesh.renderOrder = 3;
  serviceMesh.name = "roads-service";
  group.add(serviceMesh);

  const serviceOneWayMat = new THREE.MeshStandardMaterial({
    map: makeRoadTexture(anisotropy, { centerLine: false }),
    roughness: 0.92,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -8,
  });
  const serviceOneWayMesh = new THREE.Mesh(
    ribbonGeometry(serviceOneWay),
    serviceOneWayMat,
  );
  serviceOneWayMesh.receiveShadow = true;
  serviceOneWayMesh.renderOrder = 3;
  serviceOneWayMesh.name = "roads-service-oneway";
  group.add(serviceOneWayMesh);

  if (ballast.idx.length) {
    const railGroup = new THREE.Group();
    railGroup.name = "rails";
    const ballastMat = new THREE.MeshStandardMaterial({
      color: 0x5d574e,
      roughness: 1.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0xa9aeb5,
      roughness: 0.42,
      metalness: 0.55,
      side: THREE.DoubleSide,
    });
    const bm = new THREE.Mesh(ribbonGeometry(ballast), ballastMat);
    bm.receiveShadow = true;
    const sm = new THREE.Mesh(ribbonGeometry(steel), steelMat);
    railGroup.add(bm, sm);
    group.add(railGroup);
  }

  if (concrete.idx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(concrete.pos, 3),
    );
    geo.setIndex(concrete.idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xb9b3a7,
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const bridgeMesh = new THREE.Mesh(geo, mat);
    bridgeMesh.castShadow = true;
    bridgeMesh.receiveShadow = true;
    bridgeMesh.name = "bridges";
    group.add(bridgeMesh);
  }

  if (skirt.idx.length) {
    const skirtGeo = ribbonGeometry(skirt);
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0x8b7f6c,
      roughness: 1.0,
      metalness: 0.0,
      emissive: 0x1a1814,
      side: THREE.DoubleSide,
    });
    const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
    skirtMesh.receiveShadow = true;
    skirtMesh.name = "road-skirts";
    group.add(skirtMesh);
  }

  const surfaceAt = makeRoadSurfaceAt(deckSegs, groundSegs);
  return {
    group,
    roadMat,
    pathMat,
    bridgeAt: surfaceAt,
    roadAt: surfaceAt,
    stats: {
      roadTriangles: vehicle.idx.length / 3,
      pathTriangles: paths.idx.length / 3,
      bridgeWays: decks.size,
      bridgeTriangles: concrete.idx.length / 3,
    },
  };
}
