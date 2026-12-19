// Ground-level features: cemeteries, swimming pools, running tracks, roof-only
// structures and stadium areas.

import * as THREE from "three";
import { pointInPoly, ringArea, hash01 } from "../geo.js";
import { triangulateRing, mulberry32, distToSegSq } from "./util.js";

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
