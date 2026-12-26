// Instanced forest and OSM-point trees: procedural tree geometry, leaf
// textures, placement inside forest/scrub/urban-green polygons, and
// distance-based detail culling.

import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { pointInPoly, ringArea, buildPolyIndex, hash01, towerClearings, inClearing, powerCorridor, inPowerCorridor } from "../geo.js";
import { mulberry32, polyCentroid, insideBuildingFootprint } from "./util.js";

// ------------------------------------------------------------------ trees

const TREE_CLEAR_CELL = 48; // spatial hash cell for roads / rails / streams

function makeLeafTexture(kind = "deciduous") {
  const size = 128;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d", { willReadFrequently: true });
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
      const a = rng() * Math.PI * 2,
        r = 10 + rng() * 28;
      blob(
        64 + Math.cos(a) * r,
        62 + Math.sin(a) * r * 0.8,
        4 + rng() * 7,
        4 + rng() * 7,
        0.18 + rng() * 0.18,
      );
    }
    // edge leaf notches
    ctx.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 28; i++) {
      const a = rng() * Math.PI * 2;
      const rr = 38 + rng() * 12;
      blob(
        64 + Math.cos(a) * rr,
        62 + Math.sin(a) * rr * 0.85,
        3 + rng() * 5,
        3 + rng() * 5,
        0.55,
      );
    }
    ctx.globalCompositeOperation = "source-over";
  } else {
    // conifer: layered triangle-ish silhouette
    const layers = [
      [64, 28, 18, 18],
      [64, 48, 28, 20],
      [64, 72, 38, 24],
      [64, 96, 44, 20],
    ];
    for (const [x, y, rx, ry] of layers) blob(x, y, rx, ry, 0.94);
    ctx.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 26; i++) {
      const y = 20 + rng() * 90;
      const w = 18 + (y - 20) * 0.35;
      const side = rng() > 0.5 ? 1 : -1;
      blob(
        64 + side * (w * (0.5 + rng() * 0.6)),
        y,
        3 + rng() * 5,
        2 + rng() * 4,
        0.6,
      );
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
    ...makeCrossPlanes(0.9, 0.78, 0.56, 2),
    ...makeCrossPlanes(0.52, 0.58, 1.02, 2),
  ]);
  const pineLo = mergeGeometries([
    ...makeCrossPlanes(0.84, 0.72, 0.78, 2),
    ...makeCrossPlanes(0.44, 0.52, 1.16, 2),
  ]);
  // Broadleaved base: 4 planes (8 sides) so it has volume even at distance.
  const deciduousLo = mergeGeometries([
    ...makeCrossPlanes(0.98, 0.8, 0.78, 4),
    ...makeCrossPlanes(0.72, 0.56, 0.56, 2),
  ]);

  // Extra near-only detail (added on top of base).
  const spruceHi = mergeGeometries([
    ...makeCrossPlanes(0.74, 0.58, 0.72, 2),
    ...makeCrossPlanes(0.3, 0.42, 1.2, 1),
  ]);
  const pineHi = mergeGeometries([...makeCrossPlanes(0.66, 0.54, 0.98, 2)]);
  const deciduousHi = mergeGeometries([
    ...makeCrossPlanes(0.84, 0.66, 0.6, 4),
    ...makeCrossPlanes(0.58, 0.5, 1.02, 2),
    ...makeCrossPlanes(0.42, 0.34, 0.92, 2),
  ]);

  // Trunks
  const trunkConifer = new THREE.CylinderGeometry(0.045, 0.11, 0.56, 5, 1);
  trunkConifer.translate(0, 0.24, 0);
  const trunkDeciduous = new THREE.CylinderGeometry(0.06, 0.15, 0.56, 6, 1);
  trunkDeciduous.translate(0, 0.24, 0);

  for (const g of [
    spruceHi,
    pineHi,
    deciduousHi,
    spruceLo,
    pineLo,
    deciduousLo,
    trunkConifer,
    trunkDeciduous,
  ])
    g.computeBoundingSphere();
  return {
    hi: { spruce: spruceHi, pine: pineHi, deciduous: deciduousHi },
    lo: { spruce: spruceLo, pine: pineLo, deciduous: deciduousLo },
    trunkConifer,
    trunkDeciduous,
  };
}

function pickTreeKind(rng, scrub, far) {
  // Kysuce/Cadca: mostly spruce. More deciduous near town / low areas, some pines.
  const r = rng();
  if (scrub) return r < 0.45 ? "deciduous" : r < 0.7 ? "pine" : "spruce";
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
    c.setHSL(
      0.27 + hue * 0.11 + warm,
      0.34 + r * 0.16,
      0.22 + hue * 0.07 + (spring ? 0.045 : 0),
    );
  } else if (kind === "pine") {
    c.setHSL(0.31 + hue * 0.05, 0.26 + r * 0.1, 0.19 + hue * 0.05);
  } else {
    // spruce: deep cool forest green
    c.setHSL(0.33 + hue * 0.05, 0.3 + r * 0.14, 0.15 + hue * 0.05);
  }
  return c;
}

// ------------------------------------------------------------------ impostors
// Baked billboard textures from real tree models (treeImpostors.js). Each
// variant is mapped onto 2-4 crossed planes at almost the same cost as the
// old procedural leaf cards.

function makeImpostorGeometries(v) {
  if (v.loGeo && v.hiGeo) return { lo: v.loGeo, hi: v.hiGeo, flat: v.flatGeo };
  const { side, baseY } = v;
  const planes = (angles) =>
    angles.map((a) => {
      const g = new THREE.PlaneGeometry(side, side);
      g.rotateY(a);
      g.translate(0, baseY + side * 0.5, 0);
      return g;
    });
  // Bushes are seen up close from eye level, so use three crossed planes for
  // a fuller silhouette; trees keep the cheaper two-plane cross.
  const loAngles =
    v.kind === "bush"
      ? [0, Math.PI / 3, (2 * Math.PI) / 3]
      : [0, Math.PI / 2];
  const hiAngles =
    v.kind === "bush"
      ? [Math.PI / 6, Math.PI / 2, (5 * Math.PI) / 6]
      : [Math.PI / 4, (3 * Math.PI) / 4];
  const lo = mergeGeometries(planes(loAngles));
  const hi = mergeGeometries(planes(hiAngles));
  const flat = mergeGeometries(planes([0])); // low-perf single billboard
  for (const g of [lo, hi, flat]) {
    g.computeVertexNormals();
    g.computeBoundingSphere();
  }
  v.loGeo = lo;
  v.hiGeo = hi;
  v.flatGeo = flat;
  return { lo, hi, flat };
}

