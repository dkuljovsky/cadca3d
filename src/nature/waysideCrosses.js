import * as THREE from "three";
import { makeLodGroup, chunkItems } from "./lod.js";
import { getRoadOrienter, roadsidePoint } from "./transport.js";
import { createTimeSlicer } from "../coop.js";
import { hash01 } from "../geo.js";

// Wayside crosses: two variants — a stone cross on a stepped, tapered
// pedestal with inscription plaque, corpus, canopy roof and a low fence,
// and a timber cross with base braces and a small gable roof over the
// arms. Both get candle lanterns and a flower bed. Front (+Z, corpus
// side) faces the nearest road/path unless OSM `direction` says
// otherwise; variant from `material` when tagged, else by hash.
// Instanced parts, chunked LOD.

const STONE = [0xb8b0a2, 0xa89c8c, 0xc4bcae, 0x9c9284];
const WOOD = [0x7a5c3e, 0x8a6b4a, 0x6e5138, 0x857463];
const ROOFS = [0x7a3b2e, 0x5b4633, 0x4a4a4f];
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

const NEAR_PARTS = new Set([
  "corpus", "head", "plaque", "lantern", "flame", "flower", "soil", "fence",
]);

export async function buildWaysideCrosses(city, terrain) {
  const items = city.waysideCrosses || [];
  if (!items.length) return null;
  const slice = createTimeSlicer();
  const orient = await getRoadOrienter(city, true, slice);
  const roadOrient = await getRoadOrienter(city, false, slice);
  const group = makeLodGroup("wayside-crosses");

  const stoneMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88 });
  const corpusMat = new THREE.MeshStandardMaterial({ color: 0xd9d2c4, roughness: 0.85 });
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x2c2c30, roughness: 0.6, metalness: 0.5 });
  const plaqueMat = new THREE.MeshStandardMaterial({ color: 0x4a4238, roughness: 0.7 });
  const soilMat = new THREE.MeshStandardMaterial({ color: 0x3d2f22, roughness: 1 });
  const flameMat = new THREE.MeshStandardMaterial({
    color: 0xffc46b, emissive: 0xff9a2e, emissiveIntensity: 1.4, roughness: 0.4,
  });
  const flowerMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });

  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const robeGeo = new THREE.CylinderGeometry(0.07, 0.15, 1, 9);
  robeGeo.translate(0, 0.5, 0);
  const headGeo = new THREE.SphereGeometry(0.07, 10, 8);
  const flowerGeo = new THREE.SphereGeometry(0.055, 7, 6);

  const defs = {
    stone: { geo: boxGeo, mat: stoneMat },
    roofPanel: { geo: boxGeo, mat: roofMat },
    corpus: { geo: robeGeo, mat: corpusMat },
    head: { geo: headGeo, mat: corpusMat },
    plaque: { geo: boxGeo, mat: plaqueMat, shadow: false },
    lantern: { geo: boxGeo, mat: ironMat },
    flame: { geo: boxGeo, mat: flameMat, shadow: false },
    soil: { geo: boxGeo, mat: soilMat, shadow: false },
    flower: { geo: flowerGeo, mat: flowerMat, shadow: false },
    fence: { geo: boxGeo, mat: ironMat },
  };

  for (const chunk of chunkItems(items, (it) => it).values()) {
    const parts = new Map();
    for (const it of chunk.items) {
      const seed = it.x * 0.61 + it.z * 0.43;
      const h1 = hash01(seed), h2 = hash01(seed * 1.9 + 3), h3 = hash01(seed * 2.7 + 7);
      const mat = String(it.m || "").toLowerCase();
      const wooden = /wood|timber/.test(mat) || (!/stone|concrete|metal|iron/.test(mat) && h3 > 0.62);
      const body = wooden
        ? WOOD[Math.floor(h1 * WOOD.length) % WOOD.length]
        : STONE[Math.floor(h1 * STONE.length) % STONE.length];
      const roof = ROOFS[Math.floor(h2 * ROOFS.length) % ROOFS.length];
      const H = Math.max(1.7, Math.min(5, it.h || 2.6)); // overall height
      const dir = Number(it.dir);
      const rot = Number.isFinite(dir) && it.dir != null
        ? Math.PI - (dir * Math.PI) / 180
        : orient(it.x, it.z, { maxDist: 50, seed }).rot;
      const rp = roadsidePoint(roadOrient(it.x, it.z, { maxDist: 25, seed }), it.x, it.z, 0.75);
      const place = { x: rp.x, y: terrain.heightAt(rp.x, rp.z) - 0.05, z: rp.z, rot };
      const P = (name, ox, oy, oz, opts) => addPart(parts, name, place, ox, oy, oz, opts);

      let crossBase, armY, armLen, beamT;
      if (!wooden) {
        // stepped base + tapered pedestal + cornice
        P("stone", 0, 0.1, 0, { sx: 0.95, sy: 0.2, sz: 0.85, color: shade(body, 0.85) });
        P("stone", 0, 0.28, 0, { sx: 0.72, sy: 0.16, sz: 0.64, color: shade(body, 0.92) });
        const pedH = Math.max(0.7, H * 0.38);
        P("stone", 0, 0.36 + pedH * 0.25, 0, { sx: 0.54, sy: pedH * 0.5, sz: 0.46, color: body });
        P("stone", 0, 0.36 + pedH * 0.75, 0, { sx: 0.46, sy: pedH * 0.5, sz: 0.4, color: shade(body, 0.97) });
        P("stone", 0, 0.4 + pedH, 0, { sx: 0.62, sy: 0.1, sz: 0.54, color: shade(body, 0.88) });
        // inscription plaque on the pedestal front
        P("plaque", 0, 0.36 + pedH * 0.55, 0.245, { sx: 0.34, sy: pedH * 0.55, sz: 0.03 });
        crossBase = 0.45 + pedH;
        beamT = 0.15;
      } else {
        // timber post in a stone footing, diagonal braces
        P("stone", 0, 0.12, 0, { sx: 0.62, sy: 0.24, sz: 0.56, color: shade(body, 1.35) });
        crossBase = 0.1;
        beamT = 0.17;
        for (const sx of [1, -1]) {
          P("stone", sx * 0.3, 0.55, 0,
            { sx: 0.09, sy: 0.95, sz: 0.09, roll: sx * 0.62, color: shade(body, 0.85) });
        }
        P("stone", 0, 0.55, -0.3,
          { sx: 0.09, sy: 0.95, sz: 0.09, pitch: -0.62, color: shade(body, 0.85) });
      }

      // the cross itself
      const crossH = H - crossBase;
      armY = crossBase + crossH * 0.72;
      armLen = Math.min(1.15, crossH * 0.62);
      P("stone", 0, crossBase + crossH / 2, 0,
        { sx: beamT, sy: crossH, sz: beamT * 0.9, color: body });
      P("stone", 0, armY, 0, { sx: armLen, sy: beamT, sz: beamT * 0.9, color: body });
      // corpus on the front + INRI plaque
      const corpusH = crossH * 0.52;
      P("corpus", 0, armY - corpusH + 0.06, beamT * 0.62,
        { sx: 1, sy: corpusH, sz: 0.7 });
      P("head", 0, armY + 0.1, beamT * 0.62, {});
      P("stone", 0, armY + 0.02, beamT * 0.55,
        { sx: armLen * 0.78, sy: 0.07, sz: 0.05, color: shade(body, 1.06) });
      P("plaque", 0, H - 0.14, beamT * 0.55, { sx: 0.2, sy: 0.13, sz: 0.025 });

      // little gable canopy over the cross (strieška), on two brackets
      if (h2 > 0.25) {
        const eaveX = armLen / 2 + 0.18, roofBaseY = H + 0.06;
        const ridgeY = roofBaseY + eaveX * 0.55;
        const pitch = Math.atan2(eaveX * 0.55, eaveX);
        for (const sx of [1, -1]) {
          P("roofPanel", sx * eaveX / 2, (roofBaseY + ridgeY) / 2, 0.02,
            { sx: Math.hypot(eaveX, eaveX * 0.55) + 0.04, sy: 0.04, sz: 0.62, roll: -sx * pitch, color: roof });
          P("stone", sx * 0.22, H - 0.18, 0,
            { sx: 0.05, sy: 0.5, sz: 0.05, roll: sx * 0.7, color: shade(body, 0.8) });
        }
      }

      // candle lanterns, flower bed, low fence with a front gap
      for (const sx of [-0.45, 0.45]) {
        P("lantern", sx, 0.17, 0.48, { sx: 0.13, sy: 0.24, sz: 0.13 });
        P("flame", sx, 0.17, 0.55, { sx: 0.07, sy: 0.13, sz: 0.02 });
      }
      P("soil", 0, 0.06, 0.78, { sx: 0.95, sy: 0.12, sz: 0.32 });
      for (let i = 0; i < 9; i++) {
        const fx = -0.4 + (i % 5) * 0.2 + (hash01(seed + i) - 0.5) * 0.08;
        const fz = 0.72 + Math.floor(i / 5) * 0.15;
        P("flower", fx, 0.17 + hash01(seed * 3 + i) * 0.07, fz,
          { color: FLOWERS[Math.floor(hash01(seed + i * 7) * FLOWERS.length) % FLOWERS.length] });
      }
      if (!wooden && h1 > 0.3) {
        const fx = 0.85, fzF = 1.05, fzB = -0.55;
        for (const [px, pz] of [[-fx, fzF], [fx, fzF], [-fx, fzB], [fx, fzB], [-fx, 0.25], [fx, 0.25]]) {
          P("fence", px, 0.3, pz, { sx: 0.05, sy: 0.6, sz: 0.05 });
        }
        for (const ry of [0.55, 0.3]) {
          P("fence", -fx, ry, (fzF + fzB) / 2, { sx: 0.03, sy: 0.03, sz: fzF - fzB });
          P("fence", fx, ry, (fzF + fzB) / 2, { sx: 0.03, sy: 0.03, sz: fzF - fzB });
          P("fence", 0, ry, fzB, { sx: fx * 2, sy: 0.03, sz: 0.03 });
          // front rails leave a centre gap
          P("fence", -0.58, ry, fzF, { sx: 0.55, sy: 0.03, sz: 0.03 });
          P("fence", 0.58, ry, fzF, { sx: 0.55, sy: 0.03, sz: 0.03 });
        }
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
