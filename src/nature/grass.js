// Near-field instanced grass on the city's green areas (parks, gardens,
// meadows, grassy pitches and the Copernicus grass/scrub land-cover raster).
//
// Performance model:
//  - Static 32 m chunks are generated lazily around the camera from a single
//    deterministic classification pass per chunk; chunk meshes are cached, so
//    walking in circles rebuilds nothing.
//  - Each chunk is one InstancedMesh sharing one 4-triangle tuft (two crossed
//    quads) and one alpha-tested tuft texture. Instances are stored in a
//    shuffled order so the low-quality preset can simply draw a fraction of
//    them (mesh.count) instead of running the vertex shader on every tuft.
//  - A vertex shader stochastically thins and collapses instances with
//    distance. No per-frame CPU updates of instance matrices are needed, and
//    the draw distance/density follow the low-quality preset live.
//  - Grass only exists inside green source polygons / raster cells, never in
//    roads, water, parking lots, paved squares, cemeteries, quarries or hard
//    courts.

import * as THREE from "three";
import { pointInPoly, buildPolyIndex } from "../geo.js";
import { mulberry32 } from "./util.js";
import { classifyPitch } from "./pitches.js";
import { makeGrassTuftTexture } from "../textures/index.js";
import { createTimeSlicer } from "../coop.js";

const CELL = 32;
const HALF_DIAG = Math.SQRT2 * CELL * 0.5;
const SAMPLE = 1.0; // classification lattice spacing in metres (CELL / SAMPLE cells per chunk)
const BASE_DENSITY = 2.2; // tufts per m² at peak density (carpet: short + dense)
const MAX_CHUNKS = 110; // cached chunk cap; farthest hidden chunks are disposed first

const FULL = { fadeStart: 14, fadeEnd: 44, density: 1.0 };
const LOW = { fadeStart: 10, fadeEnd: 36, density: 0.45 };

// OSM green polygons that sit on grass (the overlay types drawn by greens.js)
// plus baked meadow/scrub. Lower priority numbers win when polygons overlap.
// `hex` mirrors OVERLAY_GREEN in greens.js: overlay ground is the grass texture
// tinted by that colour, so the tufts get a matching linear tint to keep the
// carpet the same green as the ground under it.
const PARK_TINT = [0.36, 0.52, 0.25];
const _tintBase = new THREE.Color(0x93af86);
const overlayTint = (hex) => {
  const c = new THREE.Color(hex);
  return [
    PARK_TINT[0] * (c.r / _tintBase.r),
    PARK_TINT[1] * (c.g / _tintBase.g),
    PARK_TINT[2] * (c.b / _tintBase.b),
  ];
};
const NEUTRAL_TINT = [1, 1, 1];
const OVERLAY_SOURCE = {
  park: { hex: 0x93af86, mult: 1.0, height: 0.84, lift: 0.13, priority: 0 },
  garden: { hex: 0x9cb58c, mult: 0.95, height: 0.88, lift: 0.13, priority: 0 },
  grass: { hex: 0x9bb48a, mult: 1.0, height: 0.88, lift: 0.13, priority: 0 },
  allotments: { hex: 0x7fa35f, mult: 0.95, height: 0.98, lift: 0.13, priority: 0 },
  orchard: { hex: 0xa6b98c, mult: 0.95, height: 1.02, lift: 0.13, priority: 1 },
  stadium: { hex: 0xa0af9c, mult: 0.9, height: 0.86, lift: 0.13, priority: 1 },
  meadow: { mult: 0.9, height: 1.12, lift: 0.035, priority: 2, tint: NEUTRAL_TINT },
  scrub: { mult: 0.58, height: 1.04, lift: 0.035, priority: 3, tint: NEUTRAL_TINT },
};
for (const e of Object.values(OVERLAY_SOURCE)) {
  if (e.hex !== undefined) e.tint = overlayTint(e.hex);
}