function makeImpostorMat(v, detail) {
  const key = detail ? "hiMat" : "loMat";
  if (v[key]) return v[key];
  const params = {
    map: v.texture,
    color: 0xffffff,
    // Far crowns: higher alphaTest trims the semi-transparent fringe
    // pixels that dominate overdraw; near crowns keep soft edges.
    alphaTest: detail ? 0.38 : 0.52,
    side: THREE.DoubleSide,
    // Faint self-albedo fill so the shaded crossed plane doesn't go near-black;
    // intensity is driven per time-of-day from main.js. Far LOD skips the
    // emissive texture fetch (flat emissive is indistinguishable at range).
    ...(detail ? { emissiveMap: v.texture } : {}),
    emissive: new THREE.Color(detail ? 0xd2d8cc : 0x39402f),
    emissiveIntensity: 0.24,
  };
  if (detail) {
    params.roughness = 0.97;
    params.metalness = 0;
  }
  // The far LOD covers thousands of instances; Lambert is much cheaper per
  // fragment than Standard and visually indistinguishable on billboards.
  const mat = detail
    ? new THREE.MeshStandardMaterial(params)
    : new THREE.MeshLambertMaterial(params);
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vTreePlaneN;\nvarying vec3 vTreeShadeN;" +
          (detail ? "\nvarying float vTreeDist;" : ""),
      )
      .replace(
        "#include <defaultnormal_vertex>",
        `#include <defaultnormal_vertex>
         vTreePlaneN = normalize(transformedNormal);
         vTreeShadeN = normalize(normalMatrix * vec3(0.0, 1.0, 0.0));`,
      );
    if (detail) {
      shader.vertexShader = shader.vertexShader.replace(
        "#include <worldpos_vertex>",
        "#include <worldpos_vertex>\nvTreeDist = distance(cameraPosition, worldPosition.xyz);",
      );
    }
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vTreePlaneN;\nvarying vec3 vTreeShadeN;" +
          (detail ? "\nvarying float vTreeDist;" : ""),
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
         float treePlaneNdv = abs(dot(normalize(vTreePlaneN), normalize(vViewPosition)));
         if (treePlaneNdv < ${detail ? "0.32" : "0.45"}) discard;
         normal = normalize(vTreeShadeN);
         ${detail ? "if (vTreeDist > 100.0) discard;" : ""}`,
      );
  };
  mat.customProgramCacheKey = () =>
    detail ? "tree-impostor-hi" : "tree-impostor-lo";
  v[key] = mat;
  return mat;
}

// Low-perf tier: one camera-facing plane, higher alpha cutoff, half the
// instances. Attached to crown meshes so the quality toggle can swap.
function makeFlatMat(v) {
  if (v.flatMat) return v.flatMat;
  const mat = new THREE.MeshLambertMaterial({
    map: v.texture,
    alphaTest: 0.6,
    side: THREE.DoubleSide,
    emissive: new THREE.Color(0x39402f),
    emissiveIntensity: 0.24,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
       #ifdef USE_INSTANCING
         vec3 treeOrigin = (modelMatrix * instanceMatrix * vec4(0.0,0.0,0.0,1.0)).xyz;
         vec2 treeToCam = cameraPosition.xz - treeOrigin.xz;
         float treeLen = length(treeToCam);
         treeToCam = treeLen > 0.001 ? treeToCam / treeLen : vec2(0.0, -1.0);
         vec2 treeRight = vec2(treeToCam.y, -treeToCam.x);
         float treeCos = instanceMatrix[0][0];
         float treeSin = instanceMatrix[0][2];
         float treeScale = length(instanceMatrix[0].xyz);
         vec2 want = treeRight * position.x;
         transformed.xz = vec2(
           (want.x * treeCos - want.y * treeSin),
           (want.x * treeSin + want.y * treeCos)) / max(treeScale, 0.001);
       #endif`,
    );
  };
  mat.customProgramCacheKey = () => "tree-flat-low";
  v.flatMat = mat;
  return mat;
}

function attachLowTier(mesh, v) {
  if (!v) return;
  const geos = makeImpostorGeometries(v);
  mesh.userData.fullGeo = mesh.geometry;
  mesh.userData.fullMat = mesh.material;
  mesh.userData.fullCount = mesh.count;
  mesh.userData.flatGeo = geos.flat;
  mesh.userData.flatMat = makeFlatMat(v);
}

export function setTreeLowTier(root, low) {
  if (root?.isGroup) root.userData.lowTier = low;
  root?.traverse?.((o) => {
    if (!o.isInstancedMesh || !o.userData.flatGeo) return;
    o.geometry = low ? o.userData.flatGeo : o.userData.fullGeo;
    o.material = low ? o.userData.flatMat : o.userData.fullMat;
    o.count = low
      ? Math.max(1, Math.floor(o.userData.fullCount / 2))
      : o.userData.fullCount;
  });
}

// Baked textures already carry the species' colour, so only apply subtle
// multiplicative variation instead of the dark HSL colours used for the
// greyscale procedural leaf cards.
function impostorTint(kind, hue, r, spring) {
  const c = new THREE.Color();
  const v = 0.95 + hue * 0.13;
  let rr = v,
    gg = v,
    bb = v;
  if (kind === "deciduous") {
    rr *= 0.96 + r * 0.08;
    bb *= 0.86 + hue * 0.1;
    if (spring) {
      rr *= 1.06;
      gg *= 1.02;
      bb *= 0.84;
    }
  } else if (kind === "pine") {
    rr *= 0.98;
    gg *= 0.99;
    bb *= 0.88;
  } else {
    rr *= 0.95;
    gg *= 0.97;
    bb *= 0.86;
  }
  c.setRGB(rr, gg, bb);
  return c;
}

function addImpostorKind(group, prefix, kind, arr, variants) {
  if (!arr.length || !variants?.length) return 0;
  const n = variants.length;
  const buckets = Array.from({ length: n }, () => []);
  for (const t of arr) {
    let idx = Math.floor(t.hue * n) % n;
    if (idx < 0) idx = 0;
    buckets[idx].push(t);
  }
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let total = 0;
  for (let vi = 0; vi < n; vi++) {
    const list = buckets[vi];
    if (!list.length) continue;
    const v = variants[vi];
    const geos = makeImpostorGeometries(v);
    const foliageLo = new THREE.InstancedMesh(
      geos.lo,
      makeImpostorMat(v, false),
      list.length,
    );
    const foliageHi = new THREE.InstancedMesh(
      geos.hi,
      makeImpostorMat(v, true),
      list.length,
    );
    foliageLo.name = `${prefix}-crowns-${kind}-${vi}-lo`;
    foliageHi.name = `${prefix}-crowns-${kind}-${vi}-hi`;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      dummy.position.set(t.x, t.y - 0.1, t.z);
      dummy.rotation.set(t.leanX, t.rot, t.leanZ);
      dummy.scale.set(t.h * t.wide, t.h * t.tall, t.h * t.wide);
      dummy.updateMatrix();
      foliageLo.setMatrixAt(i, dummy.matrix);
      foliageHi.setMatrixAt(i, dummy.matrix);
      color.copy(impostorTint(kind, t.hue, t.r, t.spring));
      foliageLo.setColorAt(i, color);
      foliageHi.setColorAt(i, color);
    }
    for (const m of [foliageLo, foliageHi]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.computeBoundingSphere();
      m.castShadow = m === foliageHi; // near tier casts, far impostor doesn't
      m.receiveShadow = false; // billboard crowns barely show shadows; skip the per-fragment shadow taps
      m.frustumCulled = true;
    }
    attachLowTier(foliageLo, v);
    attachLowTier(foliageHi, v);
    group.add(foliageLo, foliageHi);
    total += list.length;
  }
  return total;
} // ------------------------------------------------------------------ streaming forest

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
// Forest trees are generated per 250 m chunk around the camera instead of being
// pre-placed over the whole 180 km2 map. That allows a real forest density
// (~180 trees/ha) while only keeping a ~700 m radius resident: roughly 25k
// trees, a few MB of instance data. Each chunk has a cheap impostor LOD and a
// full-detail LOD that only draws within ~100 m.

