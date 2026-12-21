// Green-area overlays (parks, pitches, gardens, cemeteries, ...) draped on the
// terrain, with recursive triangle subdivision so they follow the ground.

import * as THREE from "three";
import { ringArea, hash01 } from "../geo.js";
import { BAKED_GREEN_TYPES } from "../terrain.js";
import { makeGrassTexture, makePavingTexture, makePavingBump } from "../textures/index.js";
import { triangulateRing } from "./util.js";

const OVERLAY_GREEN = {
  grass: 0x9bb48a,
  park: 0x93af86,
  pitch: 0x89a984,
  cemetery: 0xbab6ad,
  orchard: 0xa6b98c,
  garden: 0x9cb58c,
  stadium: 0xa0af9c,
  landfill: 0x9a8d7c,
};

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
    if (isCemetery) c.setRGB(0.76, 0.74, 0.70);
    else if (isLandfill) c.lerp(new THREE.Color(0x7c7062), 0.35);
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
      bumpMap: makePavingBump(anisotropy),
      bumpScale: 0.8,
      vertexColors: true,
      roughness: 0.96,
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
