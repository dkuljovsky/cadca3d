import * as THREE from "three";
import { ringArea, pointInPoly, hash01 } from "../geo.js";

export function buildForestCanopy(city, terrain) {
  const types = city.meta.greenTypes || [];

  const CELL = 10;
  const CHUNK = 512;
  const TREE_RANGE = 1950;

  const chunks = new Map();

  function rand(x, z) {
    return hash01(x, z);
  }

  function getChunk(x, z) {
    const cx = Math.floor(x / CHUNK);
    const cz = Math.floor(z / CHUNK);
    const key = cx + "," + cz;

    let c = chunks.get(key);

    if (!c) {
      c = {
        cx,
        cz,
        pos: [],
        col: [],
        idx: [],
        corners: new Map(),
      };

      chunks.set(key, c);
    }

    return c;
  }

  function addVertex(c, x, y, z, r, g, b) {
    const i = c.pos.length / 3;

    c.pos.push(x, y, z);
    c.col.push(r, g, b);

    return i;
  }

  // Deterministic irregular grid.
  function corner(ix, iz) {
    return [
      ix * CELL + (rand(ix + 12.3, iz - 7.1) - 0.5) * CELL * 0.42,

      iz * CELL + (rand(ix - 31.7, iz + 18.2) - 0.5) * CELL * 0.42,
    ];
  }

  let polygonId = 0;

  for (const green of city.greens || []) {
    const type = types[green.k];

    if (type !== "forest" && type !== "scrub") continue;

    const p = green.p;

    if (!p || p.length < 6) continue;
    if (Math.abs(ringArea(p)) < 120) continue;

    const id = polygonId++;
    const scrub = type === "scrub";

    // Forest canopy height.
    const baseH = scrub ? 4.5 : 13.5;
    const valleyDepth = scrub ? 1.8 : 4.5;
    const crownHeight = scrub ? 3.0 : 7.5;

    // Linear RGB values: deliberately dark.
    const dark = scrub ? [0.045, 0.06, 0.025] : [0.025, 0.045, 0.018];

    const light = scrub ? [0.105, 0.135, 0.055] : [0.065, 0.1, 0.038];

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < p.length; i += 2) {
      minX = Math.min(minX, p[i]);
      maxX = Math.max(maxX, p[i]);
      minZ = Math.min(minZ, p[i + 1]);
      maxZ = Math.max(maxZ, p[i + 1]);
    }

    const x0 = Math.floor(minX / CELL);
    const x1 = Math.ceil(maxX / CELL);
    const z0 = Math.floor(minZ / CELL);
    const z1 = Math.ceil(maxZ / CELL);

    function occupied(ix, iz) {
      return pointInPoly((ix + 0.5) * CELL, (iz + 0.5) * CELL, p);
    }

    // Shared, dark valleys between crowns.
    function getCorner(c, ix, iz) {
      const key = id + ":" + ix + "," + iz;

      const existing = c.corners.get(key);
      if (existing !== undefined) return existing;

      const [x, z] = corner(ix, iz);

      const n = rand(ix + 41.3, iz - 12.7);
      const n2 = rand(ix - 15.8, iz + 61.2);

      const h = terrain.heightAt(x, z);

      const y = h + baseH - valleyDepth + n * 1.8;

      const k = 0.65 + n2 * 0.35;

      const index = addVertex(
        c,
        x,
        y,
        z,
        dark[0] * k,
        dark[1] * k,
        dark[2] * k,
      );

      c.corners.set(key, index);

      return index;
    }

    for (let iz = z0; iz < z1; iz++) {
      for (let ix = x0; ix < x1; ix++) {
        if (!occupied(ix, iz)) continue;

        const cx = (ix + 0.5) * CELL;
        const cz = (iz + 0.5) * CELL;

        const c = getChunk(cx, cz);

        const a = getCorner(c, ix, iz);
        const b = getCorner(c, ix + 1, iz);
        const d = getCorner(c, ix, iz + 1);
        const e = getCorner(c, ix + 1, iz + 1);

        const n = rand(ix + 9.1, iz - 6.7);
        const n2 = rand(ix - 19.3, iz + 21.4);
        const n3 = rand(ix + 73.2, iz + 42.8);

        // Randomly displaced crown.
        const px = cx + (n - 0.5) * CELL * 0.48;
        const pz = cz + (n2 - 0.5) * CELL * 0.48;

        const py =
          terrain.heightAt(px, pz) + baseH + crownHeight * (0.25 + n3 * 0.75);

        // Subtle variation in crown brightness.
        const k = 0.72 + n2 * 0.38;

        const peak = addVertex(
          c,
          px,
          py,
          pz,
          light[0] * k,
          light[1] * k,
          light[2] * k,
        );

        c.idx.push(a, peak, b, b, peak, e, e, peak, d, d, peak, a);
      }
    }
  }

  if (!chunks.size) return null;

  const group = new THREE.Group();
  group.name = "forest-canopy-far";

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    flatShading: true,
    side: THREE.DoubleSide,
  });

  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying float vCanopyDist;",
      )
      .replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
         vCanopyDist = distance(cameraPosition, worldPosition.xyz);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
         varying float vCanopyDist;

         float canopyNoise(vec2 p) {
           return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
         }`,
      )
      .replace(
        "#include <dithering_fragment>",
        `float canopyFade = smoothstep(820.0, 1120.0, vCanopyDist);
         float canopyNoiseValue = canopyNoise(gl_FragCoord.xy);

         // Complementary to the near-tree fade.
         if (canopyNoiseValue < 1.0 - canopyFade) discard;

         #include <dithering_fragment>`,
      );
  };

  mat.customProgramCacheKey = () => "forest-canopy-distance-fade";

  for (const c of chunks.values()) {
    if (!c.pos.length) continue;

    const geo = new THREE.BufferGeometry();

    geo.setAttribute("position", new THREE.Float32BufferAttribute(c.pos, 3));

    geo.setAttribute("color", new THREE.Float32BufferAttribute(c.col, 3));

    geo.setIndex(c.idx);

    geo.computeVertexNormals();
    geo.computeBoundingSphere();

    const mesh = new THREE.Mesh(geo, mat);

    mesh.castShadow = false;
    mesh.receiveShadow = false;

    mesh.userData.center = new THREE.Vector3(
      (c.cx + 0.5) * CHUNK,
      0,
      (c.cz + 0.5) * CHUNK,
    );

    mesh.userData.radius = (CHUNK * Math.SQRT2) / 2;

    group.add(mesh);
  }

  group.userData.update = () => {
    for (const m of group.children) {
      m.visible = true;
    }
  };

  return group;
}
