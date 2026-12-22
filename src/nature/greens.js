// Green-area overlays (parks, pitches, gardens, cemeteries, ...) draped on the
// terrain, with recursive triangle subdivision so they follow the ground.

import * as THREE from "three";
import { ringArea, hash01 } from "../geo.js";
import { BAKED_GREEN_TYPES } from "../terrain.js";
import { makeGrassTexture, makePavingTexture, makePavingBump } from "../textures/index.js";
import { triangulateRing } from "./util.js";
import { createTimeSlicer } from "../coop.js";

const OVERLAY_GREEN = {
  grass: 0x9bb48a,
  park: 0x93af86,
  pitch: 0x89a984,
  cemetery: 0xbab6ad,
  orchard: 0xa6b98c,
  garden: 0x9cb58c,
  stadium: 0xa0af9c,
  allotments: 0x7fa35f,
  quarry: 0x9a958d,
};

export async function buildGreens(city, terrain, anisotropy = 8) {
  const slice = createTimeSlicer();
  const pos = [], uv = [], col = [], idx = [];
  const cemPos = [], cemUv = [], cemCol = [], cemIdx = [];
  const pitchPos = [], pitchUv = [], pitchCol = [], pitchIdx = [];
  const quarryPos = [], quarryUv = [], quarryCol = [], quarryIdx = [];
  const c = new THREE.Color();
  const types = city.meta.greenTypes;
  let count = 0;
  let cemCount = 0;
  let pitchCount = 0;
  let quarryCount = 0;

  const greens = city.greens || [];
  for (let gi = 0; gi < greens.length; gi++) {
    if ((gi & 3) === 0) await slice();
    const g = greens[gi];
    const type = types[g.k];
    if (BAKED_GREEN_TYPES.has(type)) continue;
    const hex = OVERLAY_GREEN[type];
    if (!hex) continue;
    if (Math.abs(ringArea(g.p)) < 30) continue;
    const tri = triangulateRing(g.p);
    if (!tri) continue;

    const isCemetery = type === "cemetery";
    const isPitch = type === "pitch";
    const isQuarry = type === "quarry";

    const P = isPitch ? pitchPos : isCemetery ? cemPos : isQuarry ? quarryPos : pos;
    const U = isPitch ? pitchUv : isCemetery ? cemUv : isQuarry ? quarryUv : uv;
    const Cc = isPitch ? pitchCol : isCemetery ? cemCol : isQuarry ? quarryCol : col;
    const I = isPitch ? pitchIdx : isCemetery ? cemIdx : isQuarry ? quarryIdx : idx;
    const base = P.length / 3;
    const shadeBase = isPitch ? pitchCount : isCemetery ? cemCount : isQuarry ? quarryCount : count;
    const shade = isPitch ? 1.0 : 0.92 + hash01(shadeBase * 1.9 + 11) * 0.16;
    c.setHex(hex);
    if (isCemetery) c.setRGB(0.76, 0.74, 0.70);
    if (isQuarry) c.setRGB(0.72, 0.70, 0.66);
    if (isPitch) {
      // Solid, recognizable pitch colors (no lines/textures).
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < g.p.length; i += 2) {
        const x = g.p[i], z = g.p[i + 1];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      const w = maxX - minX, h = maxZ - minZ;
      const longSide = Math.max(w, h);
      const area = Math.abs(ringArea(g.p));
      const sport = String(g.s || "").toLowerCase();
      const hasSoccer = /(?:^|;|\s)(soccer|football|futsal)(?:$|;|\s)/.test(sport);
      const hasCourtSport = /(?:^|;|\s)(tennis|basketball|volleyball|beachvolleyball|handball|netball|badminton|multi|skateboard|hockey|ice_hockey|table_tennis)(?:$|;|\s)/.test(sport);
      const hasTennis = /(?:^|;|\s)(tennis)(?:$|;|\s)/.test(sport);
      const isFootball = sport ? (hasSoccer && !hasCourtSport) : (longSide >= 60 || area >= 3000);
      const isCourt = !isFootball;
      if (hasTennis || (isCourt && !sport)) {
        // Tennis courts (or small untagged courts) use blue hardcourt color.
        c.setHex(0x355a92);
      } else if (isCourt) c.setRGB(0.42, 0.62, 0.52); // other generic courts
      else c.setRGB(0.34, 0.62, 0.34); // football pitch green
    }
    const color = [c.r * shade, c.g * shade, c.b * shade];

    const verts = [];
    const vmap = new Map();
    const midCache = new Map();
    const uvScale = (isCemetery || isQuarry) ? 6 : 9;
    const yOff = isPitch ? 0.18 : (isQuarry ? 0.10 : 0.12);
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
    // Iterative version of the recursive subdivision, so large polygons can
    // yield to the browser between triangle batches.
    const stack = [];
    for (let fi = tri.faces.length - 1; fi >= 0; fi--) {
      const f = tri.faces[fi];
      stack.push([f[0], f[1], f[2], 0]);
    }
    let ops = 0;
    const maxEdge = 6;
    while (stack.length) {
      const item = stack.pop();
      const a = item[0], b = item[1], d = item[2], depth = item[3];
      const ax=verts[a*2],az=verts[a*2+1],bx=verts[b*2],bz=verts[b*2+1],cx=verts[d*2],cz=verts[d*2+1];
      const lab=(ax-bx)**2+(az-bz)**2, lbc=(bx-cx)**2+(bz-cz)**2, lca=(cx-ax)**2+(cz-az)**2;
      const longest=Math.max(lab,lbc,lca);
      if (longest <= maxEdge*maxEdge || depth >= 8) { I.push(base+a, base+b, base+d); }
      else {
        let a2,b2,d2; if (lbc>=lab && lbc>=lca){a2=b;b2=d;d2=a;} else if (lca>=lab){a2=d;b2=a;d2=b;} else {a2=a;b2=b;d2=d;}
        const mpt = mid(a2,b2);
        stack.push([mpt,b2,d2,depth+1]);
        stack.push([a2,mpt,d2,depth+1]);
      }
      if ((++ops & 255) === 0) await slice();
    }
    if (isPitch) pitchCount++; else if (isCemetery) cemCount++; else if (isQuarry) quarryCount++; else count++;
  }

  const group = new THREE.Group();
  group.name = "greens";

  if (idx.length) {
    await slice();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      map: await makeGrassTexture(anisotropy),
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
    await slice();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(cemPos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(cemUv, 2));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(cemCol, 3));
    geo.setIndex(cemIdx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      map: makePavingTexture(anisotropy),
      bumpMap: makePavingBump(anisotropy),
      bumpScale: 0.8,
      vertexColors: true,
      roughness: 0.95,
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

  if (pitchIdx.length) {
    await slice();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pitchPos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(pitchUv, 2));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(pitchCol, 3));
    geo.setIndex(pitchIdx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 1.0,
      metalness: 0.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -8,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.renderOrder = 5;
    mesh.name = "pitches";
    group.add(mesh);
  }

  if (quarryIdx.length) {
    await slice();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(quarryPos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(quarryUv, 2));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(quarryCol, 3));
    geo.setIndex(quarryIdx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      map: makePavingTexture(anisotropy),
      bumpMap: makePavingBump(anisotropy),
      bumpScale: 1.0,
      vertexColors: true,
      roughness: 0.98,
      metalness: 0.02,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.name = "quarries";
    group.add(mesh);
  }

  return group.children.length ? group : null;
}