const TREE_CHUNK = 320; // m, chunk size
const TREE_LOAD_RADIUS = 1400; // m, chunks generated around the camera (shader fade ends at 1120)
const TREE_MAX_DENSITY = 180; // trees per hectare used to size candidate sampling

function makeFoliageMat(kind, detail, leafTex) {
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
        .replace(
          "#include <common>",
          "#include <common>\nvarying float vTreeDist;",
        )
        .replace(
          "#include <worldpos_vertex>",
          `#include <worldpos_vertex>
             vTreeDist = distance(cameraPosition, worldPosition.xyz);`,
        );

      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <common>",
        `#include <common>
             varying float vTreeDist;

             float treeNoise(vec2 p) {
               return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
             }`,
      );

      if (detail) {
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <alphatest_fragment>",
          `#include <alphatest_fragment>
             if (vTreeDist > 145.0) discard;`,
        );
      } else {
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <alphatest_fragment>",
          `#include <alphatest_fragment>
             float treeFade = 1.0 - smoothstep(820.0, 1120.0, vTreeDist);
             if (treeNoise(gl_FragCoord.xy) > treeFade) discard;`,
        );
      }
    };
  }
  return mat;
}

export function buildTrees(city, terrain, opts = {}) {
  const {
    collision = null,
    maxTrees = 180000,
    loadRadius = TREE_LOAD_RADIUS,
    chm = null,
    impostors = null,
    lcm = null,

    tunnelExclusion = null,
  } = typeof opts === "number" ? { maxTrees: opts } : opts || {};
  // both mutable so the quality toggle can resize the streamed ring at runtime
  let ringRadius = loadRadius;
  let keepRadius = Math.max(300, ringRadius - 150);
  const types = city.meta.greenTypes;
  const forests = [];
  const kinds = []; // 1=forest, 0=scrub, 2=urban green, 3=sparse yard / cemetery
  const meadowPolys = []; // open ground: never plant generated trees here
  const pitchPolys = []; // sports pitches: keep clear of trees
  // main church (for the sparse churchyard planting below); landmarks live
  // on buildings as b.lm in current data
  const churchB = (city.buildings || []).find(
    (b) => b.lm?.t === "church" && /Bartolome/.test(b.lm.n || ""),
  );
  const church = churchB
    ? {
        x: churchB.p.filter((_, i) => i % 2 === 0).reduce((a, v) => a + v, 0) /
          (churchB.p.length / 2),
        z: churchB.p.filter((_, i) => i % 2 === 1).reduce((a, v) => a + v, 0) /
          (churchB.p.length / 2),
      }
    : null;
  // Parks/gardens/cemeteries with individually mapped OSM trees get NO
  // procedural planting: the mapped trees are the planting (buildPointTrees
  // renders all of them there). Procedural scatter would double-plant.
  const mappedTreePolys = new Set();
  {
    const parkLike = (city.greens || []).filter((g) =>
      ["park", "garden", "cemetery"].includes(types[g.k]),
    );
    const counts = new Map();
    for (const [x, z] of city.treePoints || []) {
      for (const g of parkLike) {
        // cheap bbox reject via polygon extent cache on the object
        if (!g._bb) {
          let minX = 1e9, minZ = 1e9, maxX = -1e9, maxZ = -1e9;
          for (let i = 0; i + 1 < g.p.length; i += 2) {
            minX = Math.min(minX, g.p[i]); maxX = Math.max(maxX, g.p[i]);
            minZ = Math.min(minZ, g.p[i + 1]); maxZ = Math.max(maxZ, g.p[i + 1]);
          }
          g._bb = [minX, minZ, maxX, maxZ];
        }
        const [minX, minZ, maxX, maxZ] = g._bb;
        if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
        if (pointInPoly(x, z, g.p)) counts.set(g, (counts.get(g) || 0) + 1);
      }
    }
    for (const [g, n] of counts) if (n >= 3) mappedTreePolys.add(g);
  }
  for (const g of city.greens) {
    const t = types[g.k];
    if (t === "forest") {
      forests.push(g.p);
      kinds.push(1);
    } else if (t === "scrub") {
      forests.push(g.p);
      kinds.push(0);
    } else if (t === "meadow") {
      meadowPolys.push(g.p);
    } else if (t === "pitch") {
      pitchPolys.push(g.p);
    }
    // Parks, gardens, orchards and cemeteries keep a sparse, park-like planting.
    else if (
      t === "park" ||
      t === "garden" ||
      t === "orchard" ||
      t === "grass" ||
      t === "cemetery"
    ) {
      let sparseYard = false;
      if (
        church &&
        (t === "park" || t === "grass" || t === "garden" || t === "cemetery")
      ) {
        const [cx, cz] = polyCentroid(g.p);
        if (
          Math.hypot(cx - church.x, cz - church.z) < 60 &&
          Math.abs(ringArea(g.p)) < 12000 &&
          pointInPoly(church.x, church.z, g.p)
        )
          sparseYard = true;
      }
      if (mappedTreePolys.has(g)) continue; // mapped trees only, no scatter
      const isCemetery = t === "cemetery";
      forests.push(g.p);
      kinds.push(sparseYard || isCemetery ? 3 : 2);
    }
  }
  if (!forests.length && !lcm) return null;

  const index = buildPolyIndex(forests, 250);
  // Separate index for meadows: OSM landuse often overlaps (a meadow inside a
  // forest polygon), and a meadow should stay completely open regardless.
  const meadowIndex = meadowPolys.length
    ? buildPolyIndex(meadowPolys, 250)
    : null;
  const inMeadow = (x, z) => {
    const cand = meadowIndex && meadowIndex.candidates(x, z);
    if (!cand) return false;
    for (let q = 0; q < cand.length; q++) {
      const qi = cand[q];
      const bb = meadowIndex.boxes[qi];
      if (x < bb.minX || x > bb.maxX || z < bb.minZ || z > bb.maxZ) continue;
      if (pointInPoly(x, z, meadowPolys[qi])) return true;
    }
    return false;
  };
  const pitchIndex = pitchPolys.length ? buildPolyIndex(pitchPolys, 250) : null;
  const inPitch = (x, z) => {
    const cand = pitchIndex && pitchIndex.candidates(x, z);
    if (!cand) return false;
    for (let q = 0; q < cand.length; q++) {
      const qi = cand[q];
      const bb = pitchIndex.boxes[qi];
      if (x < bb.minX || x > bb.maxX || z < bb.minZ || z > bb.maxZ) continue;
      if (pointInPoly(x, z, pitchPolys[qi])) return true;
    }
    return false;
  };
  const centre = city.meta.lookAt || [0, 0];
  const clearings = towerClearings(city);
  const corridor = powerCorridor(city);

  // ---- Copernicus land-cover (lcm.bin, same grid as the terrain): 0 none / built-up,
  // 1 tree cover, 2 grass, 3 scrub, 4 cropland. It fills in what OSM misses (parks, gardens,
  // tree-lined yards, small woods): where no OSM polygon covers a point the raster decides.
  const lcmAt = lcm
    ? (x, z) => {
        const i = Math.round((x - terrain.x0) / terrain.stepX),
          j = Math.round((z - terrain.z0) / terrain.stepZ);
        if (i < 0 || j < 0 || i >= terrain.nx || j >= terrain.nz) return 0;
        return lcm[j * terrain.nx + i];
      }
    : null;
  const urbanPolys = city.urban || [];
  const urbanIndex = urbanPolys.length ? buildPolyIndex(urbanPolys, 300) : null;
  const inUrban = (x, z) => {
    const cand = urbanIndex && urbanIndex.candidates(x, z);
    if (!cand) return false;
    for (let q = 0; q < cand.length; q++) {
      const qi = cand[q],
        bb = urbanIndex.boxes[qi];
      if (x < bb.minX || x > bb.maxX || z < bb.minZ || z > bb.maxZ) continue;
      if (pointInPoly(x, z, urbanPolys[qi])) return true;
    }
    return false;
  };

  const lineGrid = new Map();
  const addLine = (p, halfW) => {
    const m = halfW + 2.2; // trunk clearance beyond road/path edge
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i],
        az = p[i + 1],
        bx = p[i + 2],
        bz = p[i + 3];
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
    if (r.tu) continue;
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
    const arr = lineGrid.get(
      Math.floor(x / TREE_CLEAR_CELL) + "," + Math.floor(z / TREE_CLEAR_CELL),
    );
    if (!arr) return false;
    for (let i = 0; i < arr.length; i++) {
      const s = arr[i];
      const dx = s.bx - s.ax,
        dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - s.ax) * dx + (z - s.az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = s.ax + dx * t - x,
        ez = s.az + dz * t - z;
      if (ex * ex + ez * ez <= s.m * s.m) return true;
    }
    return false;
  };

  const exclPolys = [];
  // mapped-tree parks: no procedural planting at all (incl. land-cover)
  for (const g of mappedTreePolys) exclPolys.push(g.p);
  for (const w of city.waters) exclPolys.push(w);
  for (const p of city.parkings || []) exclPolys.push(p.p || p);
  for (const p of city.paved || []) exclPolys.push(p.p || p);
  const exclIndex = exclPolys.length ? buildPolyIndex(exclPolys, 200) : null;
  const blockedByPoly = (x, z) => {
    const cand = exclIndex && exclIndex.candidates(x, z);
    if (!cand) return false;
    for (let q = 0; q < cand.length; q++) {
      const pi = cand[q];
      const bb = exclIndex.boxes[pi];
      if (x < bb.minX || x > bb.maxX || z < bb.minZ || z > bb.maxZ) continue;
      if (pointInPoly(x, z, exclPolys[pi])) return true;
    }
    return false;
  };

  const bGrid = collision?.grid || new Map();
  const shapes = collision?.shapes || [];
  const bCell = collision?.cell || 32;
  const blockedByBuilding = (x, z) => {
    const cx = Math.floor(x / bCell),
      cz = Math.floor(z / bCell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = bGrid.get(cx + dx + "," + (cz + dz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const s = shapes[arr[i]];
          // Safe radius around buildings: no trunk within 4 m of a wall,
          // so crowns don't swallow facades.
          const aside = 4.0;
          if (
            x < s.minX - aside ||
            x > s.maxX + aside ||
            z < s.minZ - aside ||
            z > s.maxZ + aside
          )
            continue;
          const diag = aside * 0.7071;
          if (
            insideBuildingFootprint(x, z, s) ||
            insideBuildingFootprint(x + aside, z, s) ||
            insideBuildingFootprint(x - aside, z, s) ||
            insideBuildingFootprint(x, z + aside, s) ||
            insideBuildingFootprint(x, z - aside, s) ||
            insideBuildingFootprint(x + diag, z + diag, s) ||
            insideBuildingFootprint(x - diag, z + diag, s) ||
            insideBuildingFootprint(x + diag, z - diag, s) ||
            insideBuildingFootprint(x - diag, z - diag, s)
          )
            return true;
        }
      }
    }
    return false;
  };

  // Forest stays dense; scrub gets low bushes (not trees); others are sparse.
  // 5 = land-cover tree cover inside town (yards, street greenery), 6 = land-cover grass in town
  // 7 = land-cover tree cover outside urban/forest polygons (yards, roadside, small patches)
  const NON_FOREST_TREE_DENSITY = 10; // trees/ha for land-cover trees outside contiguous forest
  const densityFor = (k) =>
    k === 1
      ? 68
      : k === 0
        ? 72
        : k === 3
          ? 2.5
          : k === 5
            ? 22
            : k === 6
              ? 4
              : k === 7
                ? NON_FOREST_TREE_DENSITY
                : 8;
  const variantsByKind = impostors?.byKind || null;
  const geos = makeTreeGeometries();
  const leafTex = {
    deciduous: makeLeafTexture("deciduous"),
    spruce: makeLeafTexture("spruce"),
    pine: makeLeafTexture("spruce"),
  };

  const group = new THREE.Group();
  group.name = "trees";
  const chunks = new Map();
  let loadedTrees = 0;
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  // Coarse per-chunk vegetation mask. A chunk can only produce trees if some
  // source reaches it: an OSM green polygon that plants trees, land-cover
  // tree cover / scrub, or land-cover grass inside mapped urban ground.
  // Everything else would run ~1800 placement tries to produce nothing, so
  // those chunks are created empty and skipped.
  const vegChunks = new Set();
  const markChunk = (x, z) =>
    vegChunks.add(Math.floor(x / TREE_CHUNK) + "," + Math.floor(z / TREE_CHUNK));
  const markBBox = (minX, minZ, maxX, maxZ) => {
    const cx0 = Math.floor(minX / TREE_CHUNK), cx1 = Math.floor(maxX / TREE_CHUNK);
    const cz0 = Math.floor(minZ / TREE_CHUNK), cz1 = Math.floor(maxZ / TREE_CHUNK);
    for (let cz = cz0; cz <= cz1; cz++)
      for (let cx = cx0; cx <= cx1; cx++) vegChunks.add(cx + "," + cz);
  };
  const PLANTED_TYPES = new Set(["forest", "scrub", "park", "garden", "orchard", "grass", "cemetery"]);
  for (const g of city.greens) {
    if (!PLANTED_TYPES.has(types[g.k])) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const p = g.p;
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] < minX) minX = p[i];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minZ) minZ = p[i + 1];
      if (p[i + 1] > maxZ) maxZ = p[i + 1];
    }
    if (minX <= maxX) markBBox(minX, minZ, maxX, maxZ);
  }
  if (lcm) {
    // lcm 1 = tree cover, 3 = scrub plant directly; 2 = grass only in urban,
    // so urban polygons are marked as a whole (conservative, never misses)
    for (let j = 0; j < terrain.nz; j++) {
      const z = terrain.z0 + j * terrain.stepZ;
      for (let i = 0; i < terrain.nx; i++) {
        const v = lcm[j * terrain.nx + i];
        if (v === 1 || v === 3) markChunk(terrain.x0 + i * terrain.stepX, z);
      }
    }
    for (const p of city.urban || []) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < p.length; i += 2) {
        if (p[i] < minX) minX = p[i];
        if (p[i] > maxX) maxX = p[i];
        if (p[i + 1] < minZ) minZ = p[i + 1];
        if (p[i + 1] > maxZ) maxZ = p[i + 1];
      }
      if (minX <= maxX) markBBox(minX, minZ, maxX, maxZ);
    }
  }

  const buildChunk = (cx, cz) => {
    const key = cx + "," + cz;
    if (!vegChunks.has(key)) {
      // no possible tree source here: keep an empty entry so it isn't retried
      chunks.set(key, { cx, cz, meshes: [], lod: [], count: 0 });
      return;
    }
    const seed = ((cx * 73856093) ^ (cz * 19349663) ^ 0x9e3779b9) >>> 0;
    const rng = mulberry32(seed || 1);
    const lists = { spruce: [], pine: [], deciduous: [], bush: [] };
    const placed = new Map(); // 5 m cells -> accepted points, for min spacing
    const x0 = cx * TREE_CHUNK,
      z0 = cz * TREE_CHUNK;
    const tries = Math.round(
      TREE_MAX_DENSITY * (TREE_CHUNK / 100) * (TREE_CHUNK / 100),
    );
    for (let i = 0; i < tries; i++) {
      const x = x0 + rng() * TREE_CHUNK,
        z = z0 + rng() * TREE_CHUNK;
      const cand = index.candidates(x, z);
      let pi = -1;
      if (cand) {
        for (let q = 0; q < cand.length; q++) {
          const qi = cand[q];
          const bb = index.boxes[qi];
          if (x < bb.minX || x > bb.maxX || z < bb.minZ || z > bb.maxZ)
            continue;
          if (pointInPoly(x, z, forests[qi])) {
            pi = qi;
            break;
          }
        }
      }
      let ki;
      if (pi >= 0) {
        ki = kinds[pi];
        // an OSM forest polygon is coarse: keep the clearings the land-cover raster shows
        if (ki === 1 && lcmAt && lcmAt(x, z) === 2 && rng() < 0.85) continue;
      } else if (lcmAt) {
        const lc = lcmAt(x, z);
        if (lc === 1) {
          if (inUrban(x, z)) {
            ki = 5;
          } else {
            // No OSM forest polygon: only keep full forest density where land cover
            // is contiguously tree-covered. Mixed/built-up areas (yards, roadside)
            // get sparse trees instead of a solid forest.
            let treeN = 0,
              builtN = 0,
              totN = 0;
            for (let dz = -2; dz <= 2; dz++) {
              for (let dx = -2; dx <= 2; dx++) {
                const v = lcmAt(
                  x + dx * terrain.stepX * 2,
                  z + dz * terrain.stepZ * 2,
                );
                totN++;
                if (v === 1) treeN++;
                else if (v === 0) builtN++;
              }
            }
            ki = treeN >= totN * 0.72 && builtN <= totN * 0.1 ? 1 : 7;
          }
        } else if (lc === 3) ki = 0;
        else if (lc === 2 && inUrban(x, z)) ki = 6;
        else continue;
      } else continue;
      // Meadow polygons stay open, but explicit wood/scrub polygons still win.
      if (inMeadow(x, z) && !(pi >= 0 && (kinds[pi] === 1 || kinds[pi] === 0)))
        continue;
      // Football/sports pitches must stay clear.
      if (inPitch(x, z)) continue;
      // Towers (observation + communication) keep a clearing.
      if (inClearing(clearings, x, z)) continue;
      if (inPowerCorridor(corridor, x, z)) continue;
      if (rng() * TREE_MAX_DENSITY >= densityFor(ki)) continue;
      if (blockedByLine(x, z) || blockedByPoly(x, z) || blockedByBuilding(x, z))
        continue;

      const urbanGreen =
        ki === 2 || ki === 3 || ki === 5 || ki === 6 || ki === 7;
      const scrub = ki === 0;
      const dTown = Math.hypot(x - centre[0], z - centre[1]);
      const far = Math.min(1, Math.max(0, (dTown - 1200) / 5200));
      let kind = pickTreeKind(rng, scrub, far);
      if (urbanGreen)
        kind = rng() < 0.82 ? "deciduous" : rng() < 0.5 ? "pine" : "spruce";
      const chmH = chm ? chm.sample(x, z) : 0;
      // Scrub is mostly low bushes, with a few young trees mixed in.
      const scrubTree = scrub && rng() < (chmH > 2.2 ? 0.45 : 0.09);
      const scrubBush = scrub && !scrubTree;
      if (scrubBush) kind = "deciduous"; // tint fallback uses the broadleaf palette
      let h;
      if (scrubBush) {
        // Low rounded bushes / shrubs. The baked impostors already carry the
        // model's natural aspect ratio, so keep the extra scaling mild.
        h = 0.8 + rng() * 0.8;
        if (chmH > 0.8 && chmH < 4)
          h = Math.max(0.8, Math.min(2.0, chmH * (0.65 + rng() * 0.3)));
      } else if (scrubTree) {
        // Small saplings / young trees scattered through the scrub.
        h =
          chmH > 2.2
            ? Math.max(3.0, Math.min(6.5, chmH * (0.8 + rng() * 0.25)))
            : 3.0 + rng() * 2.6;
      } else if (chmH > 2.5) {
        const jitter = 0.82 + rng() * 0.36;
        h = Math.max(3.5, Math.min(42, chmH * jitter));
        if (!urbanGreen && h > 18 && kind === "deciduous" && rng() < 0.35)
          kind = "spruce";
      } else {
        const baseH =
          (kind === "deciduous" ? 8.4 : 10.5) +
          rng() * 6.5 +
          rng() * 4.0;
        h =
          (urbanGreen
            ? Math.min(baseH, 12.5) * (0.78 + rng() * 0.28)
            : baseH * (1 + far * 0.65)) * (kind === "deciduous" ? 0.86 : 1);
      }
      // Shrubs are baked from the summer pack, so never tint them as spring.
      const spring = kind === "deciduous" && rng() > 0.76 && !scrubBush;
      let wide, tall;
      if (scrubBush) {
        wide = 0.9 + rng() * 0.4;
        tall = 0.8 + rng() * 0.2;
      } else if (scrubTree) {
        wide =
          (kind === "deciduous" ? 1.25 : 0.95) * (0.85 + rng() * 0.3);
        tall = kind === "deciduous" ? 0.8 + rng() * 0.2 : 0.95 + rng() * 0.15;
      } else {
        wide =
          (kind === "deciduous" ? 1.55 : 1.08) *
          (0.84 + rng() * 0.42) *
          (0.92 + far * 0.18);
        tall =
          kind === "deciduous" ? 0.8 + rng() * 0.2 : 0.98 + rng() * 0.18;
      }
      if (tunnelExclusion?.(x, z, 6.0)) continue;
      // Minimum spacing: pure random scatter clumps several trees into
      // the same square metre. Bushes may sit closer than trees.
      const minD = scrubBush ? 2.2 : 5.0;
      const gx = Math.floor(x / 5), gz = Math.floor(z / 5);
      let tooClose = false;
      for (let dz = -1; dz <= 1 && !tooClose; dz++)
        for (let dx = -1; dx <= 1 && !tooClose; dx++) {
          const cellPts = placed.get((gx + dx) + "," + (gz + dz));
          if (!cellPts) continue;
          for (const q of cellPts) {
            const ddx = q.x - x, ddz = q.z - z;
            if (ddx * ddx + ddz * ddz < minD * minD) { tooClose = true; break; }
          }
        }
      if (tooClose) continue;
      const pk = gx + "," + gz;
      if (!placed.has(pk)) placed.set(pk, []);
      placed.get(pk).push({ x, z });
      lists[scrubBush ? "bush" : kind].push({
        x,
        y: terrain.heightAt(x, z),
        z,
        h,
        wide,
        tall,
        rot: rng() * Math.PI * 2,
        leanX: (rng() - 0.5) * 0.05,
        leanZ: (rng() - 0.5) * 0.05,
        hue: rng(),
        r: rng(),
        spring,
      });
    }

    const entry = { cx, cz, meshes: [], lod: [], count: 0 };
    for (const kind of ["spruce", "pine", "deciduous", "bush"]) {
      const arr = lists[kind];
      if (!arr.length) continue;
      const renderKind = kind === "bush" ? "deciduous" : kind;
      const variants =
        variantsByKind?.[kind] ||
        (kind === "bush" ? null : variantsByKind?.[renderKind]);

      // Build one or more (variant, instances) batches. Bushes are split over
      // a few species per chunk so a 320 m scrub patch isn't all one clone.
      const batches = [];
      if (variants?.length) {
        const pick = hash01(cx * 91.7 + cz * 311.3 + kind.length * 17.1);
        if (kind === "bush" && variants.length > 1) {
          const n = variants.length;
          const speciesCount = Math.min(3, n);
          const start = Math.floor(pick * n) % n;
          const step = Math.max(1, Math.floor(n / speciesCount));
          const buckets = Array.from({ length: speciesCount }, () => []);
          for (const t of arr) {
            const bi = Math.min(
              speciesCount - 1,
              Math.floor(t.hue * speciesCount),
            );
            buckets[bi].push(t);
          }
          for (let bi = 0; bi < speciesCount; bi++) {
            if (!buckets[bi].length) continue;
            batches.push({
              variant: variants[(start + bi * step) % n],
              list: buckets[bi],
              tag: `v${bi}`,
            });
          }
        } else {
          const v =
            variants[Math.floor(pick * variants.length) % variants.length];
          batches.push({ variant: v, list: arr, tag: "" });
        }
      } else {
        batches.push({ variant: null, list: arr, tag: "" });
      }

      for (const batch of batches) {
        const list = batch.list;
        let loGeo, hiGeo, loMat, hiMat;
        if (batch.variant) {
          const v = batch.variant;
          const g = makeImpostorGeometries(v);
          loGeo = g.lo;
          hiGeo = g.hi;
          loMat = makeImpostorMat(v, false);
          hiMat = makeImpostorMat(v, true);
        } else {
          loGeo = geos.lo[renderKind];
          hiGeo = geos.hi[renderKind];
          loMat = makeFoliageMat(renderKind, false, leafTex);
          hiMat = makeFoliageMat(renderKind, true, leafTex);
        }
        const lo = new THREE.InstancedMesh(loGeo, loMat, list.length);
        lo.name =
          "tree-crowns-" +
          kind +
          (batch.tag ? "-" + batch.tag : "") +
          "-" +
          cx +
          "-" +
          cz +
          "-lo";
        let mnx = Infinity,
          mny = Infinity,
          mnz = Infinity,
          mxx = -Infinity,
          mxy = -Infinity,
          mxz = -Infinity;
        for (let i = 0; i < list.length; i++) {
          const t = list[i];
          dummy.position.set(t.x, t.y - 0.1, t.z);
          dummy.rotation.set(t.leanX, t.rot, t.leanZ);
          dummy.scale.set(t.h * t.wide, t.h * t.tall, t.h * t.wide);
          dummy.updateMatrix();
          lo.setMatrixAt(i, dummy.matrix);
          color.copy(impostorTint(renderKind, t.hue, t.r, t.spring));
          lo.setColorAt(i, color);
          if (t.x < mnx) mnx = t.x;
          if (t.x > mxx) mxx = t.x;
          if (t.z < mnz) mnz = t.z;
          if (t.z > mxz) mxz = t.z;
          if (t.y < mny) mny = t.y;
          if (t.y + t.h * 1.4 > mxy) mxy = t.y + t.h * 1.4;
        }
        lo.instanceMatrix.needsUpdate = true;
        if (lo.instanceColor) lo.instanceColor.needsUpdate = true;
        lo.computeBoundingSphere();
        lo.castShadow = true;
        // Coarse alpha cutoff in the shadow pass: cheaper depth and
        // stabler silhouettes than the beauty material's fringe.
        if (batch.variant) {
          const v = batch.variant;
          v.depthMat ??= new THREE.MeshDepthMaterial({
            depthPacking: THREE.RGBADepthPacking,
            map: v.texture,
            alphaTest: 0.65,
          });
          lo.customDepthMaterial = v.depthMat;
        }
        lo.receiveShadow = false;
        lo.frustumCulled = true;
        if (batch.variant) {
          attachLowTier(lo, batch.variant);
          if (group.userData.lowTier) setTreeLowTier(lo, true);
        }
        group.add(lo);
        entry.meshes.push(lo);
        entry.count += list.length;
        entry.lod.push({
          lo,
          hi: null,
          center: new THREE.Vector3(
            (mnx + mxx) / 2,
            (mny + mxy) / 2,
            (mnz + mxz) / 2,
          ),
          radius: 0.5 * Math.hypot(mxx - mnx, mxy - mny, mxz - mnz) + 2,
        });
      }
    }
    chunks.set(key, entry);
    loadedTrees += entry.count;
  };

  const disposeChunk = (key) => {
    const entry = chunks.get(key);
    if (!entry) return;
    for (const m of entry.meshes) {
      group.remove(m);
      m.dispose();
    }
    chunks.delete(key);
    loadedTrees -= entry.count;
  };

  let lastScan = -Infinity;
  const update = (camera, budgetMs = 5, minIntervalMs = 0) => {
    // per-frame streaming is wasteful: chunk work at a few Hz is invisible
    const nowMs = performance.now();
    if (minIntervalMs && nowMs - lastScan < minIntervalMs) return;
    lastScan = nowMs;
    const px = camera.position.x,
      py = camera.position.y,
      pz = camera.position.z;
    const ccx = Math.floor(px / TREE_CHUNK),
      ccz = Math.floor(pz / TREE_CHUNK);
    for (const [key, entry] of chunks) {
      const ex = (entry.cx + 0.5) * TREE_CHUNK,
        ez = (entry.cz + 0.5) * TREE_CHUNK;
      if (Math.hypot(ex - px, ez - pz) > keepRadius) disposeChunk(key);
    }
    const t0 = performance.now();
    const R = Math.ceil(ringRadius / TREE_CHUNK);
    const missing = [];
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        const cx = ccx + dx,
          cz = ccz + dz;
        if (
          Math.hypot(
            (cx + 0.5) * TREE_CHUNK - px,
            (cz + 0.5) * TREE_CHUNK - pz,
          ) > ringRadius
        )
          continue;
        const key = cx + "," + cz;
        if (!chunks.has(key)) missing.push([dx * dx + dz * dz, cx, cz]);
      }
    }
    if (missing.length) {
      missing.sort((a, b) => a[0] - b[0]);
      for (const [, cx, cz] of missing) {
        if (loadedTrees >= maxTrees) break;
        if (performance.now() - t0 > budgetMs) break;
        buildChunk(cx, cz);
      }
    }
    for (const entry of chunks.values()) {
      for (const l of entry.lod) {
        const dx = l.center.x - px,
          dy = l.center.y - py,
          dz = l.center.z - pz;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - l.radius;
        if (l.hi) l.hi.visible = d < (l.hi.visible ? 140 : 100);
        l.lo.visible = l.hi ? true : d < ringRadius;
        l.lo.castShadow = d < 70 && group.userData.shadows !== false;
      }
    }
    group.userData.count = loadedTrees;
    group.userData.chunks = chunks.size;
  };

  // The spawn ring is streamed in slices by the caller (main.js) so the page
  // stays responsive while the first forests are generated.
  group.userData.update = update;
  group.userData.streaming = true;
  // quality toggle: shrink/grow the resident ring without a rebuild
  group.userData.setLoadRadius = (r) => {
    ringRadius = r;
    keepRadius = Math.max(300, r - 150);
  };
  return group;
}

