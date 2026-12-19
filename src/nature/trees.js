// Instanced forest and OSM-point trees: procedural tree geometry, leaf
// textures, placement inside forest/scrub/urban-green polygons, and
// distance-based detail culling.

import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { pointInPoly, ringArea, buildPolyIndex, hash01 } from "../geo.js";
import { mulberry32, polyCentroid, insideBuildingFootprint } from "./util.js";

// ------------------------------------------------------------------ trees

const TREE_CLEAR_CELL = 48;  // spatial hash cell for roads / rails / streams

/** Value noise in [0,1]: smooth pseudo-random field used to clump trees. */
function smoothNoise(x, z, size, seed) {
  const fx = x / size, fz = z / size;
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const tx = fx - ix, tz = fz - iz;
  const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
  const h = (i, j) => hash01(i * 127.1 + j * 311.7 + seed);
  const a = h(ix, iz), b = h(ix + 1, iz), c = h(ix, iz + 1), d = h(ix + 1, iz + 1);
  const top = a + (b - a) * sx, bot = c + (d - c) * sx;
  return top + (bot - top) * sz;
}

function makeLeafTexture(kind = "deciduous") {
  const size = 128;
  const c = document.createElement("canvas");
  c.width = size; c.height = size;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, size, size);
  const rng = mulberry32(kind === "spruce" ? 11 : kind === "pine" ? 22 : 33);

  const blob = (x, y, rx, ry, a) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(rx, ry);
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,255,255,${a})`;
    ctx.fill();
    ctx.restore();
  };

  if (kind === "deciduous") {
    // soft leafy canopy silhouette
    blob(64, 62, 44, 40, 0.95);
    blob(40, 74, 20, 22, 0.85);
    blob(88, 74, 20, 22, 0.85);
    blob(64, 38, 28, 22, 0.9);
    blob(52, 52, 22, 26, 0.35);
    blob(78, 56, 20, 24, 0.35);
    // inner gaps
    for (let i = 0; i < 18; i++) {
      const a = rng() * Math.PI * 2, r = 10 + rng() * 28;
      blob(64 + Math.cos(a) * r, 62 + Math.sin(a) * r * 0.8, 4 + rng() * 7, 4 + rng() * 7, 0.18 + rng() * 0.18);
    }
    // edge leaf notches
    ctx.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 28; i++) {
      const a = rng() * Math.PI * 2;
      const rr = 38 + rng() * 12;
      blob(64 + Math.cos(a) * rr, 62 + Math.sin(a) * rr * 0.85, 3 + rng() * 5, 3 + rng() * 5, 0.55);
    }
    ctx.globalCompositeOperation = "source-over";
  } else {
    // conifer: layered triangle-ish silhouette
    const layers = [
      [64, 28, 18, 18], [64, 48, 28, 20], [64, 72, 38, 24], [64, 96, 44, 20]
    ];
    for (const [x, y, rx, ry] of layers) blob(x, y, rx, ry, 0.94);
    ctx.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 26; i++) {
      const y = 20 + rng() * 90;
      const w = 18 + (y - 20) * 0.35;
      const side = rng() > 0.5 ? 1 : -1;
      blob(64 + side * (w * (0.5 + rng() * 0.6)), y, 3 + rng() * 5, 2 + rng() * 4, 0.6);
    }
    ctx.globalCompositeOperation = "source-over";
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeCrossPlanes(w, h, y, planes = 2) {
  const geos = [];
  for (let i = 0; i < planes; i++) {
    const g = new THREE.PlaneGeometry(w, h);
    g.rotateY((Math.PI / planes) * i);
    g.translate(0, y, 0);
    geos.push(g);
  }
  return geos;
}

export function makeTreeGeometries() {
  // Base (always rendered): cheap but readable silhouettes.
  const spruceLo = mergeGeometries([
    ...makeCrossPlanes(0.90, 0.78, 0.56, 2),
    ...makeCrossPlanes(0.52, 0.58, 1.02, 2),
  ]);
  const pineLo = mergeGeometries([
    ...makeCrossPlanes(0.84, 0.72, 0.78, 2),
    ...makeCrossPlanes(0.44, 0.52, 1.16, 2),
  ]);
  // Broadleaved base: 4 planes (8 sides) so it has volume even at distance.
  const deciduousLo = mergeGeometries([
    ...makeCrossPlanes(0.98, 0.80, 0.78, 4),
    ...makeCrossPlanes(0.72, 0.56, 0.56, 2),
  ]);

  // Extra near-only detail (added on top of base).
  const spruceHi = mergeGeometries([
    ...makeCrossPlanes(0.74, 0.58, 0.72, 2),
    ...makeCrossPlanes(0.30, 0.42, 1.20, 1),
  ]);
  const pineHi = mergeGeometries([
    ...makeCrossPlanes(0.66, 0.54, 0.98, 2),
  ]);
  const deciduousHi = mergeGeometries([
    ...makeCrossPlanes(0.84, 0.66, 0.60, 4),
    ...makeCrossPlanes(0.58, 0.50, 1.02, 2),
    ...makeCrossPlanes(0.42, 0.34, 0.92, 2),
  ]);

  // Trunks
  const trunkConifer = new THREE.CylinderGeometry(0.045, 0.11, 0.56, 5, 1);
  trunkConifer.translate(0, 0.24, 0);
  const trunkDeciduous = new THREE.CylinderGeometry(0.06, 0.15, 0.56, 6, 1);
  trunkDeciduous.translate(0, 0.24, 0);

  for (const g of [spruceHi, pineHi, deciduousHi, spruceLo, pineLo, deciduousLo, trunkConifer, trunkDeciduous]) g.computeBoundingSphere();
  return {
    hi: { spruce: spruceHi, pine: pineHi, deciduous: deciduousHi },
    lo: { spruce: spruceLo, pine: pineLo, deciduous: deciduousLo },
    trunkConifer, trunkDeciduous,
  };
}

function pickTreeKind(rng, scrub, far) {
  // Kysuce/Cadca: mostly spruce. More deciduous near town / low areas, some pines.
  const r = rng();
  if (scrub) return r < 0.45 ? "deciduous" : (r < 0.7 ? "pine" : "spruce");
  const deciduousChance = 0.28 - far * 0.12; // more mixed near town
  if (r < deciduousChance) return "deciduous";
  if (r < deciduousChance + 0.14) return "pine";
  return "spruce";
}

export function treeColor(kind, hue, r, spring) {
  const c = new THREE.Color();
  if (kind === "deciduous") {
    // Natural broadleaf greens (relief.sk-like): varied olive/leaf greens, occasional warm spring tint
    const warm = spring ? 0.055 : 0;
    c.setHSL(0.27 + hue * 0.11 + warm, 0.34 + r * 0.16, 0.22 + hue * 0.07 + (spring ? 0.045 : 0));
  } else if (kind === "pine") {
    c.setHSL(0.31 + hue * 0.05, 0.26 + r * 0.10, 0.19 + hue * 0.05);
  } else {
    // spruce: deep cool forest green
    c.setHSL(0.33 + hue * 0.05, 0.30 + r * 0.14, 0.15 + hue * 0.05);
  }
  return c;
}

/**
 * Fills forest & scrub polygons with instanced trees.
 * opts: { collision, maxTrees } — collision is the building collision grid
 * (trees are kept out of footprints), maxTrees is the total budget (~90k).
 * Trees near town get a much larger share of the budget; woods far from the
 * centre get fewer, larger trees so hillsides still read as closed canopy.
 */
/**
 * Fills forest & scrub polygons with instanced trees.
 * opts: { collision, maxTrees } ? collision is the building collision grid
 * (trees are kept out of footprints), maxTrees is the total budget (~90k).
 * Trees near town get a much larger share of the budget; woods far from the
 * centre get fewer, larger trees so hillsides still read as closed canopy.
 */
export function buildTrees(city, terrain, opts = {}) {
  const { collision = null, maxTrees = 180000, chm = null } =
    typeof opts === "number" ? { maxTrees: opts } : (opts || {});
  const types = city.meta.greenTypes;
  const forests = [];
  const kinds = []; // 1=forest, 0=scrub, 2=urban green (park/garden/orchard/grass/cemetery/meadow)
  const church = (city.landmarks || []).find((l) => l.t === "church");
  for (const g of city.greens) {
    const t = types[g.k];
    if (t === "forest") { forests.push(g.p); kinds.push(1); }
    else if (t === "scrub") { forests.push(g.p); kinds.push(0); }
    else if (t === "park" || t === "garden" || t === "orchard" || t === "grass" || t === "cemetery" || t === "meadow") {
      // Main church yard: keep source green but plant fewer trees (no custom fence/props).
      let sparseYard = false;
      if (church && (t === "park" || t === "grass" || t === "garden" || t === "cemetery")) {
        const [cx, cz] = polyCentroid(g.p);
        if (Math.hypot(cx - church.x, cz - church.z) < 60 && Math.abs(ringArea(g.p)) < 12000 && pointInPoly(church.x, church.z, g.p)) sparseYard = true;
      }
      const isCemetery = t === "cemetery";
      forests.push(g.p); kinds.push((sparseYard || isCemetery) ? 3 : 2);
    }
  }
  if (!forests.length) return null;

  const index = buildPolyIndex(forests, 250);
  const centre = city.meta.lookAt || [0, 0];
  const weights = forests.map((p, i) => {
    const b = index.boxes[i];
    const dx = (b.minX + b.maxX) / 2 - centre[0], dz = (b.minZ + b.maxZ) / 2 - centre[1];
    const d = Math.hypot(dx, dz);
    const dW = 1 + 10 / (1 + (d / 2100) * (d / 2100));
    const area = Math.abs(ringArea(p));
    if (kinds[i] === 1) return area * dW * 1.35; // dense forest canopy
    if (kinds[i] === 0) return area * dW * 0.55;
    // urban greens: visible but not as dense as forest
    const urbanDensity = kinds[i] === 3 ? 0.10 : 0.32; // main church yard: fewer trees
    return area * dW * urbanDensity;
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const rng = mulberry32(20261217);

  const lineGrid = new Map();
  const addLine = (p, halfW) => {
    const m = halfW + 1.4;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
      const cx0 = Math.floor((Math.min(ax, bx) - m) / TREE_CLEAR_CELL);
      const cx1 = Math.floor((Math.max(ax, bx) + m) / TREE_CLEAR_CELL);
      const cz0 = Math.floor((Math.min(az, bz) - m) / TREE_CLEAR_CELL);
      const cz1 = Math.floor((Math.max(az, bz) + m) / TREE_CLEAR_CELL);
      const seg = { ax, az, bx, bz, m };
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const k = cx + "," + cz;
          let arr = lineGrid.get(k);
          if (!arr) lineGrid.set(k, (arr = []));
          arr.push(seg);
        }
      }
    }
  };
  const classes = city.meta.roadClasses;
  for (const r of city.roads) {
    if (r.tu) continue; // tunnel is underground; surface above stays natural
    const cls = classes[r.k];
    if (!cls) continue;
    const hw = (r.w || cls.width) / 2;
    addLine(r.p, hw);
    if (r.b > 0) addLine(r.p, hw + 6);
  }
  for (const r of city.rails) {
    if (r.tu) continue;
    addLine(r.p, 1.6);
    if (r.b > 0) addLine(r.p, 7.5);
  }
  for (const w of city.waterLines || []) addLine(w.p, Math.max(1.3, w.w) / 2);

  const blockedByLine = (x, z) => {
    const arr = lineGrid.get(Math.floor(x / TREE_CLEAR_CELL) + "," + Math.floor(z / TREE_CLEAR_CELL));
    if (!arr) return false;
    for (let i = 0; i < arr.length; i++) {
      const s = arr[i];
      const dx = s.bx - s.ax, dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - s.ax) * dx + (z - s.az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = s.ax + dx * t - x, ez = s.az + dz * t - z;
      if (ex * ex + ez * ez <= s.m * s.m) return true;
    }
    return false;
  };

  const exclPolys = [];
  for (const w of city.waters) exclPolys.push(w);
  for (const p of city.parkings || []) exclPolys.push(p.p || p);
  for (const p of city.paved || []) exclPolys.push(p);
  const exclIndex = exclPolys.length ? buildPolyIndex(exclPolys, 200) : null;
  const blockedByPoly = (x, z) => {
    const cand = exclIndex && exclIndex.candidates(x, z);
    if (!cand) return false;
    for (let q = 0; q < cand.length; q++) {
      const pi = cand[q];
      const b = exclIndex.boxes[pi];
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      if (pointInPoly(x, z, exclPolys[pi])) return true;
    }
    return false;
  };

  const bGrid = collision?.grid || new Map();
  const shapes = collision?.shapes || [];
  const bCell = collision?.cell || 32;
  const blockedByBuilding = (x, z) => {
    const cx = Math.floor(x / bCell), cz = Math.floor(z / bCell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = bGrid.get(cx + dx + "," + (cz + dz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const s = shapes[arr[i]];
          const aside = 1.2;
          if (x < s.minX - aside || x > s.maxX + aside || z < s.minZ - aside || z > s.maxZ + aside) continue;
          if (
            insideBuildingFootprint(x, z, s) ||
            insideBuildingFootprint(x + aside, z, s) ||
            insideBuildingFootprint(x - aside, z, s) ||
            insideBuildingFootprint(x, z + aside, s) ||
            insideBuildingFootprint(x, z - aside, s)
          ) return true;
        }
      }
    }
    return false;
  };

  const lists = { spruce: [], pine: [], deciduous: [] };

  for (let i = 0; i < forests.length; i++) {
    const want = Math.round((maxTrees * weights[i]) / totalWeight);
    if (want < 1) continue;
    const b = index.boxes[i];
    const bw = b.maxX - b.minX, bd = b.maxZ - b.minZ;
    const p = forests[i];
    const scrub = kinds[i] === 0;
    const urbanGreen = kinds[i] === 2 || kinds[i] === 3;
    const sparseYard = kinds[i] === 3;
    let placed = 0, tries = 0;
    const maxTries = want * 22 + 60;
    while (placed < want && tries < maxTries) {
      tries++;
      const x = b.minX + rng() * bw, z = b.minZ + rng() * bd;
      const clump = smoothNoise(x, z, 95, 3.1) * 0.62 + smoothNoise(x, z, 31, 17.7) * 0.38;
      // Keep forests dense (relief.sk-like closed canopy), with only small natural clearings.
      if (!urbanGreen && clump < 0.12 && rng() > 0.45) continue;
      if (urbanGreen && clump < (sparseYard ? 0.55 : 0.28) && rng() > (sparseYard ? 0.18 : 0.55)) continue; // sparser, park-like groups
      if (!pointInPoly(x, z, p)) continue;
      if (blockedByLine(x, z) || blockedByPoly(x, z) || blockedByBuilding(x, z)) continue;

      const dTown = Math.hypot(x - centre[0], z - centre[1]);
      const far = Math.min(1, Math.max(0, (dTown - 1200) / 5200));
      let kind = pickTreeKind(rng, scrub, far);
      if (urbanGreen) kind = rng() < 0.82 ? "deciduous" : (rng() < 0.5 ? "pine" : "spruce");
      // LiDAR CHM (canopy height above ground) when available; fallback to procedural.
      const chmH = chm ? chm.sample(x, z) : 0;
      let h;
      if (chmH > 2.5) {
        const jitter = 0.82 + rng() * 0.36;
        h = Math.max(3.5, Math.min(42, chmH * jitter));
        // CHM hints at conifers when tall/narrow? keep kind but bias very tall forests to conifers
        if (!urbanGreen && h > 18 && kind === "deciduous" && rng() < 0.35) kind = "spruce";
      } else {
        const baseH = (scrub ? 4.8 : (kind === "deciduous" ? 8.4 : 10.5)) + clump * 6.5 + rng() * 4.0;
        h = (urbanGreen ? Math.min(baseH, 12.5) * (0.78 + rng() * 0.28) : baseH * (1 + far * 0.65)) * (kind === "deciduous" ? 0.86 : 1);
      }
      const spring = kind === "deciduous" && rng() > 0.76;
      const wide = (kind === "deciduous" ? 1.55 : 1.08) * (0.84 + rng() * 0.42) * (scrub ? 1.05 : 1) * (0.92 + far * 0.18);
      const tall = kind === "deciduous" ? (0.80 + rng() * 0.20) : (0.98 + rng() * 0.18);
      lists[kind].push({
        x, y: terrain.heightAt(x, z), z, h, wide, tall,
        rot: rng() * Math.PI * 2,
        leanX: (rng() - 0.5) * 0.05,
        leanZ: (rng() - 0.5) * 0.05,
        hue: rng(), r: rng(), spring,
      });
      placed++;
    }
  }

  const geos = makeTreeGeometries();
  const group = new THREE.Group();
  group.name = "trees";
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let treeTotal = 0;

  const leafTex = {
    deciduous: makeLeafTexture("deciduous"),
    spruce: makeLeafTexture("spruce"),
    pine: makeLeafTexture("spruce"),
  };

  const addKind = (kind, geoLo, geoHi, trunkGeo, trunkScale) => {
    const arr = lists[kind];
    if (!arr.length) return;

    const makeFoliageMat = (detail) => {
      const mat = new THREE.MeshStandardMaterial({
        map: leafTex[kind],
        color: 0xffffff,
        roughness: 0.98,
        metalness: 0,
        alphaTest: detail ? 0.45 : 0.5,
        side: THREE.DoubleSide,
      });
      if (detail) {
        mat.onBeforeCompile = (shader) => {
          shader.vertexShader = shader.vertexShader
            .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
            .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvTreeDist = distance(cameraPosition, worldPosition.xyz);");
          shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
            .replace(
              "#include <alphatest_fragment>",
              "#include <alphatest_fragment>\nif (vTreeDist > 260.0) discard;"
            );
        };
      }
      return mat;
    };

    const trunkMat = new THREE.MeshStandardMaterial({
      color: kind === "deciduous" ? 0x5a4635 : 0x4a3a2a,
      roughness: 1,
    });
    // LOD-lite: hide trunk details at distance to save fill/overdraw.
    trunkMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
        .replace(
          "#include <worldpos_vertex>",
          "#include <worldpos_vertex>\nvTreeDist = distance(cameraPosition, worldPosition.xyz);"
        );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
        .replace(
          "#include <dithering_fragment>",
          "#include <dithering_fragment>\nif (vTreeDist > 220.0) discard;"
        );
    };

    const foliageLo = new THREE.InstancedMesh(geoLo, makeFoliageMat(false), arr.length);
    const foliageHi = new THREE.InstancedMesh(geoHi, makeFoliageMat(true), arr.length);
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, arr.length);
    foliageLo.name = `tree-crowns-${kind}-lo`;
    foliageHi.name = `tree-crowns-${kind}-hi`;
    trunks.name = `tree-trunks-${kind}`;

    for (let i = 0; i < arr.length; i++) {
      const t = arr[i];
      dummy.position.set(t.x, t.y - 0.1, t.z);
      dummy.rotation.set(t.leanX, t.rot, t.leanZ);
      dummy.scale.set(t.h * t.wide, t.h * t.tall, t.h * t.wide);
      dummy.updateMatrix();
      foliageLo.setMatrixAt(i, dummy.matrix);
      foliageHi.setMatrixAt(i, dummy.matrix);
      const c = treeColor(kind, t.hue, t.r, t.spring);
      foliageLo.setColorAt(i, c);
      foliageHi.setColorAt(i, c);

      dummy.position.set(t.x, t.y - 0.05, t.z);
      dummy.rotation.set(t.leanX * 0.5, t.rot, t.leanZ * 0.5);
      dummy.scale.set(t.h * trunkScale, t.h * (kind === "deciduous" ? 0.95 : 1), t.h * trunkScale);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      color.setRGB(0.23 + t.r * 0.06, 0.17 + t.r * 0.04, 0.12 + t.r * 0.03);
      trunks.setColorAt(i, color);
    }

    for (const m of [foliageLo, foliageHi, trunks]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.computeBoundingSphere();
      m.castShadow = false;
      m.receiveShadow = m !== trunks;
      m.frustumCulled = true;
    }
    group.add(foliageLo, foliageHi, trunks);
    treeTotal += arr.length;
  };

  addKind("spruce", geos.lo.spruce, geos.hi.spruce, geos.trunkConifer, 0.14);
  addKind("pine", geos.lo.pine, geos.hi.pine, geos.trunkConifer, 0.13);
  addKind("deciduous", geos.lo.deciduous, geos.hi.deciduous, geos.trunkDeciduous, 0.16);

  group.userData.count = treeTotal;
  group.userData.chunks = Object.keys(lists).filter((k) => lists[k].length).length;
  return group;
}


export function buildPointTrees(city, terrain, opts = {}) {
  const { collision = null, maxTrees = 15000, chm = null } = typeof opts === "number" ? { maxTrees: opts } : (opts || {});
  const pts = [];
  for (const p of (city.treePoints || [])) {
    if (!p || p.length < 2) continue;
    pts.push([p[0], p[1]]);
  }
  for (const row of (city.treeRows || [])) {
    const p = row.p || row;
    if (!p || p.length < 4) continue;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 2 + 1];
      const dx = bx - ax, dz = bz - az;
      const len = Math.hypot(dx, dz);
      const steps = Math.max(1, Math.round(len / 7));
      for (let k = 0; k <= steps; k++) {
        const t = (steps === 0) ? 0 : k / steps;
        pts.push([ax + dx * t, az + dz * t]);
      }
    }
  }
  if (!pts.length) return null;
  // dedupe roughly by grid
  const seen = new Set();
  const unique = [];
  for (const p of pts) {
    const key = Math.round(p[0] / 3) + "," + Math.round(p[1] / 3);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(p);
  }
  const capped = unique.length > maxTrees ? unique.slice(0, maxTrees) : unique;

  const bGrid = collision?.grid || new Map();
  const shapes = collision?.shapes || [];
  const bCell = collision?.cell || 32;
  const blockedByBuilding = (x, z) => {
    const cx = Math.floor(x / bCell), cz = Math.floor(z / bCell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = bGrid.get(cx + dx + "," + (cz + dz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const s = shapes[arr[i]];
          const aside = 0.8;
          if (x < s.minX - aside || x > s.maxX + aside || z < s.minZ - aside || z > s.maxZ + aside) continue;
          if (insideBuildingFootprint(x, z, s)) return true;
        }
      }
    }
    return false;
  };

  const rng = mulberry32(20260519);
  const lists = { spruce: [], pine: [], deciduous: [] };
  for (const p of capped) {
    const x = p[0], z = p[1];
    if (blockedByBuilding(x, z)) continue;
    const r = rng();
    const kind = r < 0.72 ? "deciduous" : (r < 0.88 ? "pine" : "spruce");
    const chmH = chm ? chm.sample(x, z) : 0;
    const h = chmH > 2.5 ? Math.max(3.5, Math.min(42, chmH * (0.85 + rng() * 0.3))) : (kind === "deciduous" ? (7 + rng() * 5) : (8 + rng() * 5));
    const spring = kind === "deciduous" && rng() > 0.72;
    lists[kind].push({
      x, y: terrain.heightAt(x, z), z, h,
      wide: (kind === "deciduous" ? 1.25 : 1.0) * (0.85 + rng() * 0.35),
      tall: kind === "deciduous" ? (0.72 + rng() * 0.2) : (0.95 + rng() * 0.18),
      rot: rng() * Math.PI * 2,
      leanX: (rng() - 0.5) * 0.05,
      leanZ: (rng() - 0.5) * 0.05,
      hue: rng(), r: rng(), spring,
    });
  }

  const geos = makeTreeGeometries();
  const group = new THREE.Group();
  group.name = "osm-trees";
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let treeTotal = 0;

  const leafTex = {
    deciduous: makeLeafTexture("deciduous"),
    spruce: makeLeafTexture("spruce"),
    pine: makeLeafTexture("spruce"),
  };

  const addKind = (kind, geoLo, geoHi, trunkGeo, trunkScale) => {
    const arr = lists[kind];
    if (!arr.length) return;
    const makeFoliageMat = (detail) => {
      const mat = new THREE.MeshStandardMaterial({
        map: leafTex[kind],
        color: 0xffffff,
        roughness: 0.98,
        metalness: 0,
        alphaTest: detail ? 0.45 : 0.5,
        side: THREE.DoubleSide,
      });
      if (detail) {
        mat.onBeforeCompile = (shader) => {
          shader.vertexShader = shader.vertexShader
            .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
            .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvTreeDist = distance(cameraPosition, worldPosition.xyz);");
          shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
            .replace("#include <alphatest_fragment>", "#include <alphatest_fragment>\nif (vTreeDist > 260.0) discard;");
        };
      }
      return mat;
    };
    const trunkMat = new THREE.MeshStandardMaterial({ color: kind === "deciduous" ? 0x5a4635 : 0x4a3a2a, roughness: 1 });
    trunkMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
        .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvTreeDist = distance(cameraPosition, worldPosition.xyz);");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vTreeDist;")
        .replace("#include <dithering_fragment>", "#include <dithering_fragment>\nif (vTreeDist > 220.0) discard;");
    };

    const foliageLo = new THREE.InstancedMesh(geoLo, makeFoliageMat(false), arr.length);
    const foliageHi = new THREE.InstancedMesh(geoHi, makeFoliageMat(true), arr.length);
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, arr.length);
    foliageLo.name = `osm-tree-crowns-${kind}-lo`;
    foliageHi.name = `osm-tree-crowns-${kind}-hi`;
    trunks.name = `osm-tree-trunks-${kind}`;
    for (let i = 0; i < arr.length; i++) {
      const t = arr[i];
      dummy.position.set(t.x, t.y - 0.1, t.z);
      dummy.rotation.set(t.leanX, t.rot, t.leanZ);
      dummy.scale.set(t.h * t.wide, t.h * t.tall, t.h * t.wide);
      dummy.updateMatrix();
      foliageLo.setMatrixAt(i, dummy.matrix);
      foliageHi.setMatrixAt(i, dummy.matrix);
      const c = treeColor(kind, t.hue, t.r, t.spring);
      foliageLo.setColorAt(i, c);
      foliageHi.setColorAt(i, c);

      dummy.position.set(t.x, t.y - 0.05, t.z);
      dummy.rotation.set(t.leanX * 0.5, t.rot, t.leanZ * 0.5);
      dummy.scale.set(t.h * trunkScale, t.h * (kind === "deciduous" ? 0.95 : 1), t.h * trunkScale);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      color.setRGB(0.23 + t.r * 0.06, 0.17 + t.r * 0.04, 0.12 + t.r * 0.03);
      trunks.setColorAt(i, color);
    }
    for (const m of [foliageLo, foliageHi, trunks]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.computeBoundingSphere();
      m.castShadow = false;
      m.receiveShadow = m !== trunks;
      m.frustumCulled = true;
    }
    group.add(foliageLo, foliageHi, trunks);
    treeTotal += arr.length;
  };

  addKind("spruce", geos.lo.spruce, geos.hi.spruce, geos.trunkConifer, 0.14);
  addKind("pine", geos.lo.pine, geos.hi.pine, geos.trunkConifer, 0.13);
  addKind("deciduous", geos.lo.deciduous, geos.hi.deciduous, geos.trunkDeciduous, 0.16);

  group.userData.count = treeTotal;
  return group;
}