const LCM_GRASS = { mult: 0.78, height: 0.98, lift: 0.035, tint: NEUTRAL_TINT };
const LCM_SCRUB = { mult: 0.42, height: 1.02, lift: 0.035, tint: NEUTRAL_TINT };

function makeTuftGeometry() {
  // One quad; the vertex shader turns each instance around Y to face the
  // camera, so a tuft costs just 2 triangles and never reads as an X from
  // above.
  const pos = [-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0];
  const nor = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0];
  const uv = [0, 0, 1, 0, 0, 1, 1, 1];
  const col = [];
  for (let i = 0; i < 4; i++) {
    const shade = 0.94 + 0.08 * uv[i * 2 + 1];
    col.push(shade, shade, shade);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex([0, 2, 1, 1, 2, 3]);
  geo.computeBoundingSphere();
  return geo;
}

function makeGrassMaterial(texture, uniforms) {
  const mat = new THREE.MeshLambertMaterial({
    map: texture,
    vertexColors: true,
    alphaTest: 0.35,
    side: THREE.DoubleSide,
  });
  mat.alphaToCoverage = true;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
         uniform float uFadeStart;
         uniform float uFadeEnd;
         uniform float uTime;
         varying float vGrassGust;
         varying float vGrassDry;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
         #ifdef USE_INSTANCING
           vec3 grassOrigin = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
           float grassGrain = fract(sin(dot(grassOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453);
           float grassDist = distance(grassOrigin.xz, cameraPosition.xz);
           float grassFade = smoothstep(uFadeStart, uFadeEnd, grassDist);
           float grassKeep = clamp(((1.0 - grassFade) - grassGrain) / 0.24, 0.0, 1.0);
           // Cylindrical billboard: rewrite the quad's width axis in local
           // space so that after instanceScale it faces the camera.
           vec2 grassToCam = cameraPosition.xz - grassOrigin.xz;
           float grassLen = length(grassToCam);
           grassToCam = grassLen > 0.001 ? grassToCam / grassLen : vec2(0.0, -1.0);
           transformed.xz = vec2(grassToCam.y, -grassToCam.x) * position.x;
           // Slowroads-style wind: gust bands travel across the field,
           // bending tuft tops and lightening them at the crest.
           vec2 windDir = normalize(vec2(0.8, 0.35));
           float gustPhase = dot(grassOrigin.xz, windDir) * 0.055 - uTime * 1.15;
           float gust = sin(gustPhase) * 0.5 + sin(gustPhase * 0.37 + 1.7) * 0.5;
           float sway = (0.35 + 0.65 * smoothstep(-0.6, 1.0, gust));
           float bendAmt = position.y * position.y * 0.16 * sway
             * (0.75 + 0.5 * grassGrain);
           transformed.xz += windDir * bendAmt;
           transformed.y -= bendAmt * bendAmt * 0.6;
           vGrassGust = smoothstep(0.1, 1.0, gust) * position.y;
           vGrassDry = 0.0;
           transformed *= grassKeep;
         #endif`,
      );
    // Our normals are authored straight up; stop DoubleSide from flipping
    // them on back faces (which made half the crossed cards render dark).
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying float vGrassGust;\nvarying float vGrassDry;",
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
         diffuseColor.rgb = mix(diffuseColor.rgb,
           diffuseColor.rgb * vec3(1.18, 1.08, 0.72), vGrassDry * 0.45);
         diffuseColor.rgb *= 1.0 + vGrassGust * 0.22;`,
      )
      .replace(
        "#include <normal_fragment_begin>",
        "#include <normal_fragment_begin>\n\tnormal = normalize( vNormal );",
      );
  };
  mat.customProgramCacheKey = () => "cadca-grass-tuft-v6";
  return mat;
}

export async function buildGrass(city, terrain, opts = {}) {
  const {
    lcm = null,
    anisotropy = 8,
    low = false,
    spawn = city.meta?.spawn || city.meta?.lookAt || [0, 0],
    tunnelCutout = null,
    onProgress = null,
  } = opts || {};
  const types = city.meta?.greenTypes || [];

  // ---- collect green sources, exclusions and road/rail/stream corridors
  const grassPolys = [];
  const hardExcl = [];
  const lcmExcl = [];
  for (const g of city.greens || []) {
    const p = g.p;
    if (!p || p.length < 8) continue;
    const t = types[g.k];
    const src = OVERLAY_SOURCE[t];
    if (src) {
      grassPolys.push({
        p,
        mult: src.mult,
        height: src.height,
        lift: src.lift,
        priority: src.priority,
        tint: src.tint,
      });
      continue;
    }
    if (t === "pitch") {
      const surface = String(g.surface || "").toLowerCase();
      const cls = classifyPitch(g);
      const grassy =
        /grass/.test(surface) ||
        (cls.kind === "soccer" && !/artificial|asphalt|clay|concrete/.test(surface));
      if (grassy) {
        grassPolys.push({
          p,
          mult: 0.95,
          height: 0.68,
          lift: 0.19,
          priority: 1,
          tint: overlayTint(cls.color),
        });
      } else hardExcl.push(p);
    } else if (t === "cemetery" || t === "quarry") {
      hardExcl.push(p);
    } else if (t === "forest" || t === "farmland" || t === "landfill") {
      lcmExcl.push(p);
    }
  }
  grassPolys.sort((a, b) => a.priority - b.priority);

  for (const w of city.waters || []) hardExcl.push(w.p || w);
  for (const p of city.parkings || []) hardExcl.push(p.p || p);
  for (const p of city.paved || []) hardExcl.push(p.p || p);

  // Spatial index of road / rail / stream centre lines so tufts don't sprout
  // through asphalt, ballast or open water.
  const LINE_CELL = 48;
  const lineGrid = new Map();
  const addLine = (p, halfW) => {
    const m = halfW + 0.85;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i];
      const az = p[i + 1];
      const bx = p[i + 2];
      const bz = p[i + 3];
      const cx0 = Math.floor((Math.min(ax, bx) - m) / LINE_CELL);
      const cx1 = Math.floor((Math.max(ax, bx) + m) / LINE_CELL);
      const cz0 = Math.floor((Math.min(az, bz) - m) / LINE_CELL);
      const cz1 = Math.floor((Math.max(az, bz) + m) / LINE_CELL);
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
  const classes = city.meta?.roadClasses || [];
  for (const r of city.roads || []) {
    if (r.tu) continue;
    const cls = classes[r.k];
    if (!cls) continue;
    const hw = (r.w || cls.width) / 2;
    addLine(r.p, hw);
    if (r.b > 0) addLine(r.p, hw + 5);
  }
  for (const r of city.rails || []) {
    if (r.tu) continue;
    addLine(r.p, 1.5);
  }
  for (const w of city.waterLines || []) addLine(w.p, Math.max(1.3, w.w || 1.3) / 2);
  const blockedByLine = (x, z) => {
    const arr = lineGrid.get(Math.floor(x / LINE_CELL) + "," + Math.floor(z / LINE_CELL));
    if (!arr) return false;
    for (let i = 0; i < arr.length; i++) {
      const s = arr[i];
      const dx = s.bx - s.ax;
      const dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - s.ax) * dx + (z - s.az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = s.ax + dx * t - x;
      const ez = s.az + dz * t - z;
      if (ex * ex + ez * ez <= s.m * s.m) return true;
    }
    return false;
  };

  const grassIndex = grassPolys.length
    ? buildPolyIndex(grassPolys.map((e) => e.p), 128)
    : null;
  const hardIndex = hardExcl.length ? buildPolyIndex(hardExcl, 200) : null;
  const lcmIndex = lcmExcl.length ? buildPolyIndex(lcmExcl, 200) : null;
  const inside = (index, polys, x, z) => {
    const cand = index && index.candidates(x, z);
    if (!cand) return false;
    for (let q = 0; q < cand.length; q++) {
      const i = cand[q];
      const bb = index.boxes[i];
      if (x < bb.minX || x > bb.maxX || z < bb.minZ || z > bb.maxZ) continue;
      if (pointInPoly(x, z, polys[i])) return true;
    }
    return false;
  };
  const inGrassPoly = (x, z) => {
    const cand = grassIndex && grassIndex.candidates(x, z);
    if (!cand) return null;
    for (let q = 0; q < cand.length; q++) {
      const i = cand[q];
      const bb = grassIndex.boxes[i];
      if (x < bb.minX || x > bb.maxX || z < bb.minZ || z > bb.maxZ) continue;
      if (pointInPoly(x, z, grassPolys[i].p)) return grassPolys[i];
    }
    return null;
  };

  const { nx, nz, x0: tx0, z0: tz0, stepX, stepZ } = terrain;
  const hash2 = (x, z) => {
    const s = Math.sin(x * 12.9898 + z * 78.233 + 4.1) * 43758.5453;
    return s - Math.floor(s);
  };
  // Copernicus land-cover sample: classes 2 (grass) and 3 (scrub). Bilinear
  // weights from the four surrounding raster nodes both soften the 12 m grid
  // boundary and keep the tuft edge inside the dithered ground-colour edge.
  const lcmInfoAt = (x, z) => {
    if (!lcm) return null;
    const gx = (x - tx0) / stepX;
    const gz = (z - tz0) / stepZ;
    if (gx < 0 || gz < 0 || gx > nx - 1.001 || gz > nz - 1.001) return null;
    const ix = gx | 0;
    const iz = gz | 0;
    const ux = gx - ix;
    const uz = gz - iz;
    const k = iz * nx + ix;
    const c00 = lcm[k];
    const c10 = lcm[k + 1];
    const c01 = lcm[k + nx];
    const c11 = lcm[k + nx + 1];
    const w00 = (1 - ux) * (1 - uz);
    const w10 = ux * (1 - uz);
    const w01 = (1 - ux) * uz;
    const w11 = ux * uz;
    let wg = 0;
    let ws = 0;
    if (c00 === 2) wg += w00;
    else if (c00 === 3) ws += w00;
    if (c10 === 2) wg += w10;
    else if (c10 === 3) ws += w10;
    if (c01 === 2) wg += w01;
    else if (c01 === 3) ws += w01;
    if (c11 === 2) wg += w11;
    else if (c11 === 3) ws += w11;
    const wt = wg + ws;
    if (wt <= 0.001) return null;
    if (hash2(x * 0.713, z * 1.137) >= wt) return null;
    return hash2(x * 1.173 + 3.7, z * 0.917 - 2.3) < wg / wt ? LCM_GRASS : LCM_SCRUB;
  };

  const grassAt = (x, z) => {
    if (blockedByLine(x, z)) return null;
    // Terrain inside tunnel cutouts (bores and portal mouths) is discarded by
    // the terrain shader, so grass seeded at that surface height would float
    // in the tunnel opening. Small pad covers the 1 m sample cell + tuft width.
    if (tunnelCutout?.(x, z, terrain.heightAt(x, z), 0.9)) return null;
    if (hardIndex && inside(hardIndex, hardExcl, x, z)) return null;
    const poly = inGrassPoly(x, z);
    if (poly) return poly;
    if (lcmIndex && inside(lcmIndex, lcmExcl, x, z)) return null;
    return lcmInfoAt(x, z);
  };

  // ---- material, geometry and the chunk streaming group
  const tuftGeo = makeTuftGeometry();
  const tuftTex = makeGrassTuftTexture(anisotropy);
  const quality = low ? LOW : FULL;
  const uniforms = {
    uFadeStart: { value: quality.fadeStart },
    uFadeEnd: { value: quality.fadeEnd },
    uTime: { value: 0 },
  };
  let density = quality.density;
  const material = makeGrassMaterial(tuftTex, uniforms);

  const group = new THREE.Group();
  group.name = "grass";
  const chunks = new Map();
  const N = Math.round(CELL / SAMPLE);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let visibleChunks = 0;
  let visibleInstances = 0;
  let builtChunks = 0;


  // Same value-noise the terrain paint uses for dry/lush swathes
  // (terrain.js vnoise), so tufts darken/yellow exactly where the
  // ground under them does instead of floating light-green on top.
  const grassHash2 = (a, b) => {
    let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = Math.imul(h ^ (h >>> 16), 2246822519);
    return ((h ^ (h >>> 13)) >>> 0) * 2.3283064365386963e-10;
  };
  const vnoise = (x, z, size, seed) => {
    const fx = x / size, fz = z / size;
    const ix = Math.floor(fx), iz = Math.floor(fz);
    let tx = fx - ix, tz = fz - iz;
    tx = tx * tx * (3 - 2 * tx); tz = tz * tz * (3 - 2 * tz);
    const sx = ix + seed * 101, sz = iz + seed * 211;
    const h00 = grassHash2(sx, sz), h10 = grassHash2(sx + 1, sz);
    const h01 = grassHash2(sx, sz + 1), h11 = grassHash2(sx + 1, sz + 1);
    const top = h00 + (h10 - h00) * tx;
    const bot = h01 + (h11 - h01) * tx;
    return top + (bot - top) * tz;
  };

  const setEmptyChunk = (key, cx, cz) => {
    chunks.set(key, {
      cx,
      cz,
      mesh: null,
      centerX: (cx + 0.5) * CELL,
      centerZ: (cz + 0.5) * CELL,
      d2: Infinity,
    });
  };

  const densityCount = (total) => Math.max(1, Math.min(total, Math.round(total * density)));

  const buildChunk = (cx, cz) => {
    const key = cx + "," + cz;
    if (chunks.has(key)) return;
    const xStart = cx * CELL;
    const zStart = cz * CELL;
    const seed =
      (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663) ^ 0x5bd1e995) >>> 0;
    const rng = mulberry32(seed);

    // Classify a coarse lattice of the chunk once, then scatter a few tufts
    // per grassy lattice cell. This avoids a polygon test per tuft.
    const infoGrid = new Array(N * N);
    let any = false;
    for (let j = 0; j < N; j++) {
      const sz = zStart + (j + 0.5) * SAMPLE;
      for (let i = 0; i < N; i++) {
        const info = grassAt(xStart + (i + 0.5) * SAMPLE, sz);
        if (info) {
          infoGrid[j * N + i] = info;
          any = true;
        }
      }
    }
    if (!any) {
      setEmptyChunk(key, cx, cz);
      return;
    }

    const counts = new Uint16Array(N * N);
    const order = [];
    let total = 0;
    for (let k = 0; k < infoGrid.length; k++) {
      const info = infoGrid[k];
      if (!info) continue;
      const expected = BASE_DENSITY * info.mult * SAMPLE * SAMPLE;
      let c = Math.floor(expected);
      if (rng() < expected - c) c++;
      if (c > 0) {
        counts[k] = c;
        order.push(k);
        total += c;
      }
    }
    if (!total) {
      setEmptyChunk(key, cx, cz);
      return;
    }

    // Shuffle the occupied cells so the first N instances (mesh.count, used by
    // the low-quality preset) form an even sample of the whole chunk.
    for (let i = order.length - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      const tmp = order[i];
      order[i] = order[j];
      order[j] = tmp;
    }

    const mesh = new THREE.InstancedMesh(tuftGeo, material, total);
    mesh.name = `grass-${cx}-${cz}`;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    let minY = Infinity;
    let maxY = -Infinity;
    let o = 0;
    for (let q = 0; q < order.length; q++) {
      const k = order[q];
      const c = counts[k];
      const info = infoGrid[k];
      const j = (k / N) | 0;
      const i = k - j * N;
      for (let n = 0; n < c; n++) {
        const x = xStart + (i + rng()) * SAMPLE;
        const z = zStart + (j + rng()) * SAMPLE;
        const y = terrain.heightAt(x, z) + info.lift;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        // Carpet: much shorter, wider tufts that overlap into a mat
        // instead of standing up as separate clumps.
        const height = (0.16 + rng() * 0.14) * info.height;
        const width = 0.52 + rng() * 0.26;
        dummy.position.set(x, y, z);
        dummy.scale.set(width, height, width);
        dummy.updateMatrix();
        mesh.setMatrixAt(o, dummy.matrix);

        // Match the terrain paint's dry/lush swathes exactly (same
        // vnoise fields): lush patches darken the tufts, dry patches
        // yellow them, mid-scale noise modulates brightness like the
        // ground's 0.86 + 0.26 * gB term.
        const gA = vnoise(x, z, 260, 3);
        const gB = vnoise(x, z, 85, 18);
        const dryF = Math.max(0, gA - 0.48) * 0.9;
        const lushF = Math.max(0, 0.46 - gA) * 0.8;
        const groundM = 0.86 + 0.26 * gB;
        const bright = (0.9 + rng() * 0.1) * groundM;
        const tint = info.tint;
        color.setRGB(
          bright * tint[0] * (1 + dryF * 0.55 - lushF * 0.35),
          bright * tint[1] * (1 + dryF * 0.28 - lushF * 0.22),
          bright * tint[2] * (1 - dryF * 0.35 - lushF * 0.3),
        );
        mesh.setColorAt(o, color);
        o++;
      }
    }
    mesh.count = densityCount(total);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    const centerY = (minY + maxY) / 2;
    const vertical = (maxY - minY) * 0.5 + 0.85;
    const radius =
      Math.sqrt((CELL * 0.5) ** 2 + (CELL * 0.5) ** 2 + vertical * vertical) + 1.1;
    mesh.boundingSphere = new THREE.Sphere(
      new THREE.Vector3((cx + 0.5) * CELL, centerY, (cz + 0.5) * CELL),
      radius,
    );
    group.add(mesh);
    chunks.set(key, {
      cx,
      cz,
      mesh,
      instances: total,
      drawn: mesh.count,
      centerX: (cx + 0.5) * CELL,
      centerZ: (cz + 0.5) * CELL,
      d2: Infinity,
      visible: true,
    });
    builtChunks++;
  };

  const update = (camPos) => {
    uniforms.uTime.value = performance.now() / 1000;
    if (!group.visible || !camPos) return;
    const px = camPos.x;
    const pz = camPos.z;
    const fadeEnd = uniforms.uFadeEnd.value;
    const showR = fadeEnd + HALF_DIAG + 1.0;
    const showR2 = showR * showR;
    const camCX = Math.floor(px / CELL);
    const camCZ = Math.floor(pz / CELL);
    const span = Math.ceil(showR / CELL) + 1;

    const missing = [];
    for (let dz = -span; dz <= span; dz++) {
      for (let dx = -span; dx <= span; dx++) {
        const cx = camCX + dx;
        const cz = camCZ + dz;
        if (chunks.has(cx + "," + cz)) continue;
        const ccx = (cx + 0.5) * CELL;
        const ccz = (cz + 0.5) * CELL;
        const ddx = ccx - px;
        const ddz = ccz - pz;
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 <= showR2) missing.push({ cx, cz, d2 });
      }
    }
    if (missing.length) {
      missing.sort((a, b) => a.d2 - b.d2);
      const t0 = performance.now();
      let built = 0;
      for (const m of missing) {
        // Spread chunk generation across frames; nearest first so missing
        // grass appears where the camera is looking.
        if (built >= 2 || (built > 0 && performance.now() - t0 > 3.5)) break;
        buildChunk(m.cx, m.cz);
        built++;
      }
    }

    visibleChunks = 0;
    visibleInstances = 0;
    for (const ch of chunks.values()) {
      const dx = ch.centerX - px;
      const dz = ch.centerZ - pz;
      const d2 = dx * dx + dz * dz;
      ch.d2 = d2;
      if (!ch.mesh) continue;
      // Small hysteresis keeps chunks at the fade radius from flickering.
      const limit = ch.mesh.visible ? showR + 3.0 : showR;
      const vis = d2 <= limit * limit;
      if (vis !== ch.mesh.visible) ch.mesh.visible = vis;
      ch.visible = vis;
      if (vis) {
        visibleChunks++;
        visibleInstances += ch.drawn;
      }
    }

    if (chunks.size > MAX_CHUNKS) {
      const far = [];
      for (const [k, ch] of chunks) {
        if (!ch.visible) far.push({ k, d2: ch.d2 });
      }
      far.sort((a, b) => b.d2 - a.d2);
      for (const e of far) {
        if (chunks.size <= MAX_CHUNKS - 20) break;
        const ch = chunks.get(e.k);
        if (ch?.mesh) {
          group.remove(ch.mesh);
          ch.mesh.dispose();
        }
        chunks.delete(e.k);
      }
    }
    group.userData.visibleChunks = visibleChunks;
    group.userData.visibleInstances = visibleInstances;
    group.userData.builtChunks = builtChunks;
  };

  group.userData.update = update;
  group.userData.setQuality = (lowQ) => {
    const q = lowQ ? LOW : FULL;
    // Grass is a full-quality extra only: the low-performance preset skips it
    // completely (no draw calls, no chunks streamed while hidden).
    group.visible = !lowQ;
    uniforms.uFadeStart.value = q.fadeStart;
    uniforms.uFadeEnd.value = q.fadeEnd;
    density = q.density;
    for (const ch of chunks.values()) {
      if (!ch.mesh) continue;
      ch.drawn = densityCount(ch.instances);
      ch.mesh.count = ch.drawn;
    }
    if (lowQ) {
      group.userData.visibleChunks = 0;
      group.userData.visibleInstances = 0;
    }
  };
  group.userData.material = material;
  group.userData.visibleChunks = 0;
  group.userData.visibleInstances = 0;
  group.userData.builtChunks = 0;
  if (low) group.visible = false;

  // Build the initial ring around the spawn point while the loading screen is
  // still up, yielding between chunks so the progress bar keeps animating.
  // In low mode nothing is built until the user switches to full quality.
  if (!low) {
    const fadeEnd = uniforms.uFadeEnd.value;
    const showR = fadeEnd + HALF_DIAG + 1.0;
    const showR2 = showR * showR;
    const camCX = Math.floor(spawn[0] / CELL);
    const camCZ = Math.floor(spawn[1] / CELL);
    const span = Math.ceil(showR / CELL) + 1;
    const initial = [];
    for (let dz = -span; dz <= span; dz++) {
      for (let dx = -span; dx <= span; dx++) {
        const cx = camCX + dx;
        const cz = camCZ + dz;
        const ccx = (cx + 0.5) * CELL;
        const ccz = (cz + 0.5) * CELL;
        const ddx = ccx - spawn[0];
        const ddz = ccz - spawn[1];
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 <= showR2) initial.push({ cx, cz, d2 });
      }
    }
    initial.sort((a, b) => a.d2 - b.d2);
    const slice = createTimeSlicer();
    for (let i = 0; i < initial.length; i++) {
      buildChunk(initial[i].cx, initial[i].cz);
      if (onProgress) onProgress((i + 1) / Math.max(1, initial.length));
      await slice();
    }
    update({ x: spawn[0], y: 0, z: spawn[1] });
  }

  return group;
}
