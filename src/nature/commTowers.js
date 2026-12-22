import * as THREE from "three";
import { makeSegmentMesh } from "./powerLines.js";
import { makeLodGroup, chunkItems, LOD } from "./lod.js";
import { hash01 } from "../geo.js";

// Communications towers: three-leg lattice, monopole and guyed mast
// variants, all built from chunked instanced parts (beams, panels,
// dishes, cabinets, fence) with distance LOD tiers — lattice/monopole
// silhouette far, antennas mid, fence/cabinets/braces near. Previously
// every tower was dozens of individual meshes with fresh geometries.

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function towerKind(t, h) {
  const c = String(t.c || "").toLowerCase();
  if (c.includes("guyed") || c === "guyed_mast") return "guyed";
  if (c.includes("monopole") || c.includes("pole")) return "monopole";
  if (c.includes("lattice")) return "lattice";
  if (h >= 75) return "guyed";
  if (h >= 30) return "lattice";
  return "monopole";
}

// Per-chunk collectors.
function makeCollectors() {
  return {
    beamsFar: [], // legs, rings, mast, guy wires
    beamsNear: [], // face bracing, ladder, fence rails, mount arms
    panels: [], // sector panel antennas {x,y,z,rot,h}
    rrus: [], // remote radio units behind panels
    dishes: [], // {x,y,z,rot,r}
    cabinets: [], // {x,y,z,rot,sx,sy,sz}
    footings: [], // {x,y,z,rot,s}
    fencePosts: [], // {x,y,z,h}
    fencePanels: [], // {x,y,z,rot,len}
    lights: [], // aviation lights {x,y,z}
    monopoles: [], // {x,y,z,h,r}
  };
}

function addAntennas(col, t, x, y, z, h, bodyRadiusAt, seed) {
  const baseAngle = hash01(seed * 3.7 + x * 0.01) * Math.PI * 2;
  const levels = h >= 45 ? [0.7, 0.84, 0.96] : h >= 28 ? [0.8, 0.96] : [0.92];
  for (let li = 0; li < levels.length; li++) {
    const ly = h * levels[li];
    const rBody = bodyRadiusAt(ly);
    for (let sIdx = 0; sIdx < 3; sIdx++) {
      const a = baseAngle + (sIdx / 3) * Math.PI * 2 + li * 0.35;
      const dirX = Math.sin(a);
      const dirZ = Math.cos(a);
      const mountR = rBody + 0.85;
      const px = x + dirX * mountR;
      const pz = z + dirZ * mountR;
      // Mount arm from body to panel.
      col.beamsNear.push({
        ax: x + dirX * rBody * 0.5, ay: y + ly + 0.5, az: z + dirZ * rBody * 0.5,
        bx: px, by: y + ly + 0.5, bz: pz, r: 0.045,
      });
      col.beamsNear.push({
        ax: x + dirX * rBody * 0.5, ay: y + ly - 0.6, az: z + dirZ * rBody * 0.5,
        bx: px, by: y + ly - 0.6, bz: pz, r: 0.045,
      });
      col.panels.push({
        x: px, y: y + ly, z: pz, rot: a,
        h: h >= 40 ? 1.9 : 1.4,
      });
      col.rrus.push({
        x: x + dirX * (mountR - 0.32), y: y + ly - 0.25,
        z: z + dirZ * (mountR - 0.32), rot: a,
      });
    }
  }
  // Microwave dishes at varied heights/azimuths.
  const dishCount = h >= 40 ? 3 : 2;
  for (let i = 0; i < dishCount; i++) {
    const a = baseAngle + 0.8 + i * 2.2 + hash01(seed + i * 7.1) * 0.7;
    const ly = h * (0.52 + i * 0.14);
    const rBody = bodyRadiusAt(ly);
    const mountR = rBody + 0.75;
    const px = x + Math.sin(a) * mountR;
    const pz = z + Math.cos(a) * mountR;
    col.beamsNear.push({
      ax: x, ay: y + ly, az: z, bx: px, by: y + ly, bz: pz, r: 0.05,
    });
    col.dishes.push({ x: px, y: y + ly, z: pz, rot: a, r: 0.45 + hash01(seed * 2 + i) * 0.3 });
  }
}

