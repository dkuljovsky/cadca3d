// Surface overlays & vegetation: parks/pitches (greens), rivers & streams (water),
// parking lots & paved squares, and instanced forest trees.

import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { pointInPoly, ringArea, buildPolyIndex, hash01 } from "./geo.js";
import { addRibbon, subdivideFlat } from "./roads.js";
import { BAKED_GREEN_TYPES } from "./terrain.js";
import { makeGrassTexture, makeParkingTexture, makePavingTexture, makeRoadTexture } from "./textures.js";

const OVERLAY_GREEN = {
  grass: 0x7fae60,
  park: 0x76ab5c,
  pitch: 0x5f9e54,
  cemetery: 0xb0aca4,
  orchard: 0x93b167,
  garden: 0x84b363,
  stadium: 0x8ea08a,
  landfill: 0x8a7a63,
};

function triangulateRing(p) {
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

export function buildGreens(city, terrain, anisotropy = 8) {
  const pos = [], uv = [], col = [], idx = [];
  const cemPos = [], cemUv = [], cemCol = [], cemIdx = [];
  const lfPos = [], lfUv = [], lfCol = [], lfIdx = [];
  const c = new THREE.Color();
  const types = city.meta.greenTypes;
  let count = 0;
  let cemCount = 0;
  let lfCount = 0;

  for (const g of city.greens) {
    const type = types[g.k];
    if (BAKED_GREEN_TYPES.has(type)) continue;
    const hex = OVERLAY_GREEN[type];
    if (!hex) continue;
    if (Math.abs(ringArea(g.p)) < 30) continue;
    const tri = triangulateRing(g.p);
    if (!tri) continue;

    const isCemetery = type === "cemetery";
    const isLandfill = type === "landfill";
    const P = isCemetery ? cemPos : isLandfill ? lfPos : pos;
    const U = isCemetery ? cemUv : isLandfill ? lfUv : uv;
    const Cc = isCemetery ? cemCol : isLandfill ? lfCol : col;
    const I = isCemetery ? cemIdx : isLandfill ? lfIdx : idx;
    const base = P.length / 3;
    const shadeBase = isCemetery ? cemCount : isLandfill ? lfCount : count;
    const shade = 0.92 + hash01(shadeBase * 1.9 + 11) * 0.16;
    c.setHex(hex);
    if (isCemetery) c.setRGB(0.72, 0.70, 0.66);
    else if (isLandfill) c.lerp(new THREE.Color(0x6f6252), 0.35);
    const color = [c.r * shade, c.g * shade, c.b * shade];

    const verts = [];
    const vmap = new Map();
    const midCache = new Map();
    const uvScale = (isCemetery || isLandfill) ? 6 : 9;
    const yOff = (isLandfill ? 0.35 : 0.12);
    const addVert = (x, z) => {
      const key = Math.round(x * 100) + "," + Math.round(z * 100);
      let vi = vmap.get(key);
      if (vi !== undefined) return vi;
      vi = verts.length / 2;
      verts.push(x, z);
      vmap.set(key, vi);
      P.push(x, terrain.heightAt(x, z) + yOff, z);
      U.push(x / uvScale, z / uvScale);
      Cc.push(color[0], color[1], color[2]);
      return vi;
    };
    for (const pt of tri.contour) addVert(pt.x, pt.y);
    const mid = (a,b) => {
      const lo=Math.min(a,b), hi=Math.max(a,b), key=lo+":"+hi;
      let m = midCache.get(key); if (m !== undefined) return m;
      m = addVert((verts[lo*2]+verts[hi*2])/2, (verts[lo*2+1]+verts[hi*2+1])/2);
      midCache.set(key, m); return m;
    };
    const emit = (a,b,d,depth) => {
      const ax=verts[a*2],az=verts[a*2+1],bx=verts[b*2],bz=verts[b*2+1],cx=verts[d*2],cz=verts[d*2+1];
      const lab=(ax-bx)**2+(az-bz)**2, lbc=(bx-cx)**2+(bz-cz)**2, lca=(cx-ax)**2+(cz-az)**2;
      const longest=Math.max(lab,lbc,lca);
      const maxEdge = (isLandfill ? 3 : 6);
      if (longest <= maxEdge*maxEdge || depth >= 8) { I.push(base+a, base+b, base+d); return; }
      let a2,b2,d2; if (lbc>=lab && lbc>=lca){a2=b;b2=d;d2=a;} else if (lca>=lab){a2=d;b2=a;d2=b;} else {a2=a;b2=b;d2=d;}
      const mpt = mid(a2,b2); emit(a2,mpt,d2,depth+1); emit(mpt,b2,d2,depth+1);
    };
    for (const f of tri.faces) emit(f[0], f[1], f[2], 0);
    if (isCemetery) cemCount++; else if (isLandfill) lfCount++; else count++;
  }

  const group = new THREE.Group();
  group.name = "greens";

  if (idx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      map: makeGrassTexture(anisotropy),
      vertexColors: true,
      roughness: 1.0,
      metalness: 0.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.renderOrder = 2;
    mesh.name = "parks";
    group.add(mesh);
  }

  if (cemIdx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(cemPos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(cemUv, 2));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(cemCol, 3));
    geo.setIndex(cemIdx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      map: makePavingTexture(anisotropy),
      vertexColors: true,
      roughness: 1.0,
      metalness: 0.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.name = "cemeteries";
    group.add(mesh);
  }

  if (lfIdx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(lfPos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(lfUv, 2));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(lfCol, 3));
    geo.setIndex(lfIdx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      map: makePavingTexture(anisotropy),
      vertexColors: true,
      roughness: 1.0,
      metalness: 0.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.name = "landfills";
    group.add(mesh);
  }

  return group.children.length ? group : null;
}

export function buildWater(city, terrain) {
  const group = new THREE.Group();
  group.name = "water";

  // Water surfaces follow the carved channels, so the big triangles from
  // triangulating a river outline would bridge across the banks and get pierced
  // by terrain. Bisect long triangles until every edge is short, sampling the
  // exact terrain surface at each vertex (midpoints are cached per edge so the
  // mesh stays indexed and its normals stay smooth).
  const MAX_EDGE = 10;
  const Y_OFF = 0.38;
  const pos = [], col = [], idx = [];
  const c = new THREE.Color();
  const smoothWaterH = (x, z) => {
    const o = 14;
    return (
      terrain.heightAt(x, z) * 2 +
      terrain.heightAt(x + o, z) + terrain.heightAt(x - o, z) +
      terrain.heightAt(x, z + o) + terrain.heightAt(x, z - o) +
      terrain.heightAt(x + o, z + o) + terrain.heightAt(x - o, z - o) +
      terrain.heightAt(x + o, z - o) + terrain.heightAt(x - o, z + o)
    ) / 10;
  };

  for (let wi = 0; wi < city.waters.length; wi++) {
    const poly = city.waters[wi];
    const tri = triangulateRing(poly);
    if (!tri) continue;
    const shadeBase = 0.9 + hash01(wi * 3.3) * 0.2;
    const verts = []; // [x, z] in push order
    const vmap = new Map();
    const midCache = new Map();
    const vertex = (x, z) => {
      const key = Math.round(x * 100) + "," + Math.round(z * 100);
      let vi = vmap.get(key);
      if (vi !== undefined) return vi;
      vi = verts.length / 2;
      verts.push(x, z);
      vmap.set(key, vi);
      pos.push(x, smoothWaterH(x, z) + Y_OFF, z);
      c.setHex(0x2c6d90).multiplyScalar(shadeBase * (0.93 + hash01(x * 0.021 + z * 0.017) * 0.12));
      col.push(c.r, c.g, c.b);
      return vi;
    };
    const contour = tri.contour;
    const base = pos.length / 3; // global index of local vertex 0
    for (const pt of contour) vertex(pt.x, pt.y);
    const mid = (a, b) => {
      const lo = Math.min(a, b), hi = Math.max(a, b);
      const key = lo + ":" + hi;
      let m = midCache.get(key);
      if (m !== undefined) return m;
      m = vertex((verts[lo * 2] + verts[hi * 2]) / 2, (verts[lo * 2 + 1] + verts[hi * 2 + 1]) / 2);
      midCache.set(key, m);
      return m;
    };
    const emit = (a, b, d, depth) => {
      const ax = verts[a * 2], az = verts[a * 2 + 1];
      const bx = verts[b * 2], bz = verts[b * 2 + 1];
      const cx = verts[d * 2], cz = verts[d * 2 + 1];
      const lab = (ax - bx) ** 2 + (az - bz) ** 2;
      const lbc = (bx - cx) ** 2 + (bz - cz) ** 2;
      const lca = (cx - ax) ** 2 + (cz - az) ** 2;
      const longest = Math.max(lab, lbc, lca);
      if (longest <= MAX_EDGE * MAX_EDGE || depth >= 7) {
        idx.push(base + a, base + b, base + d);
        return;
      }
      // split the longest edge at its midpoint through the opposite vertex
      let a2, b2, d2;
      if (lbc >= lab && lbc >= lca) { a2 = b; b2 = d; d2 = a; }
      else if (lca >= lab) { a2 = d; b2 = a; d2 = b; }
      else { a2 = a; b2 = b; d2 = d; }
      const m = mid(a2, b2);
      emit(a2, m, d2, depth + 1);
      emit(m, b2, d2, depth + 1);
    };
    for (const f of tri.faces) emit(f[0], f[1], f[2], 0);
  }

  const waterMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.1,
    metalness: 0.05,
    transparent: true,
    opacity: 0.72, // carved riverbed shows through → reads as clear, shallow water
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -6,
  });

  if (idx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const m = new THREE.Mesh(geo, waterMat);
    m.name = "water-polygons";
    group.add(m);
  }

  // streams / rivers drawn as centre-line ribbons
  if (city.waterLines && city.waterLines.length) {
    const waterPolys = city.waters || [];
    const midInsidePoly = (p) => {
      const n = p.length / 2;
      const x = p[(n >> 1) * 2], z = p[(n >> 1) * 2 + 1];
      for (const wp of waterPolys) if (pointInPoly(x, z, wp)) return true;
      return false;
    };
    const inWaterPoly = (x, z) => {
      for (const wp of waterPolys) if (pointInPoly(x, z, wp)) return true;
      return false;
    };
    // Don't draw water on top of vehicle roads (non-bridge). Bridges are fine (water passes below).
    const roadClasses = city.meta?.roadClasses || [];
    const PATH = new Set(["footway","path","cycleway","steps","pedestrian","track"]);
    const roadGrid = new Map();
    const rCell = 24;
    const addRoadSeg = (ax,az,bx,bz,hw) => {
      const minX=Math.min(ax,bx)-hw,maxX=Math.max(ax,bx)+hw,minZ=Math.min(az,bz)-hw,maxZ=Math.max(az,bz)+hw;
      const i0=Math.floor(minX/rCell),i1=Math.floor(maxX/rCell),j0=Math.floor(minZ/rCell),j1=Math.floor(maxZ/rCell);
      const seg={ax,az,bx,bz,hw};
      for(let j=j0;j<=j1;j++) for(let i=i0;i<=i1;i++){ const k=i+","+j; let a=roadGrid.get(k); if(!a) roadGrid.set(k,(a=[])); a.push(seg); }
    };
    for (const r of (city.roads || [])) {
      const cls = roadClasses[r.k]; if (!cls || PATH.has(cls.name)) continue;
      if (r.b > 0) continue; // bridge over water: keep water below
      const hw = (r.w || cls.width) / 2 + 0.4;
      const p = r.p;
      for (let i=0;i+3<p.length;i+=2) addRoadSeg(p[i],p[i+1],p[i+2],p[i+3],hw);
    }
    const onRoad = (x,z) => {
      const arr = roadGrid.get(Math.floor(x/rCell)+","+Math.floor(z/rCell));
      if (!arr) return false;
      for (const s of arr) {
        const dx=s.bx-s.ax,dz=s.bz-s.az,l2=dx*dx+dz*dz;
        let t=l2>0?((x-s.ax)*dx+(z-s.az)*dz)/l2:0; t=t<0?0:t>1?1:t;
        const ex=s.ax+dx*t-x, ez=s.az+dz*t-z;
        if (ex*ex+ez*ez <= s.hw*s.hw) return true;
      }
      return false;
    };

    const out = { pos: [], uv: [], idx: [] };
    for (const wl of city.waterLines) {
      // Avoid double-rendering where a wide river is already a water polygon.
      if (wl.w >= 8 && midInsidePoly(wl.p)) continue;
      const pts = subdivideFlat(wl.p, 6);
      let run = [];
      const flush = () => {
        if (run.length < 4) { run = []; return; }
        // Smooth water surface so it doesn't follow terrain bumps.
        addRibbon(out, run, Math.max(1.3, wl.w), 0.34, 8, terrain, 0, null, 24, false);
        run = [];
      };
      for (let i=0;i<pts.length;i+=2) {
        const x=pts[i], z=pts[i+1];
        if (onRoad(x,z) || inWaterPoly(x, z)) { flush(); }
        else { run.push(x,z); }
      }
      flush();
    }
    if (out.idx.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(out.pos, 3));
      geo.setAttribute("uv", new THREE.Float32BufferAttribute(out.uv, 2));
      geo.setIndex(out.idx);
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      const lineMat = new THREE.MeshStandardMaterial({
        color: 0x3f87a8, roughness: 0.14, metalness: 0.05,
        transparent: true, opacity: 0.78,
        side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
      });
      const m = new THREE.Mesh(geo, lineMat);
      m.name = "water-streams";
      group.add(m);
    }
  }

  return group.children.length ? group : null;
}

// ------------------------------------------------------------------ parking lots & paved squares

const STALL_W = 2.7;   // metres per parking bay (texture tile width)
const PARK_TILE = 12.2; // bay 5.2 m + drive aisle 7.0 m (texture tile height)

