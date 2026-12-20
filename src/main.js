// Čadca 3D — entry point: loads the baked city data, assembles the scene,
// and runs the render loop with first-person controls, time-of-day and HUD.

import * as THREE from "three";
import { Sky } from "three/addons/objects/Sky.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createTerrain, paintTerrain, buildTerrainMesh } from "./terrain.js";
import { buildBuildings } from "./buildings.js";
import { buildRoads } from "./roads/index.js";
import {
  buildGreens,
  buildWater,
  buildSurfaces,
  buildTrees,
  buildPointTrees,
  prepareTreeImpostors,
  buildLandmarkGrounds,
  buildGasStations,
  buildTrafficSignals,
  buildCemeteries,
  buildBusStops,
  buildFountains,
  buildMemorials,
  buildCrossings,
  buildShelters,
  buildPlatforms,
  buildRoofOnly,
  buildBusStationAreas,
  buildFences,
  buildRunningTracks,
  buildSwimmingPools,
} from "./nature/index.js";
import { buildForestCanopy } from "./nature/canopy.js";
import { Player } from "./player.js";
import { createMinimap } from "./minimap.js";
import { makeGrassTexture, makePavementTexture } from "./textures.js";
import { createGrass } from "./nature/grass.js";
import { smoothRoadBeds } from "./roads/roadbeds.js";
import { createPostFX } from "./postfx.js";
import { solarPosition, sunVector, CADCA } from "./sun.js";

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const SHOT = params.has("shot"); // debug/screenshot mode: no overlay, no pointer lock
const POST = params.get("post") !== "0"; // ?post=0 disables the post chain

const loadingFill = $("#loading-fill");
const loadingDetail = $("#loading-detail");
function setLoading(pct, text) {
  loadingFill.style.width = pct + "%";
  if (text) loadingDetail.textContent = text;
}
const nextFrame = () =>
  new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

function buildingCentroid(b) {
  const p = b?.p || [];
  const n = Math.max(1, Math.floor(p.length / 2) - 1);
  let cx = 0,
    cz = 0;
  for (let i = 0; i < n; i++) {
    cx += p[i * 2];
    cz += p[i * 2 + 1];
  }
  return [cx / n, cz / n];
}

function matchesBuildingRule(b, rule) {
  if (!rule || !b) return false;
  if (rule.name && b.lm?.n === rule.name) return true;
  if (rule.lmType && b.lm?.t === rule.lmType && !rule.name) return true;
  if (Array.isArray(rule.near) && rule.near.length === 2) {
    const r = rule.r ?? rule.radius ?? 20;
    const [cx, cz] = buildingCentroid(b);
    if (Math.hypot(cx - rule.near[0], cz - rule.near[1]) <= r) return true;
  }
  return false;
}

function applyCustomOverlay(city, custom) {
  if (!custom || typeof custom !== "object") return;
  const removals = Array.isArray(custom.removeBuildings)
    ? custom.removeBuildings
    : [];
  if (removals.length) {
    city.buildings = (city.buildings || []).filter(
      (b) => !removals.some((r) => matchesBuildingRule(b, r)),
    );
  }
  if (Array.isArray(custom.buildings)) {
    for (const b of custom.buildings) {
      if (!b) continue;
      if (b.replace) {
        city.buildings = (city.buildings || []).filter(
          (bb) => !matchesBuildingRule(bb, b.replace),
        );
        const copy = { ...b };
        delete copy.replace;
        city.buildings.push(copy);
      } else {
        city.buildings.push(b);
      }
    }
  }
  if (Array.isArray(custom.fences)) {
    city.fences = [...(city.fences || []), ...custom.fences];
  }
  if (Array.isArray(custom.models)) {
    city.models = [...(city.models || []), ...custom.models];
  }
}

// ------------------------------------------------------------ time of day
// Sun positions are derived from real solar geometry for Čadca on a single
// representative clear day (15 May 2026, CEST = UTC+2), so sunrise is in the
// north-east, noon high in the south and sunset low in the west-north-west.
// Local times (real sunrise 05:07, solar noon 12:41, sunset 20:16):
// Day 14:00, Sunset 19:45 (golden hour, 31 min before sunset),
// Night 23:30, Sunrise 05:38 (golden hour, 31 min after sunrise).