export function buildPointTrees(city, terrain, opts = {}) {
  const {
    collision = null,
    maxTrees = 15000,
    chm = null,
    impostors = null,

    tunnelExclusion = null,
  } = typeof opts === "number" ? { maxTrees: opts } : opts || {};
  // OSM forest polygons: point trees inside forest stay dense, others are thinned.
  const types = city.meta.greenTypes || [];
  const forestPolys = [];
  for (const g of city.greens || []) {
    if (types[g.k] === "forest") forestPolys.push(g.p);
  }
  const forestIndex = forestPolys.length
    ? buildPolyIndex(forestPolys, 250)
    : null;
  const inForest = (x, z) => {
    const cand = forestIndex && forestIndex.candidates(x, z);
    if (!cand) return false;
    for (let q = 0; q < cand.length; q++) {
      const qi = cand[q];
      const bb = forestIndex.boxes[qi];
      if (x < bb.minX || x > bb.maxX || z < bb.minZ || z > bb.maxZ) continue;
      if (pointInPoly(x, z, forestPolys[qi])) return true;
    }
    return false;
  };

  const pitchPolys = [];
  for (const g of city.greens || []) {
    if (types[g.k] === "pitch") pitchPolys.push(g.p);
  }
  const pitchIndex = pitchPolys.length ? buildPolyIndex(pitchPolys, 250) : null;
  const inPitch = (x, z) => {
    const cand = pitchIndex && pitchIndex.candidates(x, z);
    if (!cand) return false;
    for (let q = 0; q < cand.length; q++) {
      const qi = cand[q];
      const bb = pitchIndex.boxes[qi];
      if (x < bb.minX || x > bb.maxX || z < bb.minZ || z > bb.maxZ) continue;
      if (pointInPoly(x, z, pitchPolys[qi])) return true;
    }
    return false;
  };

  // Park/garden/cemetery trees are individually mapped landmarks (e.g.
  // the park around Kostol sv. Bartolomeja) — never thin those out.
  const parkPolys = [];
  for (const g of city.greens || []) {
    const t = types[g.k];
    if (t === "park" || t === "garden" || t === "cemetery") parkPolys.push(g.p);
  }
  const parkIndex = parkPolys.length ? buildPolyIndex(parkPolys, 250) : null;
  const inPark = (x, z) => {
    const cand = parkIndex && parkIndex.candidates(x, z);
    if (!cand) return false;
    for (let q = 0; q < cand.length; q++) {
      const qi = cand[q];
      const bb = parkIndex.boxes[qi];
      if (x < bb.minX || x > bb.maxX || z < bb.minZ || z > bb.maxZ) continue;
      if (pointInPoly(x, z, parkPolys[qi])) return true;
    }
    return false;
  };

  const pts = [];
  for (const p of city.treePoints || []) {
    if (!p || p.length < 2) continue;
    pts.push([p[0], p[1]]);
  }
  for (const row of city.treeRows || []) {
    const p = row.p || row;
    if (!p || p.length < 4) continue;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i],
        az = p[i + 1],
        bx = p[i + 2],
        bz = p[i + 2 + 1];
      const dx = bx - ax,
        dz = bz - az;
      const len = Math.hypot(dx, dz);
      const steps = Math.max(1, Math.round(len / 7));
      for (let k = 0; k <= steps; k++) {
        const t = steps === 0 ? 0 : k / steps;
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
    const cx = Math.floor(x / bCell),
      cz = Math.floor(z / bCell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = bGrid.get(cx + dx + "," + (cz + dz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const s = shapes[arr[i]];
          const aside = 0.8;
          if (
            x < s.minX - aside ||
            x > s.maxX + aside ||
            z < s.minZ - aside ||
            z > s.maxZ + aside
          )
            continue;
          if (insideBuildingFootprint(x, z, s)) return true;
        }
      }
    }
    return false;
  };

  // Mapped point/row trees must not stand in a road/path either: OSM
  // positions are approximate and tree rows often run along sidewalks.
  const ptClasses = city.meta.roadClasses || [];
  const ptLineGrid = new Map();
  for (const r of city.roads || []) {
    if (r.tu) continue;
    const cls = ptClasses[r.k];
    if (!cls) continue;
    const m = (r.w || cls.width) / 2 + 0.6;
    const p = r.p;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
      const cx0 = Math.floor((Math.min(ax, bx) - m) / TREE_CLEAR_CELL);
      const cx1 = Math.floor((Math.max(ax, bx) + m) / TREE_CLEAR_CELL);
      const cz0 = Math.floor((Math.min(az, bz) - m) / TREE_CLEAR_CELL);
      const cz1 = Math.floor((Math.max(az, bz) + m) / TREE_CLEAR_CELL);
      const seg = { ax, az, bx, bz, m };
      for (let cz = cz0; cz <= cz1; cz++)
        for (let cx = cx0; cx <= cx1; cx++) {
          const k = cx + "," + cz;
          if (!ptLineGrid.has(k)) ptLineGrid.set(k, []);
          ptLineGrid.get(k).push(seg);
        }
    }
  }
  const blockedByRoad = (x, z) => {
    const arr = ptLineGrid.get(
      Math.floor(x / TREE_CLEAR_CELL) + "," + Math.floor(z / TREE_CLEAR_CELL));
    if (!arr) return false;
    for (const s of arr) {
      const dx = s.bx - s.ax, dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - s.ax) * dx + (z - s.az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = s.ax + dx * t - x, ez = s.az + dz * t - z;
      if (ex * ex + ez * ez <= s.m * s.m) return true;
    }
    return false;
  };

  const clearings = towerClearings(city);
  const NON_FOREST_POINT_TREE_KEEP = 0.1;
  const rng = mulberry32(20260519);
  const lists = { spruce: [], pine: [], deciduous: [] };
  for (const p of capped) {
    const x = p[0],
      z = p[1];
    if (inPitch(x, z)) continue;
    if (inClearing(clearings, x, z)) continue;
    if (blockedByBuilding(x, z)) continue;
    if (blockedByRoad(x, z)) continue;
    // OSM point/row trees outside forest polygons render less frequently,
    // except in parks/gardens/cemeteries where every mapped tree counts.
    if (!inForest(x, z) && !inPark(x, z) && rng() >= NON_FOREST_POINT_TREE_KEEP)
      continue;
    const r = rng();
    const kind = r < 0.72 ? "deciduous" : r < 0.88 ? "pine" : "spruce";
    const chmH = chm ? chm.sample(x, z) : 0;
    const h =
      chmH > 2.5
        ? Math.max(3.5, Math.min(42, chmH * (0.85 + rng() * 0.3)))
        : kind === "deciduous"
          ? 7 + rng() * 5
          : 8 + rng() * 5;
    const spring = kind === "deciduous" && rng() > 0.72;
    if (tunnelExclusion?.(x, z, 6.0)) continue;
    lists[kind].push({
      x,
      y: terrain.heightAt(x, z),
      z,
      h,
      wide: (kind === "deciduous" ? 1.25 : 1.0) * (0.85 + rng() * 0.35),
      tall: kind === "deciduous" ? 0.72 + rng() * 0.2 : 0.95 + rng() * 0.18,
      rot: rng() * Math.PI * 2,
      leanX: (rng() - 0.5) * 0.05,
      leanZ: (rng() - 0.5) * 0.05,
      hue: rng(),
      r: rng(),
      spring,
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
    const variants = impostors?.byKind?.[kind];
    if (variants?.length) {
      treeTotal += addImpostorKind(group, "osm-tree", kind, arr, variants);
      return;
    }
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
            .replace(
              "#include <common>",
              "#include <common>\nvarying float vTreeDist;",
            )
            .replace(
              "#include <worldpos_vertex>",
              "#include <worldpos_vertex>\nvTreeDist = distance(cameraPosition, worldPosition.xyz);",
            );
          shader.fragmentShader = shader.fragmentShader
            .replace(
              "#include <common>",
              "#include <common>\nvarying float vTreeDist;",
            )
            .replace(
              "#include <alphatest_fragment>",
              "#include <alphatest_fragment>\nif (vTreeDist > 145.0) discard;",
            );
        };
      }
      return mat;
    };
    const trunkMat = new THREE.MeshStandardMaterial({
      color: kind === "deciduous" ? 0x5a4635 : 0x4a3a2a,
      roughness: 1,
    });
    trunkMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nvarying float vTreeDist;",
        )
        .replace(
          "#include <worldpos_vertex>",
          "#include <worldpos_vertex>\nvTreeDist = distance(cameraPosition, worldPosition.xyz);",
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nvarying float vTreeDist;",
        )
        .replace(
          "#include <dithering_fragment>",
          "#include <dithering_fragment>\nif (vTreeDist > 145.0) discard;",
        );
    };

    const foliageLo = new THREE.InstancedMesh(
      geoLo,
      makeFoliageMat(false),
      arr.length,
    );
    const foliageHi = new THREE.InstancedMesh(
      geoHi,
      makeFoliageMat(true),
      arr.length,
    );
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
      dummy.scale.set(
        t.h * trunkScale,
        t.h * (kind === "deciduous" ? 0.95 : 1),
        t.h * trunkScale,
      );
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      color.setRGB(0.23 + t.r * 0.06, 0.17 + t.r * 0.04, 0.12 + t.r * 0.03);
      trunks.setColorAt(i, color);
    }
    for (const m of [foliageLo, foliageHi, trunks]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.computeBoundingSphere();
      m.castShadow = m !== foliageLo;
      m.receiveShadow = false;
      m.frustumCulled = true;
    }
    group.add(foliageLo, foliageHi, trunks);
    treeTotal += arr.length;
  };

  addKind("spruce", geos.lo.spruce, geos.hi.spruce, geos.trunkConifer, 0.14);
  addKind("pine", geos.lo.pine, geos.hi.pine, geos.trunkConifer, 0.13);
  addKind(
    "deciduous",
    geos.lo.deciduous,
    geos.hi.deciduous,
    geos.trunkDeciduous,
    0.16,
  );

  group.userData.count = treeTotal;
  return group;
}
