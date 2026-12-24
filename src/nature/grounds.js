// Ground-level features: cemeteries, swimming pools, running tracks, roof-only
// structures and stadium areas.

import * as THREE from "three";
import { pointInPoly, ringArea, hash01 } from "../geo.js";
import { triangulateRing, mulberry32, distToSegSq } from "./util.js";
import { createTimeSlicer } from "../coop.js";
import { makeLodGroup, chunkKey, chunkCentre, chunkItems, addChunkedGeometry, LOD } from "./lod.js";

export async function buildCemeteries(city, terrain) {
  const slice = createTimeSlicer();
  const types = city.meta.greenTypes || [];
  const cemeteries = (city.greens || []).filter((g) => types[g.k] === "cemetery");
  if (!cemeteries.length) return null;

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
    await slice();
    const p = cemeteries[ci].p;
    // bbox
    let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
    for (let i=0;i<p.length;i+=2){ const x=p[i], z=p[i+1]; if(x<minX)minX=x; if(x>maxX)maxX=x; if(z<minZ)minZ=z; if(z>maxZ)maxZ=z; }
    const rng = mulberry32(ci * 9173 + 42);
    const spacing = 2.6;
    let col = 0;
    for (let x = minX + 1.2; x <= maxX - 1.2; x += spacing) {
      if ((col++ & 3) === 3) await slice();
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

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const lodGroup = makeLodGroup("cemeteries-props");
  for (const chunk of chunkItems(stones, (st) => st).values()) {
    const list = chunk.items;
    const slabs = list.filter((st) => st.kind === "slab");
    const crosses = list.filter((st) => st.kind === "cross");
    const tier = new THREE.Group();
    const place = (name, items2, mat, scaleFn, yFn, colorize = true) => {
      if (!items2.length) return;
      const mesh = new THREE.InstancedMesh(slabGeo, mat, items2.length);
      mesh.name = name;
      items2.forEach((st, i) => {
        const y = terrain.heightAt(st.x, st.z);
        const sc = scaleFn(st);
        dummy.position.set(st.x, y + yFn(st), st.z);
        dummy.rotation.set(0, st.rot, 0);
        dummy.scale.set(sc[0], sc[1], sc[2]);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        if (colorize) {
          color.setRGB(st.shade, st.shade * 0.99, st.shade * 0.96);
          mesh.setColorAt(i, color);
        }
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      tier.add(mesh);
    };
    place("tombstones-bases", list, darkMat, (st) => [st.w * 1.2, 0.08, st.t * 2.2], () => 0.04, false);
    place("tombstones-slabs", slabs, stoneMat, (st) => [st.w, st.h, st.t], (st) => 0.08 + st.h / 2);
    place("tombstones-cross-v", crosses, stoneMat, (st) => [st.w * 0.55, st.h * 1.15, st.t], (st) => 0.08 + (st.h * 1.15) / 2);
    place("tombstones-cross-h", crosses, stoneMat, (st) => [st.w * 1.0, st.w * 0.28, st.t], (st) => 0.08 + st.h * 0.78);
    lodGroup.userData.addChunk(chunk.cx, chunk.cz, [
      { dist: LOD.detail + 550, object: tier },
    ]);
    await slice();
  }
  lodGroup.userData.count = stones.length;
  return lodGroup;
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
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.18,
    metalness: 0.05,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -6,
  });
  const group = makeLodGroup("swimming-pools");
  addChunkedGeometry(group, { pos, uv, col, idx }, mat, {
    dist: 1800, name: "swimming-pools", renderOrder: 4,
  });
  group.userData.count = count;
  return group;
}

export function buildRoofOnly(city, terrain) {
  const items = city.roofOnly || [];
  if (!items.length) return null;
  const group = makeLodGroup("roof-only");
  const c = new THREE.Color();
  let count = 0;

  // Per-chunk collectors: merged roof geometry, instanced posts/benches.
  const chunks = new Map();
  const chunkFor = (x, z) => {
    const k = chunkKey(x, z);
    let ch = chunks.get(k);
    if (!ch) {
      ch = {
        ...chunkCentre(x, z),
        pos: [], nor: [], col: [], idx: [],
        posts: [], benches: [], brushes: [], gantries: [],
      };
      chunks.set(k, ch);
    }
    return ch;
  };

  for (const b of items) {
    const ring = b.p;
    if (!ring || ring.length < 6) continue;
    const area = Math.abs(ringArea(ring));
    if (area < 3) continue;
    const tri = triangulateRing(ring);
    if (!tri) continue;
    const contour = tri.contour;
    const n = contour.length;
    let cx = 0, cz = 0;
    for (const pt of contour) { cx += pt.x; cz += pt.y; }
    cx /= n; cz /= n;
    const ch = chunkFor(cx, cz);
    const mh = Number(b.mh || 3.0);
    const top = Number(b.h || (mh + 0.4));
    const shade = 0.92 + hash01(count * 1.7) * 0.12;
    c.setHex(b.c || 0x9a9994).multiplyScalar(shade);

    const base = ch.pos.length / 3;
    for (const pt of contour) {
      ch.pos.push(pt.x, terrain.heightAt(pt.x, pt.y) + top, pt.y);
      ch.nor.push(0, 1, 0);
      ch.col.push(c.r, c.g, c.b);
    }
    for (const f of tri.faces) ch.idx.push(base + f[0], base + f[1], base + f[2]);
    const base2 = ch.pos.length / 3;
    for (const pt of contour) {
      ch.pos.push(pt.x, terrain.heightAt(pt.x, pt.y) + top - 0.12, pt.y);
      ch.nor.push(0, -1, 0);
      ch.col.push(c.r * 0.75, c.g * 0.75, c.b * 0.75);
    }
    for (const f of tri.faces) ch.idx.push(base2 + f[0], base2 + f[2], base2 + f[1]);
    // Skirt/fascia.
    for (let i = 0; i < n; i++) {
      const a = contour[i], d = contour[(i + 1) % n];
      const ay = terrain.heightAt(a.x, a.y) + top;
      const dy = terrain.heightAt(d.x, d.y) + top;
      const o = ch.pos.length / 3;
      ch.pos.push(a.x, ay, a.y, d.x, dy, d.y, d.x, dy - 0.12, d.y, a.x, ay - 0.12, a.y);
      const ex = d.x - a.x, ez = d.y - a.y;
      const len = Math.hypot(ex, ez) || 1;
      const nx = ez / len, nz = -ex / len;
      for (let k = 0; k < 4; k++) {
        ch.nor.push(nx, 0, nz);
        ch.col.push(c.r * 0.85, c.g * 0.85, c.b * 0.85);
      }
      ch.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
    }

    // Support posts: at footprint corners, plus intermediate posts
    // along long edges (platform canopies, carports) every ~6 m,
    // inset toward the centroid. Skip very large/tall canopies where
    // perimeter posts would look wrong (station halls etc.).
    if (mh >= 1.8 && mh <= 7 && area <= 900) {
      const seen = new Set();
      const addPost = (px, pz) => {
        const dx = cx - px, dz = cz - pz;
        const l = Math.hypot(dx, dz) || 1;
        const inset = Math.min(0.25, l * 0.3);
        const qx = px + (dx / l) * inset;
        const qz = pz + (dz / l) * inset;
        const key = `${Math.round(qx * 2)},${Math.round(qz * 2)}`;
        if (seen.has(key)) return;
        seen.add(key);
        ch.posts.push({ x: qx, y: terrain.heightAt(qx, qz), z: qz, h: mh });
      };
      for (let i = 0; i < n; i++) {
        const a = contour[i], d = contour[(i + 1) % n];
        addPost(a.x, a.y);
        const edgeLen = Math.hypot(d.x - a.x, d.y - a.y);
        const mids = Math.floor(edgeLen / 6);
        for (let m = 1; m <= mids; m++) {
          const t = m / (mids + 1);
          addPost(a.x + (d.x - a.x) * t, a.y + (d.y - a.y) * t);
        }
      }
      // Car wash: gantry arch + two blue brush rollers inside the bay.
      if (String(b.st || "") === "car_wash") {
        let best = null;
        for (let i = 0; i < n; i++) {
          const a = contour[i], d = contour[(i + 1) % n];
          const len = Math.hypot(d.x - a.x, d.y - a.y);
          if (!best || len > best.len) best = { a, d, len };
        }
        const rot = Math.atan2(-(best.d.y - best.a.y), best.d.x - best.a.x);
        const gy = terrain.heightAt(cx, cz);
        ch.gantries.push({ x: cx, y: gy, z: cz, rot, w: Math.min(5.5, best.len * 0.7), h: mh });
        const c = Math.cos(rot), sn = Math.sin(rot);
        for (const side of [-1, 1]) {
          const ox = side * Math.min(1.6, best.len * 0.22);
          ch.brushes.push({ x: cx + c * ox, y: gy, z: cz - sn * ox, h: mh * 0.82 });
        }
      }
      // Bench along the longest edge for waiting/picnic shelters.
      const st = String(b.st || "").toLowerCase();
      if (st.includes("public_transport") || st.includes("picnic") || st.includes("platform")) {
        let best = null;
        for (let i = 0; i < n; i++) {
          const a = contour[i], d = contour[(i + 1) % n];
          const len = Math.hypot(d.x - a.x, d.y - a.y);
          if (!best || len > best.len) best = { a, d, len };
        }
        if (best && best.len >= 2) {
          const mx = (best.a.x + best.d.x) / 2, mz = (best.a.y + best.d.y) / 2;
          const dx = cx - mx, dz = cz - mz;
          const l = Math.hypot(dx, dz) || 1;
          const bx = mx + (dx / l) * 0.55, bz = mz + (dz / l) * 0.55;
          ch.benches.push({
            x: bx, y: terrain.heightAt(bx, bz), z: bz,
            rot: Math.atan2(-(best.d.y - best.a.y), best.d.x - best.a.x),
            len: Math.min(4, best.len * 0.7),
          });
        }
      }
    }
    count++;
  }
  if (!count) return null;

  const roofMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.88, metalness: 0.05, side: THREE.DoubleSide,
  });
  const postMat = new THREE.MeshStandardMaterial({ color: 0x4a5054, roughness: 0.6, metalness: 0.4 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x8a6544, roughness: 0.9, metalness: 0.02 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x33383c, roughness: 0.7, metalness: 0.3 });
  const postGeo = new THREE.BoxGeometry(0.11, 1, 0.11);
  postGeo.translate(0, 0.5, 0);
  const seatGeo = new THREE.BoxGeometry(1, 0.07, 0.42);
  const supportGeo = new THREE.BoxGeometry(0.07, 0.46, 0.38);
  const dummy = new THREE.Object3D();

  for (const ch of chunks.values()) {
    const far = new THREE.Group();
    const near = new THREE.Group();
    if (ch.idx.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(ch.pos, 3));
      geo.setAttribute("normal", new THREE.Float32BufferAttribute(ch.nor, 3));
      geo.setAttribute("color", new THREE.Float32BufferAttribute(ch.col, 3));
      geo.setIndex(ch.idx);
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, roofMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = "roof-only";
      far.add(mesh);
    }
    if (ch.posts.length) {
      const postMesh = new THREE.InstancedMesh(postGeo, postMat, ch.posts.length);
      postMesh.name = "roofPosts";
      postMesh.castShadow = true;
      postMesh.receiveShadow = true;
      ch.posts.forEach((pt, i) => {
        dummy.position.set(pt.x, pt.y - 0.2, pt.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, pt.h + 0.2, 1);
        dummy.updateMatrix();
        postMesh.setMatrixAt(i, dummy.matrix);
      });
      postMesh.instanceMatrix.needsUpdate = true;
      postMesh.computeBoundingSphere();
      far.add(postMesh);
    }
    if (ch.benches.length) {
      const seats = new THREE.InstancedMesh(seatGeo, woodMat, ch.benches.length);
      const supports = new THREE.InstancedMesh(supportGeo, darkMat, ch.benches.length * 2);
      seats.name = "roofBenches";
      seats.castShadow = supports.castShadow = true;
      seats.receiveShadow = supports.receiveShadow = true;
      ch.benches.forEach((b, i) => {
        dummy.position.set(b.x, b.y + 0.47, b.z);
        dummy.rotation.set(0, b.rot, 0);
        dummy.scale.set(b.len, 1, 1);
        dummy.updateMatrix();
        seats.setMatrixAt(i, dummy.matrix);
        const c = Math.cos(b.rot), sn = Math.sin(b.rot);
        [-1, 1].forEach((side, j) => {
          const ox = side * (b.len / 2 - 0.2);
          dummy.position.set(b.x + c * ox, b.y + 0.23, b.z - sn * ox);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          supports.setMatrixAt(i * 2 + j, dummy.matrix);
        });
      });
      seats.instanceMatrix.needsUpdate = true;
      supports.instanceMatrix.needsUpdate = true;
      seats.computeBoundingSphere();
      supports.computeBoundingSphere();
      near.add(seats, supports);
    }
    if (ch.brushes.length) {
      const brushGeo = new THREE.CylinderGeometry(0.42, 0.42, 1, 10);
      brushGeo.translate(0, 0.5, 0);
      const brushMat = new THREE.MeshStandardMaterial({ color: 0x2a6db0, roughness: 0.95 });
      const brushes = new THREE.InstancedMesh(brushGeo, brushMat, ch.brushes.length);
      brushes.castShadow = true;
      ch.brushes.forEach((b, i) => {
        dummy.position.set(b.x, b.y, b.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, b.h, 1);
        dummy.updateMatrix();
        brushes.setMatrixAt(i, dummy.matrix);
      });
      brushes.instanceMatrix.needsUpdate = true;
      brushes.computeBoundingSphere();
      near.add(brushes);
    }
    if (ch.gantries.length) {
      const beamGeo = new THREE.BoxGeometry(1, 0.35, 0.3);
      const beamMat = new THREE.MeshStandardMaterial({ color: 0xd8dde0, roughness: 0.5, metalness: 0.3 });
      const beams = new THREE.InstancedMesh(beamGeo, beamMat, ch.gantries.length);
      beams.castShadow = true;
      ch.gantries.forEach((g, i) => {
        dummy.position.set(g.x, g.y + g.h - 0.2, g.z);
        dummy.rotation.set(0, g.rot, 0);
        dummy.scale.set(g.w, 1, 1);
        dummy.updateMatrix();
        beams.setMatrixAt(i, dummy.matrix);
      });
      beams.instanceMatrix.needsUpdate = true;
      beams.computeBoundingSphere();
      near.add(beams);
    }
    group.userData.addChunk(ch.cx, ch.cz, [
      { dist: LOD.structure, object: far },
      { dist: LOD.detail + 220, object: near },
    ]);
  }
  group.userData.count = count;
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
