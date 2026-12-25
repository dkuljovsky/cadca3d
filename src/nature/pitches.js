// Sports pitch details: line markings mapped onto each pitch's oriented
// frame, plus goals / nets / hoops / floodlights. The solid surface colour
// is painted by buildGreens; this module draws everything on top of it.

import * as THREE from "three";
import { ringArea } from "../geo.js";
import {
  makePitchLinesTexture, makeTennisLinesTexture, makeBasketballLinesTexture,
  makeVolleyballLinesTexture, makeMultiCourtLinesTexture,
} from "../textures/index.js";
import { triangulateRing } from "./util.js";
import { makeSegmentMesh } from "./powerLines.js";
import { makeLodGroup, addChunkedGeometry, chunkCentre } from "./lod.js";

/** Classify a pitch record into a sport kind + surface colour. */
// One flat height per pitch (median of contour terrain): a tennis court
// must not copy the slope underneath.
export function pitchLevelY(g, terrain) {
  const hs = [];
  for (let i = 0; i + 1 < g.p.length; i += 2)
    hs.push(terrain.heightAt(g.p[i], g.p[i + 1]));
  hs.sort((a, b) => a - b);
  return hs.length ? hs[Math.floor(hs.length / 2)] : 0;
}

export function classifyPitch(g) {
  const sport = String(g.s || "").toLowerCase();
  const surface = String(g.surface || "").toLowerCase();
  const has = (re) => re.test(sport);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < g.p.length; i += 2) {
    minX = Math.min(minX, g.p[i]); maxX = Math.max(maxX, g.p[i]);
    minZ = Math.min(minZ, g.p[i + 1]); maxZ = Math.max(maxZ, g.p[i + 1]);
  }
  const longSide = Math.max(maxX - minX, maxZ - minZ);
  const area = Math.abs(ringArea(g.p));
  let kind = "multi";
  if (has(/tennis/) && !has(/table_tennis/)) kind = "tennis";
  else if (has(/basketball|netball/)) kind = "basketball";
  else if (has(/volleyball|beachvolleyball/)) kind = "volleyball";
  else if (has(/soccer|football|futsal/)) kind = "soccer";
  else if (!sport && (longSide >= 60 || area >= 3000)) kind = "soccer";

  let color;
  if (kind === "soccer") {
    color = surface.includes("artificial") ? 0x41854a : 0x4c9455;
  } else if (kind === "tennis") {
    color = surface.includes("clay") ? 0xb06a44
      : surface.includes("grass") ? 0x5d9a52
      : surface.includes("asphalt") ? 0x5a6068
      : 0x38639e; // hardcourt blue
  } else if (kind === "basketball") {
    color = surface.includes("asphalt") ? 0x565c63 : 0x7a6a58;
  } else if (kind === "volleyball") {
    color = surface.includes("sand") || has(/beach/) ? 0xd9c391 : 0x4f8a72;
  } else {
    color = surface.includes("asphalt") ? 0x5c625f : 0x5f9a72;
  }
  return { kind, color };
}

/** Oriented frame of a pitch polygon: minimum-area bounding rectangle
 *  (rotating calipers on the convex hull). PCA on ring points skews the
 *  frame when OSM nodes cluster along one edge, which made markings sit
 *  crooked on the pitch. */
function pitchFrame(p) {
  const n = p.length / 2 - 1;
  const pts = [];
  for (let i = 0; i < n; i++) pts.push([p[i * 2], p[i * 2 + 1]]);
  // convex hull (Andrew monotone chain)
  const sorted = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const pt of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop();
    lower.push(pt);
  }
  for (let i = sorted.length - 1; i >= 0; i--) {
    const pt = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop();
    upper.push(pt);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const ex = b[0] - a[0], ez = b[1] - a[1];
    const len = Math.hypot(ex, ez);
    if (len < 0.01) continue;
    const ux = ex / len, uz = ez / len, vx = -uz, vz = ux;
    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
    for (const pt of hull) {
      const du = pt[0] * ux + pt[1] * uz, dv = pt[0] * vx + pt[1] * vz;
      uMin = Math.min(uMin, du); uMax = Math.max(uMax, du);
      vMin = Math.min(vMin, dv); vMax = Math.max(vMax, dv);
    }
    const area = (uMax - uMin) * (vMax - vMin);
    if (!best || area < best.area)
      best = { area, ux, uz, vx, vz, uMin, uMax, vMin, vMax };
  }
  // u = long axis; recentre so a/b are offsets from the frame centre
  let { ux, uz, vx, vz, uMin, uMax, vMin, vMax } = best;
  if (vMax - vMin > uMax - uMin) {
    [ux, uz, vx, vz] = [vx, vz, -ux, -uz];
    [uMin, uMax, vMin, vMax] = [vMin, vMax, -uMax, -uMin];
  }
  const uC = (uMin + uMax) / 2, vC = (vMin + vMax) / 2;
  const cx = ux * uC + vx * vC, cz = uz * uC + vz * vC;
  return {
    cx, cz, ux, uz, vx, vz,
    uMin: uMin - uC, uMax: uMax - uC,
    vMin: vMin - vC, vMax: vMax - vC,
    long: uMax - uMin, short: vMax - vMin,
  };
}

