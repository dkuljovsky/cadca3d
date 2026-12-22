import * as THREE from "three";
import { makeLodGroup } from "./lod.js";
import { makeSegmentMesh } from "./powerLines.js";
import { getRoadOrienter } from "./transport.js";
import { hash01 } from "../geo.js";

// Hunting stands (posed): splayed pole legs with girts and cross-bracing,
// a plank deck, a ladder up the back, and either an enclosed hide with
// window slits under a gabled roof or an open railed platform with a seat
// and roof on posts. Front (+Z, the window side) faces away from the
// nearest path/track unless OSM `direction` says otherwise; the ladder
// is on the back. Parts are instanced per chunk in two LOD tiers.

const CELL = 400;
const WOOD = [0x8a6b4a, 0x7a5c3e, 0x96805e, 0x6e5138, 0x857463];
const ROOF = [0x4a5244, 0x5b4633, 0x3f4448, 0x6b3f2e];

function shade(hex, f) {
  const r = Math.min(255, ((hex >> 16) & 255) * f);
  const g = Math.min(255, ((hex >> 8) & 255) * f);
  const b = Math.min(255, (hex & 255) * f);
  return (r << 16) | (g << 8) | b;
}

// instanced-part collector (same pattern as transport.js)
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
  "batten", "shutter", "sill", "handle", "baluster", "midRail", "seat", "rest",
]);

