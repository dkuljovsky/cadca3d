import * as THREE from "three";
import { makeLodGroup, chunkItems } from "./lod.js";
import { getRoadOrienter } from "./transport.js";
import { createTimeSlicer } from "../coop.js";
import { hash01 } from "../geo.js";

// Street furniture from OSM nodes: benches, litter bins, bicycle parking
// (inverted-U stands), post boxes and information boards/guideposts.
// Front (+Z) faces the nearest road/path unless `direction` is tagged;
// bike-stand rows run parallel to it. Instanced parts, chunked LOD.

const WOOD = [0x8a6b4a, 0x7a5c3e, 0x6e5138, 0x5f7a52];
const METAL = [0x3a4148, 0x2e4a3a, 0x54483a, 0x704838];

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

function mapTexture() {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 256; c.height = 192;
  const g = c.getContext("2d");
  g.fillStyle = "#eef0e6"; g.fillRect(0, 0, 256, 192);
  g.fillStyle = "#2e5a3a"; g.fillRect(0, 0, 256, 34);
  g.fillStyle = "#fff"; g.font = "bold 19px sans-serif"; g.textAlign = "center";
  g.fillText("ČADCA", 128, 24);
  g.fillStyle = "#cfe0c8";
  for (let i = 0; i < 14; i++) g.fillRect((i * 67) % 240, 44 + ((i * 41) % 130), 34, 22);
  g.strokeStyle = "#8fb6c9"; g.lineWidth = 7; g.beginPath();
  g.moveTo(0, 150); g.bezierCurveTo(80, 120, 170, 165, 256, 110); g.stroke();
  g.strokeStyle = "#b9b2a4"; g.lineWidth = 5;
  for (const y of [70, 105, 140]) { g.beginPath(); g.moveTo(0, y); g.lineTo(256, y - 18); g.stroke(); }
  for (const x of [45, 110, 180]) { g.beginPath(); g.moveTo(x, 192); g.lineTo(x + 24, 34); g.stroke(); }
  g.fillStyle = "#c4453c"; g.beginPath(); g.arc(128, 105, 7, 0, 7); g.fill();
  g.strokeStyle = "#5a5348"; g.lineWidth = 4; g.strokeRect(2, 2, 252, 188);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const NEAR_PARTS = new Set(["label", "slot", "mapFace", "finger"]);

export async function buildSmallFurniture(city, terrain) {
  const items = city.furniture || [];
  if (!items.length) return null;
  const slice = createTimeSlicer();
  const orient = await getRoadOrienter(city, true, slice);
  const group = makeLodGroup("street-furniture");

  const woodMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.45 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x24262a, roughness: 0.7, metalness: 0.3 });
  const postMat = new THREE.MeshStandardMaterial({ color: 0xe8641c, roughness: 0.5 }); // Slovenská pošta orange
  const labelMat = new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.6 });
  const screenMat = new THREE.MeshStandardMaterial({
    color: 0x9fd8e8, emissive: 0x3a7a94, emissiveIntensity: 0.85, roughness: 0.25,
  });
  const cardLightMat = new THREE.MeshStandardMaterial({
    color: 0x2ee66b, emissive: 0x1db954, emissiveIntensity: 1.2, roughness: 0.4,
  });
  const mapTex = mapTexture();
  const mapMat = new THREE.MeshStandardMaterial({
    map: mapTex, color: mapTex ? 0xffffff : 0xdfe4da, roughness: 0.7,
  });

  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const cylGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 14);
  cylGeo.translate(0, 0.5, 0);
  const domeGeo = new THREE.SphereGeometry(0.5, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2);
  const tubeGeo = new THREE.CylinderGeometry(0.028, 0.028, 1, 8);
  tubeGeo.translate(0, 0.5, 0);

  const defs = {
    slat: { geo: boxGeo, mat: woodMat },
    frame: { geo: boxGeo, mat: metalMat },
    binBody: { geo: cylGeo, mat: metalMat },
    binDome: { geo: domeGeo, mat: metalMat },
    slot: { geo: boxGeo, mat: darkMat, shadow: false },
    tube: { geo: tubeGeo, mat: metalMat },
    postBox: { geo: boxGeo, mat: postMat },
    postTop: { geo: cylGeo, mat: postMat },
    label: { geo: boxGeo, mat: labelMat, shadow: false },
    board: { geo: boxGeo, mat: woodMat },
    mapFace: { geo: boxGeo, mat: mapMat, shadow: false },
    finger: { geo: boxGeo, mat: woodMat },
    atmBody: { geo: boxGeo, mat: metalMat },
    atmScreen: { geo: boxGeo, mat: screenMat, shadow: false },
    atmLight: { geo: boxGeo, mat: cardLightMat, shadow: false },
  };

  for (const chunk of chunkItems(items, (it) => it).values()) {
    const parts = new Map();
    for (const it of chunk.items) {
      const seed = it.x * 0.47 + it.z * 0.83;
      const h1 = hash01(seed), h2 = hash01(seed * 1.9 + 3);
      const wood = WOOD[Math.floor(h1 * WOOD.length) % WOOD.length];
      const metal = METAL[Math.floor(h2 * METAL.length) % METAL.length];
      const dir = Number(it.dir);
      const rot = Number.isFinite(dir) && it.dir != null
        ? Math.PI - (dir * Math.PI) / 180
        : orient(it.x, it.z, { maxDist: 40, seed }).rot;
      const place = { x: it.x, y: terrain.heightAt(it.x, it.z), z: it.z, rot };
      const P = (name, ox, oy, oz, opts) => addPart(parts, name, place, ox, oy, oz, opts);

      if (it.k === "bench") {
        // slatted seat/back on cast-iron side frames with armrests
        for (let i = 0; i < 3; i++) {
          P("slat", 0, 0.46, -0.16 + i * 0.15, { sx: 1.9, sy: 0.045, sz: 0.12, color: wood });
        }
        for (let i = 0; i < 2; i++) {
          P("slat", 0, 0.72 + i * 0.2, -0.3 - i * 0.045,
            { sx: 1.9, sy: 0.13, sz: 0.04, pitch: -0.22, color: wood });
        }
        for (const sx of [-0.85, 0.85]) {
          P("frame", sx, 0.23, 0.16, { sx: 0.07, sy: 0.46, sz: 0.07, color: metal });
          P("frame", sx, 0.42, -0.3, { sx: 0.07, sy: 0.84, sz: 0.07, pitch: -0.1, color: metal });
          P("frame", sx, 0.66, -0.05, { sx: 0.06, sy: 0.05, sz: 0.62, color: metal }); // armrest
          P("frame", sx, 0.06, -0.05, { sx: 0.08, sy: 0.05, sz: 0.66, color: metal }); // foot rail
        }
      } else if (it.k === "waste_basket") {
        if (h1 > 0.45) {
          // free-standing cylindrical bin with domed top
          P("binBody", 0, 0.04, 0, { sx: 0.52, sy: 0.78, sz: 0.52, color: metal });
          P("binDome", 0, 0.82, 0, { sx: 0.54, sy: 0.34, sz: 0.54, color: metal });
          P("slot", 0, 0.68, 0.26, { sx: 0.26, sy: 0.09, sz: 0.03 });
          P("frame", 0, 0.03, 0, { sx: 0.58, sy: 0.06, sz: 0.58, color: metal });
        } else {
          // smaller bin on a post
          P("frame", 0, 0.4, -0.16, { sx: 0.07, sy: 0.8, sz: 0.07, color: metal });
          P("binBody", 0, 0.42, 0.05, { sx: 0.42, sy: 0.55, sz: 0.42, color: metal });
          P("binDome", 0, 0.97, 0.05, { sx: 0.44, sy: 0.26, sz: 0.44, color: metal });
          P("slot", 0, 0.84, 0.26, { sx: 0.2, sy: 0.08, sz: 0.03 });
        }
      } else if (it.k === "bicycle_parking") {
        // row of inverted-U stands, count from capacity (2 bikes each)
        const n = Math.max(2, Math.min(8, Math.round((it.cap || 6) / 2)));
        for (let i = 0; i < n; i++) {
          const ox = (i - (n - 1) / 2) * 0.95;
          for (const oz of [-0.42, 0.42]) {
            P("tube", ox, 0, oz, { sx: 1, sy: 0.78, sz: 1, color: metal });
          }
          P("tube", ox, 0.78, -0.42, { pitch: Math.PI / 2, sx: 1, sy: 0.84, sz: 1, color: metal });
        }
      } else if (it.k === "post_box") {
        // orange box with rounded top on two legs, slot + label
        for (const sx of [-0.2, 0.2]) {
          P("frame", sx, 0.28, 0, { sx: 0.07, sy: 0.56, sz: 0.07, color: 0x3a3a3e });
        }
        P("postBox", 0, 0.88, 0, { sx: 0.56, sy: 0.66, sz: 0.42 });
        P("postTop", 0, 1.21, 0, { roll: Math.PI / 2, sx: 0.42, sy: 0.56, sz: 0.42 });
        P("slot", 0, 1.08, 0.215, { sx: 0.34, sy: 0.045, sz: 0.02 });
        P("label", 0, 0.86, 0.215, { sx: 0.3, sy: 0.2, sz: 0.015 });
      } else if (it.k === "atm") {
        // freestanding/wall ATM: cabinet, glowing screen, keypad shelf,
        // card slot with green light, operator-coloured sign band
        const op = (it.op || "").toLowerCase();
        const band = op.includes("sporiteľ") || op.includes("sporitel") ? 0x0057a8
          : op.includes("vúb") || op.includes("vub") ? 0x003da5
          : op.includes("tatra") ? 0x111111
          : op.includes("čsob") || op.includes("csob") ? 0x0072bc
          : op.includes("poštov") || op.includes("postov") ? 0xe8641c
          : op.includes("prima") ? 0x8dc63f
          : op.includes("365") ? 0xffd200
          : 0x2e5a7a;
        P("atmBody", 0, 0.85, 0, { sx: 0.72, sy: 1.7, sz: 0.55, color: 0xb8bcc0 });
        P("atmBody", 0, 1.62, 0.01, { sx: 0.74, sy: 0.22, sz: 0.57, color: band });
        P("slot", 0, 1.28, 0.26, { sx: 0.52, sy: 0.42, sz: 0.06 });
        P("atmScreen", -0.06, 1.28, 0.295, { sx: 0.36, sy: 0.32, sz: 0.015 });
        P("frame", 0.2, 1.28, 0.29, { sx: 0.1, sy: 0.3, sz: 0.02, color: 0x3a3e44 });
        P("atmLight", 0.2, 1.38, 0.305, { sx: 0.07, sy: 0.025, sz: 0.012 });
        P("slot", 0, 0.98, 0.285, { sx: 0.4, sy: 0.035, sz: 0.02 }); // cash slot
        P("frame", 0, 0.88, 0.3, { sx: 0.56, sy: 0.05, sz: 0.14, color: 0x8a8e94 }); // shelf
        P("frame", 0, 0.04, 0, { sx: 0.8, sy: 0.08, sz: 0.62, color: 0x55595e }); // plinth
      } else if (it.k === "info") {
        if (it.t === "guidepost") {
          P("frame", 0, 0.95, 0, { sx: 0.09, sy: 1.9, sz: 0.09, color: wood });
          const fingers = 2 + Math.floor(h1 * 3);
          for (let i = 0; i < fingers; i++) {
            const yaw = (hash01(seed + i * 3) - 0.5) * 2.4;
            P("finger", Math.sin(yaw) * 0.34, 1.78 - i * 0.22, Math.cos(yaw) * 0.34,
              { sx: 0.72, sy: 0.13, sz: 0.035, yaw: yaw + Math.PI / 2, color: wood });
          }
        } else {
          // board on two posts with a little gable roof, map on both faces
          for (const sx of [-0.62, 0.62]) {
            P("frame", sx, 0.85, 0, { sx: 0.09, sy: 1.7, sz: 0.09, color: wood });
          }
          P("board", 0, 1.32, 0, { sx: 1.5, sy: 1.05, sz: 0.07, color: wood });
          P("mapFace", 0, 1.32, 0.045, { sx: 1.36, sy: 0.92, sz: 0.02 });
          P("mapFace", 0, 1.32, -0.045, { sx: 1.36, sy: 0.92, sz: 0.02, yaw: Math.PI });
          for (const sz of [1, -1]) {
            P("board", 0, 2.0, sz * 0.17,
              { sx: 1.72, sy: 0.05, sz: 0.44, pitch: sz * 0.52, color: wood });
          }
        }
      }
    }
    const far = new THREE.Group();
    const near = new THREE.Group();
    buildParts(parts, defs, (name) => (NEAR_PARTS.has(name) ? near : far));
    group.userData.addChunk(chunk.cx, chunk.cz, [
      { dist: 750, object: far },
      { dist: 350, object: near },
    ]);
  }
  group.userData.count = items.length;
  return group;
}
