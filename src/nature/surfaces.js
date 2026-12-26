// Parking lots and paved squares / plazas.

import * as THREE from "three";
import { ringArea, hash01 } from "../geo.js";
import { makeParkingTexture, makePathTexture, makePathBump } from "../textures/index.js";
import { triangulateRing } from "./util.js";
import { createTimeSlicer } from "../coop.js";
import { makeLodGroup, addChunkedGeometry, LOD } from "./lod.js";
import { inPoly } from "../roads/lotPlanes.js";

// ------------------------------------------------------------------ parking lots & paved squares

const STALL_W = 2.7;   // metres per parking bay (texture tile width)
const PARK_TILE = 12.2; // bay 5.2 m + drive aisle 7.0 m (texture tile height)

export async function surfaceMesh(items, terrain, yOff, uvFn, mat, name, opts = {}) {
  const slice = createTimeSlicer();
  const pos = [], uv = [], col = [], idx = [];
  const c = new THREE.Color();
  let count = 0;
  const MAX_EDGE = 6; // subdivide so surface follows terrain curvature

  for (let itemIdx = 0; itemIdx < items.length; itemIdx++) {
    if ((itemIdx & 7) === 7) await slice();
    const item = items[itemIdx];
    const p = item.p || item;
    if (Math.abs(ringArea(p)) < 20) continue;
    const tri = triangulateRing(p);
    if (!tri) continue;
    const shade = 0.92 + hash01(count * 2.3 + 5) * 0.14;
    c.setRGB(shade, shade, shade);

    const verts = []; // [x,z,u,v]
    const vmap = new Map();
    const midCache = new Map();
    const base = pos.length / 3;
    const addVert = (x, z) => {
      const key = Math.round(x * 100) + "," + Math.round(z * 100);
      let vi = vmap.get(key);
      if (vi !== undefined) return vi;
      vi = verts.length / 4;
      const [u, vv] = uvFn(x, z, item);
      verts.push(x, z, u, vv);
      vmap.set(key, vi);
      const pl = item.pl; // levelled lot: one flat plane, not draped on the terrain
      pos.push(x, (pl ? pl[4] + pl[2] * (x - pl[0]) + pl[3] * (z - pl[1]) : terrain.heightAt(x, z)) + yOff, z);
      uv.push(u, vv);
      col.push(c.r, c.g, c.b);
      return vi;
    };
    const mid = (a, b) => {
      const lo = Math.min(a, b), hi = Math.max(a, b);
      const key = lo + ":" + hi;
      let m = midCache.get(key);
      if (m !== undefined) return m;
      const ax = verts[lo * 4], az = verts[lo * 4 + 1];
      const bx = verts[hi * 4], bz = verts[hi * 4 + 1];
      m = addVert((ax + bx) / 2, (az + bz) / 2);
      midCache.set(key, m);
      return m;
    };
    const emit = (a, b, d, depth) => {
      const ax = verts[a * 4], az = verts[a * 4 + 1];
      const bx = verts[b * 4], bz = verts[b * 4 + 1];
      const dx = verts[d * 4], dz = verts[d * 4 + 1];
      const lab = (ax - bx) ** 2 + (az - bz) ** 2;
      const lbc = (bx - dx) ** 2 + (bz - dz) ** 2;
      const lca = (dx - ax) ** 2 + (dz - az) ** 2;
      const longest = Math.max(lab, lbc, lca);
      if (longest <= MAX_EDGE * MAX_EDGE || depth >= 6) {
        idx.push(base + a, base + b, base + d);
        return;
      }
      let a2, b2, d2;
      if (lbc >= lab && lbc >= lca) { a2 = b; b2 = d; d2 = a; }
      else if (lca >= lab) { a2 = d; b2 = a; d2 = b; }
      else { a2 = a; b2 = b; d2 = d; }
      const m = mid(a2, b2);
      emit(a2, m, d2, depth + 1);
      emit(m, b2, d2, depth + 1);
    };

    for (const pt of tri.contour) addVert(pt.x, pt.y);
    for (const f of tri.faces) emit(f[0], f[1], f[2], 0);
    count++;
  }
  if (!idx.length) return null;

  // Chunked into the caller's LOD group when given (frustum + distance
  // culling per 512 m chunk); otherwise one merged mesh.
  if (opts.lodGroup) {
    addChunkedGeometry(opts.lodGroup, { pos, uv, col, idx }, mat, {
      cell: 512, dist: opts.dist ?? LOD.paved, name,
      renderOrder: opts.renderOrder || 0,
    });
    return opts.lodGroup;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = name;
  return mesh;
}

/** Parking lots (marked bays) and paved pedestrian squares draped on the terrain. */
export async function buildSurfaces(city, terrain, anisotropy = 8) {
  const group = makeLodGroup("surfaces", 512);

  const surfMat = (map, bumpMap = null) => new THREE.MeshStandardMaterial({
    map,
    bumpMap,
    bumpScale: bumpMap ? 0.8 : 0,
    vertexColors: true,
    roughness: 0.93,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });

  const LOT_Y_OFF = 0.2; // same lift the parking mesh is drawn with
  // Drawn surface height of a parking lot (what the car and the walker must stand on, the terrain
  // below it is graded 0.2 m lower), or -Infinity outside every lot / when the lot is above yRef.
  const lotGrid = new Map();
  for (const lot of city.parkings || []) {
    const p = lot.p; if (!p || p.length < 6) continue;
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (let i = 0; i < p.length; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]); }
    for (let gz = Math.floor(z0 / 64); gz <= Math.floor(z1 / 64); gz++)
      for (let gx = Math.floor(x0 / 64); gx <= Math.floor(x1 / 64); gx++) {
        const k = gx + "," + gz; let a = lotGrid.get(k); if (!a) lotGrid.set(k, (a = [])); a.push(lot);
      }
  }
  group.lotAt = (x, z, yRef = Infinity) => {
    const arr = lotGrid.get(Math.floor(x / 64) + "," + Math.floor(z / 64));
    if (!arr) return -Infinity;
    for (const lot of arr) {
      if (!inPoly(lot.p, x, z)) continue;
      const pl = lot.pl;
      const y = (pl ? pl[4] + pl[2] * (x - pl[0]) + pl[3] * (z - pl[1]) : terrain.heightAt(x, z)) + LOT_Y_OFF;
      if (y <= yRef + 0.5) return y;
    }
    return -Infinity;
  };

  if (city.parkings && city.parkings.length) {
    await surfaceMesh(
      city.parkings, terrain, LOT_Y_OFF,
      (x, z, lot) => {
        const a = lot.a || 0, ca = Math.cos(a), sa = Math.sin(a);
        return [(x * ca + z * sa) / STALL_W, (-x * sa + z * ca) / PARK_TILE];
      },
      surfMat(makeParkingTexture(anisotropy)),
      "parkings",
      { lodGroup: group, dist: LOD.paved }
    );
  }

  if (city.paved && city.paved.length) {
    // Plazas by surface tag: sett/cobble default, gravel, dirt, asphalt.
    const bySf = new Map();
    for (const item of city.paved) {
      const sf = item.sf || 0;
      if (!bySf.has(sf)) bySf.set(sf, []);
      bySf.get(sf).push(item);
    }
    const variant = { 0: "cobble", 1: "cobble", 2: "gravel", 3: "dirt", 4: "default" };
    for (const [sf, items] of bySf) {
      const v = variant[sf] || "cobble";
      await surfaceMesh(
        items, terrain, 0.2,
        (x, z) => [x / 3, z / 3],
        surfMat(makePathTexture(anisotropy, v), makePathBump(anisotropy, v)),
        "plazas",
        { lodGroup: group, dist: LOD.paved }
      );
    }
  }

  return group.children.length ? group : null;
}
