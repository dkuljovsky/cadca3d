// Landmark grounds: special-purpose ground dressing around notable buildings
// (churchyard, etc.).

import * as THREE from "three";
import { pointInPoly, ringArea } from "../geo.js";
import { mulberry32, polyCentroid, distToSegSq } from "./util.js";
import { makeTreeGeometries, treeColor } from "./trees.js";

function distToPolylineSq(px, pz, flat) {
  let best = Infinity;
  for (let i = 0; i + 3 < flat.length; i += 2) {
    const d = distToSegSq(px, pz, flat[i], flat[i + 1], flat[i + 2], flat[i + 3]);
    if (d < best) best = d;
  }
  return best;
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