function surfaceMesh(items, terrain, yOff, uvFn, mat, name) {
  const pos = [], uv = [], col = [], idx = [];
  const c = new THREE.Color();
  let count = 0;
  const MAX_EDGE = 6; // subdivide so surface follows terrain curvature

  for (const item of items) {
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
      pos.push(x, terrain.heightAt(x, z) + yOff, z);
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
export function buildSurfaces(city, terrain, anisotropy = 8) {
  const group = new THREE.Group();
  group.name = "surfaces";

  const surfMat = (map) => new THREE.MeshStandardMaterial({
    map,
    vertexColors: true,
    roughness: 0.95,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });

  if (city.parkings && city.parkings.length) {
    const mesh = surfaceMesh(
      city.parkings, terrain, 0.2,
      (x, z, lot) => {
        const a = lot.a || 0, ca = Math.cos(a), sa = Math.sin(a);
        return [(x * ca + z * sa) / STALL_W, (-x * sa + z * ca) / PARK_TILE];
      },
      surfMat(makeParkingTexture(anisotropy)),
      "parkings"
    );
    if (mesh) group.add(mesh);
  }

  if (city.paved && city.paved.length) {
    const mesh = surfaceMesh(
      city.paved, terrain, 0.2,
      (x, z) => [x / 2.4, z / 2.4],
      surfMat(makePavingTexture(anisotropy)),
      "plazas"
    );
    if (mesh) group.add(mesh);
  }

  return group.children.length ? group : null;
}

function distToSegSq(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + dx * t - px, ez = az + dz * t - pz;
  return ex * ex + ez * ez;
}

function distToPolylineSq(px, pz, flat) {
  let best = Infinity;
  for (let i = 0; i + 3 < flat.length; i += 2) {
    const d = distToSegSq(px, pz, flat[i], flat[i + 1], flat[i + 2], flat[i + 3]);
    if (d < best) best = d;
  }
  return best;
}

function insideBuildingFootprint(x, z, s) {
  if (!pointInPoly(x, z, s.p)) return false;
  const holes = s.holes;
  if (holes) for (let i = 0; i < holes.length; i++) if (pointInPoly(x, z, holes[i])) return false;
  return true;
}

function pushBox(out, cx, cy, cz, hw, hh, hd, col) {
  const [r, g, b] = col;
  const x0 = cx - hw, x1 = cx + hw, y0 = cy - hh, y1 = cy + hh, z0 = cz - hd, z1 = cz + hd;
  const faces = [
    [[x1,y0,z0],[x1,y0,z1],[x1,y1,z1],[x1,y1,z0],[1,0,0]],
    [[x0,y0,z1],[x0,y0,z0],[x0,y1,z0],[x0,y1,z1],[-1,0,0]],
    [[x0,y1,z0],[x1,y1,z0],[x1,y1,z1],[x0,y1,z1],[0,1,0]],
    [[x0,y0,z1],[x1,y0,z1],[x1,y0,z0],[x0,y0,z0],[0,-1,0]],
    [[x0,y0,z1],[x0,y1,z1],[x1,y1,z1],[x1,y0,z1],[0,0,1]],
    [[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],[x0,y0,z0],[0,0,-1]],
  ];
  for (const [a,bb,c2,d,nv] of faces) {
    const o = out.pos.length / 3;
    out.pos.push(...a, ...bb, ...c2, ...d);
    for (let i = 0; i < 4; i++) { out.nor.push(...nv); out.col.push(r,g,b); }
    out.uv.push(0,0,1,0,1,1,0,1);
    out.idx.push(o, o+1, o+2, o, o+2, o+3);
  }
}

function polyCentroid(p) {
  let sx = 0, sz = 0, n = p.length / 2;
  // last point may repeat first
  const m = n > 1 && p[0] === p[p.length - 2] && p[1] === p[p.length - 1] ? n - 1 : n;
  for (let i = 0; i < m; i++) { sx += p[i * 2]; sz += p[i * 2 + 1]; }
  return [sx / m, sz / m];
}

function mainChurchYardPoly(city) {
  const buildings = city.buildings || [];
  const center = city.meta.lookAt || [0, 0];
  let church = null;
  for (const b of buildings) {
    if (b.lm?.t === "church" && /bartolomej/i.test(b.lm?.n || "")) { church = b; break; }
  }
  if (!church) {
    let best = Infinity;
    for (const b of buildings) {
      if (b.lm?.t !== "church") continue;
      const [cx, cz] = polyCentroid(b.p);
      const d = Math.hypot(cx - center[0], cz - center[1]);
      if (d < best) { best = d; church = b; }
    }
  }
  if (!church) return null;
  const [ccx, ccz] = polyCentroid(church.p);
  const types = city.meta.greenTypes;
  for (let i = 0; i < (city.greens || []).length; i++) {
    const g = city.greens[i];
    const t = types[g.k];
    if (t !== "park" && t !== "grass" && t !== "garden" && t !== "cemetery") continue;
    if (pointInPoly(ccx, ccz, g.p)) return g.p;
  }
  return null;
}

function isMainChurchYardGreen(city, g) {
  const yard = mainChurchYardPoly(city);
  if (!yard) return false;
  // same polygon object/shape check by centroid+area heuristic
  const [gx, gz] = polyCentroid(g.p);
  return pointInPoly(gx, gz, yard) && Math.abs(ringArea(g.p) - ringArea(yard)) < 1;
}

/**
 * Special detailing for the main church grounds: grass is already the park
 * overlay, but we add trees inside the yard and a fence with gate openings
 * where footways enter.
 */
export function buildLandmarkGrounds(city, terrain, collision = null) {
  // Custom church-yard fence/trees removed by request.
  return null;
  const buildings = city.buildings || [];
  const center = city.meta.lookAt || [0, 0];
  // main church: prefer St. Bartholomew, else nearest church to centre
  let church = null;
  for (const b of buildings) {
    if (b.lm?.t === "church" && /bartolomej/i.test(b.lm?.n || "")) { church = b; break; }
  }
  if (!church) {
    let best = Infinity;
    for (const b of buildings) {
      if (b.lm?.t !== "church") continue;
      const [cx, cz] = polyCentroid(b.p);
      const d = Math.hypot(cx - center[0], cz - center[1]);
      if (d < best) { best = d; church = b; }
    }
  }
  if (!church) return null;

  const [ccx, ccz] = polyCentroid(church.p);
  // find the park/green polygon containing the church (or nearest containing-like)
  const types = city.meta.greenTypes;
  let yard = null, yardIdx = -1;
  for (let i = 0; i < (city.greens || []).length; i++) {
    const g = city.greens[i];
    const t = types[g.k];
    if (t !== "park" && t !== "grass" && t !== "garden" && t !== "cemetery") continue;
    if (pointInPoly(ccx, ccz, g.p)) { yard = g.p; yardIdx = i; break; }
  }
  if (!yard) {
    // fallback: nearest park to church
    let best = Infinity;
    for (let i = 0; i < (city.greens || []).length; i++) {
      const g = city.greens[i];
      const t = types[g.k];
      if (t !== "park" && t !== "grass" && t !== "garden") continue;
      const [gx, gz] = polyCentroid(g.p);
      const d = Math.hypot(gx - ccx, gz - ccz);
      if (d < best) { best = d; yard = g.p; yardIdx = i; }
    }
  }
  if (!yard) return null;

  const group = new THREE.Group();
  group.name = "landmark-grounds";

  // ---- fence around the yard boundary (with gate gaps at walkways)
  const classes = city.meta.roadClasses;
  const walkways = [];
  for (const r of city.roads || []) {
    const cls = classes[r.k];
    if (!cls) continue;
    const n = cls.name;
    if (n === "footway" || n === "path" || n === "steps" || n === "cycleway" || n === "pedestrian" || n === "service") {
      walkways.push(r.p);
    }
  }
  const nearWalkway = (x, z, r) => {
    const rr = r * r;
    for (const w of walkways) if (distToPolylineSq(x, z, w) <= rr) return true;
    return false;
  };

  const fence = { pos: [], nor: [], uv: [], col: [], idx: [] };
  const postH = 1.25;
  const postR = 0.055;
  const railH = [0.38, 0.72, 1.08];
  const metalCol = [0.22, 0.24, 0.26];
  const postCol = [0.18, 0.2, 0.22];
  const ring = yard;
  const n = ring.length / 2;
  const m = (n > 1 && ring[0] === ring[ring.length - 2] && ring[1] === ring[ring.length - 1]) ? n - 1 : n;

  // build a list of fence post positions along the boundary, skipping gates
  const posts = [];
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    const ax = ring[i * 2], az = ring[i * 2 + 1];
    const bx = ring[j * 2], bz = ring[j * 2 + 1];
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) continue;
    const steps = Math.max(1, Math.ceil(len / 2.2));
    for (let s = 0; s < steps; s++) { // omit last (next edge adds it) except final edge
      if (i < m - 1 && s === steps) continue;
      const t = s / steps;
      const x = ax + dx * t, z = az + dz * t;
      // gate opening: skip posts near walkways crossing the boundary
      if (nearWalkway(x, z, 2.4)) continue;
      posts.push({ x, z, i, t, nx: -dz / len, nz: dx / len });
    }
  }

  // place posts
  for (const p of posts) {
    const y = terrain.heightAt(p.x, p.z) + 0.12;
    pushBox(fence, p.x, y + postH / 2, p.z, postR, postH / 2, postR, postCol);
    // small finial
    pushBox(fence, p.x, y + postH + 0.06, p.z, postR * 1.4, 0.06, postR * 1.4, postCol);
  }

  // rails between consecutive posts that belong to same edge run and are close
  // (skip gaps = gates)
  for (let a = 0; a < posts.length; a++) {
    // find next post that is close and roughly along boundary
    let best = -1, bestD = Infinity;
    for (let b = 0; b < posts.length; b++) {
      if (a === b) continue;
      const d = Math.hypot(posts[b].x - posts[a].x, posts[b].z - posts[a].z);
      if (d < 0.5 || d > 3.2) continue;
      // prefer next in sequence
      const score = d + (b === (a + 1) % posts.length ? -0.5 : 0);
      if (score < bestD) { bestD = score; best = b; }
    }
    if (best < 0) continue;
    const A = posts[a], B = posts[best];
    // avoid double-drawing: only draw if A index < B index in array or wrap case
    if (!(best === (a + 1) % posts.length)) continue;
    const mx = (A.x + B.x) / 2, mz = (A.z + B.z) / 2;
    // don't bridge a gate
    if (nearWalkway(mx, mz, 2.0)) continue;
    const dx = B.x - A.x, dz = B.z - A.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.3 || len > 3.5) continue;
    const yaw = Math.atan2(dz, dx);
    for (const rh of railH) {
      const y0 = terrain.heightAt(A.x, A.z) + 0.12;
      const y1 = terrain.heightAt(B.x, B.z) + 0.12;
      const y = (y0 + y1) / 2 + rh;
      // rail as a thin box oriented along the segment
      // approximate with axis-aligned-ish box by using pushBox in local coords via manual verts
      const hw = len / 2, hh = 0.035, hd = 0.025;
      const cos = Math.cos(yaw), sin = Math.sin(yaw);
      // 8 corners of oriented box
      const corners = [
        [-hw,-hh,-hd],[hw,-hh,-hd],[hw,hh,-hd],[-hw,hh,-hd],
        [-hw,-hh,hd],[hw,-hh,hd],[hw,hh,hd],[-hw,hh,hd],
      ].map(([lx,ly,lz]) => [mx + lx*cos - lz*sin, y + ly, mz + lx*sin + lz*cos]);
      const faces = [
        [0,1,2,3,[0,0,-1]],[4,6,5,7,[0,0,1]],[0,4,5,1,[0,-1,0]],[2,6,7,3,[0,1,0]],[0,3,7,4,[-1,0,0]],[1,5,6,2,[1,0,0]]
      ];
      // normals need rotation too; easier to compute from face
      const addFace = (ia,ib,ic,id) => {
        const pa=corners[ia], pb=corners[ib], pc=corners[ic];
        const ux=pb[0]-pa[0], uy=pb[1]-pa[1], uz=pb[2]-pa[2];
        const vx=pc[0]-pa[0], vy=pc[1]-pa[1], vz=pc[2]-pa[2];
        let nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
        const nl=Math.hypot(nx,ny,nz)||1; nx/=nl; ny/=nl; nz/=nl;
        const o = fence.pos.length/3;
        fence.pos.push(...corners[ia],...corners[ib],...corners[ic],...corners[id]);
        for(let k=0;k<4;k++){ fence.nor.push(nx,ny,nz); fence.col.push(...metalCol); }
        fence.uv.push(0,0,1,0,1,1,0,1);
        fence.idx.push(o,o+1,o+2,o,o+2,o+3);
      };
      addFace(0,1,2,3); addFace(4,6,5,7); addFace(0,4,5,1); addFace(2,6,7,3); addFace(0,3,7,4); addFace(1,5,6,2);
    }
  }

  if (fence.idx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(fence.pos, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(fence.nor, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(fence.uv, 2));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(fence.col, 3));
    geo.setIndex(fence.idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.35 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = "church-fence";
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  // ---- trees inside the church yard (avoid building, walkways, fence line)
  const yardTrees = [];
  // collect building footprints to avoid (church itself + any others inside)
  const avoidBlds = buildings.filter((b) => {
    const [bx, bz] = polyCentroid(b.p);
    return pointInPoly(bx, bz, yard);
  });
  const insideAnyBuilding = (x, z) => {
    for (const b of avoidBlds) {
      // quick bbox
      let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
      for (let i=0;i<b.p.length;i+=2){const px=b.p[i],pz=b.p[i+1]; if(px<minX)minX=px; if(px>maxX)maxX=px; if(pz<minZ)minZ=pz; if(pz>maxZ)maxZ=pz;}
      if (x < minX-2 || x>maxX+2 || z<minZ-2 || z>maxZ+2) continue;
      if (pointInPoly(x,z,b.p)) return true;
      // near edge
      for(let i=0;i+3<b.p.length;i+=2){ if (distToSegSq(x,z,b.p[i],b.p[i+1],b.p[i+2],b.p[i+3]) < 2.5*2.5) return true; }
    }
    return false;
  };

  // bounding box of yard
  let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
  for (let i=0;i<m;i++){ const x=ring[i*2], z=ring[i*2+1]; if(x<minX)minX=x; if(x>maxX)maxX=x; if(z<minZ)minZ=z; if(z>maxZ)maxZ=z; }
  const rng = mulberry32((yardIdx + 1) * 9781 + 17);
  const spacing = 7.5;
  for (let x = minX + 2; x <= maxX - 2; x += spacing) {
    for (let z = minZ + 2; z <= maxZ - 2; z += spacing) {
      const jx = x + (rng() - 0.5) * spacing * 0.75;
      const jz = z + (rng() - 0.5) * spacing * 0.75;
      if (!pointInPoly(jx, jz, yard)) continue;
      // keep off fence line
      let dEdge = Infinity;
      for (let i=0;i<m;i++){ const j=(i+1)%m; const d=distToSegSq(jx,jz, ring[i*2],ring[i*2+1], ring[j*2],ring[j*2+1]); if(d<dEdge) dEdge=d; }
      if (dEdge < 2.2*2.2) continue;
      if (nearWalkway(jx, jz, 2.8)) continue;
      if (insideAnyBuilding(jx, jz)) continue;
      if (collision && collision.blocked && collision.blocked(jx, jz)) continue;
      const h = 7.5 + rng() * 5.5;
      yardTrees.push({ x: jx, y: terrain.heightAt(jx, jz), z: jz, h, r: rng(), rot: rng() * Math.PI * 2, hue: rng(), wide: 0.9 + rng() * 0.35, tall: 0.85 + rng() * 0.2, light: rng() * 0.04 });
    }
  }
  // a couple of extra trees near corners/empty spots for richness
  for (let t = 0; t < 80; t++) {
    const jx = minX + rng() * (maxX-minX);
    const jz = minZ + rng() * (maxZ-minZ);
    if (!pointInPoly(jx, jz, yard)) continue;
    let dEdge = Infinity; for (let i=0;i<m;i++){ const j=(i+1)%m; const d=distToSegSq(jx,jz, ring[i*2],ring[i*2+1], ring[j*2],ring[j*2+1]); if(d<dEdge) dEdge=d; }
    if (dEdge < 2.2*2.2) continue;
    if (nearWalkway(jx, jz, 2.8)) continue;
    if (insideAnyBuilding(jx, jz)) continue;
    if (yardTrees.some((o) => Math.hypot(o.x-jx, o.z-jz) < 4.2)) continue;
    const h = 7 + rng() * 6;
    yardTrees.push({ x: jx, y: terrain.heightAt(jx, jz), z: jz, h, r: rng(), rot: rng() * Math.PI * 2, hue: rng(), wide: 0.9 + rng() * 0.35, tall: 0.85 + rng() * 0.2, light: rng() * 0.04 });
  }

  if (yardTrees.length) {
    const geos = makeTreeGeometries();
    const byKind = { spruce: [], pine: [], deciduous: [] };
    for (const t of yardTrees) {
      const kind = t.r < 0.55 ? "deciduous" : (t.r < 0.8 ? "spruce" : "pine");
      byKind[kind].push(t);
    }
    const dummy = new THREE.Object3D();
    const tg = new THREE.Group();
    tg.name = "church-yard-trees";
    const addYard = (kind, foliageGeo, trunkGeo, trunkScale) => {
      const arr = byKind[kind];
      if (!arr.length) return;
      const foliageMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, metalness: 0 });
      const trunkMat = new THREE.MeshStandardMaterial({ color: kind === "deciduous" ? 0x5a4635 : 0x4a3a2a, roughness: 1 });
      const foliage = new THREE.InstancedMesh(foliageGeo, foliageMat, arr.length);
      const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, arr.length);
      for (let i = 0; i < arr.length; i++) {
        const t = arr[i];
        dummy.position.set(t.x, t.y - 0.1, t.z);
        dummy.rotation.set(0, t.rot, 0);
        dummy.scale.set(t.h * t.wide, t.h * t.tall, t.h * t.wide);
        dummy.updateMatrix();
        foliage.setMatrixAt(i, dummy.matrix);
        foliage.setColorAt(i, treeColor(kind, t.hue, t.r, kind === "deciduous"));
        dummy.position.set(t.x, t.y - 0.05, t.z);
        dummy.scale.set(t.h * trunkScale, t.h, t.h * trunkScale);
        dummy.updateMatrix();
        trunks.setMatrixAt(i, dummy.matrix);
      }
      foliage.instanceMatrix.needsUpdate = true;
      if (foliage.instanceColor) foliage.instanceColor.needsUpdate = true;
      foliage.castShadow = true; foliage.receiveShadow = true;
      trunks.instanceMatrix.needsUpdate = true;
      trunks.castShadow = false; trunks.receiveShadow = true;
      tg.add(foliage, trunks);
    };
    addYard("spruce", geos.spruce, geos.trunkConifer, 0.14);
    addYard("pine", geos.pine, geos.trunkConifer, 0.13);
    addYard("deciduous", geos.deciduous, geos.trunkDeciduous, 0.16);
    group.add(tg);
    group.userData.yardTreeCount = yardTrees.length;
  }

  group.userData.yardGreenIndex = yardIdx;
  return group;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ trees

