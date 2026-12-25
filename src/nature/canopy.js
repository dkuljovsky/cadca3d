import * as THREE from "three";
import { ringArea, hash01, towerClearings, inClearing, powerCorridor, inPowerCorridor } from "../geo.js";
import { yieldToBrowser } from "../coop.js";

export async function buildForestCanopy(
  city,
  terrain,
  { onProgress = null, maxDist = 2600, crown = null } = {},
) {
  const types = city.meta.greenTypes || [];
  const clearings = towerClearings(city);
  const corridor = powerCorridor(city);

  // Cooperative building: the canopy covers every forest polygon on a 10 m
  // grid, which is seconds of work. Yield to the browser whenever a slice has
  // run for ~30 ms so the page stays responsive and the loading bar moves.
  // scheduler.yield / setTimeout hand control back without waiting a whole
  // animation frame, so the build barely slows down.
  const totalForest = Math.max(
    1,
    (city.greens || []).reduce(
      (n, g) => n + (types[g.k] === "forest" || types[g.k] === "scrub" ? 1 : 0),
      0,
    ),
  );
  let polygonsDone = 0;
  let lastYield = performance.now();

  const CELL = 14; // 14 m cells: ~half the triangles of 10 m, invisible at 800 m+
  const CHUNK = 512;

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

    // Linear RGB crown albedo. When the near-tree impostors were baked their
    // measured average colour is passed in, so the far canopy matches what
    // the instanced trees actually render as; the small lift compensates for
    // their emissive fill. Fallback values are the old hand-tuned dark greens.
    const crownL = crown ? crown.map((v) => v * (scrub ? 1.05 : 1.15)) : null;
    const dark = crownL
      ? crownL.map((v) => v * 0.38)
      : scrub
        ? [0.045, 0.06, 0.025]
        : [0.025, 0.045, 0.018];
    const light =
      crownL || (scrub ? [0.105, 0.135, 0.055] : [0.065, 0.1, 0.038]);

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

    // Row-wise span fill: intersecting the ring with one horizontal scanline
    // per row is vastly cheaper than a point-in-polygon test per cell (the
    // old way dominated the whole build for large forest polygons).
    const np = p.length / 2;
    let spanXs = null,
      spanPtr = 0,
      spanRow = -1;
    function occupied(ix, iz) {
      if (iz !== spanRow) {
        spanRow = iz;
        spanPtr = 0;
        spanXs = [];
        const zc = (iz + 0.5) * CELL;
        for (let i = 0, j = np - 1; i < np; j = i++) {
          const zi = p[i * 2 + 1],
            zj = p[j * 2 + 1];
          if (zi > zc !== zj > zc) {
            const t = (zc - zj) / (zi - zj);
            spanXs.push(p[j * 2] + (p[i * 2] - p[j * 2]) * t);
          }
        }
        spanXs.sort((a, b) => a - b);
      }
      const xc = (ix + 0.5) * CELL;
      while (spanPtr + 1 < spanXs.length && xc > spanXs[spanPtr + 1])
        spanPtr += 2;
      return (
        spanPtr + 1 < spanXs.length &&
        xc >= spanXs[spanPtr] &&
        xc <= spanXs[spanPtr + 1]
      );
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
      if (performance.now() - lastYield > 30) {
        onProgress?.(Math.min(1, polygonsDone / totalForest));
        await yieldToBrowser();
        lastYield = performance.now();
      }
      for (let ix = x0; ix < x1; ix++) {
        if (!occupied(ix, iz)) continue;

        const cx = (ix + 0.5) * CELL;
        const cz = (iz + 0.5) * CELL;
        if (inClearing(clearings, cx, cz)) continue;
        if (inPowerCorridor(corridor, cx, cz)) continue;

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

        if (performance.now() - lastYield > 30) {
          onProgress?.(Math.min(1, polygonsDone / totalForest));
          await yieldToBrowser();
          lastYield = performance.now();
        }
      }
    }
    polygonsDone++;
    onProgress?.(Math.min(1, polygonsDone / totalForest));
  }

  if (!chunks.size) return null;

  const group = new THREE.Group();
  group.name = "forest-canopy-far";

  // The canopy is the *far* forest representation: it only shows beyond this
  // distance, where the near instanced trees have faded out completely.
  const CANOPY_MIN = 800;
  // ...and only up to this distance: past it the forest is already painted
  // into the terrain vertex colours, so the crown geometry adds nothing but
  // GPU load (this is what crushes frame rate on battery-clocked GPUs).
  let canopyMax = maxDist;

  // Far forest silhouette: Lambert is a fraction of Standard's per-fragment
  // cost, and at these distances the difference is invisible.
  const mat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
    // Crown pyramids are only ever seen from above/outside at range;
    // DoubleSide doubled fragment work for the underside.
    side: THREE.FrontSide,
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
        "#include <common>\nvarying float vCanopyDist;",
      )
      .replace(
        // Hard cutoff instead of a dithered fade: one compare, no noise, and
        // the discard happens before any lighting work.
        "#include <clipping_planes_fragment>",
        `#include <clipping_planes_fragment>
         if (vCanopyDist < ${CANOPY_MIN.toFixed(1)}) discard;`,
      );
  };

  mat.customProgramCacheKey = () => "forest-canopy-distance-fade";

  for (const c of chunks.values()) {
    if (!c.pos.length) continue;
    // Turn the accumulated chunk arrays into GPU-ready geometry in slices so
    // finalisation doesn't become one long blocking task.
    if (performance.now() - lastYield > 20) {
      await yieldToBrowser();
      lastYield = performance.now();
    }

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

  // Hide chunks entirely outside the [CANOPY_MIN, CANOPY_MAX] ring: inside it
  // the shader cuts them out anyway, outside it the painted terrain carries
  // the forest colour. Only the ring around the player is ever submitted.
  group.userData.update = (camera) => {
    const px = camera.position.x,
      py = camera.position.y,
      pz = camera.position.z;
    for (const m of group.children) {
      const c = m.userData.center;
      const dx = c.x - px,
        dy = c.y - py,
        dz = c.z - pz;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      m.visible =
        dist + m.userData.radius > CANOPY_MIN &&
        dist - m.userData.radius < canopyMax;
    }
  };
  // quality toggle: change the far limit without a rebuild
  group.userData.setMaxDist = (v) => {
    canopyMax = v;
  };

  return group;
}
