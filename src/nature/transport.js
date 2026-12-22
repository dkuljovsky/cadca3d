// Transport features: platforms, bus stops and station areas, crossings,
// shelters and traffic signals.

import * as THREE from "three";
import { ringArea, hash01 } from "../geo.js";
import { addRibbon, subdivideFlat } from "../roads/index.js";
import { makeAsphaltTexture } from "../textures/index.js";
import { triangulateRing } from "./util.js";
import { surfaceMesh } from "./surfaces.js";
import { createTimeSlicer } from "../coop.js";

export async function buildBusStationAreas(city, terrain, anisotropy = 8) {
  const items = (city.busStationAreas || []).map((p) => ({ p }));
  if (!items.length) return null;
  // plain tiling asphalt: the lane-marked road texture reads wrong when
  // stretched over a whole plaza
  const tex = makeAsphaltTexture(anisotropy);
  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    roughness: 0.93,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const mesh = await surfaceMesh(items, terrain, 0.22, (x, z) => [x / 8, z / 8], mat, "bus-stations");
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

export async function buildCrossings(city, terrain, roadSurfaceAt = null) {
  const slice = createTimeSlicer();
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
  let rCount = 0;
  for (const r of (city.roads || [])) {
    if ((rCount++ & 7) === 0) await slice();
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
    if ((i & 7) === 7) await slice();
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

  // Bus-stop/public-transport shelters only (amenity=shelter + shelter_type=public_transport).
  const pt = [];
  const cabins = [];
  for (const s of items) {
    const t = String(s.t || "").toLowerCase();
    if (t === "public_transport") pt.push(s);
    else cabins.push(s); // forest/picnic/basic_hut/unknown -> wooden cabin
  }

  const dummy = new THREE.Object3D();

  if (pt.length) {
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x9a9a96, roughness: 0.75, metalness: 0.2 });
    const postMat = new THREE.MeshStandardMaterial({ color: 0x7a7a78, roughness: 0.7, metalness: 0.25 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0xc8d8df, roughness: 0.2, metalness: 0.1, transparent: true, opacity: 0.45 });
    const benchMat = new THREE.MeshStandardMaterial({ color: 0x7a5a3a, roughness: 0.9, metalness: 0.05 });
    const n = pt.length;
    const roof = new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, 0.12, 1.2), roofMat, n);
    const post = new THREE.InstancedMesh(new THREE.BoxGeometry(0.08, 2.0, 0.08), postMat, n * 4);
    const back = new THREE.InstancedMesh(new THREE.BoxGeometry(2.2, 1.2, 0.04), glassMat, n);
    const seat = new THREE.InstancedMesh(new THREE.BoxGeometry(1.4, 0.06, 0.32), benchMat, n);
    for (const m of [roof, post, back, seat]) { m.castShadow = true; m.receiveShadow = true; }
    for (let i = 0; i < n; i++) {
      const s = pt[i];
      const y = terrain.heightAt(s.x, s.z);
      const rot = hash01(i * 5.3 + s.x * 0.01) * Math.PI * 2;
      const scaleZ = 1, scaleX = 1;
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
  }

  if (cabins.length) {
    // Wooden shelter/cabin (picnic / forest shelter).
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x7a5a3a, roughness: 0.95, metalness: 0.02 });
    const woodDarkMat = new THREE.MeshStandardMaterial({ color: 0x5a3f28, roughness: 0.95, metalness: 0.02 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2f, roughness: 0.95, metalness: 0.02 });
    const n = cabins.length;
    // Layout (local coords): width X 3.4 (-1.7..1.7), depth Z 2.6 (-1.3 back .. 1.3 front), open front.
    const floor = new THREE.InstancedMesh(new THREE.BoxGeometry(3.4, 0.16, 2.6), woodDarkMat, n);
    const backWall = new THREE.InstancedMesh(new THREE.BoxGeometry(3.4, 1.9, 0.12), woodMat, n);
    const leftWall = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 1.9, 2.48), woodMat, n);
    const rightWall = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 1.9, 2.48), woodMat, n);
    const roof = new THREE.InstancedMesh(new THREE.BoxGeometry(3.9, 0.16, 3.1), roofMat, n);
    const post = new THREE.InstancedMesh(new THREE.BoxGeometry(0.16, 2.15, 0.16), woodDarkMat, n * 2);
    for (const m of [floor, backWall, leftWall, rightWall, roof, post]) { m.castShadow = true; m.receiveShadow = true; }

    for (let i = 0; i < n; i++) {
      const s = cabins[i];
      const y = terrain.heightAt(s.x, s.z);
      const rot = hash01(i * 7.1 + s.x * 0.02 + s.z * 0.02) * Math.PI * 2;
      const place = (mesh, idx, ox, oy, oz, sx, sy, sz, rx = 0) => {
        const wx = Math.cos(rot) * ox - Math.sin(rot) * oz;
        const wz = Math.sin(rot) * ox + Math.cos(rot) * oz;
        dummy.position.set(s.x + wx, y + oy, s.z + wz);
        dummy.rotation.set(rx, rot, 0);
        dummy.scale.set(sx, sy, sz);
        dummy.updateMatrix();
        mesh.setMatrixAt(idx, dummy.matrix);
      };

      // Floor
      place(floor, i, 0, 0.08, 0, 1, 1, 1);
      // Back wall spans full width at the back edge.
      place(backWall, i, 0, 1.11, -1.24, 1, 1, 1);
      // Side walls start at the inner face of the back wall and run to the front edge.
      // back wall inner face: z = -1.24 + 0.06 = -1.18; front edge: z = 1.30; depth 2.48; center z = 0.06
      place(leftWall, i, -1.64, 1.11, 0.06, 1, 1, 1);
      place(rightWall, i, 1.64, 1.11, 0.06, 1, 1, 1);
      // Roof (slight pitch)
      place(roof, i, 0, 2.22, 0.0, 1, 1, 1, 0.10);
      // Front posts
      place(post, i * 2 + 0, -1.64, 1.075, 1.18, 1, 1, 1);
      place(post, i * 2 + 1,  1.64, 1.075, 1.18, 1, 1, 1);
    }
    for (const m of [floor, backWall, leftWall, rightWall, roof, post]) { m.instanceMatrix.needsUpdate = true; group.add(m); }
  }

  return group;
}