export async function buildHuntingStands(city, terrain) {
  const items = city.huntingStands || [];
  if (!items.length) return null;
  const orient = await getRoadOrienter(city, true, null);

  const group = makeLodGroup("hunting-stands", CELL);
  const woodMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x17130f, roughness: 1 });
  const legMat = new THREE.MeshStandardMaterial({ color: 0x7d5f40, roughness: 0.95 });

  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  // unit gable triangle (width 1, height 1, thin in z), base at y=0
  const gableGeo = new THREE.BufferGeometry();
  gableGeo.setAttribute("position", new THREE.Float32BufferAttribute([
    -0.5, 0, -0.025, 0.5, 0, -0.025, 0, 1, -0.025,
    -0.5, 0, 0.025, 0, 1, 0.025, 0.5, 0, 0.025,
    -0.5, 0, -0.025, 0, 1, -0.025, 0, 1, 0.025,
    -0.5, 0, -0.025, 0, 1, 0.025, -0.5, 0, 0.025,
    0.5, 0, -0.025, 0.5, 0, 0.025, 0, 1, 0.025,
    0.5, 0, -0.025, 0, 1, 0.025, 0, 1, -0.025,
  ], 3));
  gableGeo.computeVertexNormals();

  const defs = {
    panel: { geo: boxGeo, mat: woodMat },
    batten: { geo: boxGeo, mat: woodMat },
    post: { geo: boxGeo, mat: woodMat },
    deck: { geo: boxGeo, mat: woodMat },
    rail: { geo: boxGeo, mat: woodMat },
    midRail: { geo: boxGeo, mat: woodMat },
    baluster: { geo: boxGeo, mat: woodMat },
    seat: { geo: boxGeo, mat: woodMat },
    rest: { geo: boxGeo, mat: darkMat },
    shutter: { geo: boxGeo, mat: woodMat },
    sill: { geo: boxGeo, mat: woodMat },
    handle: { geo: boxGeo, mat: darkMat },
    interior: { geo: boxGeo, mat: darkMat, shadow: false },
    roofPanel: { geo: boxGeo, mat: roofMat },
    ridge: { geo: boxGeo, mat: roofMat },
    gable: { geo: gableGeo, mat: woodMat },
  };

  // group stands into chunks, each with its own part/segment collectors
  const chunks = new Map();
  for (const it of items) {
    const k = `${Math.floor(it.x / CELL)},${Math.floor(it.z / CELL)}`;
    let ch = chunks.get(k);
    if (!ch) {
      ch = {
        cx: (Math.floor(it.x / CELL) + 0.5) * CELL,
        cz: (Math.floor(it.z / CELL) + 0.5) * CELL,
        parts: new Map(), legs: [], braces: [], ladder: [], rungs: [],
      };
      chunks.set(k, ch);
    }
    buildStand(it);
    function buildStand(it) {
      const seed = it.x * 0.37 + it.z * 0.91;
      const h1 = hash01(seed), h2 = hash01(seed * 1.7 + 4), h3 = hash01(seed * 2.3 + 9);
      const wood = WOOD[Math.floor(h1 * WOOD.length) % WOOD.length];
      const woodDark = shade(wood, 0.78);
      const roof = ROOF[Math.floor(h2 * ROOF.length) % ROOF.length];
      const type = String(it.t || "").toLowerCase();
      const open = /ladder|open|platform/.test(type) ||
        (!/hide|cabin|enclosed|box/.test(type) && h3 > 0.68);

      // orientation: OSM direction, else window side away from nearest path
      let rot;
      const dir = Number(it.dir);
      if (Number.isFinite(dir) && it.dir != null) {
        rot = Math.PI - (dir * Math.PI) / 180; // bearing -> local +Z, north is -Z
      } else {
        const o = orient(it.x, it.z, { maxDist: 70, seed });
        rot = o.hit ? o.rot + Math.PI : h1 * Math.PI * 2;
      }
      const y0 = terrain.heightAt(it.x, it.z);
      // it.h is overall height when tagged (pipeline default 5 untagged);
      // platform sits a cabin-height below that
      const H = it.h > 0
        ? Math.max(2.3, Math.min(5.2, it.h - 1.9))
        : 3.3 + h2 * 0.9;
      const place = { x: it.x, y: y0, z: it.z, rot };
      const c = Math.cos(rot), s = Math.sin(rot);
      const L = (ox, oy, oz) => [
        it.x + c * ox + s * oz, y0 + oy, it.z - s * ox + c * oz,
      ];
      const seg = (list, a, b, r, sh) => list.push({
        ax: a[0], ay: a[1], az: a[2], bx: b[0], by: b[1], bz: b[2], r, shade: sh,
      });
      const legShade = 0.85 + h3 * 0.3;

      // ---- splayed legs, girts, cross-bracing
      const top = 0.62, foot = 0.62 + H * 0.15;
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]]; // x,z signs
      const legTop = [], legFoot = [];
      for (const [sx, sz] of corners) {
        const f = L(sx * foot, 0, sz * foot);
        f[1] = terrain.heightAt(f[0], f[2]) - 0.3; // buried foot, follows slope
        const t = L(sx * top, H - 0.02, sz * top);
        legFoot.push(f); legTop.push(t);
        seg(ch.legs, f, t, 0.07, legShade);
      }
      const at = (i, t) => [
        legFoot[i][0] + (legTop[i][0] - legFoot[i][0]) * t,
        legFoot[i][1] + (legTop[i][1] - legFoot[i][1]) * t,
        legFoot[i][2] + (legTop[i][2] - legFoot[i][2]) * t,
      ];
      for (const t of [0.38, 0.72]) {
        for (let i = 0; i < 4; i++) seg(ch.braces, at(i, t), at((i + 1) % 4, t), 0.035, legShade);
      }
      // X-braces on front and both sides (back is the ladder side)
      for (const [i, j] of [[3, 2], [2, 1], [0, 3]]) {
        seg(ch.braces, at(i, 0.38), at(j, 0.72), 0.028, legShade);
        seg(ch.braces, at(j, 0.38), at(i, 0.72), 0.028, legShade);
      }

      // ---- deck + joists + under-struts
      const deckHalf = open ? 0.9 : 0.85;
      addPart(ch.parts, "deck", place, 0, H - 0.045, 0,
        { sx: deckHalf * 2, sy: 0.09, sz: deckHalf * 2, color: shade(wood, 0.9) });
      for (const jz of [-0.45, 0.45]) {
        addPart(ch.parts, "post", place, 0, H - 0.16, jz,
          { sx: 1.5, sy: 0.13, sz: 0.12, color: woodDark });
      }
      for (const [sx, sz] of corners) {
        seg(ch.braces, L(sx * (top + 0.18), H - 1.0, sz * (top + 0.18)),
          L(sx * deckHalf * 0.92, H - 0.12, sz * deckHalf * 0.92), 0.032, legShade);
      }

      // ---- ladder up the back, rails continuing as grab handles
      const ladFootZ = -(foot + 0.5);
      const ladFoot = L(0, 0, ladFootZ);
      const ladBaseY = terrain.heightAt(ladFoot[0], ladFoot[2]) - y0 - 0.1;
      const ladTop = { y: H + 0.8, z: -deckHalf - 0.02 };
      for (const sx of [-0.24, 0.24]) {
        seg(ch.ladder, L(sx, ladBaseY, ladFootZ), L(sx, ladTop.y, ladTop.z), 0.04, legShade);
      }
      const ladLen = Math.hypot(ladTop.y - ladBaseY, ladTop.z - ladFootZ);
      const nRungs = Math.max(3, Math.floor(ladLen / 0.32));
      for (let i = 1; i < nRungs; i++) {
        const t = i / nRungs;
        const ry = ladBaseY + (ladTop.y - ladBaseY) * t;
        if (ry > H - 0.15) break;
        const rz = ladFootZ + (ladTop.z - ladFootZ) * t;
        seg(ch.rungs, L(-0.24, ry, rz), L(0.24, ry, rz), 0.024, legShade);
      }

      // ---- gabled roof (shared by both variants)
      const roofBase = H + (open ? 1.92 : 1.55);
      const ridgeY = roofBase + 0.4, eaveX = open ? 0.98 : 0.88;
      const pitch = Math.atan2(0.4, eaveX);
      const panelLen = Math.hypot(eaveX, 0.4) + 0.06;
      const roofDepth = open ? 2.0 : 1.72, roofZ = open ? 0 : 0.1;
      for (const sx of [1, -1]) {
        addPart(ch.parts, "roofPanel", place, sx * eaveX / 2, (roofBase + ridgeY) / 2 + 0.03, roofZ,
          { sx: panelLen, sy: 0.05, sz: roofDepth, roll: -sx * pitch, color: roof });
      }
      addPart(ch.parts, "ridge", place, 0, ridgeY + 0.05, roofZ,
        { sx: 0.14, sy: 0.06, sz: roofDepth, color: shade(roof, 0.8) });

      if (!open) {
        // ---- enclosed hide: plank walls, window slits, door at back
        const cw = 0.65, cz0 = 0.12, cd = 0.625; // half width, centre z, half depth
        const wallTop = H + 1.55, slitLo = H + 0.98, slitHi = H + 1.28;
        addPart(ch.parts, "interior", place, 0, H + 0.76, cz0,
          { sx: cw * 2 - 0.14, sy: 1.52, sz: cd * 2 - 0.14 });
        const wall = (ox, oz, yaw, len) => {
          // lower + header panels and end pillars leave a window slit
          const put = (along, oy, sy, slen, name = "panel", col = wood) => {
            const lx = ox + Math.cos(yaw) * along, lz = oz - Math.sin(yaw) * along;
            addPart(ch.parts, name, place, lx, oy, lz,
              { sx: slen, sy, sz: 0.06, yaw, color: col });
          };
          put(0, (H + slitLo) / 2, slitLo - H, len);
          put(0, (slitHi + wallTop) / 2, wallTop - slitHi, len);
          put(-len / 2 + 0.08, (slitLo + slitHi) / 2, slitHi - slitLo, 0.16);
          put(len / 2 - 0.08, (slitLo + slitHi) / 2, slitHi - slitLo, 0.16);
          put(0, slitLo - 0.03, 0.05, len - 0.1, "sill", woodDark);
          // horizontal battens over the plank joints
          for (const by of [H + 0.32, H + 0.66, slitHi + 0.14]) {
            const lx = ox + Math.cos(yaw) * 0, lz = oz;
            const out = 0.045;
            addPart(ch.parts, "batten", place,
              lx + Math.sin(yaw) * out, by, lz + Math.cos(yaw) * out,
              { sx: len - 0.04, sy: 0.07, sz: 0.03, yaw, color: woodDark });
          }
        };
        wall(0, cz0 + cd, 0, cw * 2);              // front
        wall(cw, cz0, Math.PI / 2, cd * 2);        // sides
        wall(-cw, cz0, -Math.PI / 2, cd * 2);
        // back wall solid, with a door panel + handle facing the ladder
        addPart(ch.parts, "panel", place, 0, H + 0.775, cz0 - cd,
          { sx: cw * 2, sy: 1.55, sz: 0.06, color: wood });
        addPart(ch.parts, "panel", place, 0, H + 0.72, cz0 - cd - 0.045,
          { sx: 0.62, sy: 1.44, sz: 0.04, color: woodDark });
        addPart(ch.parts, "handle", place, 0.22, H + 0.75, cz0 - cd - 0.09,
          { sx: 0.04, sy: 0.16, sz: 0.04 });
        for (const [sx, sz] of corners) {
          addPart(ch.parts, "post", place, sx * cw, H + 0.775, cz0 + sz * cd,
            { sx: 0.1, sy: 1.55, sz: 0.1, color: woodDark });
        }
        // gable infill front/back + propped-open shutter over front slit
        for (const gz of [cz0 + cd, cz0 - cd]) {
          addPart(ch.parts, "gable", place, 0, wallTop, gz,
            { sx: cw * 2, sy: 0.38, sz: 1, color: shade(wood, 0.92) });
        }
        addPart(ch.parts, "shutter", place, 0, slitHi + 0.16, cz0 + cd + 0.17,
          { sx: 1.0, sy: 0.04, sz: 0.42, pitch: -0.7, color: woodDark });
        // seat visible through the slit
        addPart(ch.parts, "seat", place, 0, H + 0.5, cz0 - 0.25,
          { sx: 0.9, sy: 0.07, sz: 0.35, color: woodDark });
      } else {
        // ---- open stand: roof posts, railing, bench, shooting rest
        for (const [sx, sz] of corners) {
          addPart(ch.parts, "post", place, sx * 0.76, H + 0.96, sz * 0.76,
            { sx: 0.09, sy: 1.92, sz: 0.09, color: woodDark });
        }
        for (const gz of [0.76, -0.76]) {
          addPart(ch.parts, "gable", place, 0, roofBase, gz,
            { sx: 1.52, sy: 0.38, sz: 1, color: shade(wood, 0.92) });
        }
        const railRun = (ox, oz, yaw, len) => {
          const put = (name, oy, sy, col) => addPart(ch.parts, name, place, ox, oy, oz,
            { sx: len, sy, sz: 0.05, yaw, color: col });
          put("rail", H + 0.98, 0.07, wood);
          put("midRail", H + 0.56, 0.05, woodDark);
          const n = Math.max(2, Math.round(len / 0.36));
          for (let i = 0; i <= n; i++) {
            const along = -len / 2 + (len * i) / n;
            addPart(ch.parts, "baluster", place,
              ox + Math.cos(yaw) * along, H + 0.49, oz - Math.sin(yaw) * along,
              { sx: 0.045, sy: 0.98, sz: 0.045, color: woodDark });
          }
        };
        railRun(0, deckHalf - 0.04, 0, deckHalf * 2 - 0.08);            // front
        railRun(deckHalf - 0.04, 0, Math.PI / 2, deckHalf * 2 - 0.08);  // sides
        railRun(-deckHalf + 0.04, 0, Math.PI / 2, deckHalf * 2 - 0.08);
        // back railing in two runs, gap in the middle for the ladder
        railRun(0.58, -deckHalf + 0.04, 0, 0.56);
        railRun(-0.58, -deckHalf + 0.04, 0, 0.56);
        // padded shooting rest on the front rail
        addPart(ch.parts, "rest", place, 0, H + 1.05, deckHalf - 0.04,
          { sx: 0.8, sy: 0.07, sz: 0.12 });
        // bench + backrest
        addPart(ch.parts, "seat", place, 0, H + 0.5, -0.42,
          { sx: 1.25, sy: 0.07, sz: 0.36, color: wood });
        addPart(ch.parts, "seat", place, 0, H + 0.82, -0.62,
          { sx: 1.25, sy: 0.42, sz: 0.06, pitch: 0.14, color: woodDark });
        for (const sx of [-0.5, 0.5]) {
          addPart(ch.parts, "seat", place, sx, H + 0.25, -0.42,
            { sx: 0.08, sy: 0.5, sz: 0.32, color: woodDark });
        }
      }
    }
  }

  for (const ch of chunks.values()) {
    const far = new THREE.Group();
    const near = new THREE.Group();
    buildParts(ch.parts, defs, (name) => (NEAR_PARTS.has(name) ? near : far));
    const legs = makeSegmentMesh(ch.legs, legMat, 7, true);
    if (legs) far.add(legs);
    const ladder = makeSegmentMesh(ch.ladder, legMat, 6, true);
    if (ladder) far.add(ladder);
    const braces = makeSegmentMesh(ch.braces, legMat, 5, false);
    if (braces) near.add(braces);
    const rungs = makeSegmentMesh(ch.rungs, legMat, 5, false);
    if (rungs) near.add(rungs);
    group.userData.addChunk(ch.cx, ch.cz, [
      { dist: 1150, object: far },
      { dist: 450, object: near },
    ]);
  }
  return group;
}