function addBaseCompound(col, x, y, z, radius, seed, terrain) {
  // Equipment cabinets on a plinth.
  const cabAngle = hash01(seed * 5.3) * Math.PI * 2;
  const cabCount = 1 + Math.floor(hash01(seed * 9.1) * 2.99);
  for (let i = 0; i < cabCount; i++) {
    const a = cabAngle + i * 0.55;
    const cx = x + Math.sin(a) * (radius + 0.4);
    const cz = z + Math.cos(a) * (radius + 0.4);
    col.cabinets.push({
      x: cx, y: terrain.heightAt(cx, cz), z: cz, rot: a,
      sx: 0.85, sy: 1.55, sz: 0.55,
    });
  }
  // Chain-link fence: posts, top rail, translucent mesh panels,
  // with a gate gap on one side.
  const fenceR = radius + 1.7;
  const sides = 10;
  const gateSide = Math.floor(hash01(seed * 4.7) * sides);
  const ptAt = (i) => {
    const a = (i / sides) * Math.PI * 2 + cabAngle;
    return { x: x + Math.sin(a) * fenceR, z: z + Math.cos(a) * fenceR, a };
  };
  for (let i = 0; i < sides; i++) {
    const a = ptAt(i);
    const b = ptAt(i + 1);
    const ay = terrain.heightAt(a.x, a.z);
    const by = terrain.heightAt(b.x, b.z);
    col.fencePosts.push({ x: a.x, y: ay, z: a.z, h: 2.1 });
    if (i === gateSide) continue;
    col.beamsNear.push({
      ax: a.x, ay: ay + 2.05, az: a.z, bx: b.x, by: by + 2.05, bz: b.z, r: 0.03,
    });
    const mx = (a.x + b.x) / 2;
    const mz = (a.z + b.z) / 2;
    col.fencePanels.push({
      x: mx, y: (ay + by) / 2 + 1.0, z: mz,
      rot: Math.atan2(-(b.z - a.z), b.x - a.x),
      len: Math.hypot(b.x - a.x, b.z - a.z),
    });
  }
}

function addLattice(col, t, x, y, z, h, seed, terrain) {
  const baseR = clamp(h * 0.055, 1.5, 4.2); // leg circle radius at base
  const topR = Math.max(0.45, baseR * 0.3);
  const radiusAt = (ly) => baseR + (topR - baseR) * clamp(ly / h, 0, 1);
  const legAngle0 = hash01(seed * 1.3) * Math.PI * 2;
  const legAt = (leg, ly) => {
    const a = legAngle0 + (leg / 3) * Math.PI * 2;
    const r = radiusAt(ly);
    return { x: x + Math.sin(a) * r, z: z + Math.cos(a) * r };
  };

  const levelStep = 5;
  const levels = [];
  for (let ly = 0; ly < h; ly += levelStep) levels.push(ly);
  levels.push(h);

  for (let i = 0; i < levels.length; i++) {
    const ly = levels[i];
    // Horizontal ring.
    if (i > 0) {
      for (let leg = 0; leg < 3; leg++) {
        const a = legAt(leg, ly);
        const b = legAt((leg + 1) % 3, ly);
        col.beamsFar.push({ ax: a.x, ay: y + ly, az: a.z, bx: b.x, by: y + ly, bz: b.z, r: 0.05 });
      }
    }
    if (i + 1 >= levels.length) break;
    const ny = levels[i + 1];
    for (let leg = 0; leg < 3; leg++) {
      const a = legAt(leg, ly);
      const b = legAt(leg, ny);
      col.beamsFar.push({ ax: a.x, ay: y + ly, az: a.z, bx: b.x, by: y + ny, bz: b.z, r: 0.085 });
      // X-brace on each face (near tier).
      const k = (leg + 1) % 3;
      const c = legAt(k, ly);
      const d = legAt(k, ny);
      col.beamsNear.push({ ax: a.x, ay: y + ly, az: a.z, bx: d.x, by: y + ny, bz: d.z, r: 0.04 });
      col.beamsNear.push({ ax: c.x, ay: y + ly, az: c.z, bx: b.x, by: y + ny, bz: b.z, r: 0.04 });
    }
  }

  // Ladder up one face: two rails + rungs every other level.
  const ladderA = legAngle0 + Math.PI / 3;
  for (const off of [-0.22, 0.22]) {
    const a = ladderA + off / Math.max(1, baseR);
    col.beamsNear.push({
      ax: x + Math.sin(a) * (baseR + 0.12), ay: y + 0.4, az: z + Math.cos(a) * (baseR + 0.12),
      bx: x + Math.sin(a) * (topR + 0.12), by: y + h - 0.5, bz: z + Math.cos(a) * (topR + 0.12),
      r: 0.03,
    });
  }

  // Footings.
  for (let leg = 0; leg < 3; leg++) {
    const a = legAt(leg, 0);
    col.footings.push({ x: a.x, y: terrain.heightAt(a.x, a.z) + 0.22, z: a.z, rot: legAngle0, s: 0.95 });
  }

  // Top mast + aviation light.
  col.beamsFar.push({ ax: x, ay: y + h - 0.5, az: z, bx: x, by: y + h + h * 0.07, bz: z, r: 0.06 });
  if (h >= 42) col.lights.push({ x, y: y + h + h * 0.07, z });
  if (h >= 80) col.lights.push({ x, y: y + h * 0.55, z });

  addAntennas(col, t, x, y, z, h, radiusAt, seed);
  addBaseCompound(col, x, y, z, baseR, seed, terrain);
}