export async function buildBusStops(city, terrain) {
  const slice = createTimeSlicer();
  const stops = city.busStops || [];
  if (!stops.length) return null;
  const group = new THREE.Group();
  group.name = "bus-stops";

  // Road grid: used to orient the stop furniture toward the nearest road.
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
  let rCount = 0;
  for (const r of (city.roads || [])) {
    if ((rCount++ & 7) === 0) await slice();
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
    if ((i & 7) === 7) await slice();
    const s = stops[i];
    const y = terrain.heightAt(s.x, s.z);
    const { rot } = stopOrient(s, i);
    dummy.position.set(s.x, y + 1.2, s.z); dummy.rotation.set(0, rot, 0); dummy.scale.set(1,1,1); dummy.updateMatrix(); poleMesh.setMatrixAt(i, dummy.matrix);
    dummy.position.set(s.x + Math.sin(rot) * 0.02, y + 2.35, s.z + Math.cos(rot) * 0.02); dummy.rotation.set(0, rot, 0); dummy.updateMatrix(); signMesh.setMatrixAt(i, dummy.matrix);
    dummy.position.set(s.x + Math.sin(rot) * 0.045, y + 2.35, s.z + Math.cos(rot) * 0.045); dummy.rotation.set(0, rot, 0); dummy.updateMatrix(); faceMesh.setMatrixAt(i, dummy.matrix);
  }
  for (const m of [poleMesh,signMesh,faceMesh]) { m.instanceMatrix.needsUpdate = true; group.add(m); }

  const place = async (mesh, arr, fn) => {
    for (let j=0;j<arr.length;j++){ if ((j & 15) === 15) await slice(); const i=arr[j]; const s=stops[i]; const y=terrain.heightAt(s.x,s.z); const o=stopOrient(s,i); fn(dummy, s, y, o.rot, o); dummy.updateMatrix(); mesh.setMatrixAt(j,dummy.matrix); }
    mesh.instanceMatrix.needsUpdate = true; group.add(mesh);
  };
  await place(shelterRoof, shelterIdx, (d,s,y,rot)=>{ d.position.set(s.x - Math.cos(rot)*0.9, y+2.1, s.z + Math.sin(rot)*0.9); d.rotation.set(0,rot,0); d.scale.set(1,1,1); });
  await place(shelterWall, shelterIdx, (d,s,y,rot)=>{ d.position.set(s.x - Math.cos(rot)*0.9 + Math.sin(rot)*0.5, y+1.05, s.z + Math.sin(rot)*0.9 + Math.cos(rot)*0.5); d.rotation.set(0,rot,0); d.scale.set(1,1,1); });
  await place(shelterSide, shelterIdx, (d,s,y,rot)=>{ d.position.set(s.x - Math.cos(rot)*1.95, y+1.05, s.z + Math.sin(rot)*1.95); d.rotation.set(0,rot,0); d.scale.set(1,1,1); });
  await place(benchSeat, benchIdx, (d,s,y,rot)=>{ d.position.set(s.x - Math.cos(rot)*0.9, y+0.45, s.z + Math.sin(rot)*0.9); d.rotation.set(0,rot,0); d.scale.set(1,1,1); });
  await place(benchLeg1, benchIdx, (d,s,y,rot)=>{ d.position.set(s.x - Math.cos(rot)*0.9 - Math.sin(rot)*0.4, y+0.21, s.z + Math.sin(rot)*0.9 - Math.cos(rot)*0.4); d.rotation.set(0,rot,0); d.scale.set(1,1,1); });
  await place(benchLeg2, benchIdx, (d,s,y,rot)=>{ d.position.set(s.x - Math.cos(rot)*0.9 + Math.sin(rot)*0.4, y+0.21, s.z + Math.sin(rot)*0.9 + Math.cos(rot)*0.4); d.rotation.set(0,rot,0); d.scale.set(1,1,1); });

  return group;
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