const TIMES = [
  {
    name: "Day",
    at: "2026-05-15T12:00:00Z", // 14:00 CEST
    sun: 2.35,
    sunCol: 0xfff1dc,
    hemi: 1.45,
    hemiSky: 0xd2e2f5,
    hemiGround: 0x9c9789,
    amb: 0.2,
    ambCol: 0xc9d6e8,
    fog: 0xd3dde4,
    fogD: 0.00024,
    emissive: 0,
    treeEmissive: 0.24,
    exposure: 0.74,
    rayleigh: 1.15,
    turbidity: 6.4,
  },
  {
    name: "Sunset",
    at: "2026-05-15T17:45:00Z", // 19:45 CEST, sun 4.5° up in the WNW
    sun: 2.3,
    sunCol: 0xffb07a,
    hemi: 1.05,
    hemiSky: 0xffc39c,
    hemiGround: 0x6b5c50,
    amb: 0.16,
    ambCol: 0xffc8a6,
    fog: 0x8f7268,
    fogD: 0.00031,
    emissive: 0.55,
    treeEmissive: 0.18,
    exposure: 0.9,
    rayleigh: 2.2,
    turbidity: 8,
  },
  {
    name: "Night",
    at: "2026-05-15T21:30:00Z", // 23:30 CEST, sun 19.7° below the horizon
    sun: 0.1,
    sunCol: 0x9fb6ff,
    hemi: 0.5,
    hemiSky: 0x3a5188,
    hemiGround: 0x1a2233,
    amb: 0.32,
    ambCol: 0x8ea4d8,
    fog: 0x101827,
    fogD: 0.00034,
    emissive: 0.85,
    treeEmissive: 0.04,
    exposure: 1.0,
    rayleigh: 0.9,
    turbidity: 2,
  },
  {
    name: "Sunrise",
    at: "2026-05-15T03:38:00Z", // 05:38 CEST, sun 4.5° up in the ENE
    sun: 2.15,
    sunCol: 0xffd3ab,
    hemi: 1.1,
    hemiSky: 0xd9d7ec,
    hemiGround: 0x736d66,
    amb: 0.18,
    ambCol: 0xd9d5ec,
    fog: 0xdfdbe2,
    fogD: 0.00032,
    emissive: 0.3,
    treeEmissive: 0.18,
    exposure: 0.88,
    rayleigh: 1.8,
    turbidity: 7.5,
  },
];

function addModelCollision(collision, m, x, z, rotY, scale) {
  if (!collision || !m.collision) return;
  const c = m.collision === true ? {} : m.collision;
  const type = c.type || (c.radius || c.r ? "circle" : "box");
  let pts = [];
  if (type === "circle") {
    const r =
      Number(c.radius ?? c.r ?? 2) * (typeof scale === "number" ? scale : 1);
    const sides = Math.max(8, Number(c.sides ?? 12));
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      pts.push(x + Math.cos(a) * r, z + Math.sin(a) * r);
    }
  } else {
    const w =
      Number(c.w ?? c.width ?? 2) *
      (typeof scale === "number"
        ? scale
        : Array.isArray(scale)
          ? Number(scale[0]) || 1
          : 1);
    const d =
      Number(c.d ?? c.depth ?? 2) *
      (typeof scale === "number"
        ? scale
        : Array.isArray(scale)
          ? Number(scale[2]) || 1
          : 1);
    const hw = w / 2,
      hd = d / 2;
    const cos = Math.cos(rotY),
      sin = Math.sin(rotY);
    const ox = Number(c.ox ?? c.offsetX ?? 0);
    const oz = Number(c.oz ?? c.offsetZ ?? 0);
    const corners = [
      [-hw + ox, -hd + oz],
      [hw + ox, -hd + oz],
      [hw + ox, hd + oz],
      [-hw + ox, hd + oz],
    ];
    for (const [px, pz] of corners)
      pts.push(x + px * cos - pz * sin, z + px * sin + pz * cos);
  }
  if (pts.length < 6) return;
  const fp = new Float32Array(pts);
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < fp.length; i += 2) {
    const px = fp[i],
      pz = fp[i + 1];
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
  }
  const si = collision.shapes.length;
  collision.shapes.push({ p: fp, minX, maxX, minZ, maxZ });
  const cell = collision.cell || 32;
  const cx0 = Math.floor(minX / cell),
    cx1 = Math.floor(maxX / cell);
  const cz0 = Math.floor(minZ / cell),
    cz1 = Math.floor(maxZ / cell);
  for (let cz = cz0; cz <= cz1; cz++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      const key = cx + "," + cz;
      let arr = collision.grid.get(key);
      if (!arr) collision.grid.set(key, (arr = []));
      arr.push(si);
    }
  }
}