export function buildPitchDetails(records, terrain, anisotropy = 8) {
  if (!records.length) return null;
  const group = makeLodGroup("pitch-details", 512);
  const textures = {
    soccer: makePitchLinesTexture(anisotropy),
    tennis: makeTennisLinesTexture(anisotropy),
    basketball: makeBasketballLinesTexture(anisotropy),
    volleyball: makeVolleyballLinesTexture(anisotropy),
    multi: makeMultiCourtLinesTexture(anisotropy),
  };
  // markings merged per kind
  const mark = {};
  for (const k of Object.keys(textures)) mark[k] = { pos: [], uv: [], idx: [] };
  const segMats = new Map();
  const segMatFor = (color) => {
    const key = color.join(",");
    if (!segMats.has(key))
      segMats.set(key, new THREE.MeshStandardMaterial({
        color: new THREE.Color(...color), roughness: 0.6, metalness: 0.35 }));
    return segMats.get(key);
  };
  const netMat = new THREE.MeshStandardMaterial({
    color: 0x1c1f22, transparent: true, opacity: 0.38,
    side: THREE.DoubleSide, roughness: 0.9, depthWrite: false,
  });
  const boxMat = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.1 });

  for (const g of records) {
    const { kind } = classifyPitch(g);
    const f = pitchFrame(g.p);
    if (f.long < 8 || f.short < 5) continue;
    const levelY = pitchLevelY(g, terrain);
    const toWorld = (a, b, yOff = 0) => {
      const x = f.cx + f.ux * a + f.vx * b;
      const z = f.cz + f.uz * a + f.vz * b;
      return [x, levelY + 0.18 + yOff, z];
    };

    // The marked rectangle inside the polygon: markings preserve their
    // texture aspect (letterboxed, since a pitch polygon often includes
    // run-off area), and a tennis polygon wide enough for several courts
    // repeats across the short axis. Equipment is placed from this same
    // rectangle, so goals/nets/hoops sit on the painted lines instead of
    // on the polygon edges.
    const TARGET = { soccer: 1.5, tennis: 2.16, basketball: 1.87, volleyball: 2.0, multi: 1.6 };
    const target = TARGET[kind] || 1.6;
    const tennisCourts = kind === "tennis"
      ? Math.max(1, Math.round(f.short / (f.long / target))) : 1;
    let mLong = f.long, mShort = f.short;
    if (tennisCourts === 1) {
      if (f.long / f.short > target) mLong = f.short * target;
      else mShort = f.long / target;
    }
    const marked = {
      aMin: -mLong / 2, aMax: mLong / 2,
      bMin: -mShort / 2, bMax: mShort / 2,
      long: mLong, short: mShort,
    };

    // ---- markings overlay (UV in the oriented frame)
    const tri = triangulateRing(g.p);
    if (tri) {
      const M = mark[kind];
      const base = M.pos.length / 3;
      const verts = [];
      const vmap = new Map();
      const addVert = (x, z) => {
        const key = Math.round(x * 100) + "," + Math.round(z * 100);
        let vi = vmap.get(key);
        if (vi !== undefined) return vi;
        vi = verts.length / 2;
        verts.push(x, z);
        vmap.set(key, vi);
        M.pos.push(x, levelY + 0.21, z);
        const dx = x - f.cx, dz = z - f.cz;
        const a = dx * f.ux + dz * f.uz, b = dx * f.vx + dz * f.vz;
        // UVs span the marked rectangle (see above), so the texture
        // keeps its aspect inside the polygon instead of stretching.
        let u = (b - marked.bMin) / marked.short; // across
        const v = (a - marked.aMin) / marked.long; // along
        if (tennisCourts > 1) u = (u * tennisCourts) % 1;
        M.uv.push(u, v);
        return vi;
      };
      for (const pt of tri.contour) addVert(pt.x, pt.y);
      const midCache = new Map();
      const mid = (a, b) => {
        const lo = Math.min(a, b), hi = Math.max(a, b), key = lo + ":" + hi;
        let m = midCache.get(key);
        if (m === undefined) {
          m = addVert((verts[lo * 2] + verts[hi * 2]) / 2,
                      (verts[lo * 2 + 1] + verts[hi * 2 + 1]) / 2);
          midCache.set(key, m);
        }
        return m;
      };
      const stack = tri.faces.map((fc) => [fc[0], fc[1], fc[2], 0]);
      while (stack.length) {
        const [a, b, d, depth] = stack.pop();
        const ax = verts[a * 2], az = verts[a * 2 + 1];
        const bx = verts[b * 2], bz = verts[b * 2 + 1];
        const cx2 = verts[d * 2], cz2 = verts[d * 2 + 1];
        const lab = (ax - bx) ** 2 + (az - bz) ** 2;
        const lbc = (bx - cx2) ** 2 + (bz - cz2) ** 2;
        const lca = (cx2 - ax) ** 2 + (cz2 - az) ** 2;
        if (Math.max(lab, lbc, lca) <= 64 || depth >= 8) {
          M.idx.push(base + a, base + b, base + d);
        } else {
          let a2, b2, d2;
          if (lbc >= lab && lbc >= lca) { a2 = b; b2 = d; d2 = a; }
          else if (lca >= lab) { a2 = d; b2 = a; d2 = b; }
          else { a2 = a; b2 = b; d2 = d; }
          const m = mid(a2, b2);
          stack.push([m, b2, d2, depth + 1], [a2, m, d2, depth + 1]);
        }
      }
    }

    // ---- equipment
    const segs = [];
    const boxes = [];
    const nets = [];
    const seg = (a1, b1, y1, a2, b2, y2, r, color) => {
      const A = toWorld(a1, b1, y1), B = toWorld(a2, b2, y2);
      segs.push({ ax: A[0], ay: A[1], az: A[2], bx: B[0], by: B[1], bz: B[2], r, color });
    };
    const WHITE = [0.95, 0.95, 0.95], GREY = [0.45, 0.47, 0.5],
          DARK = [0.2, 0.21, 0.23], ORANGE = [0.85, 0.42, 0.15];
    const uC = (f.uMin + f.uMax) / 2, vC = (f.vMin + f.vMax) / 2;

    if (kind === "soccer") {
      const small = marked.long < 45;
      const gw = Math.min(small ? 3 : 7.32, marked.short * 0.6);
      const gh = small ? 2 : 2.44;
      for (const end of [-1, 1]) {
        // on the painted goal line (texture boundary is inset 5%)
        const a = end < 0 ? marked.aMin + marked.long * 0.05
                          : marked.aMax - marked.long * 0.05;
        const back = a + end * 1.3;
        for (const s of [-1, 1]) {
          seg(a, vC + s * gw / 2, 0, a, vC + s * gw / 2, gh, 0.06, WHITE);
          seg(a, vC + s * gw / 2, gh, back, vC + s * gw / 2, gh * 0.55, 0.035, WHITE);
          seg(back, vC + s * gw / 2, 0, back, vC + s * gw / 2, gh * 0.55, 0.035, WHITE);
          seg(a, vC + s * gw / 2, 0, back, vC + s * gw / 2, 0, 0.03, GREY);
        }
        seg(a, vC - gw / 2, gh, a, vC + gw / 2, gh, 0.06, WHITE);
        seg(back, vC - gw / 2, gh * 0.55, back, vC + gw / 2, gh * 0.55, 0.03, GREY);
        // net back panel
        nets.push([toWorld(back, vC - gw / 2, 0), toWorld(back, vC + gw / 2, 0),
                   toWorld(back, vC + gw / 2, gh * 0.55), toWorld(back, vC - gw / 2, gh * 0.55)]);
      }
      // corner floodlights on full-size pitches
      if (!small) {
        for (const ea of [f.uMin + 2, f.uMax - 2])
          for (const eb of [f.vMin + 2, f.vMax - 2]) {
            seg(ea, eb, 0, ea, eb, 14, 0.14, GREY);
            const [x, y, z] = toWorld(ea, eb, 14.3);
            boxes.push({ x, y, z, sx: 1.8, sy: 0.7, sz: 0.25,
                         rotY: Math.atan2(f.cx - x, f.cz - z), color: DARK });
          }
      }
    } else if (kind === "tennis" || kind === "volleyball") {
      const h = kind === "tennis" ? 1.07 : 2.43;
      // One net per court: a multi-court tennis polygon repeats its
      // markings across, so a single net spanning the whole polygon
      // would cross both courts. Net posts sit just outside the painted
      // sidelines (texture boundary inset 7% across).
      const courts = kind === "tennis" ? tennisCourts : 1;
      const band = marked.short / courts;
      for (let c = 0; c < courts; c++) {
        const centre = marked.bMin + band * (c + 0.5);
        const half = Math.min(band / 2 - 0.1, band * 0.43 + 0.91);
        for (const s of [-1, 1])
          seg(uC, centre + s * half, 0, uC, centre + s * half, h + 0.08, 0.05, DARK);
        seg(uC, centre - half, h, uC, centre + half, h, 0.035, WHITE); // top tape
        nets.push([toWorld(uC, centre - half, 0.05), toWorld(uC, centre + half, 0.05),
                   toWorld(uC, centre + half, h), toWorld(uC, centre - half, h)]);
      }
    } else if (kind === "basketball") {
      for (const end of [-1, 1]) {
        const a = end < 0 ? marked.aMin + marked.long * 0.05
                          : marked.aMax - marked.long * 0.05;
        const pole = a - end * 1.1;
        seg(pole, vC, 0, pole, vC, 3.9, 0.09, GREY);
        seg(pole, vC, 3.75, a, vC, 3.55, 0.06, GREY);
        const [x, y, z] = toWorld(a, vC, 3.45);
        boxes.push({ x, y, z, sx: 0.06, sy: 1.05, sz: 1.8,
                     rotY: Math.atan2(f.ux, f.uz), color: WHITE });
        // rim: small orange ring in front of the board
        const rimA = a - end * 0.38, rimY = 3.05, rr = 0.23;
        for (let i = 0; i < 8; i++) {
          const t1 = (i / 8) * Math.PI * 2, t2 = ((i + 1) / 8) * Math.PI * 2;
          seg(rimA + Math.cos(t1) * rr, vC + Math.sin(t1) * rr, rimY,
              rimA + Math.cos(t2) * rr, vC + Math.sin(t2) * rr, rimY, 0.02, ORANGE);
        }
      }
    }

    const objs = [];
    const byColor = new Map();
    for (const s2 of segs) {
      const key = s2.color.join(",");
      if (!byColor.has(key)) byColor.set(key, []);
      byColor.get(key).push(s2);
    }
    for (const list of byColor.values()) {
      const mesh = makeSegmentMesh(list, segMatFor(list[0].color), 6, true);
      if (mesh) objs.push(mesh);
    }
    if (boxes.length) {
      const geo = new THREE.BoxGeometry(1, 1, 1);
      const mesh = new THREE.InstancedMesh(geo, boxMat, boxes.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(),
            e = new THREE.Euler(), sc = new THREE.Vector3(), pv = new THREE.Vector3();
      boxes.forEach((b, i) => {
        e.set(0, b.rotY, 0); q.setFromEuler(e);
        sc.set(b.sx, b.sy, b.sz); pv.set(b.x, b.y, b.z);
        m4.compose(pv, q, sc);
        mesh.setMatrixAt(i, m4);
        mesh.setColorAt(i, new THREE.Color(...b.color));
      });
      mesh.castShadow = true;
      objs.push(mesh);
    }
    for (const quad of nets) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(
        [...quad[0], ...quad[1], ...quad[2], ...quad[0], ...quad[2], ...quad[3]], 3));
      geo.computeVertexNormals();
      objs.push(new THREE.Mesh(geo, netMat));
    }
    if (objs.length) {
      const holder = new THREE.Group();
      for (const o of objs) holder.add(o);
      const cc = chunkCentre(f.cx, f.cz, 512);
      group.userData.addChunk(cc.cx, cc.cz, [{ dist: 1000, object: holder }]);
    }
  }

  for (const [kind, M] of Object.entries(mark)) {
    if (!M.idx.length) continue;
    const mat = new THREE.MeshStandardMaterial({
      map: textures[kind], transparent: true, roughness: 0.95, metalness: 0,
      side: THREE.DoubleSide, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -10,
    });
    addChunkedGeometry(group, M, mat,
      { cell: 512, dist: 1600, name: kind + "-markings", renderOrder: 6 });
  }
  console.log(`[pitches] ${records.length} pitches with markings/equipment`);
  return group;
}
