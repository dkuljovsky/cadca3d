import * as THREE from "three";
import { makeLodGroup, chunkItems } from "./lod.js";
import { getRoadOrienter, roadsidePoint } from "./transport.js";
import { createTimeSlicer } from "../coop.js";
import { hash01 } from "../geo.js";

// Wayside shrines (kaplnky / božie muky): two variants — a pillar shrine
// with a niche head and a small chapel shrine with an arched, grilled
// niche — both with a statue, gabled cap, cross finial, candle lanterns
// and a flower bed. Front (+Z) faces the nearest road/path unless OSM
// `direction` says otherwise. Instanced parts, chunked LOD.

const WALLS = [0xe8e0d0, 0xd8cfc0, 0xcbb9a0, 0xb8a894, 0xe2d4c4]; // whitewash/stone
const ROOFS = [0x7a3b2e, 0x5b4633, 0x4a4a4f, 0x8a4a34];
const FLOWERS = [0xc4453c, 0xe8e4da, 0xd9821e, 0xb85c8a, 0xe8c84a];

function shade(hex, f) {
  const r = Math.min(255, ((hex >> 16) & 255) * f);
  const g = Math.min(255, ((hex >> 8) & 255) * f);
  const b = Math.min(255, (hex & 255) * f);
  return (r << 16) | (g << 8) | b;
}

function addPart(parts, name, place, ox, oy, oz, opts = {}) {
  const c = Math.cos(place.rot), s = Math.sin(place.rot);
  let arr = parts.get(name);
  if (!arr) parts.set(name, (arr = []));
  arr.push({
    x: place.x + c * ox + s * oz,
    y: place.y + oy,
    z: place.z - s * ox + c * oz,
    rot: place.rot + (opts.yaw || 0),
    pitch: opts.pitch || 0,
    roll: opts.roll || 0,
    sx: opts.sx ?? 1, sy: opts.sy ?? 1, sz: opts.sz ?? 1,
    color: opts.color ?? null,
  });
}

