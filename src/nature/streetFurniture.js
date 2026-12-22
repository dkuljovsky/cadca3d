// Street furniture and small structures: gas stations, memorials, fountains
// and fences.

import * as THREE from "three";
import { hash01 } from "../geo.js";
import { createTimeSlicer } from "../coop.js";
import { insideBuildingFootprint } from "./util.js";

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

export async function buildFences(city, terrain, opts = {}) {
  const slice = createTimeSlicer();
  const items = city.fences || [];
  if (!items.length) return null;
  const roadAt = opts.roadAt || null;
  const tunnelExclusion = opts.tunnelExclusion || null;
  const deckAt = opts.deckAt || null;
  const fenceY = (x, z) => {
    const gy = terrain.heightAt(x, z);
    if (!roadAt) return gy;
    let ry = -Infinity;
    const sample = (px, pz) => {
      const v = roadAt(px, pz, 9999);
      if (v > ry) ry = v;
    };
    sample(x, z);
    if (ry === -Infinity) {
      // Walls/barriers along a bridge are often just outside the deck width.
      for (let rad = 2.5; rad <= 5; rad += 2.5) {
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          sample(x + Math.cos(a) * rad, z + Math.sin(a) * rad);
        }
        if (ry > -Infinity) break;
      }
    }
    if (ry === -Infinity) return gy;
    // Blend toward the deck instead of snapping: a hard threshold makes the
    // line jump between ground and deck level.
    const t = Math.min(1, Math.max(0, (ry - gy - 0.3) / 1.2));
    return gy + (ry - gy) * t;
  };
  // Road index for pushing misplaced fences out of the carriageway.
  const roadClasses = city.meta?.roadClasses || [];
  const PATH = new Set(["footway","path","cycleway","steps","pedestrian","track"]);
  const roadGrid = new Map();
  const roadCell = 24;
  const addRoadSeg = (ax,az,bx,bz,hw) => {
    const minX=Math.min(ax,bx)-hw-4,maxX=Math.max(ax,bx)+hw+4,minZ=Math.min(az,bz)-hw-4,maxZ=Math.max(az,bz)+hw+4;
    const i0=Math.floor(minX/roadCell),i1=Math.floor(maxX/roadCell),j0=Math.floor(minZ/roadCell),j1=Math.floor(maxZ/roadCell);
    const seg={ax,az,bx,bz,hw};
    for(let j=j0;j<=j1;j++) for(let i=i0;i<=i1;i++){ const k=i+","+j; let a=roadGrid.get(k); if(!a) roadGrid.set(k,(a=[])); a.push(seg); }
  };
  let rCount = 0;
  for (const r of (city.roads || [])) {
    if ((rCount++ & 7) === 0) await slice();
    const cls = roadClasses[r.k]; if (!cls || PATH.has(cls.name)) continue;
    if (r.b > 0 || r.tu) continue;
    const hw = (r.w || cls.width) / 2;
    const rp=r.p; for(let i=0;i+3<rp.length;i+=2) addRoadSeg(rp[i],rp[i+1],rp[i+2],rp[i+3],hw);
  }
  const nearestRoad = (x,z) => {
    const arr = roadGrid.get(Math.floor(x/roadCell)+","+Math.floor(z/roadCell));
    if(!arr) return null;
    let best=null;
    for (const s of arr) {
      const dx=s.bx-s.ax,dz=s.bz-s.az,l2=dx*dx+dz*dz;
      let t=l2>0?((x-s.ax)*dx+(z-s.az)*dz)/l2:0; t=t<0?0:t>1?1:t;
      const px=s.ax+dx*t,pz=s.az+dz*t; const ex=x-px,ez=z-pz; const d2=ex*ex+ez*ez;
      if(!best||d2<best.d2) best={...s,t,d2,px,pz,dx,dz};
    }
    return best;
  };
  const pushOutOfRoad = (ax,az,bx,bz) => {
    const mx=(ax+bx)/2, mz=(az+bz)/2;
    const hit = nearestRoad(mx,mz);
    if (!hit) return [ax,az,bx,bz];
    const rlen=Math.hypot(hit.dx,hit.dz)||1;
    const rtx=hit.dx/rlen, rtz=hit.dz/rlen;
    const fdx=bx-ax, fdz=bz-az; const flen=Math.hypot(fdx,fdz)||1;
    const ftx=fdx/flen, ftz=fdz/flen;
    const parallel = Math.abs(ftx*rtx + ftz*rtz) > 0.7;
    const dist = Math.sqrt(hit.d2);
    // Only when the fence runs along the road and is inside the carriageway.
    if (!parallel || dist >= hit.hw - 0.2) return [ax,az,bx,bz];
    let nx=-rtz, nz=rtx;
    const sideVal = (mx - hit.px)*nx + (mz - hit.pz)*nz;
    const side = Math.abs(sideVal) < 0.3 ? 1 : (sideVal >= 0 ? 1 : -1); // stable side
    nx*=side; nz*=side;
    const pushPoint = (px,pz) => {
      const h2 = nearestRoad(px,pz);
      if (!h2) {
        const shift = (hit.hw + 0.8) - dist;
        return [px + nx*shift, pz + nz*shift];
      }
      const d2 = Math.sqrt(h2.d2);
      if (d2 >= h2.hw - 0.2) return [px,pz];
      const rl=Math.hypot(h2.dx,h2.dz)||1;
      let nx2=-h2.dz/rl, nz2=h2.dx/rl;
      const dot = nx*nx2 + nz*nz2;
      if (dot < 0) { nx2 = -nx2; nz2 = -nz2; }
      const shift = (h2.hw + 0.8) - d2;
      return [px + nx2*shift, pz + nz2*shift];
    };
    const a2 = pushPoint(ax,az); const b2 = pushPoint(bx,bz);
    return [a2[0],a2[1],b2[0],b2[1]];
  };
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
    const px=nx*t, pz=nz*t;
    // Each corner sits at its own end with that end's height, so the box
    // slopes along with the ground instead of being a flat bar at the average.
    const corners=[
      [ax-px,ay-h,az-pz],[ax+px,ay-h,az+pz],[ax+px,ay+h,az+pz],[ax-px,ay+h,az-pz],
      [bx-px,by-h,bz-pz],[bx+px,by-h,bz+pz],[bx+px,by+h,bz+pz],[bx-px,by+h,bz-pz],
    ];
    const faces=[
      [0,4,7,3, -nx,0,-nz],[5,1,2,6, nx,0,nz],[3,7,6,2, 0,1,0],[4,0,1,5, 0,-1,0],
      [0,3,2,1, -dx/len,0,-dz/len],[4,5,6,7, dx/len,0,dz/len],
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
    await slice();
    const f = items[fi];
    const p = f.p; if (!p || p.length < 4) continue;
    const type = f.t || 'fence';
    const h = Math.max(0.4, Math.min(4, Number(f.h)||1.5));
    const isWall = (type === 'wall' || type === 'retaining_wall' || type === 'city_wall');
    const isHedge = type === 'hedge';
    const isRail = (type === 'handrail' || type === 'guard_rail' || type === 'cable_barrier' || type === 'chain');
    const isDitch = type === 'ditch';
    if (isDitch) continue; // not a visible 3D barrier

    // Subdivide the OSM polyline first: raw vertices can be dozens of metres
    // apart, far too coarse to follow a descending road.
    const MAX_SEG = 4; // m
    const pts = [];
    let subCount = 0;
    for (let i=0;i+3<p.length;i+=2){
      if ((subCount++ & 63) === 63) await slice();
      const ax=p[i], az=p[i+1], bx=p[i+2], bz=p[i+3];
      const n = Math.max(1, Math.ceil(Math.hypot(bx-ax, bz-az) / MAX_SEG));
      for (let q=0;q<n;q++) pts.push([ax+(bx-ax)*(q/n), az+(bz-az)*(q/n)]);
    }
    pts.push([p[p.length-2], p[p.length-1]]);

    // Heights along the line, then a median filter: an isolated deck hit (a
    // wall passing under a bridge) must not drag the whole line up to it,
    // while a wall that really follows a deck keeps it. A final low-pass
    // removes the saw tooth from following every terrain facet.
    const hs = pts.map(([x, z]) => fenceY(x, z));
    const MW = 6; // median window, points
    const med = hs.map((_, i) => {
      const a = hs
        .slice(Math.max(0, i - MW), Math.min(hs.length, i + MW + 1))
        .sort((u, v) => u - v);
      return a[a.length >> 1];
    });
    const win = 2; // points (4 m each) -> ~+-8 m window
    const sm = med.map((_, i) => {
      let sum = 0, w = 0;
      for (let q = Math.max(0, i - win); q <= Math.min(med.length - 1, i + win); q++) {
        const ww = 1 - Math.abs(q - i) / (win + 1);
        sum += med[q] * ww;
        w += ww;
      }
      return sum / w;
    });

    for (let i=0;i+1<pts.length;i++){
      if ((i & 31) === 31) await slice();
      let ax=pts[i][0], az=pts[i][1], bx=pts[i+1][0], bz=pts[i+1][1];
      const pushed = pushOutOfRoad(ax,az,bx,bz);
      ax=pushed[0]; az=pushed[1]; bx=pushed[2]; bz=pushed[3];
      const dx=bx-ax, dz=bz-az; const len=Math.hypot(dx,dz);
      if (len < 0.2) continue;
      if (tunnelExclusion) {
        const mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
        if (tunnelExclusion(ax, az, 2) || tunnelExclusion(bx, bz, 2) || tunnelExclusion(mx, mz, 2)) continue;
      }
      const ux=dx/len, uz=dz/len;
      const y0 = sm[i];
      const y1 = sm[i+1];

      // don't draw a parapet across another bridge's roadway at deck level
      if (deckAt && deckAt((ax + bx) / 2, (az + bz) / 2, (y0 + y1) / 2)) continue;

      if (isWall) {
        const c = type === 'retaining_wall' ? [0.62,0.60,0.56] : [0.74,0.72,0.68];
        const capC = type === 'retaining_wall' ? [0.58,0.56,0.52] : [0.70,0.68,0.64];
        const thickness = type === 'retaining_wall' ? 0.18 : 0.22;
        addSegBox(ax,y0+h/2,az, bx,y1+h/2,bz, thickness, h/2, c);
        // coping / cap on top
        addSegBox(ax,y0+h+0.04,az, bx,y1+h+0.04,bz, thickness + 0.05, 0.04, capC);
      } else if (isHedge) {
        const c = [0.30,0.45,0.24];
        addSegBox(ax,y0+h/2,az, bx,y1+h/2,bz, 0.35, h/2, c);
      } else if (isRail) {
        const postCol=[0.66,0.67,0.68];
        const railCol=[0.72,0.73,0.75];
        const nPosts = Math.max(1, Math.ceil(len/2.0));
        const stepLen = len/nPosts;
        for(let k=0;k<nPosts;k++){
          const t0=k*stepLen, t1=(k+1)*stepLen;
          const x0=ax+ux*t0, z0=az+uz*t0;
          const x1=ax+ux*t1, z1=az+uz*t1;
          const yy0=y0+(y1-y0)*(t0/len), yy1=y0+(y1-y0)*(t1/len);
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
          const yy0=y0+(y1-y0)*(t0/len), yy1=y0+(y1-y0)*(t1/len);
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