async function loadCustomModels(city, terrain, scene, collision) {
  const items = city.models || [];
  if (!items.length) return;
  const loader = new GLTFLoader();
  for (const m of items) {
    if (!m?.url) continue;
    try {
      const gltf = await loader.loadAsync(m.url);
      const obj = gltf.scene || gltf.scenes?.[0];
      if (!obj) continue;
      const pos = Array.isArray(m.pos) ? m.pos : [0, 0];
      const x = Number(pos[0]) || 0;
      let y, z;
      if (pos.length >= 3) {
        y = Number(pos[1]) || 0;
        z = Number(pos[2]) || 0;
      } else {
        z = Number(pos[1]) || 0;
        y = terrain.heightAt(x, z) + (Number(m.yOffset ?? m.y) || 0);
      }
      obj.position.set(x, y, z);

      const ry = (Number(m.rot ?? m.ry ?? 0) * Math.PI) / 180;
      const rx = (Number(m.rx ?? 0) * Math.PI) / 180;
      const rz = (Number(m.rz ?? 0) * Math.PI) / 180;
      obj.rotation.set(rx, ry, rz);

      const s = m.scale ?? 1;
      if (Array.isArray(s))
        obj.scale.set(Number(s[0]) || 1, Number(s[1]) || 1, Number(s[2]) || 1);
      else obj.scale.setScalar(Number(s) || 1);

      obj.traverse((n) => {
        if (n.isMesh) {
          n.castShadow = m.castShadow !== false;
          n.receiveShadow = m.receiveShadow !== false;
        }
      });
      obj.name = m.name || "custom-model";
      scene.add(obj);
      addModelCollision(collision, m, x, z, ry, s);
      console.log(
        "[custom-model] loaded",
        m.url,
        "at",
        x.toFixed(1),
        y.toFixed(1),
        z.toFixed(1),
      );
    } catch (err) {
      console.warn("[custom-model] failed:", m.url, err);
    }
  }
}