function buildParts(parts, defs, groupFor) {
  const dummy = new THREE.Object3D();
  dummy.rotation.order = "YXZ";
  const col = new THREE.Color();
  for (const [name, list] of parts) {
    const def = defs[name];
    if (!def || !list.length) continue;
    const mesh = new THREE.InstancedMesh(def.geo, def.mat, list.length);
    mesh.castShadow = def.shadow !== false;
    mesh.receiveShadow = true;
    let anyColor = false;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(t.pitch, t.rot, t.roll);
      dummy.scale.set(t.sx, t.sy, t.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      if (t.color != null) { anyColor = true; col.setHex(t.color); mesh.setColorAt(i, col); }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (anyColor && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.name = name;
    groupFor(name).add(mesh);
  }
}

const NEAR_PARTS = new Set(["statue", "head", "grille", "lantern", "flame", "flower", "soil"]);

export async function buildWaysideShrines(city, terrain) {
  const items = city.waysideShrines || [];
  if (!items.length) return null;
  const slice = createTimeSlicer();
  const orient = await getRoadOrienter(city, true, slice);
  const roadOrient = await getRoadOrienter(city, false, slice);
  const group = makeLodGroup("wayside-shrines");

  const wallMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88 });
  const nicheMat = new THREE.MeshStandardMaterial({ color: 0x2a3444, roughness: 1 });
  const statueMat = new THREE.MeshStandardMaterial({ color: 0xd9d2c4, roughness: 0.85 });
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x2c2c30, roughness: 0.6, metalness: 0.5 });
  const soilMat = new THREE.MeshStandardMaterial({ color: 0x3d2f22, roughness: 1 });
  const flameMat = new THREE.MeshStandardMaterial({
    color: 0xffc46b, emissive: 0xff9a2e, emissiveIntensity: 1.4, roughness: 0.4,
  });
  const flowerMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });

  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const robeGeo = new THREE.CylinderGeometry(0.09, 0.2, 1, 10);
  robeGeo.translate(0, 0.5, 0);
  const headGeo = new THREE.SphereGeometry(0.085, 10, 8);
  const archGeo = new THREE.CircleGeometry(0.5, 14, 0, Math.PI); // half-disc, flat side down
  const flowerGeo = new THREE.SphereGeometry(0.055, 7, 6);

  const defs = {
    wall: { geo: boxGeo, mat: wallMat },
    trim: { geo: boxGeo, mat: wallMat },
    roofPanel: { geo: boxGeo, mat: roofMat },
    cross: { geo: boxGeo, mat: ironMat },
    niche: { geo: boxGeo, mat: nicheMat, shadow: false },
    arch: { geo: archGeo, mat: nicheMat, shadow: false },
    statue: { geo: robeGeo, mat: statueMat },
    head: { geo: headGeo, mat: statueMat },
    grille: { geo: boxGeo, mat: ironMat, shadow: false },
    lantern: { geo: boxGeo, mat: ironMat },
    flame: { geo: boxGeo, mat: flameMat, shadow: false },
    soil: { geo: boxGeo, mat: soilMat, shadow: false },
    flower: { geo: flowerGeo, mat: flowerMat, shadow: false },
  };

  for (const chunk of chunkItems(items, (it) => it).values()) {
    const parts = new Map();
    for (const it of chunk.items) {
      const seed = it.x * 0.53 + it.z * 0.71;
      const h1 = hash01(seed), h2 = hash01(seed * 1.9 + 3), h3 = hash01(seed * 2.7 + 7);
      const wall = WALLS[Math.floor(h1 * WALLS.length) % WALLS.length];
      const roof = ROOFS[Math.floor(h2 * ROOFS.length) % ROOFS.length];
      const chapel = h3 > 0.45;
      const totalH = Math.max(1.8, Math.min(4.2, it.h || (chapel ? 2.9 : 2.6)));
      const dir = Number(it.dir);
      const rot = Number.isFinite(dir) && it.dir != null
        ? Math.PI - (dir * Math.PI) / 180
        : orient(it.x, it.z, { maxDist: 50, seed }).rot;
      const rp = roadsidePoint(roadOrient(it.x, it.z, { maxDist: 25, seed }), it.x, it.z, 0.95);
      const place = { x: rp.x, y: terrain.heightAt(rp.x, rp.z) - 0.05, z: rp.z, rot };
      const P = (name, ox, oy, oz, opts) => addPart(parts, name, place, ox, oy, oz, opts);

      // stepped base + front step
      P("trim", 0, 0.09, 0, { sx: 1.15, sy: 0.18, sz: 1.0, color: shade(wall, 0.82) });
      P("trim", 0, 0.05, 0.68, { sx: 0.8, sy: 0.1, sz: 0.36, color: shade(wall, 0.75) });

      let nicheY, nicheZ, nicheW, roofBaseY, eaveX, roofDepth;
      if (chapel) {
        // masonry chapel body with cornice
        const bodyH = totalH - 0.55;
        P("wall", 0, 0.18 + bodyH / 2, 0, { sx: 1.05, sy: bodyH, sz: 0.85, color: wall });
        P("trim", 0, 0.18 + bodyH + 0.05, 0, { sx: 1.18, sy: 0.1, sz: 0.98, color: shade(wall, 0.88) });
        nicheW = 0.52; nicheY = 0.18 + bodyH * 0.52; nicheZ = 0.435;
        roofBaseY = 0.28 + bodyH; eaveX = 0.72; roofDepth = 1.15;
      } else {
        // pillar shrine: tapered-look shaft (stacked, narrowing) + niche head
        const shaftH = totalH - 1.15;
        P("wall", 0, 0.18 + shaftH * 0.25, 0, { sx: 0.52, sy: shaftH * 0.5, sz: 0.46, color: wall });
        P("wall", 0, 0.18 + shaftH * 0.75, 0, { sx: 0.44, sy: shaftH * 0.5, sz: 0.4, color: shade(wall, 0.96) });
        P("trim", 0, 0.22 + shaftH, 0, { sx: 0.66, sy: 0.09, sz: 0.58, color: shade(wall, 0.85) });
        P("wall", 0, 0.27 + shaftH + 0.36, 0, { sx: 0.62, sy: 0.72, sz: 0.54, color: wall });
        nicheW = 0.36; nicheY = 0.27 + shaftH + 0.34; nicheZ = 0.28;
        roofBaseY = 0.27 + shaftH + 0.72; eaveX = 0.48; roofDepth = 0.78;
      }

      // arched niche: dark recess, statue, grille bars
      const nicheH = nicheW * 1.9;
      P("niche", 0, nicheY, nicheZ, { sx: nicheW, sy: nicheH, sz: 0.03 });
      P("arch", 0, nicheY + nicheH / 2, nicheZ + 0.005, { sx: nicheW, sy: nicheW, sz: 1 });
      P("trim", 0, nicheY - nicheH / 2 - 0.04, nicheZ + 0.03,
        { sx: nicheW + 0.16, sy: 0.07, sz: 0.1, color: shade(wall, 0.85) });
      const statueH = nicheH * 0.82;
      P("statue", 0, nicheY - nicheH / 2 + 0.02, nicheZ + 0.05,
        { sx: nicheW / 0.4, sy: statueH, sz: nicheW / 0.4 });
      P("head", 0, nicheY - nicheH / 2 + statueH + 0.09, nicheZ + 0.05,
        { sx: nicheW / 0.42, sy: nicheW / 0.42, sz: nicheW / 0.42 });
      for (let i = -2; i <= 2; i++) {
        P("grille", i * nicheW * 0.19, nicheY, nicheZ + 0.11,
          { sx: 0.016, sy: nicheH + nicheW * 0.4, sz: 0.016 });
      }
      P("grille", 0, nicheY + nicheH * 0.18, nicheZ + 0.11,
        { sx: nicheW, sy: 0.016, sz: 0.016 });

      // gabled cap + cross finial
      const ridgeY = roofBaseY + eaveX * 0.62;
      const pitch = Math.atan2(eaveX * 0.62, eaveX);
      for (const sx of [1, -1]) {
        P("roofPanel", sx * eaveX / 2, (roofBaseY + ridgeY) / 2 + 0.03, 0,
          { sx: Math.hypot(eaveX, eaveX * 0.62) + 0.05, sy: 0.05, sz: roofDepth, roll: -sx * pitch, color: roof });
      }
      P("cross", 0, ridgeY + 0.22, 0, { sx: 0.035, sy: 0.42, sz: 0.035 });
      P("cross", 0, ridgeY + 0.3, 0, { sx: 0.24, sy: 0.035, sz: 0.035 });

      // candle lanterns on the base, flower bed in front
      for (const sx of [-0.42, 0.42]) {
        P("lantern", sx, 0.3, 0.42, { sx: 0.13, sy: 0.24, sz: 0.13 });
        P("flame", sx, 0.3, 0.49, { sx: 0.07, sy: 0.13, sz: 0.02 });
      }
      P("soil", 0, 0.06, 0.95, { sx: 0.95, sy: 0.12, sz: 0.34 });
      for (let i = 0; i < 9; i++) {
        const fx = -0.4 + (i % 5) * 0.2 + (hash01(seed + i) - 0.5) * 0.08;
        const fz = 0.88 + Math.floor(i / 5) * 0.16;
        P("flower", fx, 0.17 + hash01(seed * 3 + i) * 0.07, fz,
          { color: FLOWERS[Math.floor(hash01(seed + i * 7) * FLOWERS.length) % FLOWERS.length] });
      }
    }
    const far = new THREE.Group();
    const near = new THREE.Group();
    buildParts(parts, defs, (name) => (NEAR_PARTS.has(name) ? near : far));
    group.userData.addChunk(chunk.cx, chunk.cz, [
      { dist: 850, object: far },
      { dist: 380, object: near },
    ]);
  }
  group.userData.count = items.length;
  return group;
}