function addMonopole(col, t, x, y, z, h, seed, terrain) {
  const r = clamp(0.32 + h * 0.006, 0.38, 0.75);
  col.monopoles.push({ x, y, z, h, r });
  col.footings.push({ x, y: y + 0.25, z, rot: 0, s: r * 3.2 });
  if (h >= 42) col.lights.push({ x, y: y + h + 0.15, z });
  addAntennas(col, t, x, y, z, h, () => r * 0.8, seed);
  addBaseCompound(col, x, y, z, r + 0.5, seed, terrain);
}

function addGuyed(col, t, x, y, z, h, seed, terrain) {
  const r = 0.34;
  col.monopoles.push({ x, y, z, h, r });
  col.footings.push({ x, y: y + 0.25, z, rot: 0, s: 1.5 });
  // Guy wires: three directions, two heights, concrete anchors.
  const baseAngle = hash01(seed * 2.9) * Math.PI * 2;
  for (const frac of [0.55, 0.92]) {
    const attachY = y + h * frac;
    const anchorR = h * frac * 0.62;
    for (let i = 0; i < 3; i++) {
      const a = baseAngle + (i / 3) * Math.PI * 2 + frac;
      const ax = x + Math.sin(a) * anchorR;
      const az = z + Math.cos(a) * anchorR;
      const ay = terrain.heightAt(ax, az);
      col.beamsFar.push({ ax: x, ay: attachY, az: z, bx: ax, by: ay + 0.4, bz: az, r: 0.022 });
      if (frac > 0.9) {
        col.footings.push({ x: ax, y: ay + 0.3, z: az, rot: a, s: 1.1 });
      }
    }
  }
  if (h >= 42) col.lights.push({ x, y: y + h + 0.15, z });
  if (h >= 80) col.lights.push({ x, y: y + h * 0.55, z });
  addAntennas(col, t, x, y, z, h, () => r, seed);
  addBaseCompound(col, x, y, z, 1.2, seed, terrain);
}