async function boot() {
  // ---------------------------------------------------------- renderer
  const canvas = $("#scene");
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(
    Math.min(window.devicePixelRatio || 1, POST ? 1.5 : 2),
  );
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 0.74;
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xd3dde4, 0.00024);

  const camera = new THREE.PerspectiveCamera(
    70,
    window.innerWidth / window.innerHeight,
    0.2,
    20000,
  );

  let postfx = null;
  if (POST) {
    try {
      postfx = createPostFX(renderer, scene, camera);
    } catch (err) {
      console.warn("[postfx] disabled:", err);
    }
  }

  // ---------------------------------------------------------- load data
  setLoading(6, "loading map data");
  const [city, tbuf] = await Promise.all([
    fetch("data/city.json").then((r) => {
      if (!r.ok) throw new Error("data/city.json: HTTP " + r.status);
      return r.json();
    }),
    fetch("data/terrain.bin").then((r) => {
      if (!r.ok) throw new Error("data/terrain.bin: HTTP " + r.status);
      return r.arrayBuffer();
    }),
  ]);
  try {
    const r = await fetch("data/custom.json", { cache: "no-store" });
    if (r.ok) {
      const custom = await r.json();
      applyCustomOverlay(city, custom);
    }
  } catch {
    /* optional */
  }
  document.title = `${city.meta.name} 3D — walkable map`;

  setLoading(15, "shaping terrain");
  await nextFrame();
  const terrain = createTerrain(city.meta, tbuf);
  smoothRoadBeds(terrain, city);
  let chm = null;
  try {
    const r = await fetch("data/chm.bin", { cache: "no-store" });
    if (r.ok) {
      const buf = await r.arrayBuffer();
      const { nx, nz, x0, z0, stepX, stepZ } = terrain;
      const data = new Float32Array(buf);
      if (data.length === nx * nz) {
        chm = {
          sample(x, z) {
            const gx = (x - x0) / stepX;
            const gz = (z - z0) / stepZ;
            if (gx < 0 || gz < 0 || gx > nx - 1 || gz > nz - 1) return 0;
            const x0i = Math.floor(gx),
              z0i = Math.floor(gz);
            const x1i = Math.min(nx - 1, x0i + 1),
              z1i = Math.min(nz - 1, z0i + 1);
            const tx = gx - x0i,
              tz = gz - z0i;
            const a = data[z0i * nx + x0i],
              b = data[z0i * nx + x1i],
              c = data[z1i * nx + x0i],
              d = data[z1i * nx + x1i];
            const v =
              a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
            return Number.isFinite(v) ? v : 0;
          },
        };
        console.log(`[chm] loaded ${nx}x${nz} canopy height grid`);
      }
    }
  } catch {
    /* optional */
  }
  let lcm = null;
  try {
    const r = await fetch("data/lcm.bin", { cache: "no-store" });
    if (r.ok) {
      const buf = await r.arrayBuffer();
      const { nx, nz } = terrain;
      const data = new Uint8Array(buf);
      if (data.length === nx * nz) {
        lcm = data;
        console.log(`[lcm] loaded ${nx}x${nz} land-cover grid`);
      }
    }
  } catch {
    /* optional */
  }
  const { colors: terrainColors, pave: paveMask } = paintTerrain(
    terrain,
    city,
    { lcm },
  );
  terrain.colors = terrainColors;
  terrain.pave = paveMask;
  const terrainMesh = buildTerrainMesh(terrain, terrainColors, paveMask);
  // Ground material: vertex colours pick the hue, two tiled detail maps supply
  // the surface — grass blades/patches for meadows, concrete grain/joints for
  // paved town ground. aPave (0..1 per vertex) blends between them.
  const grassTex = makeGrassTexture(maxAniso);
  const paveTex = makePavementTexture(maxAniso);
  const terrainMat = terrainMesh.material;
  terrainMat.map = grassTex;
  terrainMat.onBeforeCompile = (shader) => {
    shader.uniforms.grassMap = { value: grassTex };
    shader.uniforms.paveMap = { value: paveTex };
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute float aPave;\nvarying float vPave;\nvarying vec3 vWorldPos;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvPave = aPave;\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform sampler2D grassMap;\nuniform sampler2D paveMap;\nvarying float vPave;\nvarying vec3 vWorldPos;",
      )
      .replace(
        "#include <map_fragment>",
        `vec4 gCol = texture2D(grassMap, vMapUv);
         vec4 pCol = texture2D(paveMap, vMapUv * 0.5);
         diffuseColor.rgb *= mix(gCol.rgb, pCol.rgb, clamp(vPave, 0.0, 1.0));`,
      );
  };
  terrainMat.customProgramCacheKey = () => "cadca-terrain-blend";
  terrainMat.needsUpdate = true;
  scene.add(terrainMesh);

  // far ground plane so the horizon is never empty in fly mode
  const farGround = new THREE.Mesh(
    new THREE.PlaneGeometry(90000, 90000),
    new THREE.MeshLambertMaterial({ color: 0x82977b }),
  );
  farGround.rotation.x = -Math.PI / 2;
  farGround.position.y = terrain.minElev - 35;
  scene.add(farGround);

  setLoading(
    32,
    `extruding ${city.buildings.length.toLocaleString("en")} buildings`,
  );
  await nextFrame();
  const bld = buildBuildings(city, terrain, maxAniso);
  for (const m of bld.wallMeshes || (bld.wallMesh ? [bld.wallMesh] : []))
    scene.add(m);
  for (const m of bld.roofMeshes || (bld.roofMesh ? [bld.roofMesh] : []))
    scene.add(m);
  if (bld.detailMesh) scene.add(bld.detailMesh);
  const detailChunks = bld.detailChunkMeshes || [];
  for (const m of detailChunks) scene.add(m);
  if (bld.landmarkMesh) scene.add(bld.landmarkMesh);

  setLoading(58, "laying streets & rails");
  await nextFrame();
  const roads = buildRoads(city, terrain, maxAniso);
  scene.add(roads.group);
  // Cut out terrain mesh inside tunnel corridors so portals & bores are never blocked by ground
  if (roads.tunnels?.records?.length) {
    const segs = [];
    for (const rec of roads.tunnels.records) {
      for (let i = 0; i < rec.pts.length - 1; i++) {
        segs.push({
          ax: rec.pts[i][0],
          az: rec.pts[i][1],
          bx: rec.pts[i + 1][0],
          bz: rec.pts[i + 1][1],
          yA: rec.roadY[i],
          yB: rec.roadY[i + 1],
          halfW: rec.halfW,
          ceil: rec.clearance,
        });
      }
    }
    const maxSegs = Math.min(segs.length, 256);
    const data = new Float32Array(maxSegs * 8);
    for (let i = 0; i < maxSegs; i++) {
      const s = segs[i];
      // Pixel 0: (ax, az, yA, halfW)
      data[i * 8 + 0] = s.ax;
      data[i * 8 + 1] = s.az;
      data[i * 8 + 2] = s.yA;
      data[i * 8 + 3] = s.halfW;
      // Pixel 1: (bx, bz, yB, ceil)
      data[i * 8 + 4] = s.bx;
      data[i * 8 + 5] = s.bz;
      data[i * 8 + 6] = s.yB;
      data[i * 8 + 7] = s.ceil;
    }
    const segTex = new THREE.DataTexture(
      data,
      2,
      maxSegs,
      THREE.RGBAFormat,
      THREE.FloatType,
    );
    segTex.minFilter = THREE.NearestFilter;
    segTex.magFilter = THREE.NearestFilter;
    segTex.needsUpdate = true;
    terrainMat.onBeforeCompile = (shader) => {
      shader.uniforms.grassMap = { value: grassTex };
      shader.uniforms.paveMap = { value: paveTex };
      shader.uniforms.uTunnelTex = { value: segTex };
      shader.uniforms.uTunnelCount = { value: maxSegs };
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nattribute float aPave;\nvarying float vPave;\nvarying vec3 vWorldPos;",
        )
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvPave = aPave;\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nuniform sampler2D grassMap;\nuniform sampler2D paveMap;\nuniform sampler2D uTunnelTex;\nuniform int uTunnelCount;\nvarying float vPave;\nvarying vec3 vWorldPos;",
        )
        .replace(
          "#include <map_fragment>",
          `for (int i = 0; i < 256; i++) {
             if (i >= uTunnelCount) break;
             float row = (float(i) + 0.5) / float(uTunnelCount);
             vec4 pA = texture2D(uTunnelTex, vec2(0.25, row));
             vec4 pB = texture2D(uTunnelTex, vec2(0.75, row));
             vec2 a = pA.xy;
             vec2 b = pB.xy;
             vec2 ab = b - a;
             float l2 = max(dot(ab, ab), 1e-4);
             float t = clamp(dot(vWorldPos.xz - a, ab) / l2, 0.0, 1.0);
             vec2 proj = a + ab * t;
             float d = length(vWorldPos.xz - proj);
             float roadY = mix(pA.z, pB.z, t);
             float halfW = pA.w;
             float ceilH = pB.w;
             float nx = clamp(d / max(halfW, 0.001), 0.0, 1.0);
              float archH = mix(ceilH * 0.45, ceilH, sqrt(max(0.0, 1.0 - nx * nx)));
              if (d < halfW && vWorldPos.y > roadY - 1.2 && vWorldPos.y < roadY + archH) discard;
           }
           vec4 gCol = texture2D(grassMap, vMapUv);
           vec4 pCol = texture2D(paveMap, vMapUv * 0.5);
           diffuseColor.rgb *= mix(gCol.rgb, pCol.rgb, clamp(vPave, 0.0, 1.0));`,
        );
    };
    terrainMat.customProgramCacheKey = () => "cadca-terrain-tunnel-cutout-v2";
    terrainMat.needsUpdate = true;
  }

  const grass = createGrass({
    terrain,
    colors: terrainColors,
    pave: paveMask,
    roadAt: roads.roadAt,
    tunnelExclusion: roads.tunnelExclusion,
    collision: bld.collision,
    anisotropy: maxAniso,
  });
  scene.add(grass.mesh);

  setLoading(70, "planting parks, rivers & forests");
  await nextFrame();
  const greens = buildGreens(city, terrain, maxAniso);
  if (greens) scene.add(greens);
  const water = buildWater(city, terrain);
  if (water) scene.add(water);
  const surfaces = buildSurfaces(city, terrain, maxAniso);
  if (surfaces) scene.add(surfaces);
  setLoading(78, "baking tree impostors");
  await nextFrame();
  let treeImpostors = null;
  try {
    treeImpostors = await prepareTreeImpostors({ maxAnisotropy: maxAniso });
  } catch (err) {
    console.warn("[trees] impostor bake failed, using procedural trees:", err);
  }
  setLoading(80, "growing forests");
  await nextFrame();
  const trees = buildTrees(city, terrain, {
    collision: bld.collision,
    tunnelExclusion: roads.tunnelExclusion,
    maxTrees: 100000,
    lcm,
    chm,
    impostors: treeImpostors,
  });

  if (trees) scene.add(trees);
  const osmTrees = buildPointTrees(city, terrain, {
    collision: bld.collision,
    tunnelExclusion: roads.tunnelExclusion,
    maxTrees: 12000,
    chm,
    impostors: treeImpostors,
  });
  if (osmTrees) scene.add(osmTrees);
  const forestCanopy = buildForestCanopy(city, terrain);
  if (forestCanopy) scene.add(forestCanopy);
  // const forestCanopy = null;
  const cemeteries = buildCemeteries(city, terrain);
  if (cemeteries) scene.add(cemeteries);
  const fuel = buildGasStations(city, terrain, { collision: bld.collision });
  if (fuel) scene.add(fuel);
  const signals = buildTrafficSignals(city, terrain);
  if (signals) scene.add(signals);
  const busStops = buildBusStops(city, terrain);
  if (busStops) scene.add(busStops);
  const fountains = buildFountains(city, terrain);
  if (fountains) scene.add(fountains);
  const memorials = buildMemorials(city, terrain);
  if (memorials) scene.add(memorials);
  const crossings = buildCrossings(city, terrain, roads.roadAt);
  if (crossings) scene.add(crossings);
  const fences = buildFences(city, terrain, {
    roadAt: roads.roadAt,
    tunnelExclusion: roads.tunnelExclusion,
  });
  if (fences) scene.add(fences);
  const shelters = buildShelters(city, terrain);
  if (shelters) scene.add(shelters);
  const platforms = buildPlatforms(city, terrain);
  if (platforms) scene.add(platforms);
  const busStationAreas = buildBusStationAreas(city, terrain);
  if (busStationAreas) scene.add(busStationAreas);
  const roofOnly = buildRoofOnly(city, terrain);
  if (roofOnly) scene.add(roofOnly);
  const runningTracks = buildRunningTracks(city, terrain);
  if (runningTracks) scene.add(runningTracks);
  const swimmingPools = buildSwimmingPools(city, terrain);
  if (swimmingPools) scene.add(swimmingPools);
  // Church-yard custom fence/trees removed by request.
  // const grounds = buildLandmarkGrounds(city, terrain, bld.collision);
  // if (grounds) scene.add(grounds);

  setLoading(84, "loading custom models");
  await loadCustomModels(city, terrain, scene, bld.collision);

  setLoading(88, "drawing the minimap");
  await nextFrame();
  const minimap = createMinimap(city, terrain);

  // ---------------------------------------------------------- sky & lights
  const sky = new Sky();
  sky.scale.setScalar(8000);
  scene.add(sky);
  const skyU = sky.material.uniforms;
  skyU.mieCoefficient.value = 0.006;
  skyU.mieDirectionalG.value = 0.82;

  const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  scene.add(hemi);
  const ambient = new THREE.AmbientLight(0x8899cc, 0);
  scene.add(ambient);

  const sunLight = new THREE.DirectionalLight(0xffffff, 3);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  const sc = sunLight.shadow.camera;
  sc.left = -150;
  sc.right = 150;
  sc.top = 150;
  sc.bottom = -150;
  sc.near = 20;
  sc.far = 1000;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.8;
  scene.add(sunLight);
  scene.add(sunLight.target);
  // Shadow map is expensive at this scene size; refresh only when the player
  // moves enough or occasionally for time-of-day changes.
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;

  const sunVec = new THREE.Vector3();
  const lightDir = new THREE.Vector3(0.3, 0.7, 0.4).normalize();
  let timeIndex = 0;

  // HUD elements (looked up early: applyTime() refreshes them)
  const badge = $("#mode-badge"),
    speedEl = $("#status-speed"),
    elevEl = $("#status-elev"),
    timeEl = $("#status-time"),
    statusEl = $("#status");

  // Time-of-day changes move the sun, so the (otherwise move-triggered) shadow
  // map must refresh once even if the player stands still.
  let shadowDirty = true;

  function applyTime(index) {
    timeIndex = ((index % TIMES.length) + TIMES.length) % TIMES.length;
    const P = TIMES[timeIndex];
    const sol = P.at
      ? solarPosition(new Date(P.at), CADCA.lat, CADCA.lon)
      : { elev: P.elev, azim: P.azim };
    sunVector(sol.elev, sol.azim, sunVec);
    skyU.sunPosition.value.copy(sunVec);
    skyU.rayleigh.value = P.rayleigh;
    skyU.turbidity.value = P.turbidity;

    sunLight.color.setHex(P.sunCol);
    sunLight.intensity = P.sun;
    hemi.color.setHex(P.hemiSky);
    hemi.groundColor.setHex(P.hemiGround);
    hemi.intensity = P.hemi;
    ambient.color.setHex(P.ambCol);
    ambient.intensity = P.amb;
    scene.fog.color.setHex(P.fog);
    scene.fog.density = P.fogD;
    for (const mat of bld.wallMats || (bld.wallMat ? [bld.wallMat] : []))
      mat.emissiveIntensity = P.emissive;
    for (const list of Object.values(treeImpostors?.byKind || {}))
      for (const v of list) {
        if (v.loMat) v.loMat.emissiveIntensity = P.treeEmissive ?? 0.24;
        if (v.hiMat) v.hiMat.emissiveIntensity = P.treeEmissive ?? 0.24;
      }
    renderer.toneMappingExposure = P.exposure;

    // Above the horizon the key light comes from the real sun; at night a
    // fixed soft moon direction keeps the town readable.
    if (sunVec.y > 0.005) lightDir.copy(sunVec);
    else lightDir.set(-0.25, 0.6, -0.3).normalize(); // moonlight direction at night
    shadowDirty = true;
    updateHud();
  }

  // ---------------------------------------------------------- player
  const player = new Player({
    camera,
    dom: canvas,
    terrain,
    collision: bld.collision,
    spawn: city.meta.spawn,
    lookAt: city.meta.lookAt,
    bridgeAt: roads.bridgeAt,
    tunnelAt: roads.tunnelAt,
  });

  // optional URL overrides: ?x=..&z=..&h=..&yaw=..&pitch=..&fly=1&t=0|1|2
  if (params.has("x")) player.pos.x = parseFloat(params.get("x"));
  if (params.has("z")) player.pos.z = parseFloat(params.get("z"));
  if (params.has("h")) {
    player.pos.y =
      terrain.heightAt(player.pos.x, player.pos.z) +
      parseFloat(params.get("h"));
    player.fly = true;
  }
  if (params.has("yaw")) player.yaw = parseFloat(params.get("yaw"));
  if (params.has("pitch")) player.pitch = parseFloat(params.get("pitch"));
  if (params.get("fly") === "1") player.fly = true;
  if (params.has("t")) applyTime(parseInt(params.get("t"), 10) || 0);
  else applyTime(0);
  if (player.fly && !params.has("h")) player.pos.y += 40;

  // ---------------------------------------------------------- shareable view links
  // Rebuilds a debug URL that recreates the current view: position, height
  // (when flying), look direction and time of day. Press P in game to copy it.
  function viewUrl() {
    const p = player.pos;
    const q = new URLSearchParams();
    q.set("x", p.x.toFixed(1));
    q.set("z", p.z.toFixed(1));
    if (player.fly) {
      q.set("h", Math.max(0, p.y - terrain.heightAt(p.x, p.z)).toFixed(1));
      q.set("fly", "1");
    }
    q.set("yaw", player.yaw.toFixed(3));
    q.set("pitch", player.pitch.toFixed(3));
    q.set("t", String(timeIndex));
    return `${location.origin}${location.pathname}?${q.toString()}`;
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function copyView() {
    const url = viewUrl();
    const short =
      `x=${player.pos.x.toFixed(1)} z=${player.pos.z.toFixed(1)}` +
      (player.fly
        ? ` h=${Math.max(0, player.pos.y - terrain.heightAt(player.pos.x, player.pos.z)).toFixed(1)}`
        : "");
    const ok = () => toast("Copied " + short);
    const fallback = () => {
      // Clipboard API unavailable (permissions, focus, insecure context):
      // log it and select it in a temporary field so Ctrl+C still works.
      console.log("[view]", url);
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      let copied = false;
      try {
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      }
      ta.remove();
      if (copied) ok();
      else toast("Clipboard blocked - " + short + " (logged to console)");
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(ok, fallback);
    } else {
      fallback();
    }
  }
  window.addEventListener("keydown", (e) => {
    if (e.code === "KeyP" && !e.repeat) copyView();
  });

  // ---------------------------------------------------------- UI
  const overlay = $("#overlay");
  const hud = $("#hud");
  const mmWrap = $("#minimap-wrap");
  const btn = $("#enter-btn");
  const help = $("#help");

  const kbdLook = $("#kbd-look");
  function showPlaying() {
    overlay.classList.add("hidden");
    hud.classList.remove("hidden");
    document.body.classList.add("playing");
    if (kbdLook) kbdLook.textContent = player.fallbackActive ? "Drag" : "Mouse";
    if (!params.has("nomap")) mmWrap.classList.remove("hidden");
  }
  function showPaused() {
    overlay.classList.remove("hidden");
    hud.classList.add("hidden");
    document.body.classList.remove("playing");
    mmWrap.classList.add("hidden");
    btn.textContent = "Click to resume";
  }

  player.onLockChange = (locked) => (locked ? showPlaying() : showPaused());
  btn.addEventListener("click", () => player.requestLock());
  canvas.addEventListener("click", () => {
    if (SHOT || player.fallbackActive) return;
    if (document.pointerLockElement !== canvas) player.requestLock();
  });

  player.onAction = (code) => {
    if (code === "KeyN") applyTime(timeIndex + 1);
    else if (code === "KeyH") help.classList.toggle("hidden");
    else if (code === "KeyM") mmWrap.classList.toggle("hidden");
  };

  function updateHud() {
    badge.textContent = player.fly ? "FLYING" : "WALKING";
    statusEl.classList.toggle("flying", player.fly);
    speedEl.textContent = player.speed.toFixed(1) + " m/s";
    elevEl.textContent = Math.round(player.pos.y) + " m";
    timeEl.textContent = TIMES[timeIndex].name;
  }

  // ---------------------------------------------------------- resize
  function onResize() {
    const w = window.innerWidth,
      h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    if (postfx) postfx.setSize(w, h);
  }
  window.addEventListener("resize", onResize);

  // ---------------------------------------------------------- loop
  let lastTime = performance.now();
  let hudTimer = 0;
  let shadowX = NaN,
    shadowZ = NaN;

  // Ornamental building detail (trim, chimneys, parapets, balconies) is merged
  // into spatial buckets; only buckets near the camera are drawn. This keeps the
  // nearby streets rich while the distant town stays cheap.
  const DETAIL_DISTANCE = 300;
  function updateDetailChunks(cam) {
    if (!detailChunks.length) return;
    const cx = cam.position.x,
      cy = cam.position.y,
      cz = cam.position.z;
    for (let i = 0; i < detailChunks.length; i++) {
      const mesh = detailChunks[i];
      const c = mesh.userData.center;
      const dx = c.x - cx,
        dy = c.y - cy,
        dz = c.z - cz;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - mesh.userData.radius;
      const limit = mesh.visible ? DETAIL_DISTANCE + 45 : DETAIL_DISTANCE;
      mesh.visible = d < limit;
    }
  }

  function frame() {
    const now = performance.now();
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;
    player.update(dt);

    // sky dome follows the camera
    sky.position.copy(camera.position);

    // shadow box follows the player, biased toward where they look; the map is
    // only re-rendered when the box moves or the time of day changed
    const fx = -Math.sin(player.yaw),
      fz = -Math.cos(player.yaw);
    const tx = player.pos.x + fx * 70,
      tz = player.pos.z + fz * 70;
    const sdx = tx - shadowX,
      sdz = tz - shadowZ;
    if (
      shadowDirty ||
      !Number.isFinite(shadowX) ||
      sdx * sdx + sdz * sdz > 25
    ) {
      sunLight.target.position.set(tx, player.pos.y, tz);
      sunLight.position.set(
        tx + lightDir.x * 420,
        player.pos.y + lightDir.y * 420,
        tz + lightDir.z * 420,
      );
      sunLight.target.updateMatrixWorld();
      renderer.shadowMap.needsUpdate = true;
      shadowX = tx;
      shadowZ = tz;
      shadowDirty = false;
    }

    if (!mmWrap.classList.contains("hidden"))
      minimap.update(player.pos.x, player.pos.z, player.yaw);

    grass.update(camera.position, now * 0.001);
    if (trees?.userData.update) trees.userData.update(camera);
    if (forestCanopy?.userData.update) forestCanopy.userData.update(camera);
    updateDetailChunks(camera);
    if (postfx) postfx.render(dt);
    else renderer.render(scene, camera);

    hudTimer -= dt;
    if (hudTimer <= 0) {
      hudTimer = 0.12;
      updateHud();
    }
  }
  renderer.setAnimationLoop(frame);

  // ---------------------------------------------------------- done
  setLoading(100, "ready");
  if (SHOT) {
    overlay.classList.add("hidden");
    hud.classList.add("hidden");
    mmWrap.classList.add("hidden");
  }
  await nextFrame();
  $("#loading").classList.add("done");
  setTimeout(() => $("#loading").remove(), 700);

  // expose for debugging / console tinkering
  window.__city = {
    city,
    terrain,
    player,
    scene,
    camera,
    renderer,
    applyTime,
    bld,
    roads,
    trees,
    treeImpostors,
    surfaces,
    postfx,
    viewUrl,
  };
  const treeCount = trees ? trees.userData.count : 0;
  console.log(
    `[city] ${city.meta.name}: ${bld.stats.buildings} buildings, ${city.roads.length} road ways, ` +
      `${city.greens.length} green areas, ${city.waters.length} water polygons, ` +
      `${city.parkings?.length || 0} parking lots, ${roads.stats.bridgeWays} bridge ways, ` +
      `${treeCount.toLocaleString("en")} trees in ${trees ? trees.userData.chunks : 0} chunks; wall verts ${bld.stats.wallVertices}`,
  );
}

boot().catch((err) => {
  console.error(err);
  const detail = $("#loading-detail");
  if (detail) {
    detail.textContent = "Failed to load: " + err.message;
    detail.style.color = "#ff8a7a";
  }
});
