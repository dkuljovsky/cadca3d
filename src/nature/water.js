// Water surfaces: polygons in carved river/pond beds and stream centre-line
// ribbons where no road or wider water polygon already covers them.

import * as THREE from "three";
import { pointInPoly, hash01 } from "../geo.js";
import { addRibbon, subdivideFlat } from "../roads/index.js";
import { triangulateRing } from "./util.js";
import { createTimeSlicer } from "../coop.js";

export async function buildWater(city, terrain) {
  const slice = createTimeSlicer();
  const group = new THREE.Group();
  group.name = "water";

  // Water surfaces follow the carved channels, so the big triangles from
  // triangulating a river outline would bridge across the banks and get pierced
  // by terrain. Bisect long triangles until every edge is short, sampling the
  // exact terrain surface at each vertex (midpoints are cached per edge so the
  // mesh stays indexed and its normals stay smooth).
  const wm = terrain.waterModel || null; // carved channels (nature/riverbed.js): water sits at exactly these levels
  const MAX_EDGE = wm ? 14 : 10;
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
    await slice();
    const poly = city.waters[wi];
    const tri = triangulateRing(poly);
    if (!tri) continue;
    const shadeBase = 0.9 + hash01(wi * 3.3) * 0.2;
    const polyLevel = wm?.polys?.[wi]?.levelAt || null;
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
      pos.push(x, polyLevel ? polyLevel(x, z) : smoothWaterH(x, z) + Y_OFF, z);
      c.setHex(0x4f86a3).multiplyScalar(shadeBase * (0.94 + hash01(x * 0.021 + z * 0.017) * 0.10));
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
    // Iterative subdivision so a large river polygon can yield mid-way.
    const stack = [];
    for (let fi = tri.faces.length - 1; fi >= 0; fi--) {
      const f = tri.faces[fi];
      stack.push([f[0], f[1], f[2], 0]);
    }
    let ops = 0;
    while (stack.length) {
      const item = stack.pop();
      const a = item[0], b = item[1], d = item[2], depth = item[3];
      const ax = verts[a * 2], az = verts[a * 2 + 1];
      const bx = verts[b * 2], bz = verts[b * 2 + 1];
      const cx = verts[d * 2], cz = verts[d * 2 + 1];
      const lab = (ax - bx) ** 2 + (az - bz) ** 2;
      const lbc = (bx - cx) ** 2 + (bz - cz) ** 2;
      const lca = (cx - ax) ** 2 + (cz - az) ** 2;
      const longest = Math.max(lab, lbc, lca);
      if (longest <= MAX_EDGE * MAX_EDGE || depth >= 7) {
        idx.push(base + a, base + b, base + d);
      } else {
        // split the longest edge at its midpoint through the opposite vertex
        let a2, b2, d2;
        if (lbc >= lab && lbc >= lca) { a2 = b; b2 = d; d2 = a; }
        else if (lca >= lab) { a2 = d; b2 = a; d2 = b; }
        else { a2 = a; b2 = b; d2 = d; }
        const m = mid(a2, b2);
        stack.push([m, b2, d2, depth + 1]);
        stack.push([a2, m, d2, depth + 1]);
      }
      if ((++ops & 255) === 0) await slice();
    }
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
    await slice();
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
    const roads = city.roads || [];
    for (let ri = 0; ri < roads.length; ri++) {
      if ((ri & 63) === 0) await slice();
      const r = roads[ri];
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
    if (wm) {
      // channel-following ribbons: flat across, level taken from the carve pass, edges tucked under the banks
      for (const ln of wm.lines) {
        await slice();
        const n = ln.pts.length / 3, hw = ln.hw + 0.2;
        const base = out.pos.length / 3; let acc = 0;
        for (let i = 0; i < n; i++) {
          const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
          let tx = ln.pts[b * 3] - ln.pts[a * 3], tz = ln.pts[b * 3 + 1] - ln.pts[a * 3 + 1];
          const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
          const x = ln.pts[i * 3], z = ln.pts[i * 3 + 1], y = ln.pts[i * 3 + 2];
          if (i) acc += Math.hypot(x - ln.pts[(i - 1) * 3], z - ln.pts[(i - 1) * 3 + 1]);
          out.pos.push(x - tz * hw, y, z + tx * hw, x + tz * hw, y, z - tx * hw);
          out.uv.push(0, acc / 8, 1, acc / 8);
          if (i) { const q = base + (i - 1) * 2; out.idx.push(q, q + 2, q + 1, q + 1, q + 2, q + 3); }
        }
      }
    }
    const waterLines = wm ? [] : city.waterLines;
    for (let li = 0; li < waterLines.length; li++) {
      await slice();
      const wl = waterLines[li];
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
      await slice();
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(out.pos, 3));
      geo.setAttribute("uv", new THREE.Float32BufferAttribute(out.uv, 2));
      geo.setIndex(out.idx);
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      const lineMat = new THREE.MeshStandardMaterial({
        color: 0x5e97b2, roughness: 0.16, metalness: 0.05,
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
