import * as THREE from "three";
import { makeLodGroup, chunkItems } from "./lod.js";
import { getRoadOrienter, roadsidePoint } from "./transport.js";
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

function signTexture(kind) {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  g.clearRect(0, 0, 128, 128);
  const tri = (flip) => {
    g.beginPath();
    if (flip) { g.moveTo(8, 22); g.lineTo(120, 22); g.lineTo(64, 116); }
    else { g.moveTo(64, 10); g.lineTo(120, 112); g.lineTo(8, 112); }
    g.closePath();
  };
  if (kind === "stop") {
    g.fillStyle = "#c1272d";
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const x = 64 + Math.cos(a) * 58, y = 64 + Math.sin(a) * 58;
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.closePath(); g.fill();
    g.strokeStyle = "#fff"; g.lineWidth = 4; g.stroke();
    g.fillStyle = "#fff"; g.font = "bold 30px sans-serif";
    g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("STOP", 64, 66);
  } else if (kind === "giveway") {
    tri(true); g.fillStyle = "#fff"; g.fill();
    g.strokeStyle = "#c1272d"; g.lineWidth = 13; g.stroke();
  } else if (kind === "warning") {
    tri(false); g.fillStyle = "#fff"; g.fill();
    g.strokeStyle = "#c1272d"; g.lineWidth = 12; g.stroke();
    g.fillStyle = "#111"; g.font = "bold 52px sans-serif";
    g.textAlign = "center"; g.fillText("!", 64, 100);
  } else if (kind === "noentry") {
    g.fillStyle = "#c1272d";
    g.beginPath(); g.arc(64, 64, 58, 0, 7); g.fill();
    g.fillStyle = "#fff"; g.fillRect(22, 54, 84, 20);
  } else if (kind === "priority") {
    g.save(); g.translate(64, 64); g.rotate(Math.PI / 4);
    g.fillStyle = "#fff"; g.fillRect(-46, -46, 92, 92);
    g.fillStyle = "#f2c618"; g.fillRect(-32, -32, 64, 64);
    g.restore();
  } else if (kind === "crossing") {
    g.fillStyle = "#1c4e89"; g.fillRect(6, 6, 116, 116);
    tri(false); g.fillStyle = "#fff"; g.fill();
    g.fillStyle = "#111";
    g.beginPath(); g.arc(64, 52, 7, 0, 7); g.fill();
    g.fillRect(59, 58, 10, 26);
    g.save(); g.translate(64, 84); g.rotate(0.5); g.fillRect(-3, 0, 6, 24); g.restore();
    g.save(); g.translate(64, 84); g.rotate(-0.5); g.fillRect(-3, 0, 6, 24); g.restore();
  } else { // generic prohibition/mandatory circle
    g.fillStyle = "#fff";
    g.beginPath(); g.arc(64, 64, 56, 0, 7); g.fill();
    g.strokeStyle = "#c1272d"; g.lineWidth = 13; g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function signKind(code) {
  const c = String(code || "").toLowerCase();
  if (c.includes("stop") || c.endsWith(":302") || c === "302") return "stop";
  if (c.includes("give_way") || c.includes("giveway") || c.endsWith(":301")) return "giveway";
  if (c.includes("no_entry") || c.endsWith(":203")) return "noentry";
  if (c.includes("priority") || c.endsWith(":303")) return "priority";
  if (c.includes("crossing") || c.endsWith(":325") || c.endsWith(":326")) return "crossing";
  if (/:(1\d\d)$/.test(c) || c.includes("warning")) return "warning";
  return "generic";
}

export async function buildSmallFurniture(city, terrain) {
  const items = city.furniture || [];
  if (!items.length) return null;
  const slice = createTimeSlicer();
  const orient = await getRoadOrienter(city, true, slice);
  const roadOrient = await getRoadOrienter(city, false, slice); // carriageways only, for push-out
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
    ...Object.fromEntries(["stop","giveway","warning","noentry","priority","crossing","generic"].map((k) => [
      "sign_" + k,
      { geo: new THREE.PlaneGeometry(0.72, 0.72),
        mat: new THREE.MeshStandardMaterial({ map: signTexture(k), transparent: true,
          alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.55 }), shadow: false },
    ])),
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
      // Mapped in a carriageway? Push to the roadside, clearance by
      // footprint depth (bike rows and benches are the deep ones).
      const clearance = it.k === "bicycle_parking" ? 0.8
        : it.k === "bench" || it.k === "atm" ? 0.6
        : it.k === "sign" || (it.k === "info" && it.t === "guidepost") ? 0.75
        : it.k === "info" ? 0.55
        : 0.45;
      const ro = roadOrient(it.x, it.z, { maxDist: 25, seed });
      const rp = roadsidePoint(ro, it.x, it.z, it.k === "crossing" ? 0.9 : clearance);
      // crossings: local +Z along the road (facing traffic), arm across it
      const placeRot = it.k === "crossing" && ro.hit ? Math.atan2(ro.tx, ro.tz) : rot;
      const place = { x: rp.x, y: terrain.heightAt(rp.x, rp.z), z: rp.z, rot: placeRot };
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
      } else if (it.k === "gate") {
        // barrier=gate: two posts + framed mesh leaf across the way
        for (const sx of [-1.7, 1.7])
          P("binBody", sx, 0, 0, { sx: 0.12, sy: 1.5, sz: 0.12, color: 0x5a6066 });
        P("finger", 0, 1.42, 0, { sx: 3.4, sy: 0.07, sz: 0.05, color: 0x7d848a });
        P("finger", 0, 0.18, 0, { sx: 3.4, sy: 0.07, sz: 0.05, color: 0x7d848a });
        for (let i = 0; i < 9; i++)
          P("finger", -1.55 + i * 0.39, 0.8, 0, { sx: 0.035, sy: 1.24, sz: 0.035, color: 0x9aa1a7 });
        P("finger", 0, 0.8, 0, { sx: 3.4, sy: 0.05, sz: 0.04, color: 0x7d848a });
      } else if (it.k === "crossing") {
        // level crossing: signal post with crossbuck + twin red lights,
        // barrier machine with raised red/white arm
        P("binBody", 0, 0, 0, { sx: 0.11, sy: 3.4, sz: 0.11, color: 0x9aa0a4 });
        P("finger", 0, 3.25, 0.04, { sx: 0.85, sy: 0.14, sz: 0.03, roll: 0.6, color: 0xf4f2ea });
        P("finger", 0, 3.25, 0.04, { sx: 0.85, sy: 0.14, sz: 0.03, roll: -0.6, color: 0xf4f2ea });
        P("frame", 0, 2.75, 0.05, { sx: 0.52, sy: 0.3, sz: 0.1, color: 0x1c1e20 });
        P("finger", -0.13, 2.75, 0.12, { sx: 0.14, sy: 0.14, sz: 0.04, color: 0xd23b3b });
        P("finger", 0.13, 2.75, 0.12, { sx: 0.14, sy: 0.14, sz: 0.04, color: 0xd23b3b });
        P("frame", 0.55, 0.55, 0, { sx: 0.45, sy: 1.1, sz: 0.4, color: 0xb8bcc0 });
        for (let i = 0; i < 6; i++) {
          const d = 0.4 + i * 0.72;
          P("finger", 0.55 + Math.cos(0.65) * d, 1.15 + Math.sin(0.65) * d, 0,
            { sx: 0.74, sy: 0.11, sz: 0.05, roll: 0.65, color: i % 2 ? 0xf4f2ea : 0xd23b3b });
        }
      } else if (it.k === "lamp") {
        P("binBody", 0, 0, 0, { sx: 0.1, sy: 6.2, sz: 0.1, color: 0x6a7076 });
        P("finger", 0, 6.15, 0.75, { sx: 0.07, sy: 0.07, sz: 1.6, color: 0x6a7076 });
        P("atmLight", 0, 6.05, 1.5, { sx: 0.34, sy: 0.1, sz: 0.62, color: 0xffe9b8 });
      } else if (it.k === "water_tower") {
        for (const [ox, oz] of [[-2.2, -2.2], [2.2, -2.2], [-2.2, 2.2], [2.2, 2.2]])
          P("binBody", ox, 0, oz, { sx: 0.35, sy: 16, sz: 0.35, color: 0x8a8d90 });
        P("binBody", 0, 15.5, 0, { sx: 7.5, sy: 5.5, sz: 7.5, color: 0xb9c4c9 });
        P("binDome", 0, 21, 0, { sx: 7.7, sy: 2.2, sz: 7.7, color: 0x7d8a91 });
      } else if (it.k === "silo") {
        P("binBody", 0, 0, 0, { sx: 6, sy: 14, sz: 6, color: 0xc9cdd0 });
        P("binDome", 0, 14, 0, { sx: 6.2, sy: 2.4, sz: 6.2, color: 0x9aa0a4 });
      } else if (it.k === "storage_tank") {
        P("binBody", 0, 0, 0, { sx: 8, sy: 6, sz: 8, color: 0xd8dcde });
        P("binDome", 0, 6, 0, { sx: 8.2, sy: 1.4, sz: 8.2, color: 0xb4babe });
      } else if (it.k === "sign") {
        // road sign: grey pole, face toward approaching traffic
        P("binBody", 0, 0, 0, { sx: 0.09, sy: 2.5, sz: 0.09, color: 0x8a8d90 });
        P("sign_" + signKind(it.t), 0, 2.25, 0.03, {});
      } else if (it.k === "info") {
        if (it.t === "guidepost") {
          // Slovak KST guidepost: tall yellow round pole, white arrow
          // boards at the top with trail-colour tips.
          P("binBody", 0, 0, 0, { sx: 0.14, sy: 2.7, sz: 0.14, color: 0xf2c618 });
          P("binDome", 0, 2.7, 0, { sx: 0.15, sy: 0.09, sz: 0.15, color: 0xf2c618 });
          const tips = [0xd23b3b, 0x2b6cb0, 0x2e8b57, 0xf2c618];
          const fingers = 3 + Math.floor(h1 * 3);
          for (let i = 0; i < fingers; i++) {
            const yaw = (hash01(seed + i * 3) - 0.5) * 2.6;
            const y = 2.52 - i * 0.24;
            const dirx = Math.sin(yaw), dirz = Math.cos(yaw);
            // white board
            P("finger", dirx * 0.42, y, dirz * 0.42,
              { sx: 0.84, sy: 0.19, sz: 0.03, yaw: yaw + Math.PI / 2, color: 0xf4f2ea });
            // coloured arrow tip (rotated square)
            P("finger", dirx * 0.88, y, dirz * 0.88,
              { sx: 0.135, sy: 0.135, sz: 0.032, yaw: yaw + Math.PI / 2, roll: Math.PI / 4,
                color: tips[Math.floor(hash01(seed + i * 7) * 4) % 4] });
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