export function buildCommTowers(city, terrain) {
  const items = city.commTowers || [];
  if (!items.length) return null;

  const group = makeLodGroup("comm-towers");

  const steelMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.5, metalness: 0.65 });
  const steelDarkMat = new THREE.MeshStandardMaterial({ color: 0x7c838a, roughness: 0.55, metalness: 0.6 });
  const panelMat = new THREE.MeshStandardMaterial({ color: 0xd6dade, roughness: 0.6, metalness: 0.15 });
  const dishMat = new THREE.MeshStandardMaterial({
    color: 0xe2e6ea, roughness: 0.45, metalness: 0.2, side: THREE.DoubleSide,
  });
  const cabinetMat = new THREE.MeshStandardMaterial({ color: 0x8f979c, roughness: 0.7, metalness: 0.35 });
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0xa9a49b, roughness: 0.95, metalness: 0.0 });
  const fenceMat = new THREE.MeshStandardMaterial({
    color: 0xb9c0c4, roughness: 0.6, metalness: 0.5,
    transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide,
  });
  const lightMat = new THREE.MeshStandardMaterial({
    color: 0xff2a20, emissive: 0xff1a10, emissiveIntensity: 1.6, roughness: 0.4,
  });

  const dummy = new THREE.Object3D();
  dummy.rotation.order = "YXZ";
  const instanced = (geo, mat, list, place, castShadow = true) => {
    if (!list.length) return null;
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    for (let i = 0; i < list.length; i++) {
      place(dummy, list[i]);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    return mesh;
  };

  const chunks = chunkItems(items, (t) => t);
  let seedBase = 0;
  for (const chunk of chunks.values()) {
    const col = makeCollectors();
    for (const t of chunk.items) {
      const seed = ++seedBase;
      const y = terrain.heightAt(t.x, t.z);
      const h = clamp(Number(t.h) || 35, 12, 140);
      const kind = towerKind(t, h);
      if (kind === "lattice") addLattice(col, t, t.x, y, t.z, h, seed, terrain);
      else if (kind === "guyed") addGuyed(col, t, t.x, y, t.z, h, seed, terrain);
      else addMonopole(col, t, t.x, y, t.z, h, seed, terrain);
    }

    const far = new THREE.Group();
    const mid = new THREE.Group();
    const near = new THREE.Group();

    const beamsFar = makeSegmentMesh(col.beamsFar, steelMat, 5, true);
    if (beamsFar) { beamsFar.name = "beamsFar"; far.add(beamsFar); }
    const beamsNear = makeSegmentMesh(col.beamsNear, steelDarkMat, 5, false);
    if (beamsNear) { beamsNear.name = "beamsNear"; near.add(beamsNear); }

    const monoGeo = new THREE.CylinderGeometry(0.55, 1, 1, 10);
    monoGeo.translate(0, 0.5, 0);
    const monopoles = instanced(monoGeo, steelMat, col.monopoles, (d, it) => {
      d.position.set(it.x, it.y - 0.3, it.z);
      d.rotation.set(0, 0, 0);
      d.scale.set(it.r, it.h + 0.3, it.r);
    });
    if (monopoles) { monopoles.name = "monopoles"; far.add(monopoles); }

    const panelGeo = new THREE.BoxGeometry(0.34, 1, 0.13);
    const panels = instanced(panelGeo, panelMat, col.panels, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0.06, it.rot, 0); // slight downtilt
      d.scale.set(1, it.h, 1);
    });
    if (panels) { panels.name = "panels"; mid.add(panels); }

    const rruGeo = new THREE.BoxGeometry(0.3, 0.55, 0.16);
    const rrus = instanced(rruGeo, cabinetMat, col.rrus, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0, it.rot, 0);
      d.scale.set(1, 1, 1);
    }, false);
    if (rrus) { rrus.name = "rrus"; near.add(rrus); }

    // Dish: open cone frustum, axis pitched to horizontal facing out.
    const dishGeo = new THREE.CylinderGeometry(1, 0.22, 0.42, 14, 1, true);
    const dishes = instanced(dishGeo, dishMat, col.dishes, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(Math.PI / 2, it.rot, 0);
      d.scale.set(it.r, 1, it.r);
    });
    if (dishes) { dishes.name = "dishes"; mid.add(dishes); }

    const lightGeo = new THREE.SphereGeometry(0.17, 8, 6);
    const lights = instanced(lightGeo, lightMat, col.lights, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0, 0, 0);
      d.scale.set(1, 1, 1);
    }, false);
    if (lights) { lights.name = "aviationLights"; far.add(lights); }

    const cabinetGeo = new THREE.BoxGeometry(1, 1, 1);
    cabinetGeo.translate(0, 0.5, 0);
    const cabinets = instanced(cabinetGeo, cabinetMat, col.cabinets, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0, it.rot, 0);
      d.scale.set(it.sx, it.sy, it.sz);
    });
    if (cabinets) { cabinets.name = "cabinets"; near.add(cabinets); }

    const footingGeo = new THREE.BoxGeometry(1, 0.5, 1);
    const footings = instanced(footingGeo, concreteMat, col.footings, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0, it.rot, 0);
      d.scale.set(it.s, 1, it.s);
    });
    if (footings) { footings.name = "footings"; near.add(footings); }

    const fencePostGeo = new THREE.CylinderGeometry(0.035, 0.035, 1, 6);
    fencePostGeo.translate(0, 0.5, 0);
    const fencePosts = instanced(fencePostGeo, steelDarkMat, col.fencePosts, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0, 0, 0);
      d.scale.set(1, it.h, 1);
    }, false);
    if (fencePosts) { fencePosts.name = "fencePosts"; near.add(fencePosts); }

    const fencePanelGeo = new THREE.BoxGeometry(1, 1.95, 0.02);
    const fencePanels = instanced(fencePanelGeo, fenceMat, col.fencePanels, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0, it.rot, 0);
      d.scale.set(it.len, 1, 1);
    }, false);
    if (fencePanels) {
      fencePanels.name = "fencePanels";
      fencePanels.receiveShadow = false;
      near.add(fencePanels);
    }

    group.userData.addChunk(chunk.cx, chunk.cz, [
      { dist: LOD.silhouette, object: far },
      { dist: LOD.structure, object: mid },
      { dist: LOD.detail + 350, object: near },
    ]);
  }

  group.userData.count = items.length;
  return group;
}