const TREE_CHUNK = 900;      // metres per instanced chunk (frustum/shadow culling unit)
const TREE_CLEAR_CELL = 48;  // spatial hash cell for roads / rails / streams

/** Value noise in [0,1]: smooth pseudo-random field used to clump trees. */
function smoothNoise(x, z, size, seed) {
  const fx = x / size, fz = z / size;
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const tx = fx - ix, tz = fz - iz;
  const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
  const h = (i, j) => hash01(i * 127.1 + j * 311.7 + seed);
  const a = h(ix, iz), b = h(ix + 1, iz), c = h(ix, iz + 1), d = h(ix + 1, iz + 1);
  const top = a + (b - a) * sx, bot = c + (d - c) * sx;
  return top + (bot - top) * sz;
}

function makeLeafTexture(kind = "deciduous") {
  const size = 128;
  const c = document.createElement("canvas");
  c.width = size; c.height = size;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, size, size);
  const rng = mulberry32(kind === "spruce" ? 11 : kind === "pine" ? 22 : 33);

  const blob = (x, y, rx, ry, a) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(rx, ry);
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,255,255,${a})`;
    ctx.fill();
    ctx.restore();
  };

  if (kind === "deciduous") {
    // soft leafy canopy silhouette
    blob(64, 62, 44, 40, 0.95);
    blob(40, 74, 20, 22, 0.85);
    blob(88, 74, 20, 22, 0.85);
    blob(64, 38, 28, 22, 0.9);
    blob(52, 52, 22, 26, 0.35);
    blob(78, 56, 20, 24, 0.35);
    // inner gaps
    for (let i = 0; i < 18; i++) {
      const a = rng() * Math.PI * 2, r = 10 + rng() * 28;
      blob(64 + Math.cos(a) * r, 62 + Math.sin(a) * r * 0.8, 4 + rng() * 7, 4 + rng() * 7, 0.18 + rng() * 0.18);
    }
    // edge leaf notches
    ctx.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 28; i++) {
      const a = rng() * Math.PI * 2;
      const rr = 38 + rng() * 12;
      blob(64 + Math.cos(a) * rr, 62 + Math.sin(a) * rr * 0.85, 3 + rng() * 5, 3 + rng() * 5, 0.55);
    }
    ctx.globalCompositeOperation = "source-over";
  } else {
    // conifer: layered triangle-ish silhouette
    const layers = [
      [64, 28, 18, 18], [64, 48, 28, 20], [64, 72, 38, 24], [64, 96, 44, 20]
    ];
    for (const [x, y, rx, ry] of layers) blob(x, y, rx, ry, 0.94);
    ctx.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 26; i++) {
      const y = 20 + rng() * 90;
      const w = 18 + (y - 20) * 0.35;
      const side = rng() > 0.5 ? 1 : -1;
      blob(64 + side * (w * (0.5 + rng() * 0.6)), y, 3 + rng() * 5, 2 + rng() * 4, 0.6);
    }
    ctx.globalCompositeOperation = "source-over";
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeCrossPlanes(w, h, y, planes = 2) {
  const geos = [];
  for (let i = 0; i < planes; i++) {
    const g = new THREE.PlaneGeometry(w, h);
    g.rotateY((Math.PI / planes) * i);
    g.translate(0, y, 0);
    geos.push(g);
  }
  return geos;
}

function makeTreeGeometries() {
  // Base (always rendered): cheap but readable silhouettes.
  const spruceLo = mergeGeometries([
    ...makeCrossPlanes(0.90, 0.78, 0.56, 2),
    ...makeCrossPlanes(0.52, 0.58, 1.02, 2),
  ]);
  const pineLo = mergeGeometries([
    ...makeCrossPlanes(0.84, 0.72, 0.78, 2),
    ...makeCrossPlanes(0.44, 0.52, 1.16, 2),
  ]);
  // Broadleaved base: 4 planes (8 sides) so it has volume even at distance.
  const deciduousLo = mergeGeometries([
    ...makeCrossPlanes(0.98, 0.80, 0.78, 4),
    ...makeCrossPlanes(0.72, 0.56, 0.56, 2),
  ]);

  // Extra near-only detail (added on top of base).
  const spruceHi = mergeGeometries([
    ...makeCrossPlanes(0.74, 0.58, 0.72, 2),
    ...makeCrossPlanes(0.30, 0.42, 1.20, 1),
  ]);
  const pineHi = mergeGeometries([
    ...makeCrossPlanes(0.66, 0.54, 0.98, 2),
  ]);
  const deciduousHi = mergeGeometries([
    ...makeCrossPlanes(0.84, 0.66, 0.60, 4),
    ...makeCrossPlanes(0.58, 0.50, 1.02, 2),
    ...makeCrossPlanes(0.42, 0.34, 0.92, 2),
  ]);

  // Trunks
  const trunkConifer = new THREE.CylinderGeometry(0.045, 0.11, 0.56, 5, 1);
  trunkConifer.translate(0, 0.24, 0);
  const trunkDeciduous = new THREE.CylinderGeometry(0.06, 0.15, 0.56, 6, 1);
  trunkDeciduous.translate(0, 0.24, 0);

  for (const g of [spruceHi, pineHi, deciduousHi, spruceLo, pineLo, deciduousLo, trunkConifer, trunkDeciduous]) g.computeBoundingSphere();
  return {
    hi: { spruce: spruceHi, pine: pineHi, deciduous: deciduousHi },
    lo: { spruce: spruceLo, pine: pineLo, deciduous: deciduousLo },
    trunkConifer, trunkDeciduous,
  };
}

function pickTreeKind(rng, scrub, far) {
  // Kysuce/Cadca: mostly spruce. More deciduous near town / low areas, some pines.
  const r = rng();
  if (scrub) return r < 0.45 ? "deciduous" : (r < 0.7 ? "pine" : "spruce");
  const deciduousChance = 0.28 - far * 0.12; // more mixed near town
  if (r < deciduousChance) return "deciduous";
  if (r < deciduousChance + 0.14) return "pine";
  return "spruce";
}

function treeColor(kind, hue, r, spring) {
  const c = new THREE.Color();
  if (kind === "deciduous") {
    // Natural broadleaf greens (relief.sk-like): varied olive/leaf greens, occasional warm spring tint
    const warm = spring ? 0.055 : 0;
    c.setHSL(0.27 + hue * 0.11 + warm, 0.34 + r * 0.16, 0.22 + hue * 0.07 + (spring ? 0.045 : 0));
  } else if (kind === "pine") {
    c.setHSL(0.31 + hue * 0.05, 0.26 + r * 0.10, 0.19 + hue * 0.05);
  } else {
    // spruce: deep cool forest green
    c.setHSL(0.33 + hue * 0.05, 0.30 + r * 0.14, 0.15 + hue * 0.05);
  }
  return c;
}

/**
 * Fills forest & scrub polygons with instanced trees.
 * opts: { collision, maxTrees } — collision is the building collision grid
 * (trees are kept out of footprints), maxTrees is the total budget (~90k).
 * Trees near town get a much larger share of the budget; woods far from the
 * centre get fewer, larger trees so hillsides still read as closed canopy.
 */
/**
 * Fills forest & scrub polygons with instanced trees.
 * opts: { collision, maxTrees } ? collision is the building collision grid
 * (trees are kept out of footprints), maxTrees is the total budget (~90k).
 * Trees near town get a much larger share of the budget; woods far from the
 * centre get fewer, larger trees so hillsides still read as closed canopy.
 */
export function buildTrees(city, terrain, opts = {}) {
  const { collision = null, maxTrees = 180000, chm = null } =
    typeof opts === "number" ? { maxTrees: opts } : (opts || {});
  const types = city.meta.greenTypes;
  const forests = [];
  const kinds = []; // 1=forest, 0=scrub, 2=urban green (park/garden/orchard/grass/cemetery/meadow)
  const church = (city.landmarks || []).find((l) => l.t === "church");
  for (const g of city.greens) {
    const t = types[g.k];
    if (t === "forest") { forests.push(g.p); kinds.push(1); }
    else if (t === "scrub") { forests.push(g.p); kinds.push(0); }
    else if (t === "park" || t === "garden" || t === "orchard" || t === "grass" || t === "cemetery" || t === "meadow") {
      // Main church yard: keep source green but plant fewer trees (no custom fence/props).
      let sparseYard = false;
      if (church && (t === "park" || t === "grass" || t === "garden" || t === "cemetery")) {
        const [cx, cz] = polyCentroid(g.p);
        if (Math.hypot(cx - church.x, cz - church.z) < 60 && Math.abs(ringArea(g.p)) < 12000 && pointInPoly(church.x, church.z, g.p)) sparseYard = true;
      }
      const isCemetery = t === "cemetery";
      forests.push(g.p); kinds.push((sparseYard || isCemetery) ? 3 : 2);
    }
  }
  if (!forests.length) return null;

  const index = buildPolyIndex(forests, 250);
  const centre = city.meta.lookAt || [0, 0];
  const weights = forests.map((p, i) => {
    const b = index.boxes[i];
    const dx = (b.minX + b.maxX) / 2 - centre[0], dz = (b.minZ + b.maxZ) / 2 - centre[1];
    const d = Math.hypot(dx, dz);
    const dW = 1 + 10 / (1 + (d / 2100) * (d / 2100));
    const area = Math.abs(ringArea(p));
    if (kinds[i] === 1) return area * dW * 1.35; // dense forest canopy
    if (kinds[i] === 0) return area * dW * 0.55;
    // urban greens: visible but not as dense as forest
    const urbanDensity = kinds[i] === 3 ? 0.10 : 0.32; // main church yard: fewer trees
    return area * dW * urbanDensity;
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const rng = mulberry32(20261217);

  const lineGrid = new Map();
  const addLine = (p, halfW) => {
    const m = halfW + 1.4;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
      const cx0 = Math.floor((Math.min(ax, bx) - m) / TREE_CLEAR_CELL);
      const cx1 = Math.floor((Math.max(ax, bx) + m) / TREE_CLEAR_CELL);
      const cz0 = Math.floor((Math.min(az, bz) - m) / TREE_CLEAR_CELL);
      const cz1 = Math.floor((Math.max(az, bz) + m) / TREE_CLEAR_CELL);
      const seg = { ax, az, bx, bz, m };
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const k = cx + "," + cz;
          let arr = lineGrid.get(k);
          if (!arr) lineGrid.set(k, (arr = []));
          arr.push(seg);
        }
      }
    }
  };
  const classes = city.meta.roadClasses;
  for (const r of city.roads) {
    if (r.tu) continue; // tunnel is underground; surface above stays natural
    const cls = classes[r.k];
    if (!cls) continue;
    const hw = (r.w || cls.width) / 2;
    addLine(r.p, hw);
    if (r.b > 0) addLine(r.p, hw + 6);
  }
  for (const r of city.rails) {
    if (r.tu) continue;
    addLine(r.p, 1.6);
    if (r.b > 0) addLine(r.p, 7.5);
  }
  for (const w of city.waterLines || []) addLine(w.p, Math.max(1.3, w.w) / 2);

  const blockedByLine = (x, z) => {
    const arr = lineGrid.get(Math.floor(x / TREE_CLEAR_CELL) + "," + Math.floor(z / TREE_CLEAR_CELL));
    if (!arr) return false;
    for (let i = 0; i < arr.length; i++) {
      const s = arr[i];
      const dx = s.bx - s.ax, dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - s.ax) * dx + (z - s.az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = s.ax + dx * t - x, ez = s.az + dz * t - z;
      if (ex * ex + ez * ez <= s.m * s.m) return true;
    }
    return false;
  };

  const exclPolys = [];
  for (const w of city.waters) exclPolys.push(w);
  for (const p of city.parkings || []) exclPolys.push(p.p || p);
  for (const p of city.paved || []) exclPolys.push(p);
  const exclIndex = exclPolys.length ? buildPolyIndex(exclPolys, 200) : null;
  const blockedByPoly = (x, z) => {
    const cand = exclIndex && exclIndex.candidates(x, z);
    if (!cand) return false;
    for (let q = 0; q < cand.length; q++) {
      const pi = cand[q];
      const b = exclIndex.boxes[pi];
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      if (pointInPoly(x, z, exclPolys[pi])) return true;
    }
    return false;
  };

  const bGrid = collision?.grid || new Map();
  const shapes = collision?.shapes || [];
  const bCell = collision?.cell || 32;
  const blockedByBuilding = (x, z) => {
    const cx = Math.floor(x / bCell), cz = Math.floor(z / bCell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = bGrid.get(cx + dx + "," + (cz + dz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const s = shapes[arr[i]];
          const aside = 1.2;
          if (x < s.minX - aside || x > s.maxX + aside || z < s.minZ - aside || z > s.maxZ + aside) continue;
          if (
            insideBuildingFootprint(x, z, s) ||
            insideBuildingFootprint(x + aside, z, s) ||
            insideBuildingFootprint(x - aside, z, s) ||
            insideBuildingFootprint(x, z + aside, s) ||
            insideBuildingFootprint(x, z - aside, s)
          ) return true;
        }
      }
    }
    return false;
  };

  const lists = { spruce: [], pine: [], deciduous: [] };

  for (let i = 0; i < forests.length; i++) {
    const want = Math.round((maxTrees * weights[i]) / totalWeight);
    if (want < 1) continue;
    const b = index.boxes[i];
    const bw = b.maxX - b.minX, bd = b.maxZ - b.minZ;
    const p = forests[i];
    const scrub = kinds[i] === 0;
    const urbanGreen = kinds[i] === 2 || kinds[i] === 3;
    const sparseYard = kinds[i] === 3;
    let placed = 0, tries = 0;
    const maxTries = want * 22 + 60;
    while (placed < want && tries < maxTries) {
      tries++;
      const x = b.minX + rng() * bw, z = b.minZ + rng() * bd;
      const clump = smoothNoise(x, z, 95, 3.1) * 0.62 + smoothNoise(x, z, 31, 17.7) * 0.38;
      // Keep forests dense (relief.sk-like closed canopy), with only small natural clearings.
      if (!urbanGreen && clump < 0.12 && rng() > 0.45) continue;
      if (urbanGreen && clump < (sparseYard ? 0.55 : 0.28) && rng() > (sparseYard ? 0.18 : 0.55)) continue; // sparser, park-like groups
      if (!pointInPoly(x, z, p)) continue;
      if (blockedByLine(x, z) || blockedByPoly(x, z) || blockedByBuilding(x, z)) continue;

      const dTown = Math.hypot(x - centre[0], z - centre[1]);
      const far = Math.min(1, Math.max(0, (dTown - 1200) / 5200));
      let kind = pickTreeKind(rng, scrub, far);
      if (urbanGreen) kind = rng() < 0.82 ? "deciduous" : (rng() < 0.5 ? "pine" : "spruce");
      // LiDAR CHM (canopy height above ground) when available; fallback to procedural.
      const chmH = chm ? chm.sample(x, z) : 0;
      let h;
      if (chmH > 2.5) {
        const jitter = 0.82 + rng() * 0.36;
        h = Math.max(3.5, Math.min(42, chmH * jitter));
        // CHM hints at conifers when tall/narrow? keep kind but bias very tall forests to conifers
        if (!urbanGreen && h > 18 && kind === "deciduous" && rng() < 0.35) kind = "spruce";
      } else {
        const baseH = (scrub ? 4.8 : (kind === "deciduous" ? 8.4 : 10.5)) + clump * 6.5 + rng() * 4.0;
        h = (urbanGreen ? Math.min(baseH, 12.5) * (0.78 + rng() * 0.28) : baseH * (1 + far * 0.65)) * (kind === "deciduous" ? 0.86 : 1);
      }
      const spring = kind === "deciduous" && rng() > 0.76;
      const wide = (kind === "deciduous" ? 1.55 : 1.08) * (0.84 + rng() * 0.42) * (scrub ? 1.05 : 1) * (0.92 + far * 0.18);
      const tall = kind === "deciduous" ? (0.80 + rng() * 0.20) : (0.98 + rng() * 0.18);
      lists[kind].push({
        x, y: terrain.heightAt(x, z), z, h, wide, tall,
        rot: rng() * Math.PI * 2,
        leanX: (rng() - 0.5) * 0.05,
        leanZ: (rng() - 0.5) * 0.05,
        hue: rng(), r: rng(), spring,
      });
      placed++;
    }
  }

  const geos = makeTreeGeometries();
  const group = new THREE.Group();
  group.name = "trees";
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let treeTotal = 0;

  const leafTex = {
    deciduous: makeLeafTexture("deciduous"),
    spruce: makeLeafTexture("spruce"),
    pine: makeLeafTexture("spruce"),
  };

  const addKind = (kind, geoLo, geoHi, trunkGeo, trunkScale) => {
    const arr = lists[kind];
    if (!arr.length) return;

    const makeFoliageMat = (detail) => {
      const mat = new THREE.MeshStandardMaterial({
        map: leafTex[kind],
        color: 0xffffff,
        roughness: 0.98,
        metalness: 0,
        alphaTest: detail ? 0.45 : 0.5,
        side: THREE.DoubleSide,
      });
      if (detail) {
        mat.onBeforeCompile = (shader) => {
          shader.vertexShader = shader.vertexShader
            .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
            .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvTreeDist = distance(cameraPosition, worldPosition.xyz);");
          shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
            .replace(
              "#include <alphatest_fragment>",
              "#include <alphatest_fragment>\nif (vTreeDist > 260.0) discard;"
            );
        };
      }
      return mat;
    };

    const trunkMat = new THREE.MeshStandardMaterial({
      color: kind === "deciduous" ? 0x5a4635 : 0x4a3a2a,
      roughness: 1,
    });
    // LOD-lite: hide trunk details at distance to save fill/overdraw.
    trunkMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
        .replace(
          "#include <worldpos_vertex>",
          "#include <worldpos_vertex>\nvTreeDist = distance(cameraPosition, worldPosition.xyz);"
        );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
        .replace(
          "#include <dithering_fragment>",
          "#include <dithering_fragment>\nif (vTreeDist > 220.0) discard;"
        );
    };

    const foliageLo = new THREE.InstancedMesh(geoLo, makeFoliageMat(false), arr.length);
    const foliageHi = new THREE.InstancedMesh(geoHi, makeFoliageMat(true), arr.length);
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, arr.length);
    foliageLo.name = `tree-crowns-${kind}-lo`;
    foliageHi.name = `tree-crowns-${kind}-hi`;
    trunks.name = `tree-trunks-${kind}`;

    for (let i = 0; i < arr.length; i++) {
      const t = arr[i];
      dummy.position.set(t.x, t.y - 0.1, t.z);
      dummy.rotation.set(t.leanX, t.rot, t.leanZ);
      dummy.scale.set(t.h * t.wide, t.h * t.tall, t.h * t.wide);
      dummy.updateMatrix();
      foliageLo.setMatrixAt(i, dummy.matrix);
      foliageHi.setMatrixAt(i, dummy.matrix);
      const c = treeColor(kind, t.hue, t.r, t.spring);
      foliageLo.setColorAt(i, c);
      foliageHi.setColorAt(i, c);

      dummy.position.set(t.x, t.y - 0.05, t.z);
      dummy.rotation.set(t.leanX * 0.5, t.rot, t.leanZ * 0.5);
      dummy.scale.set(t.h * trunkScale, t.h * (kind === "deciduous" ? 0.95 : 1), t.h * trunkScale);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      color.setRGB(0.23 + t.r * 0.06, 0.17 + t.r * 0.04, 0.12 + t.r * 0.03);
      trunks.setColorAt(i, color);
    }

    for (const m of [foliageLo, foliageHi, trunks]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.computeBoundingSphere();
      m.castShadow = false;
      m.receiveShadow = m !== trunks;
      m.frustumCulled = true;
    }
    group.add(foliageLo, foliageHi, trunks);
    treeTotal += arr.length;
  };

  addKind("spruce", geos.lo.spruce, geos.hi.spruce, geos.trunkConifer, 0.14);
  addKind("pine", geos.lo.pine, geos.hi.pine, geos.trunkConifer, 0.13);
  addKind("deciduous", geos.lo.deciduous, geos.hi.deciduous, geos.trunkDeciduous, 0.16);

  group.userData.count = treeTotal;
  group.userData.chunks = Object.keys(lists).filter((k) => lists[k].length).length;
  return group;
}


export function buildPointTrees(city, terrain, opts = {}) {
  const { collision = null, maxTrees = 15000, chm = null } = typeof opts === "number" ? { maxTrees: opts } : (opts || {});
  const pts = [];
  for (const p of (city.treePoints || [])) {
    if (!p || p.length < 2) continue;
    pts.push([p[0], p[1]]);
  }
  for (const row of (city.treeRows || [])) {
    const p = row.p || row;
    if (!p || p.length < 4) continue;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 2 + 1];
      const dx = bx - ax, dz = bz - az;
      const len = Math.hypot(dx, dz);
      const steps = Math.max(1, Math.round(len / 7));
      for (let k = 0; k <= steps; k++) {
        const t = (steps === 0) ? 0 : k / steps;
        pts.push([ax + dx * t, az + dz * t]);
      }
    }
  }
  if (!pts.length) return null;
  // dedupe roughly by grid
  const seen = new Set();
  const unique = [];
  for (const p of pts) {
    const key = Math.round(p[0] / 3) + "," + Math.round(p[1] / 3);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(p);
  }
  const capped = unique.length > maxTrees ? unique.slice(0, maxTrees) : unique;

  const bGrid = collision?.grid || new Map();
  const shapes = collision?.shapes || [];
  const bCell = collision?.cell || 32;
  const blockedByBuilding = (x, z) => {
    const cx = Math.floor(x / bCell), cz = Math.floor(z / bCell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = bGrid.get(cx + dx + "," + (cz + dz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const s = shapes[arr[i]];
          const aside = 0.8;
          if (x < s.minX - aside || x > s.maxX + aside || z < s.minZ - aside || z > s.maxZ + aside) continue;
          if (insideBuildingFootprint(x, z, s)) return true;
        }
      }
    }
    return false;
  };

  const rng = mulberry32(20260519);
  const lists = { spruce: [], pine: [], deciduous: [] };
  for (const p of capped) {
    const x = p[0], z = p[1];
    if (blockedByBuilding(x, z)) continue;
    const r = rng();
    const kind = r < 0.72 ? "deciduous" : (r < 0.88 ? "pine" : "spruce");
    const chmH = chm ? chm.sample(x, z) : 0;
    const h = chmH > 2.5 ? Math.max(3.5, Math.min(42, chmH * (0.85 + rng() * 0.3))) : (kind === "deciduous" ? (7 + rng() * 5) : (8 + rng() * 5));
    const spring = kind === "deciduous" && rng() > 0.72;
    lists[kind].push({
      x, y: terrain.heightAt(x, z), z, h,
      wide: (kind === "deciduous" ? 1.25 : 1.0) * (0.85 + rng() * 0.35),
      tall: kind === "deciduous" ? (0.72 + rng() * 0.2) : (0.95 + rng() * 0.18),
      rot: rng() * Math.PI * 2,
      leanX: (rng() - 0.5) * 0.05,
      leanZ: (rng() - 0.5) * 0.05,
      hue: rng(), r: rng(), spring,
    });
  }

  const geos = makeTreeGeometries();
  const group = new THREE.Group();
  group.name = "osm-trees";
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let treeTotal = 0;

  const leafTex = {
    deciduous: makeLeafTexture("deciduous"),
    spruce: makeLeafTexture("spruce"),
    pine: makeLeafTexture("spruce"),
  };

  const addKind = (kind, geoLo, geoHi, trunkGeo, trunkScale) => {
    const arr = lists[kind];
    if (!arr.length) return;
    const makeFoliageMat = (detail) => {
      const mat = new THREE.MeshStandardMaterial({
        map: leafTex[kind],
        color: 0xffffff,
        roughness: 0.98,
        metalness: 0,
        alphaTest: detail ? 0.45 : 0.5,
        side: THREE.DoubleSide,
      });
      if (detail) {
        mat.onBeforeCompile = (shader) => {
          shader.vertexShader = shader.vertexShader
            .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
            .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvTreeDist = distance(cameraPosition, worldPosition.xyz);");
          shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
            .replace("#include <alphatest_fragment>", "#include <alphatest_fragment>\nif (vTreeDist > 260.0) discard;");
        };
      }
      return mat;
    };
    const trunkMat = new THREE.MeshStandardMaterial({ color: kind === "deciduous" ? 0x5a4635 : 0x4a3a2a, roughness: 1 });
    trunkMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
        .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvTreeDist = distance(cameraPosition, worldPosition.xyz);");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
        .replace("#include <dithering_fragment>", "#include <dithering_fragment>\nif (vTreeDist > 220.0) discard;");
    };

    const foliageLo = new THREE.InstancedMesh(geoLo, makeFoliageMat(false), arr.length);
    const foliageHi = new THREE.InstancedMesh(geoHi, makeFoliageMat(true), arr.length);
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, arr.length);
    foliageLo.name = `osm-tree-crowns-${kind}-lo`;
    foliageHi.name = `osm-tree-crowns-${kind}-hi`;
    trunks.name = `osm-tree-trunks-${kind}`;
    for (let i = 0; i < arr.length; i++) {
      const t = arr[i];
      dummy.position.set(t.x, t.y - 0.1, t.z);
      dummy.rotation.set(t.leanX, t.rot, t.leanZ);
      dummy.scale.set(t.h * t.wide, t.h * t.tall, t.h * t.wide);
      dummy.updateMatrix();
      foliageLo.setMatrixAt(i, dummy.matrix);
      foliageHi.setMatrixAt(i, dummy.matrix);
      const c = treeColor(kind, t.hue, t.r, t.spring);
      foliageLo.setColorAt(i, c);
      foliageHi.setColorAt(i, c);

      dummy.position.set(t.x, t.y - 0.05, t.z);
      dummy.rotation.set(t.leanX * 0.5, t.rot, t.leanZ * 0.5);
      dummy.scale.set(t.h * trunkScale, t.h * (kind === "deciduous" ? 0.95 : 1), t.h * trunkScale);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      color.setRGB(0.23 + t.r * 0.06, 0.17 + t.r * 0.04, 0.12 + t.r * 0.03);
      trunks.setColorAt(i, color);
    }
    for (const m of [foliageLo, foliageHi, trunks]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.computeBoundingSphere();
      m.castShadow = false;
      m.receiveShadow = m !== trunks;
      m.frustumCulled = true;
    }
    group.add(foliageLo, foliageHi, trunks);
    treeTotal += arr.length;
  };

  addKind("spruce", geos.lo.spruce, geos.hi.spruce, geos.trunkConifer, 0.14);
  addKind("pine", geos.lo.pine, geos.hi.pine, geos.trunkConifer, 0.13);
  addKind("deciduous", geos.lo.deciduous, geos.hi.deciduous, geos.trunkDeciduous, 0.16);

  group.userData.count = treeTotal;
  return group;
}


export function buildGasStations(city, terrain, opts = {}) {
  const { collision = null } = opts;
  const stations = city.fuelStations || [];
  if (!stations.length) return null;
  const group = new THREE.Group();
  group.name = "gas-stations";

  const bGrid = collision?.grid || new Map();
  const shapes = collision?.shapes || [];
  const bCell = collision?.cell || 32;
  const insideBuilding = (x, z) => {
    const cx = Math.floor(x / bCell), cz = Math.floor(z / bCell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = bGrid.get(cx + dx + "," + (cz + dz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const s = shapes[arr[i]];
          if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
          if (insideBuildingFootprint(x, z, s)) return true;
        }
      }
    }
    return false;
  };

  const matConcrete = new THREE.MeshStandardMaterial({ color: 0xd8d8d4, roughness: 0.95 });
  const matCanopy = new THREE.MeshStandardMaterial({ color: 0xe8e8e6, roughness: 0.7, metalness: 0.1 });
  const matCanopyEdge = new THREE.MeshStandardMaterial({ color: 0xc62828, roughness: 0.6, metalness: 0.15 });
  const matPillar = new THREE.MeshStandardMaterial({ color: 0xcfcfcb, roughness: 0.8 });
  const matPump = new THREE.MeshStandardMaterial({ color: 0xdfe3e6, roughness: 0.5, metalness: 0.2 });
  const matPumpAccent = new THREE.MeshStandardMaterial({ color: 0x2f7d32, roughness: 0.5, metalness: 0.2 });
  const matDark = new THREE.MeshStandardMaterial({ color: 0x444444, roughness: 0.9 });

  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    let x = st.x, z = st.z;
    // if node sits inside an existing building footprint, nudge to nearest clear spot
    if (insideBuilding(x, z)) {
      let found = false;
      for (let r = 6; r <= 18 && !found; r += 4) {
        for (let a = 0; a < 8 && !found; a++) {
          const ang = (a / 8) * Math.PI * 2;
          const nx = st.x + Math.cos(ang) * r;
          const nz = st.z + Math.sin(ang) * r;
          if (!insideBuilding(nx, nz)) { x = nx; z = nz; found = true; }
        }
      }
      if (!found) continue; // can't place without overlapping badly
    }
    const y = terrain.heightAt(x, z);
    const g = new THREE.Group();
    g.name = "gas-station";
    g.position.set(x, y, z);
    // orient roughly along x for variety
    g.rotation.y = (i % 2 === 0 ? 0 : Math.PI / 2);

    // pad
    const pad = new THREE.Mesh(new THREE.BoxGeometry(18, 0.12, 12), matConcrete);
    pad.position.set(0, 0.06, 0);
    pad.receiveShadow = true;
    g.add(pad);

    // canopy roof
    const roof = new THREE.Mesh(new THREE.BoxGeometry(14, 0.35, 8), matCanopy);
    roof.position.set(0, 4.2, 0);
    roof.castShadow = true; roof.receiveShadow = true;
    g.add(roof);
    // red edge band
    const edgeF = new THREE.Mesh(new THREE.BoxGeometry(14.1, 0.5, 0.25), matCanopyEdge);
    edgeF.position.set(0, 4.15, 4.0);
    g.add(edgeF);
    const edgeB = edgeF.clone(); edgeB.position.z = -4.0; g.add(edgeB);
    const edgeL = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.5, 8.1), matCanopyEdge);
    edgeL.position.set(-7.0, 4.15, 0); g.add(edgeL);
    const edgeR = edgeL.clone(); edgeR.position.x = 7.0; g.add(edgeR);

    // pillars
    const pillarGeo = new THREE.CylinderGeometry(0.22, 0.24, 4.1, 8);
    for (const [px, pz] of [[-5.5, -2.8], [5.5, -2.8], [-5.5, 2.8], [5.5, 2.8]]) {
      const p = new THREE.Mesh(pillarGeo, matPillar);
      p.position.set(px, 2.05, pz);
      p.castShadow = true; p.receiveShadow = true;
      g.add(p);
    }

    // pumps
    const pumpGeo = new THREE.BoxGeometry(0.8, 1.4, 0.45);
    const pumpHeadGeo = new THREE.BoxGeometry(0.85, 0.25, 0.5);
    for (const [px, pz] of [[-2.2, 0], [2.2, 0]]) {
      const pump = new THREE.Mesh(pumpGeo, matPump);
      pump.position.set(px, 0.82, pz);
      pump.castShadow = true; pump.receiveShadow = true;
      g.add(pump);
      const head = new THREE.Mesh(pumpHeadGeo, matPumpAccent);
      head.position.set(px, 1.62, pz);
      g.add(head);
      // hose base
      const hose = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.5, 0.2), matDark);
      hose.position.set(px + 0.5, 0.8, pz);
      g.add(hose);
    }

    // small shop/kiosk hint
    const shop = new THREE.Mesh(new THREE.BoxGeometry(4.5, 2.8, 4.0), new THREE.MeshStandardMaterial({ color: 0xf2f2ef, roughness: 0.85 }));
    shop.position.set(6.2, 1.52, -2.8);
    shop.castShadow = true; shop.receiveShadow = true;
    g.add(shop);
    const shopRoof = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.2, 4.3), matDark);
    shopRoof.position.set(6.2, 2.98, -2.8);
    g.add(shopRoof);

    group.add(g);
  }

  group.userData.count = stations.length;
  return group;
}



export function buildCemeteries(city, terrain) {
  const types = city.meta.greenTypes || [];
  const cemeteries = (city.greens || []).filter((g) => types[g.k] === "cemetery");
  if (!cemeteries.length) return null;
  const group = new THREE.Group();
  group.name = "cemeteries-props";

  // avoid roads/streams
  const lineGrid = new Map();
  const cell = 48;
  const addLine = (p, halfW) => {
    const m = halfW + 1.0;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
      const cx0 = Math.floor((Math.min(ax, bx) - m) / cell);
      const cx1 = Math.floor((Math.max(ax, bx) + m) / cell);
      const cz0 = Math.floor((Math.min(az, bz) - m) / cell);
      const cz1 = Math.floor((Math.max(az, bz) + m) / cell);
      const seg = { ax, az, bx, bz, m };
      for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
        const k = cx + "," + cz; let arr = lineGrid.get(k); if (!arr) lineGrid.set(k, (arr = [])); arr.push(seg);
      }
    }
  };
  const classes = city.meta.roadClasses || [];
  for (const r of city.roads || []) { const cls = classes[r.k]; if (!cls) continue; addLine(r.p, (r.w || cls.width) / 2 + 0.8); }
  for (const w of city.waterLines || []) addLine(w.p, Math.max(1.3, w.w) / 2 + 0.5);
  const blockedByLine = (x, z) => {
    const arr = lineGrid.get(Math.floor(x / cell) + "," + Math.floor(z / cell));
    if (!arr) return false;
    for (const s of arr) {
      const dx = s.bx - s.ax, dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - s.ax) * dx + (z - s.az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = s.ax + dx * t - x, ez = s.az + dz * t - z;
      if (ex * ex + ez * ez <= s.m * s.m) return true;
    }
    return false;
  };

  const stones = [];
  for (let ci = 0; ci < cemeteries.length; ci++) {
    const p = cemeteries[ci].p;
    // bbox
    let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
    for (let i=0;i<p.length;i+=2){ const x=p[i], z=p[i+1]; if(x<minX)minX=x; if(x>maxX)maxX=x; if(z<minZ)minZ=z; if(z>maxZ)maxZ=z; }
    const rng = mulberry32(ci * 9173 + 42);
    const spacing = 2.6;
    for (let x = minX + 1.2; x <= maxX - 1.2; x += spacing) {
      for (let z = minZ + 1.2; z <= maxZ - 1.2; z += spacing) {
        const jx = x + (rng() - 0.5) * 0.9;
        const jz = z + (rng() - 0.5) * 0.9;
        if (!pointInPoly(jx, jz, p)) continue;
        // keep away from boundary
        let dEdge = Infinity;
        for (let i=0;i+3<p.length;i+=2){ const d=distToSegSq(jx,jz,p[i],p[i+1],p[i+2],p[i+3]); if(d<dEdge) dEdge=d; }
        if (dEdge < 1.2) continue;
        if (blockedByLine(jx, jz)) continue;
        const rot = rng() * Math.PI * 2;
        const h = 0.65 + rng() * 0.55;
        const w = 0.32 + rng() * 0.16;
        const t = 0.08 + rng() * 0.05;
        const kind = rng() < 0.18 ? "cross" : "slab";
        stones.push({ x: jx, z: jz, rot, h, w, t, kind, shade: 0.82 + rng() * 0.2 });
      }
    }
  }
  if (!stones.length) return null;

  const slabGeo = new THREE.BoxGeometry(1, 1, 1);
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0xd8d6d1, roughness: 0.95, metalness: 0.02 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x8f8c86, roughness: 0.98, metalness: 0.02 });

  const slabs = stones.filter(s=>s.kind==="slab");
  const crossesV = stones.filter(s=>s.kind==="cross");
  const crossesH = stones.filter(s=>s.kind==="cross");

  const slabMesh = new THREE.InstancedMesh(slabGeo, stoneMat, slabs.length);
  const crossVMesh = new THREE.InstancedMesh(slabGeo, stoneMat, crossesV.length);
  const crossHMesh = new THREE.InstancedMesh(slabGeo, stoneMat, crossesH.length);
  const baseMesh = new THREE.InstancedMesh(slabGeo, darkMat, stones.length);
  slabMesh.name = "tombstones-slabs";
  crossVMesh.name = "tombstones-cross-v";
  crossHMesh.name = "tombstones-cross-h";
  baseMesh.name = "tombstones-bases";
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  const place = (mesh, list, scaleFn, yFn, colorize=true) => {
    if (!list.length) return;
    for (let i=0;i<list.length;i++){
      const s=list[i];
      const y = terrain.heightAt(s.x, s.z);
      const sc = scaleFn(s);
      dummy.position.set(s.x, y + yFn(s), s.z);
      dummy.rotation.set(0, s.rot, 0);
      dummy.scale.set(sc[0], sc[1], sc[2]);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      if (colorize) { color.setRGB(s.shade, s.shade*0.99, s.shade*0.96); mesh.setColorAt(i, color); }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };

  place(baseMesh, stones, (s)=>[s.w*1.2, 0.08, s.t*2.2], ()=>0.04, false);
  place(slabMesh, slabs, (s)=>[s.w, s.h, s.t], (s)=>0.08 + s.h/2, true);
  place(crossVMesh, crossesV, (s)=>[s.w*0.55, s.h*1.15, s.t], (s)=>0.08 + (s.h*1.15)/2, true);
  place(crossHMesh, crossesH, (s)=>[s.w*1.0, s.w*0.28, s.t], (s)=>0.08 + s.h*0.78, true);

  group.userData.count = stones.length;
  return group;
}

export function buildSwimmingPools(city, terrain) {
  const items = city.swimmingPools || [];
  if (!items.length) return null;
  const pos = [], uv = [], col = [], idx = [];
  const c = new THREE.Color();
  let count = 0;
  for (const item of items) {
    const p = item.p || item;
    if (Math.abs(ringArea(p)) < 2) continue;
    const tri = triangulateRing(p);
    if (!tri) continue;
    const shade = 0.94 + hash01(count * 2.7 + 3) * 0.10;
    c.setRGB(0.30 * shade, 0.72 * shade, 0.86 * shade); // pool water
    const base = pos.length / 3;
    const verts = [];
    const vmap = new Map();
    const midCache = new Map();
    const addVert = (x, z) => {
      const key = Math.round(x * 100) + "," + Math.round(z * 100);
      let vi = vmap.get(key);
      if (vi !== undefined) return vi;
      vi = verts.length / 2;
      verts.push(x, z);
      vmap.set(key, vi);
      pos.push(x, terrain.heightAt(x, z) + 0.20, z);
      uv.push(x / 2, z / 2);
      col.push(c.r, c.g, c.b);
      return vi;
    };
    const mid = (a, b) => {
      const lo = Math.min(a, b), hi = Math.max(a, b), key = lo + ":" + hi;
      let m = midCache.get(key); if (m !== undefined) return m;
      m = addVert((verts[lo * 2] + verts[hi * 2]) / 2, (verts[lo * 2 + 1] + verts[hi * 2 + 1]) / 2);
      midCache.set(key, m); return m;
    };
    const emit = (a, b, d, depth) => {
      const ax = verts[a * 2], az = verts[a * 2 + 1], bx = verts[b * 2], bz = verts[b * 2 + 1], cx = verts[d * 2], cz = verts[d * 2 + 1];
      const lab = (ax - bx) ** 2 + (az - bz) ** 2, lbc = (bx - cx) ** 2 + (bz - cz) ** 2, lca = (cx - ax) ** 2 + (cz - az) ** 2;
      const longest = Math.max(lab, lbc, lca);
      if (longest <= 4 * 4 || depth >= 5) { idx.push(base + a, base + b, base + d); return; }
      let a2, b2, d2; if (lbc >= lab && lbc >= lca) { a2 = b; b2 = d; d2 = a; } else if (lca >= lab) { a2 = d; b2 = a; d2 = b; } else { a2 = a; b2 = b; d2 = d; }
      const mpt = mid(a2, b2); emit(a2, mpt, d2, depth + 1); emit(mpt, b2, d2, depth + 1);
    };
    for (const pt of tri.contour) addVert(pt.x, pt.y);
    for (const f of tri.faces) emit(f[0], f[1], f[2], 0);
    count++;
  }
  if (!idx.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.18,
    metalness: 0.05,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -6,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = "swimming-pools";
  mesh.renderOrder = 4;
  return mesh;
}

export function buildRunningTracks(city, terrain) {
  const items = city.runningTracks || [];
  if (!items.length) return null;
  const pos = [], uv = [], col = [], idx = [];
  const c = new THREE.Color();
  let count = 0;
  for (const item of items) {
    const p = item.p || item;
    if (Math.abs(ringArea(p)) < 20) continue;
    const tri = triangulateRing(p);
    if (!tri) continue;
    const shade = 0.93 + hash01(count * 2.1 + 7) * 0.12;
    c.setRGB(0.77 * shade, 0.42 * shade, 0.27 * shade); // clay
    const base = pos.length / 3;
    const verts = [];
    const vmap = new Map();
    const midCache = new Map();
    const addVert = (x, z) => {
      const key = Math.round(x * 100) + "," + Math.round(z * 100);
      let vi = vmap.get(key);
      if (vi !== undefined) return vi;
      vi = verts.length / 2;
      verts.push(x, z);
      vmap.set(key, vi);
      pos.push(x, terrain.heightAt(x, z) + 0.16, z);
      uv.push(x / 3, z / 3);
      col.push(c.r, c.g, c.b);
      return vi;
    };
    const mid = (a, b) => {
      const lo = Math.min(a, b), hi = Math.max(a, b), key = lo + ":" + hi;
      let m = midCache.get(key); if (m !== undefined) return m;
      m = addVert((verts[lo * 2] + verts[hi * 2]) / 2, (verts[lo * 2 + 1] + verts[hi * 2 + 1]) / 2);
      midCache.set(key, m); return m;
    };
    const emit = (a, b, d, depth) => {
      const ax = verts[a * 2], az = verts[a * 2 + 1], bx = verts[b * 2], bz = verts[b * 2 + 1], cx = verts[d * 2], cz = verts[d * 2 + 1];
      const lab = (ax - bx) ** 2 + (az - bz) ** 2, lbc = (bx - cx) ** 2 + (bz - cz) ** 2, lca = (cx - ax) ** 2 + (cz - az) ** 2;
      const longest = Math.max(lab, lbc, lca);
      if (longest <= 6 * 6 || depth >= 6) { idx.push(base + a, base + b, base + d); return; }
      let a2, b2, d2; if (lbc >= lab && lbc >= lca) { a2 = b; b2 = d; d2 = a; } else if (lca >= lab) { a2 = d; b2 = a; d2 = b; } else { a2 = a; b2 = b; d2 = d; }
      const mpt = mid(a2, b2); emit(a2, mpt, d2, depth + 1); emit(mpt, b2, d2, depth + 1);
    };
    for (const pt of tri.contour) addVert(pt.x, pt.y);
    for (const f of tri.faces) emit(f[0], f[1], f[2], 0);
    count++;
  }
  if (!idx.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.97,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -6,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = "running-tracks";
  mesh.renderOrder = 3;
  return mesh;
}

export function buildBusStationAreas(city, terrain, anisotropy = 8) {
  const items = (city.busStationAreas || []).map((p) => ({ p }));
  if (!items.length) return null;
  const tex = makeRoadTexture(anisotropy, { centerLine: false });
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    roughness: 0.93,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const mesh = surfaceMesh(items, terrain, 0.22, (x, z) => [x / 10, z / 10], mat, "bus-stations");
  if (mesh) mesh.receiveShadow = true;
  return mesh;
}

export function buildPlatforms(city, terrain) {
  const items = city.platforms || [];
  if (!items.length) return null;
  const pos=[],uv=[],idx=[],col=[];
  const roofPos=[],roofUv=[],roofIdx=[],roofCol=[];
  const sidePos=[],sideIdx=[];
  const c = new THREE.Color(0xc8c4bc);
  const rc = new THREE.Color(0x9ea3a8);
  let count=0;

  const addRoofSlab = (contour, baseY, h, over=0.25) => {
    // simple flat roof over polygon contour (no overhang calc, use centroid expansion)
    let cx=0,cz=0; for(const pt of contour){cx+=pt.x;cz+=pt.y;} cx/=contour.length; cz/=contour.length;
    const expanded = contour.map(pt=>{ const dx=pt.x-cx,dz=pt.y-cz,l=Math.hypot(dx,dz)||1; return {x:pt.x+dx/l*over,y:pt.y+dz/l*over}; });
    const tri = triangulateRing(expanded.flatMap(p=>[p.x,p.y]).concat([expanded[0].x,expanded[0].y]));
    if(!tri) return;
    const base = roofPos.length/3;
    const shade = 0.92 + hash01(count*3.1)*0.1;
    for(const pt of tri.contour){ roofPos.push(pt.x, baseY+h, pt.y); roofUv.push(pt.x/4, pt.y/4); roofCol.push(rc.r*shade, rc.g*shade, rc.b*shade); }
    for(const f of tri.faces) roofIdx.push(base+f[0],base+f[1],base+f[2]);
    // thin underside
    const base2 = roofPos.length/3;
    for(const pt of tri.contour){ roofPos.push(pt.x, baseY+h-0.08, pt.y); roofUv.push(pt.x/4, pt.y/4); roofCol.push(rc.r*shade*0.7, rc.g*shade*0.7, rc.b*shade*0.7); }
    for(const f of tri.faces) roofIdx.push(base2+f[0],base2+f[2],base2+f[1]);
  };

  for (const p of items) {
    const h = Number(p.h || 0.35);
    const covered = !!p.cv;
    if (p.line && p.line.length >= 4) {
      // line platform as ribbon
      const out = { pos: [], uv: [], idx: [] };
      addRibbon(out, subdivideFlat(p.line, 4), Math.max(1.5, p.w || 3), h, 4, terrain, 0, null, 2);
      // merge into main platform geometry (simple append with offset)
      const base = pos.length/3;
      for(let i=0;i<out.pos.length;i+=3){ pos.push(out.pos[i], out.pos[i+1], out.pos[i+2]); col.push(c.r*0.96,c.g*0.96,c.b*0.96); }
      for(let i=0;i<out.uv.length;i++) uv.push(out.uv[i]);
      for(let i=0;i<out.idx.length;i++) idx.push(base + out.idx[i]);
      // side edges / curb look by adding a darker strip? skip for simplicity

      if (covered) {
        // roof ribbon above line platform
        const rout = { pos: [], uv: [], idx: [] };
        // place roof a bit above platform; use yFn-like by manual offset not available, so use terrain+ h + 3.0 via yOff
        addRibbon(rout, subdivideFlat(p.line, 4), Math.max(1.8, (p.w || 3) + 0.4), h + 3.0, 4, terrain, 0, null, 2);
        const rb = roofPos.length/3;
        for(let i=0;i<rout.pos.length;i+=3){ roofPos.push(rout.pos[i], rout.pos[i+1], rout.pos[i+2]); roofCol.push(rc.r*0.95, rc.g*0.95, rc.b*0.95); }
        for(let i=0;i<rout.uv.length;i++) roofUv.push(rout.uv[i]);
        for(let i=0;i<rout.idx.length;i++) roofIdx.push(rb + rout.idx[i]);
      }
      count++;
      continue;
    }

    const ring = p.p;
    if (!ring || ring.length < 6) continue;
    if (Math.abs(ringArea(ring)) < 3) continue;
    const tri = triangulateRing(ring);
    if (!tri) continue;
    const base = pos.length/3;
    const shade = 0.93 + hash01(count*2.7)*0.1;
    for (const pt of tri.contour) {
      const y = terrain.heightAt(pt.x, pt.y) + h;
      pos.push(pt.x, y, pt.y);
      uv.push(pt.x/2, pt.y/2);
      col.push(c.r*shade, c.g*shade, c.b*shade);
    }
    for (const f of tri.faces) idx.push(base+f[0], base+f[1], base+f[2]);

    // platform edge curb
    const contour = tri.contour;
    for (let i=0;i<contour.length;i++){
      const a=contour[i], b=contour[(i+1)%contour.length];
      const ay=terrain.heightAt(a.x,a.y)+h, by=terrain.heightAt(b.x,b.y)+h;
      const ay0=terrain.heightAt(a.x,a.y)+0.02, by0=terrain.heightAt(b.x,b.y)+0.02;
      const o=pos.length/3;
      pos.push(a.x,ay,a.y, b.x,by,b.y, b.x,by0,b.y, a.x,ay0,a.y);
      uv.push(0,0,1,0,1,1,0,1);
      for(let k=0;k<4;k++) col.push(c.r*shade*0.75,c.g*shade*0.75,c.b*shade*0.75);
      idx.push(o,o+1,o+2,o,o+2,o+3);
    }

    if (covered) addRoofSlab(contour, 0, (terrain.heightAt(contour[0].x, contour[0].y) + h + 3.0), 0.2);
    count++;
  }
  if (!idx.length && !roofIdx.length) return null;

  const group = new THREE.Group();
  group.name = 'platforms';
  if (idx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos,3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv,2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col,3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color:0xd0ccc4, vertexColors:true, roughness:0.95, metalness:0.0, side:THREE.DoubleSide, polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-4 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.name = 'platform-surfaces';
    group.add(mesh);
  }
  if (roofIdx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(roofPos,3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(roofUv,2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(roofCol,3));
    geo.setIndex(roofIdx);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ vertexColors:true, roughness:0.82, metalness:0.08, side:THREE.DoubleSide, polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-3 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.name = 'platform-roofs';
    group.add(mesh);
  }
  return group;
}

export function buildRoofOnly(city, terrain) {
  const items = city.roofOnly || [];
  if (!items.length) return null;
  const pos=[],nor=[],col=[],idx=[];
  const c = new THREE.Color();
  let count=0;
  for (const b of items) {
    const ring = b.p;
    if (!ring || ring.length < 6) continue;
    if (Math.abs(ringArea(ring)) < 3) continue;
    const tri = triangulateRing(ring);
    if (!tri) continue;
    const base = pos.length/3;
    const mh = Number(b.mh || 3.0);
    const top = Number(b.h || (mh + 0.4));
    const y = (p) => terrain.heightAt(p.x, p.y) + top;
    const shade = 0.92 + hash01(count*1.7)*0.12;
    c.setHex(b.c || 0x9a9994).multiplyScalar(shade);
    // top face
    for (const pt of tri.contour) {
      pos.push(pt.x, y(pt), pt.y);
      nor.push(0,1,0);
      col.push(c.r,c.g,c.b);
    }
    for (const f of tri.faces) idx.push(base+f[0], base+f[1], base+f[2]);
    // thin underside
    const base2 = pos.length/3;
    const y2 = top - 0.12;
    for (const pt of tri.contour) {
      pos.push(pt.x, terrain.heightAt(pt.x, pt.y) + y2, pt.y);
      nor.push(0,-1,0);
      col.push(c.r*0.75,c.g*0.75,c.b*0.75);
    }
    for (const f of tri.faces) idx.push(base2+f[0], base2+f[2], base2+f[1]);
    // skirt/fascia
    const n = tri.contour.length;
    for (let i=0;i<n;i++){
      const a=tri.contour[i], d=tri.contour[(i+1)%n];
      const ay = terrain.heightAt(a.x,a.y)+top, dy=terrain.heightAt(d.x,d.y)+top;
      const ay2=ay-0.12, dy2=dy-0.12;
      const o = pos.length/3;
      pos.push(a.x,ay,a.y, d.x,dy,d.y, d.x,dy2,d.y, a.x,ay2,a.y);
      // outward normal approx
      const ex=d.x-a.x, ez=d.y-a.y; const len=Math.hypot(ex,ez)||1; const nx=ez/len, nz=-ex/len;
      for(let k=0;k<4;k++){ nor.push(nx,0,nz); col.push(c.r*0.85,c.g*0.85,c.b*0.85); }
      idx.push(o,o+1,o+2,o,o+2,o+3);
    }
    count++;
  }
  if(!idx.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor,3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col,3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({ vertexColors:true, roughness:0.88, metalness:0.05, side:THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'roof-only';
  return mesh;
}

export function buildCrossings(city, terrain, roadSurfaceAt = null) {
  const pts = city.crossings || [];
  if (!pts.length) return null;
  const classes = city.meta?.roadClasses || [];
  const PATH = new Set(["footway","path","cycleway","steps","pedestrian","track"]);
  const roadGrid = new Map();
  const cell = 24;
  const addSeg = (ax,az,bx,bz,hw) => {
    const minX=Math.min(ax,bx)-hw,maxX=Math.max(ax,bx)+hw,minZ=Math.min(az,bz)-hw,maxZ=Math.max(az,bz)+hw;
    const i0=Math.floor(minX/cell),i1=Math.floor(maxX/cell),j0=Math.floor(minZ/cell),j1=Math.floor(maxZ/cell);
    const seg={ax,az,bx,bz,hw};
    for(let j=j0;j<=j1;j++) for(let i=i0;i<=i1;i++){ const k=i+","+j; let a=roadGrid.get(k); if(!a) roadGrid.set(k,(a=[])); a.push(seg); }
  };
  for (const r of (city.roads || [])) {
    const cls = classes[r.k]; if (!cls || PATH.has(cls.name)) continue;
    if (r.b > 0 || r.tu) continue; // skip bridge decks / tunnels
    const hw = (r.w || cls.width) / 2;
    const p=r.p; for(let i=0;i+3<p.length;i+=2) addSeg(p[i],p[i+1],p[i+2],p[i+3],hw);
  }
  const nearest = (x,z) => {
    const arr = roadGrid.get(Math.floor(x/cell)+","+Math.floor(z/cell));
    if(!arr) return null;
    let best=null;
    for (const s of arr) {
      const dx=s.bx-s.ax,dz=s.bz-s.az,l2=dx*dx+dz*dz;
      let t=l2>0?((x-s.ax)*dx+(z-s.az)*dz)/l2:0; t=t<0?0:t>1?1:t;
      const px=s.ax+dx*t,pz=s.az+dz*t; const ex=px-x,ez=pz-z; const d2=ex*ex+ez*ez;
      if(!best||d2<best.d2) best={seg:s,t,d2,px,pz};
    }
    if(!best || best.d2 > 25) return null; // within 5m
    return best;
  };

  const out={pos:[],uv:[],idx:[]};
  let count=0;
  for (let i=0;i<pts.length;i++) {
    const x=pts[i][0], z=pts[i][1];
    const hit = nearest(x,z);
    if(!hit) continue;
    const s = hit.seg;
    const dx=s.bx-s.ax,dz=s.bz-s.az; const len=Math.hypot(dx,dz)||1;
    const tx=dx/len,tz=dz/len; // along road
    const nx=-tz,nz=tx; // across
    const hw = Math.max(1.8, Math.min(s.hw - 0.15, 4.5));
    const along = 1.5;
    const stripeW = 0.5;
    const stripes = Math.max(4, Math.floor((hw*2)/stripeW));
    const roadY = (px, pz) => {
      const ty = terrain.heightAt(px, pz);
      if (roadSurfaceAt) {
        const ry = roadSurfaceAt(px, pz, ty + 5);
        if (Number.isFinite(ry) && ry > -1000) return ry;
      }
      return ty + 0.2;
    };
    const baseY = Math.max(roadY(x, z), roadY(x + nx * hw, z + nz * hw), roadY(x - nx * hw, z - nz * hw)) + 0.02;
    for (let k=0;k<stripes;k++) {
      if (k%2===0) continue;
      const a0 = -hw + (k/stripes)*(hw*2);
      const a1 = -hw + ((k+1)/stripes)*(hw*2);
      const x0=x+nx*a0-tx*along, z0=z+nz*a0-tz*along;
      const x1=x+nx*a1-tx*along, z1=z+nz*a1-tz*along;
      const x2=x+nx*a1+tx*along, z2=z+nz*a1+tz*along;
      const x3=x+nx*a0+tx*along, z3=z+nz*a0+tz*along;
      const o=out.pos.length/3;
      out.pos.push(x0,baseY,z0, x1,baseY,z1, x2,baseY,z2, x3,baseY,z3);
      out.uv.push(0,0,1,0,1,1,0,1);
      out.idx.push(o,o+1,o+2,o,o+2,o+3);
    }
    count++;
  }
  if(!out.idx.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(out.pos,3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(out.uv,2));
  geo.setIndex(out.idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({
    color: 0xf0eee8, roughness: 0.9, metalness: 0.0, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6, depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = "zebra-crossings";
  mesh.userData.count = count;
  return mesh;
}

export function buildShelters(city, terrain) {
  const items = city.shelters || [];
  if (!items.length) return null;
  const group = new THREE.Group();
  group.name = "shelters";

  const roofMat = new THREE.MeshStandardMaterial({ color: 0x9a9a96, roughness: 0.75, metalness: 0.2 });
  const postMat = new THREE.MeshStandardMaterial({ color: 0x7a7a78, roughness: 0.7, metalness: 0.25 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0xc8d8df, roughness: 0.2, metalness: 0.1, transparent: true, opacity: 0.45 });
  const benchMat = new THREE.MeshStandardMaterial({ color: 0x7a5a3a, roughness: 0.9, metalness: 0.05 });

  const n = items.length;
  const roof = new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, 0.12, 1.2), roofMat, n);
  const post = new THREE.InstancedMesh(new THREE.BoxGeometry(0.08, 2.0, 0.08), postMat, n * 4);
  const back = new THREE.InstancedMesh(new THREE.BoxGeometry(2.2, 1.2, 0.04), glassMat, n);
  const seat = new THREE.InstancedMesh(new THREE.BoxGeometry(1.4, 0.06, 0.32), benchMat, n);
  for (const m of [roof, post, back, seat]) { m.castShadow = true; m.receiveShadow = true; }

  const dummy = new THREE.Object3D();
  for (let i = 0; i < n; i++) {
    const s = items[i];
    const y = terrain.heightAt(s.x, s.z);
    const rot = hash01(i * 5.3 + s.x * 0.01) * Math.PI * 2;
    const isPT = s.t === "pt";
    const scaleZ = isPT ? 1 : 0.9;
    const scaleX = isPT ? 1 : 0.85;
    dummy.position.set(s.x, y + 2.1, s.z); dummy.rotation.set(0, rot, 0); dummy.scale.set(scaleX,1,scaleZ); dummy.updateMatrix(); roof.setMatrixAt(i, dummy.matrix);
    const px = [ -1.05*scaleX, 1.05*scaleX, -1.05*scaleX, 1.05*scaleX ];
    const pz = [ -0.48*scaleZ, -0.48*scaleZ, 0.48*scaleZ, 0.48*scaleZ ];
    for (let p=0;p<4;p++){
      const ox = Math.cos(rot)*px[p] - Math.sin(rot)*pz[p];
      const oz = Math.sin(rot)*px[p] + Math.cos(rot)*pz[p];
      dummy.position.set(s.x + ox, y + 1.0, s.z + oz); dummy.rotation.set(0,rot,0); dummy.scale.set(1,1,1); dummy.updateMatrix(); post.setMatrixAt(i*4+p, dummy.matrix);
    }
    const bx = Math.sin(rot) * (-0.5*scaleZ);
    const bz = Math.cos(rot) * (-0.5*scaleZ);
    dummy.position.set(s.x + bx, y + 1.25, s.z + bz); dummy.rotation.set(0,rot,0); dummy.scale.set(scaleX,1,1); dummy.updateMatrix(); back.setMatrixAt(i, dummy.matrix);
    const sx = Math.sin(rot) * (-0.15*scaleZ);
    const sz = Math.cos(rot) * (-0.15*scaleZ);
    dummy.position.set(s.x + sx, y + 0.45, s.z + sz); dummy.rotation.set(0,rot,0); dummy.scale.set(scaleX,1,1); dummy.updateMatrix(); seat.setMatrixAt(i, dummy.matrix);
  }
  for (const m of [roof, post, back, seat]) { m.instanceMatrix.needsUpdate = true; group.add(m); }
  return group;
}

export function buildMemorials(city, terrain) {
  const items = city.memorials || [];
  if (!items.length) return null;
  const group = new THREE.Group();
  group.name = "memorials";

  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x9a9893, roughness: 0.96, metalness: 0.02 });
  const stoneDarkMat = new THREE.MeshStandardMaterial({ color: 0x84837f, roughness: 0.96, metalness: 0.02 });

  const baseGeo = new THREE.BoxGeometry(1.6, 0.28, 1.1);
  const plinthGeo = new THREE.BoxGeometry(1.1, 0.55, 0.75);
  const steleGeo = new THREE.BoxGeometry(0.9, 1.4, 0.18);
  const capGeo = new THREE.BoxGeometry(1.0, 0.1, 0.28);

  const n = items.length;
  const base = new THREE.InstancedMesh(baseGeo, stoneMat, n);
  const plinth = new THREE.InstancedMesh(plinthGeo, stoneMat, n);
  const stele = new THREE.InstancedMesh(steleGeo, stoneDarkMat, n);
  const cap = new THREE.InstancedMesh(capGeo, stoneMat, n);
  for (const m of [base, plinth, stele, cap]) { m.castShadow = true; m.receiveShadow = true; }

  const dummy = new THREE.Object3D();
  for (let i = 0; i < n; i++) {
    const it = items[i];
    const y = terrain.heightAt(it.x, it.z);
    const s = 0.85 + hash01(i * 5.7 + it.x * 0.03) * 0.35;
    const rot = hash01(i * 9.9 + it.z * 0.02) * Math.PI * 2;
    const place = (mesh, px, py, pz, sx = 1, sy = 1, sz = 1, rx = 0, ry = rot, rz = 0) => {
      dummy.position.set(px, py, pz);
      dummy.rotation.set(rx, ry, rz);
      dummy.scale.set(sx * s, sy * s, sz * s);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    };
    place(base, it.x, y + 0.14 * s, it.z, 1, 1, 1);
    place(plinth, it.x, y + 0.55 * s, it.z, 1, 1, 1);
    place(stele, it.x, y + 1.45 * s, it.z, 1, 1, 1);
    place(cap, it.x, y + 2.18 * s, it.z, 1, 1, 1);
  }
  for (const m of [base, plinth, stele, cap]) { m.instanceMatrix.needsUpdate = true; group.add(m); }
  return group;
}

export function buildFountains(city, terrain) {
  const items = city.fountains || [];
  if (!items.length) return null;
  const group = new THREE.Group();
  group.name = "fountains";

  const stoneMat = new THREE.MeshStandardMaterial({ color: 0xb8b2a8, roughness: 0.92, metalness: 0.02 });
  const waterMat = new THREE.MeshStandardMaterial({ color: 0x5fa8c8, roughness: 0.12, metalness: 0.1, transparent: true, opacity: 0.82 });
  const basinGeo = new THREE.CylinderGeometry(1.5, 1.7, 0.55, 14, 1, true);
  const rimGeo = new THREE.TorusGeometry(1.5, 0.12, 8, 18);
  const baseGeo = new THREE.CylinderGeometry(1.8, 1.9, 0.2, 14);
  const waterGeo = new THREE.CylinderGeometry(1.35, 1.35, 0.08, 14);
  const pillarGeo = new THREE.CylinderGeometry(0.16, 0.22, 1.1, 8);
  const bowlGeo = new THREE.CylinderGeometry(0.45, 0.18, 0.22, 10);

  const n = items.length;
  const basin = new THREE.InstancedMesh(basinGeo, stoneMat, n);
  const rim = new THREE.InstancedMesh(rimGeo, stoneMat, n);
  const base = new THREE.InstancedMesh(baseGeo, stoneMat, n);
  const water = new THREE.InstancedMesh(waterGeo, waterMat, n);
  const pillar = new THREE.InstancedMesh(pillarGeo, stoneMat, n);
  const bowl = new THREE.InstancedMesh(bowlGeo, stoneMat, n);
  for (const m of [basin, rim, base, water, pillar, bowl]) { m.castShadow = true; m.receiveShadow = true; }
  water.castShadow = false;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < n; i++) {
    const f = items[i];
    const y = terrain.heightAt(f.x, f.z);
    const s = 0.9 + hash01(i * 4.7 + f.x * 0.01) * 0.3;
    const rot = hash01(i * 9.1 + f.z * 0.01) * Math.PI * 2;
    const place = (mesh, px, py, pz, sx=1, sy=1, sz=1, rx=0, rz=0) => {
      dummy.position.set(px, py, pz); dummy.rotation.set(rx, rot, rz); dummy.scale.set(sx*s, sy*s, sz*s); dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix);
    };
    place(base, f.x, y + 0.1*s, f.z, 1,1,1);
    place(basin, f.x, y + 0.42*s, f.z, 1,1,1);
    place(rim, f.x, y + 0.66*s, f.z, 1,1,1, Math.PI/2, 0);
    place(water, f.x, y + 0.56*s, f.z, 1,1,1);
    place(pillar, f.x, y + 0.95*s, f.z, 1,1,1);
    place(bowl, f.x, y + 1.45*s, f.z, 1,1,1);
  }
  for (const m of [basin, rim, base, water, pillar, bowl]) { m.instanceMatrix.needsUpdate = true; group.add(m); }
  return group;
}

export function buildBusStops(city, terrain) {
  const stops = city.busStops || [];
  if (!stops.length) return null;
  const group = new THREE.Group();
  group.name = "bus-stops";

  // Asphalt stop pads near nearest road
  const roadClasses = city.meta?.roadClasses || [];
  const PATH = new Set(["footway","path","cycleway","steps","pedestrian","track"]);
  const roadGrid = new Map();
  const cell = 24;
  const addSeg = (ax,az,bx,bz,hw) => {
    const minX=Math.min(ax,bx)-hw-3,maxX=Math.max(ax,bx)+hw+3,minZ=Math.min(az,bz)-hw-3,maxZ=Math.max(az,bz)+hw+3;
    const i0=Math.floor(minX/cell),i1=Math.floor(maxX/cell),j0=Math.floor(minZ/cell),j1=Math.floor(maxZ/cell);
    const seg={ax,az,bx,bz,hw};
    for(let j=j0;j<=j1;j++) for(let i=i0;i<=i1;i++){ const k=i+","+j; let a=roadGrid.get(k); if(!a) roadGrid.set(k,(a=[])); a.push(seg); }
  };
  for (const r of (city.roads || [])) {
    const cls = roadClasses[r.k]; if (!cls || PATH.has(cls.name)) continue;
    if (r.b > 0 || r.tu) continue;
    const hw = (r.w || cls.width) / 2;
    const p=r.p; for(let i=0;i+3<p.length;i+=2) addSeg(p[i],p[i+1],p[i+2],p[i+3],hw);
  }
  const nearest = (x,z) => {
    const arr = roadGrid.get(Math.floor(x/cell)+","+Math.floor(z/cell));
    if(!arr) return null;
    let best=null;
    for (const s of arr) {
      const dx=s.bx-s.ax,dz=s.bz-s.az,l2=dx*dx+dz*dz;
      let t=l2>0?((x-s.ax)*dx+(z-s.az)*dz)/l2:0; t=t<0?0:t>1?1:t;
      const px=s.ax+dx*t,pz=s.az+dz*t; const ex=x-px,ez=z-pz; const d2=ex*ex+ez*ez;
      if(!best||d2<best.d2) best={seg:s,t,d2,px,pz,dx, dz};
    }
    return best && best.d2 < 400 ? best : null; // within 20m
  };

  const padPos=[],padUv=[],padIdx=[];
  for (let i=0;i<stops.length;i++) {
    const s = stops[i];
    const hit = nearest(s.x, s.z);
    if (!hit) continue;
    const seg = hit.seg;
    const dx=seg.bx-seg.ax, dz=seg.bz-seg.az; const len=Math.hypot(dx,dz)||1;
    const tx=dx/len, tz=dz/len; // along road
    let nx=-tz, nz=tx; // left normal
    // choose side where the bus stop is
    const side = ((s.x - hit.px)*nx + (s.z - hit.pz)*nz) >= 0 ? 1 : -1;
    nx*=side; nz*=side;
    const padLen = 7.0;
    const padW = 2.6;
    const inset = Math.max(0.2, seg.hw - 0.2);
    const cx = hit.px + nx * (inset + padW*0.5);
    const cz = hit.pz + nz * (inset + padW*0.5);
    const y0 = terrain.heightAt(cx - tx*padLen, cz - tz*padLen) + 0.18;
    const y1 = terrain.heightAt(cx + tx*padLen, cz + tz*padLen) + 0.18;
    const y = Math.max(y0,y1, terrain.heightAt(cx,cz)+0.18);
    const corners = [
      [cx - tx*padLen + nx*padW*0.5, y, cz - tz*padLen + nz*padW*0.5],
      [cx + tx*padLen + nx*padW*0.5, y, cz + tz*padLen + nz*padW*0.5],
      [cx + tx*padLen - nx*padW*0.5, y, cz + tz*padLen - nz*padW*0.5],
      [cx - tx*padLen - nx*padW*0.5, y, cz - tz*padLen - nz*padW*0.5],
    ];
    const o = padPos.length/3;
    for (const p of corners) padPos.push(p[0],p[1],p[2]);
    padUv.push(0,0,1,0,1,1,0,1);
    padIdx.push(o,o+1,o+2,o,o+2,o+3);
  }
  if (padIdx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(padPos,3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(padUv,2));
    geo.setIndex(padIdx);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color:0x5d6065, roughness:0.96, metalness:0.0, side:THREE.DoubleSide, polygonOffset:true, polygonOffsetFactor:-3, polygonOffsetUnits:-6 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.name = 'bus-stop-pads';
    group.add(mesh);
  }

  const poleMat = new THREE.MeshStandardMaterial({ color: 0x8a8a8a, roughness: 0.6, metalness: 0.5 });
  const signMat = new THREE.MeshStandardMaterial({ color: 0x2f6fb3, roughness: 0.7, metalness: 0.1 });
  const signFaceMat = new THREE.MeshStandardMaterial({ color: 0xf2d24b, roughness: 0.8, metalness: 0.05 });
  const shelterMat = new THREE.MeshStandardMaterial({ color: 0xcfd7df, roughness: 0.5, metalness: 0.2, transparent: true, opacity: 0.45 });
  const benchMat = new THREE.MeshStandardMaterial({ color: 0x7a5a3a, roughness: 0.9, metalness: 0.05 });

  const poleGeo = new THREE.CylinderGeometry(0.05, 0.06, 2.4, 8);
  const signGeo = new THREE.BoxGeometry(0.5, 0.35, 0.04);
  const signFaceGeo = new THREE.BoxGeometry(0.42, 0.24, 0.01);
  const shelterRoofGeo = new THREE.BoxGeometry(2.2, 0.08, 1.1);
  const shelterWallGeo = new THREE.BoxGeometry(2.2, 1.7, 0.05);
  const shelterSideGeo = new THREE.BoxGeometry(0.05, 1.7, 1.1);
  const benchSeatGeo = new THREE.BoxGeometry(1.1, 0.06, 0.35);
  const benchLegGeo = new THREE.BoxGeometry(0.06, 0.42, 0.3);

  const poleMesh = new THREE.InstancedMesh(poleGeo, poleMat, stops.length);
  const signMesh = new THREE.InstancedMesh(signGeo, signMat, stops.length);
  const faceMesh = new THREE.InstancedMesh(signFaceGeo, signFaceMat, stops.length);
  poleMesh.castShadow = signMesh.castShadow = faceMesh.castShadow = true;
  poleMesh.receiveShadow = signMesh.receiveShadow = faceMesh.receiveShadow = true;

  const shelterIdx = [];
  const benchIdx = [];
  for (let i = 0; i < stops.length; i++) { if (stops[i].shelter) shelterIdx.push(i); if (stops[i].bench || stops[i].shelter) benchIdx.push(i); }
  const shelterRoof = new THREE.InstancedMesh(shelterRoofGeo, shelterMat, shelterIdx.length);
  const shelterWall = new THREE.InstancedMesh(shelterWallGeo, shelterMat, shelterIdx.length);
  const shelterSide = new THREE.InstancedMesh(shelterSideGeo, poleMat, shelterIdx.length);
  const benchSeat = new THREE.InstancedMesh(benchSeatGeo, benchMat, benchIdx.length);
  const benchLeg1 = new THREE.InstancedMesh(benchLegGeo, poleMat, benchIdx.length);
  const benchLeg2 = new THREE.InstancedMesh(benchLegGeo, poleMat, benchIdx.length);
  for (const m of [shelterRoof,shelterWall,shelterSide,benchSeat,benchLeg1,benchLeg2]) { m.castShadow = true; m.receiveShadow = true; }

  const dummy = new THREE.Object3D();
  const up = new THREE.Vector3(0,1,0);

  const stopOrient = (s, i) => {
    const hit = nearest(s.x, s.z);
    if (hit) {
      const seg = hit.seg;
      const dx=seg.bx-seg.ax, dz=seg.bz-seg.az; const len=Math.hypot(dx,dz)||1;
      const tx=dx/len, tz=dz/len;
      let nx=-tz, nz=tx;
      const side = ((s.x - hit.px)*nx + (s.z - hit.pz)*nz) >= 0 ? 1 : -1;
      nx*=side; nz*=side; // points from road toward stop
      // face the road: sign front points toward road (-nx,-nz)
      const rot = Math.atan2(-nx, -nz);
      return { rot, nx, nz, tx, tz };
    }
    const rot = hash01(i * 13.7 + s.x * 0.01) * Math.PI * 2;
    return { rot, nx: -Math.sin(rot), nz: -Math.cos(rot), tx: Math.cos(rot), tz: -Math.sin(rot) };
  };

  for (let i = 0; i < stops.length; i++) {
    const s = stops[i];
    const y = terrain.heightAt(s.x, s.z);
    const { rot } = stopOrient(s, i);
    dummy.position.set(s.x, y + 1.2, s.z); dummy.rotation.set(0, rot, 0); dummy.scale.set(1,1,1); dummy.updateMatrix(); poleMesh.setMatrixAt(i, dummy.matrix);
    dummy.position.set(s.x + Math.sin(rot) * 0.02, y + 2.35, s.z + Math.cos(rot) * 0.02); dummy.rotation.set(0, rot, 0); dummy.updateMatrix(); signMesh.setMatrixAt(i, dummy.matrix);
    dummy.position.set(s.x + Math.sin(rot) * 0.045, y + 2.35, s.z + Math.cos(rot) * 0.045); dummy.rotation.set(0, rot, 0); dummy.updateMatrix(); faceMesh.setMatrixAt(i, dummy.matrix);
  }
  for (const m of [poleMesh,signMesh,faceMesh]) { m.instanceMatrix.needsUpdate = true; group.add(m); }

  const place = (mesh, arr, fn) => {
    for (let j=0;j<arr.length;j++){ const i=arr[j]; const s=stops[i]; const y=terrain.heightAt(s.x,s.z); const o=stopOrient(s,i); fn(dummy, s, y, o.rot, o); dummy.updateMatrix(); mesh.setMatrixAt(j,dummy.matrix); }
    mesh.instanceMatrix.needsUpdate = true; group.add(mesh);
  };
  place(shelterRoof, shelterIdx, (d,s,y,rot)=>{ d.position.set(s.x - Math.cos(rot)*0.9, y+2.1, s.z + Math.sin(rot)*0.9); d.rotation.set(0,rot,0); d.scale.set(1,1,1); });
  place(shelterWall, shelterIdx, (d,s,y,rot)=>{ d.position.set(s.x - Math.cos(rot)*0.9 + Math.sin(rot)*0.5, y+1.05, s.z + Math.sin(rot)*0.9 + Math.cos(rot)*0.5); d.rotation.set(0,rot,0); d.scale.set(1,1,1); });
  place(shelterSide, shelterIdx, (d,s,y,rot)=>{ d.position.set(s.x - Math.cos(rot)*1.95, y+1.05, s.z + Math.sin(rot)*1.95); d.rotation.set(0,rot,0); d.scale.set(1,1,1); });
  place(benchSeat, benchIdx, (d,s,y,rot)=>{ d.position.set(s.x - Math.cos(rot)*0.9, y+0.45, s.z + Math.sin(rot)*0.9); d.rotation.set(0,rot,0); d.scale.set(1,1,1); });
  place(benchLeg1, benchIdx, (d,s,y,rot)=>{ d.position.set(s.x - Math.cos(rot)*0.9 - Math.sin(rot)*0.4, y+0.21, s.z + Math.sin(rot)*0.9 - Math.cos(rot)*0.4); d.rotation.set(0,rot,0); d.scale.set(1,1,1); });
  place(benchLeg2, benchIdx, (d,s,y,rot)=>{ d.position.set(s.x - Math.cos(rot)*0.9 + Math.sin(rot)*0.4, y+0.21, s.z + Math.sin(rot)*0.9 + Math.cos(rot)*0.4); d.rotation.set(0,rot,0); d.scale.set(1,1,1); });

  return group;
}

export function buildFences(city, terrain) {
  const items = city.fences || [];
  if (!items.length) return null;
  const pos=[],nor=[],col=[],idx=[];
  function addBox(x,y,z, sx,sy,sz, c){
    const hw=sx, hh=sy, hd=sz;
    const verts = [
      [[-hw,-hh,hd],[hw,-hh,hd],[hw,hh,hd],[-hw,hh,hd],[0,0,1]],
      [[hw,-hh,-hd],[-hw,-hh,-hd],[-hw,hh,-hd],[hw,hh,-hd],[0,0,-1]],
      [[hw,-hh,hd],[hw,-hh,-hd],[hw,hh,-hd],[hw,hh,hd],[1,0,0]],
      [[-hw,-hh,-hd],[-hw,-hh,hd],[-hw,hh,hd],[-hw,hh,-hd],[-1,0,0]],
      [[-hw,hh,hd],[hw,hh,hd],[hw,hh,-hd],[-hw,hh,-hd],[0,1,0]],
    ];
    for(const f of verts){
      const o=pos.length/3; const n=f[4];
      for(let i=0;i<4;i++){ pos.push(x+f[i][0], y+f[i][1], z+f[i][2]); nor.push(n[0],n[1],n[2]); col.push(c[0],c[1],c[2]); }
      idx.push(o,o+1,o+2,o,o+2,o+3);
    }
  }
  function addSegBox(ax,ay,az,bx,by,bz, t, h, c){
    const dx=bx-ax, dz=bz-az; const len=Math.hypot(dx,dz)||0.001;
    const nx=-dz/len, nz=dx/len;
    const mx=(ax+bx)/2, mz=(az+bz)/2, my=(ay+by)/2;
    const hx=dx/2, hz=dz/2; const px=nx*t, pz=nz*t;
    const corners=[
      [mx-hx-px,my-h,mz-hz-pz],[mx+hx-px,my-h,mz+hz-pz],[mx+hx-px,my+h,mz+hz-pz],[mx-hx-px,my+h,mz-hz-pz],
      [mx-hx+px,my-h,mz-hz+pz],[mx+hx+px,my-h,mz+hz+pz],[mx+hx+px,my+h,mz+hz+pz],[mx-hx+px,my+h,mz-hz+pz],
    ];
    const faces=[
      [0,1,2,3, -nx,0,-nz],[5,4,7,6, nx,0,nz],[3,2,6,7, 0,1,0],[4,5,1,0, 0,-1,0],
      [4,0,3,7, -dx/len,0,-dz/len],[1,5,6,2, dx/len,0,dz/len],
    ];
    for(const f of faces){
      const o=pos.length/3;
      for(let i=0;i<4;i++){ const p=corners[f[i]]; pos.push(p[0],p[1],p[2]); nor.push(f[4],f[5],f[6]); col.push(c[0],c[1],c[2]); }
      idx.push(o,o+1,o+2,o,o+2,o+3);
    }
  }

  const maxItems = 8000;
  const step = items.length > maxItems ? Math.ceil(items.length / maxItems) : 1;
  let drawn = 0;
  for (let fi=0; fi<items.length; fi+=step) {
    const f = items[fi];
    const p = f.p; if (!p || p.length < 4) continue;
    const type = f.t || 'fence';
    const h = Math.max(0.4, Math.min(4, Number(f.h)||1.5));
    const isWall = (type === 'wall' || type === 'retaining_wall' || type === 'city_wall');
    const isHedge = type === 'hedge';
    const isRail = (type === 'handrail' || type === 'guard_rail' || type === 'cable_barrier' || type === 'chain');
    const isDitch = type === 'ditch';
    if (isDitch) continue; // not a visible 3D barrier

    for (let i=0;i+3<p.length;i+=2){
      const ax=p[i], az=p[i+1], bx=p[i+2], bz=p[i+3];
      const dx=bx-ax, dz=bz-az; const len=Math.hypot(dx,dz);
      if (len < 0.2) continue;
      const ux=dx/len, uz=dz/len;
      const y0 = terrain.heightAt(ax,az);
      const y1 = terrain.heightAt(bx,bz);

      if (isWall) {
        const c = type === 'retaining_wall' ? [0.62,0.60,0.56] : [0.74,0.72,0.68];
        const capC = type === 'retaining_wall' ? [0.58,0.56,0.52] : [0.70,0.68,0.64];
        const thickness = type === 'retaining_wall' ? 0.18 : 0.22;
        addSegBox(ax,(y0+y1)/2 + h/2,az, bx,(y0+y1)/2 + h/2,bz, thickness, h/2, c);
        // coping / cap on top
        addSegBox(ax,(y0+y1)/2 + h + 0.04,az, bx,(y0+y1)/2 + h + 0.04,bz, thickness + 0.05, 0.04, capC);
      } else if (isHedge) {
        const c = [0.30,0.45,0.24];
        addSegBox(ax,(y0+y1)/2 + h/2,az, bx,(y0+y1)/2 + h/2,bz, 0.35, h/2, c);
      } else if (isRail) {
        const postCol=[0.66,0.67,0.68];
        const railCol=[0.72,0.73,0.75];
        const nPosts = Math.max(1, Math.ceil(len/2.0));
        const stepLen = len/nPosts;
        for(let k=0;k<nPosts;k++){
          const t0=k*stepLen, t1=(k+1)*stepLen;
          const x0=ax+ux*t0, z0=az+uz*t0;
          const x1=ax+ux*t1, z1=az+uz*t1;
          const yy0=terrain.heightAt(x0,z0), yy1=terrain.heightAt(x1,z1);
          addBox(x0, yy0 + h/2, z0, 0.04, h/2, 0.04, postCol);
          if (k===nPosts-1) addBox(x1, yy1 + h/2, z1, 0.04, h/2, 0.04, postCol);
          addSegBox(x0,yy0+h*0.85,z0, x1,yy1+h*0.85,z1, 0.03, 0.03, railCol);
        }
      } else {
        // fence / chain / cable_barrier
        const postCol=[0.62,0.62,0.60];
        const railCol = type==='chain' ? [0.55,0.55,0.56] : [0.58,0.58,0.56];
        const spacing = 2.4;
        const nPosts = Math.max(1, Math.ceil(len/spacing));
        const stepLen = len/nPosts;
        for(let k=0;k<nPosts;k++){
          const t0=k*stepLen, t1=(k+1)*stepLen;
          const x0=ax+ux*t0, z0=az+uz*t0;
          const x1=ax+ux*t1, z1=az+uz*t1;
          const yy0=terrain.heightAt(x0,z0), yy1=terrain.heightAt(x1,z1);
          addBox(x0, yy0 + h/2, z0, 0.05, h/2, 0.05, postCol);
          if (k===nPosts-1) addBox(x1, yy1 + h/2, z1, 0.05, h/2, 0.05, postCol);
          addSegBox(x0,yy0+h*0.35,z0, x1,yy1+h*0.35,z1, 0.025, 0.03, railCol);
          addSegBox(x0,yy0+h*0.78,z0, x1,yy1+h*0.78,z1, 0.025, 0.03, railCol);
        }
      }
      drawn++;
    }
  }
  if(!idx.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor,3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col,3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({ vertexColors:true, roughness:0.85, metalness:0.15 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.name = 'barriers';
  mesh.userData.count = drawn;
  return mesh;
}

export function buildTrafficSignals(city, terrain) {
  const items = city.trafficSignals || [];
  if (!items.length) return null;
  const group = new THREE.Group();
  group.name = "traffic-signals";

  const poleMat = new THREE.MeshStandardMaterial({ color: 0x6b6f73, roughness: 0.7, metalness: 0.5 });
  const boxMat = new THREE.MeshStandardMaterial({ color: 0x2f3336, roughness: 0.8, metalness: 0.2 });
  const redMat = new THREE.MeshStandardMaterial({ color: 0xff3b30, emissive: 0xff2a20, emissiveIntensity: 0.6, roughness: 0.4 });
  const yellowMat = new THREE.MeshStandardMaterial({ color: 0xffcc00, emissive: 0xffb000, emissiveIntensity: 0.25, roughness: 0.4 });
  const greenMat = new THREE.MeshStandardMaterial({ color: 0x34c759, emissive: 0x20a040, emissiveIntensity: 0.35, roughness: 0.4 });

  const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 3.2, 8);
  const boxGeo = new THREE.BoxGeometry(0.34, 0.9, 0.28);
  const hoodGeo = new THREE.BoxGeometry(0.38, 0.06, 0.36);
  const lampGeo = new THREE.CircleGeometry(0.09, 10);

  for (const it of items) {
    const x = it.x, z = it.z;
    const y = terrain.heightAt(x, z);
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = ((Math.abs((x*10)|0) % 360) * Math.PI / 180);

    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.y = 1.6;
    pole.castShadow = true; pole.receiveShadow = true;
    g.add(pole);

    const box = new THREE.Mesh(boxGeo, boxMat);
    box.position.set(0, 3.05, 0.12);
    box.castShadow = true;
    g.add(box);

    for (let i=0;i<3;i++) {
      const hood = new THREE.Mesh(hoodGeo, boxMat);
      hood.position.set(0, 3.38 - i*0.28, 0.28);
      g.add(hood);
    }

    const mkLamp = (mat, yy) => {
      const l = new THREE.Mesh(lampGeo, mat);
      l.position.set(0, yy, 0.265);
      g.add(l);
    };
    mkLamp(redMat, 3.32);
    mkLamp(yellowMat, 3.04);
    mkLamp(greenMat, 2.76);

    if (it.crossing) {
      const pbox = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.35, 0.18), boxMat);
      pbox.position.set(0.22, 1.1, 0.08);
      g.add(pbox);
    }

    group.add(g);
  }

  group.userData.count = items.length;
  return group;
}


export function buildStadiums(city, terrain) {
  const types = city.meta.greenTypes || [];
  const stadiums = (city.greens || []).filter((g) => types[g.k] === "stadium");
  if (!stadiums.length) return null;
  const group = new THREE.Group();
  group.name = "stadiums";

  const standMat = new THREE.MeshStandardMaterial({ color: 0xbdbdb8, roughness: 0.9, metalness: 0.02, vertexColors: false });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x8f9498, roughness: 0.75, metalness: 0.1 });
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xd6d6d2, roughness: 0.92, metalness: 0.02 });

  for (const g of stadiums) {
    const p = g.p;
    const n = Math.floor(p.length / 2) - 1;
    if (n < 3) continue;
    // centroid
    let cx=0,cz=0; for(let i=0;i<n;i++){ cx+=p[i*2]; cz+=p[i*2+1]; } cx/=n; cz/=n;
    const standH = 4.5;
    const standW = 4.0;
    const stepH = 0.45;
    const steps = 6;

    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = p[i*2], az = p[i*2+1];
      const bx = p[j*2], bz = p[j*2+1];
      const dx = bx-ax, dz = bz-az;
      const len = Math.hypot(dx,dz);
      if (len < 2) continue;
      const mx = (ax+bx)/2, mz = (az+bz)/2;
      // inward normal (toward centroid)
      let nx = -dz/len, nz = dx/len;
      if ((cx-mx)*nx + (cz-mz)*nz < 0) { nx = -nx; nz = -nz; }
      const y = terrain.heightAt(mx, mz);

      // stand block (stepped approximation as a single sloped-ish block)
      const seg = new THREE.Mesh(new THREE.BoxGeometry(len, standH, standW), standMat);
      seg.position.set(mx + nx * (standW/2 + 0.2), y + standH/2, mz + nz * (standW/2 + 0.2));
      seg.rotation.y = Math.atan2(dx, dz);
      seg.castShadow = true; seg.receiveShadow = true;
      group.add(seg);

      // small roof lip
      const lip = new THREE.Mesh(new THREE.BoxGeometry(len, 0.2, standW*0.55), roofMat);
      lip.position.set(mx + nx * (standW*0.55), y + standH + 0.1, mz + nz * (standW*0.55));
      lip.rotation.y = Math.atan2(dx, dz);
      lip.castShadow = true;
      group.add(lip);
    }

    // simple field marking posts / center-ish marker light poles at corners of bbox (subtle)
    let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
    for(let i=0;i<n;i++){ const x=p[i*2], z=p[i*2+1]; if(x<minX)minX=x; if(x>maxX)maxX=x; if(z<minZ)minZ=z; if(z>maxZ)maxZ=z; }
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x9a9a96, roughness: 0.7, metalness: 0.4 });
    const poleGeo = new THREE.CylinderGeometry(0.12, 0.16, 14, 8);
    const headGeo = new THREE.BoxGeometry(1.2, 0.5, 0.4);
    const lightMat = new THREE.MeshStandardMaterial({ color: 0xf4f4e8, emissive: 0xffffee, emissiveIntensity: 0.2 });
    for (const [px,pz] of [[minX+2,minZ+2],[maxX-2,minZ+2],[maxX-2,maxZ-2],[minX+2,maxZ-2]]) {
      const py = terrain.heightAt(px,pz);
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.set(px, py+7, pz);
      pole.castShadow = true;
      group.add(pole);
      const head = new THREE.Mesh(headGeo, lightMat);
      head.position.set(px, py+14.2, pz);
      head.lookAt(cx, py+14.2, cz);
      group.add(head);
    }
  }
  return group;
}
