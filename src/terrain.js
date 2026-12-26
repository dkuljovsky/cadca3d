// Terrain: bilinear height sampler over the elevation grid downloaded by the
// fetch script, plus vertex-colour painting (forests/fields baked into the ground).

import * as THREE from "three";
import { pointInPoly, polyBBox } from "./geo.js";
import { makeGrassTexture } from "./textures/index.js";
import { createTimeSlicer } from "./coop.js";

export function createTerrain(meta, buffer) {
  const t = meta?.terrain;
  if (
    !t ||
    !Number.isInteger(t.nx) ||
    t.nx < 2 ||
    !Number.isInteger(t.nz) ||
    t.nz < 2 ||
    ![t.x0, t.z0, t.stepX, t.stepZ, t.base, t.scale].every(Number.isFinite) ||
    t.stepX <= 0 ||
    t.stepZ <= 0 ||
    t.scale === 0
  )
    throw new Error("terrain: invalid metadata in city.json");
  const expectedBytes = t.nx * t.nz * 2;
  if (!buffer || buffer.byteLength !== expectedBytes)
    throw new Error(
      `data/terrain.bin: expected ${expectedBytes} bytes for a ${t.nx}x${t.nz} grid, got ${buffer?.byteLength ?? 0} (stale or partial dataset?)`,
    );
  const raw = new Int16Array(buffer);
  const n = t.nx * t.nz;
  const heights = new Float32Array(n);
  let minElev = Infinity,
    maxElev = -Infinity;
  for (let i = 0; i < n; i++) {
    const e = t.base + raw[i] * t.scale;
    heights[i] = e;
    if (e < minElev) minElev = e;
    if (e > maxElev) maxElev = e;
  }
  const { nx, nz, x0, z0, stepX, stepZ } = t;
  const invX = 1 / stepX,
    invZ = 1 / stepZ;

  // Height of the *rendered* terrain surface: the grid cell is split into the
  // same two triangles as buildTerrainMesh (diagonal from b=(+x,0) to c=(0,+z)),
  // so roads, paths and overlays draped with heightAt sit exactly on the mesh
  // instead of floating or sinking where a bilinear patch bulges off the faces.
  // optional road-refined cells (see roads/design.js): fineRef[cell] = 1-based index into fine.H
  let fine = null,
    fineRef = null;
  function setFine(f, ref) {
    fine = f;
    fineRef = ref;
    terrainObj.fine = f;
    terrainObj.fineRef = ref;
  }
  function heightAt(x, z) {
    let fx = (x - x0) * invX;
    let fz = (z - z0) * invZ;
    if (fx < 0) fx = 0;
    else if (fx > nx - 1.001) fx = nx - 1.001;
    if (fz < 0) fz = 0;
    else if (fz > nz - 1.001) fz = nz - 1.001;
    const ix = fx | 0,
      iz = fz | 0;
    let tx = fx - ix,
      tz = fz - iz;
    const i = iz * nx + ix;
    if (fine && fineRef[i]) {
      // road-refined cell: S x S sub-cells with the same diagonal, so the surface equals the coarse one
      // wherever the fine heights were not changed
      const S = fine.S,
        S1 = S + 1,
        base = (fineRef[i] - 1) * S1 * S1,
        H = fine.H;
      let u = tx * S,
        v = tz * S;
      let si = u | 0,
        sj = v | 0;
      if (si > S - 1) si = S - 1;
      if (sj > S - 1) sj = S - 1;
      u -= si;
      v -= sj;
      const k = base + sj * S1 + si;
      const fa = H[k],
        fb = H[k + 1],
        fc = H[k + S1],
        fd = H[k + S1 + 1];
      if (u + v <= 1) return fa + (fb - fa) * u + (fc - fa) * v;
      return fd + (fc - fd) * (1 - u) + (fb - fd) * (1 - v);
    }
    const a = heights[i],
      b = heights[i + 1],
      c = heights[i + nx],
      d = heights[i + nx + 1];
    if (tx + tz <= 1) return a + (b - a) * tx + (c - a) * tz; // triangle a, b, c
    return d + (c - d) * (1 - tx) + (b - d) * (1 - tz); // triangle b, c, d
  }

  function normalAt(x, z, target) {
    const e = 8;
    const hl = heightAt(x - e, z),
      hr = heightAt(x + e, z);
    const hd = heightAt(x, z - e),
      hu = heightAt(x, z + e);
    return target.set(hl - hr, 2 * e, hd - hu).normalize();
  }

  const terrainObj = {
    nx,
    nz,
    x0,
    z0,
    stepX,
    stepZ,
    heights,
    heightAt,
    normalAt,
    setFine,
    fine: null,
    fineRef: null,
    minElev,
    maxElev,
    minX: x0,
    minZ: z0,
    maxX: x0 + (nx - 1) * stepX,
    maxZ: z0 + (nz - 1) * stepZ,
  };
  return terrainObj;
}

// Green types that get baked into the terrain vertex colours (they are big and
// follow the hills, so a flat overlay polygon would cut through the ground).
// Soft, slightly desaturated sage/olive greens for a gentler painted look
// (slowroads-inspired); the old values were much more saturated and dark.
const BAKE = {
  forest: { col: 0x4e6a50, frac: 0.92 },
  farmland: { col: 0xbcb48e, frac: 0.78 },
  meadow: { col: 0x95a982, frac: 0.78 },
  scrub: { col: 0x85967a, frac: 0.78 },
  landfill: { col: 0x8f8578, frac: 0.8 },
  park: { col: 0x93af86, frac: 0.85 }, // terrain paint, no overlay layer
};
export const BAKED_GREEN_TYPES = new Set([
  "forest",
  "farmland",
  "meadow",
  "scrub",
  "landfill",
  "park",
]);

// Rasterise a ring into a grid mask with a scanline fill: one row of edge
// crossings instead of a point-in-polygon test per cell (the per-cell version
// dominated terrain painting for the big land-use polygons). `mark(k)` is
// called for every grid index inside the ring.
function fillRing(nx, nz, X0, Z0, SX, SZ, p, mark) {
  const np = p.length / 2;
  let minZ = Infinity,
    maxZ = -Infinity;
  for (let i = 1; i < p.length; i += 2) {
    if (p[i] < minZ) minZ = p[i];
    if (p[i] > maxZ) maxZ = p[i];
  }
  const j0 = Math.max(0, Math.ceil((minZ - Z0) / SZ));
  const j1 = Math.min(nz - 1, Math.floor((maxZ - Z0) / SZ));
  const xs = [];
  for (let j = j0; j <= j1; j++) {
    const z = Z0 + j * SZ;
    xs.length = 0;
    for (let i = 0, q = np - 1; i < np; q = i++) {
      const zi = p[i * 2 + 1],
        zq = p[q * 2 + 1];
      if (zi > z !== zq > z) {
        const t = (z - zq) / (zi - zq);
        xs.push(p[q * 2] + (p[i * 2] - p[q * 2]) * t);
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const row = j * nx;
    for (let s = 0; s + 1 < xs.length; s += 2) {
      const i0 = Math.max(0, Math.ceil((xs[s] - X0) / SX));
      const i1 = Math.min(nx - 1, Math.floor((xs[s + 1] - X0) / SX));
      for (let i = i0; i <= i1; i++) mark(row + i);
    }
  }
}

// Flatten terrain under pitch polygons to their median height, with a
// one-cell blend at the edge, so level pitch slabs sit on level ground
// instead of terrain poking through (stadium track over the pitch).
export function flattenPitches(terrain, city) {
  const types = city.meta.greenTypes || [];
  const { nx, nz, heights, x0, z0, stepX, stepZ } = terrain;
  for (const g of city.greens || []) {
    if (types[g.k] !== "pitch") continue;
    const hs = [];
    for (let i = 0; i + 1 < g.p.length; i += 2)
      hs.push(terrain.heightAt(g.p[i], g.p[i + 1]));
    if (!hs.length) continue;
    hs.sort((a, b) => a - b);
    const level = hs[Math.floor(hs.length / 2)];
    let minX = 1e9,
      maxX = -1e9,
      minZ = 1e9,
      maxZ = -1e9;
    for (let i = 0; i + 1 < g.p.length; i += 2) {
      minX = Math.min(minX, g.p[i]);
      maxX = Math.max(maxX, g.p[i]);
      minZ = Math.min(minZ, g.p[i + 1]);
      maxZ = Math.max(maxZ, g.p[i + 1]);
    }
    const i0 = Math.max(0, Math.floor((minX - x0) / stepX) - 1);
    const i1 = Math.min(nx - 1, Math.ceil((maxX - x0) / stepX) + 1);
    const j0 = Math.max(0, Math.floor((minZ - z0) / stepZ) - 1);
    const j1 = Math.min(nz - 1, Math.ceil((maxZ - z0) / stepZ) + 1);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const x = x0 + i * stepX,
          z = z0 + j * stepZ;
        // scanline-free point test via fillRing would be overkill per
        // pitch bbox; pitches are small relative to the grid
        let inside = false;
        const p = g.p;
        for (let a = 0, b = p.length - 2; a < p.length; b = a, a += 2) {
          const xi = p[a],
            zi = p[a + 1],
            xj = p[b],
            zj = p[b + 1];
          if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi)
            inside = !inside;
        }
        if (inside) heights[j * nx + i] = level;
      }
  }
}

export async function paintTerrain(terrain, city, opts = {}) {
  const slice = createTimeSlicer();
  const lcm = opts.lcm || null;
  const { nx, nz, heights } = terrain;
  const { x0: X0, z0: Z0, stepX: SX, stepZ: SZ } = terrain;
  const N = nx * nz;
  // Working-space (linear) RGB arrays: doing the per-vertex colour algebra on
  // plain numbers avoids ~8 THREE.Color method calls per vertex.
  const lin = (hex) => {
    const k = new THREE.Color(hex);
    return [k.r, k.g, k.b];
  };
  const LOW = lin(0xa8b895),
    MID = lin(0x93a686),
    HIGH = lin(0x809276),
    ROCK = lin(0x9d998f);
  const DRY = lin(0xbeb68f),
    LUSH = lin(0x8ba57f);
  const PAVE = lin(0xd8d6d0),
    PAVE_WORN = lin(0xc7c4bc),
    BED = lin(0x6d776e);

  const bakeList = [];
  const overlayGreens = [];
  const OVERLAY_TYPES = new Set([
    "park",
    "garden",
    "grass",
    "cemetery",
    "orchard",
    "pitch",
    "meadow_green",
    "common",
    "dog_park",
    "playground",
    "landfill",
  ]);
  for (const g of city.greens) {
    const t = city.meta.greenTypes[g.k];
    const b = BAKE[t];
    if (b)
      bakeList.push({
        p: g.p,
        rgb: lin(b.col),
        frac: b.frac,
        farm: t === "farmland",
        forest: t === "forest",
        landfill: t === "landfill",
      });
    else if (
      t === "garden" ||
      t === "grass" ||
      t === "cemetery" ||
      t === "orchard" ||
      t === "pitch" ||
      t === "landfill"
    )
      overlayGreens.push(g.p);
  }

  const iMin = (x) => Math.max(0, Math.ceil((x - X0) / SX));
  const iMax = (x) => Math.min(nx - 1, Math.floor((x - X0) / SX));
  const jMin = (z) => Math.max(0, Math.ceil((z - Z0) / SZ));
  const jMax = (z) => Math.min(nz - 1, Math.floor((z - Z0) / SZ));

  // ---- baked land-cover masks, rasterised once per polygon straight onto the
  // grid. (Querying a spatial index + point-in-polygon for each of the 1M
  // vertices instead costs seconds at 1024².) The first polygon in OSM/bake
  // order that contains a vertex wins, matching the old per-vertex pass.
  const urbanMask = new Uint8Array(N);
  const urban = city.urban || [];
  for (let ui = 0; ui < urban.length; ui++) {
    fillRing(nx, nz, X0, Z0, SX, SZ, urban[ui], (k) => {
      urbanMask[k] = 1;
    });
    if ((ui & 7) === 7) await slice();
  }
  // Landfill wins over overlapping forest/meadow polygons (first fill wins).
  bakeList.sort((a, b) => (b.landfill ? 1 : 0) - (a.landfill ? 1 : 0));
  const bakeMask = new Int16Array(N);
  for (let pi = 0; pi < bakeList.length; pi++) {
    fillRing(nx, nz, X0, Z0, SX, SZ, bakeList[pi].p, (k) => {
      if (!bakeMask[k]) bakeMask[k] = pi + 1;
    });
    if ((pi & 15) === 15) await slice();
  }
  // Overlay greens (parks/gardens/grass/pitches/cemetery/orchard): keep terrain from
  // being painted as pavement under them so grass reads through.
  const overlayMask = new Uint8Array(N);
  for (let oi = 0; oi < overlayGreens.length; oi++) {
    fillRing(nx, nz, X0, Z0, SX, SZ, overlayGreens[oi], (k) => {
      overlayMask[k] = 1;
    });
    if ((oi & 15) === 15) await slice();
  }

  // River / pond beds: painted silty/muddy so the carved channels read as
  // depth through the semi-transparent water surface.
  const waterMask = new Int16Array(N);
  const waters = city.waters || [];
  for (let wi = 0; wi < waters.length; wi++) {
    fillRing(nx, nz, X0, Z0, SX, SZ, waters[wi], (k) => {
      if (!waterMask[k]) waterMask[k] = wi + 1;
    });
    if ((wi & 3) === 3) await slice();
  }

  // ---- built-up paving: the land between buildings is hard-surfaced, not lawn.
  // Reference = OSM building footprints + OSM built-up landuse polygons: every
  // ground vertex within PAVE_R of a building is paved, but only in/near the
  // city (urban landuse or close to town centre) so remote rural areas stay natural.
  // Smaller mapped green areas (grass, parks, gardens, pitches) are drawn as
  // overlay meshes on top, so real lawns stay green.
  const PAVE_R = 40;
  const PAVE_R_URBAN = 62;
  const center = city.meta?.lookAt || city.meta?.spawn || [0, 0];
  const CITY_PAVE_R2 = 3200 * 3200;
  const bld = city.buildings || [];
  const bldBoxes = new Array(bld.length);
  const T_MAX_X = X0 + (nx - 1) * SX;
  const T_MAX_Z = Z0 + (nz - 1) * SZ;

  const distToBuilding = (x, z, bi, R) => {
    const bb = bldBoxes[bi];
    if (
      x < bb.minX - R ||
      x > bb.maxX + R ||
      z < bb.minZ - R ||
      z > bb.maxZ + R
    )
      return Infinity;
    const p = bld[bi].p;
    if (pointInPoly(x, z, p)) return 0;
    let best = Infinity;
    for (let q = 0, r = p.length - 2; q < p.length; r = q, q += 2) {
      const ax = p[r],
        az = p[r + 1],
        bx = p[q],
        bz = p[q + 1];
      const dx = bx - ax,
        dz = bz - az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + dx * t - x,
        ez = az + dz * t - z;
      const d2 = ex * ex + ez * ez;
      if (d2 < best) best = d2;
    }
    return Math.sqrt(best);
  };

  // Rasterise the paved apron straight onto the terrain grid: for every
  // building, test only the grid vertices inside its bbox + max pave radius.
  // (Testing each grid vertex against all nearby buildings instead is
  // O(vertices × buildings-in-cell) and takes several seconds at 1024².)
  const paveMask = new Float32Array(N);
  const near = [];
  for (let bi = 0; bi < bld.length; bi++) {
    const bb = polyBBox(bld[bi].p);
    bldBoxes[bi] = bb;
    if ((bi & 255) === 255) await slice();
    if (bb.maxX + PAVE_R_URBAN < X0 || bb.minX - PAVE_R_URBAN > T_MAX_X)
      continue;
    if (bb.maxZ + PAVE_R_URBAN < Z0 || bb.minZ - PAVE_R_URBAN > T_MAX_Z)
      continue;
    near.push(bi);
  }
  for (let n = 0; n < near.length; n++) {
    if ((n & 15) === 0) await slice();
    const bi = near[n],
      bb = bldBoxes[bi];
    const i0 = iMin(bb.minX - PAVE_R_URBAN),
      i1 = iMax(bb.maxX + PAVE_R_URBAN);
    const j0 = jMin(bb.minZ - PAVE_R_URBAN),
      j1 = jMax(bb.maxZ + PAVE_R_URBAN);
    for (let j = j0; j <= j1; j++) {
      const z = Z0 + j * SZ;
      const row = j * nx;
      for (let i = i0; i <= i1; i++) {
        const k = row + i;
        if (paveMask[k]) continue;
        if (overlayMask[k]) continue;
        const inUrban = !!urbanMask[k];
        if (!inUrban) {
          const dx = X0 + i * SX - center[0];
          const dz = z - center[1];
          if (dx * dx + dz * dz > CITY_PAVE_R2) continue; // remote: keep natural ground
        }
        const R = inUrban ? PAVE_R_URBAN : PAVE_R;
        if (distToBuilding(X0 + i * SX, z, bi, R) <= R) paveMask[k] = 1;
      }
    }
  }

  // Land-cover raster beats the building apron: OSM misses many parks, lawns and yards, so
  // wherever Copernicus says tree cover / grass / scrub the ground stays natural instead of
  // being paved just because a building is nearby. (Cells classified built-up stay paved.)
  if (lcm) {
    const STEP = 65536;
    for (let k0 = 0; k0 < N; k0 += STEP) {
      const k1 = Math.min(N, k0 + STEP);
      for (let k = k0; k < k1; k++) {
        const lc = lcm[k];
        if (lc >= 1 && lc <= 3) paveMask[k] = 0;
      }
      await slice();
    }
  }

  // Fast deterministic integer lattice hash (0..1) for the terrain colour
  // noise; Math.sin-based hashing ten times per vertex dominated painting.
  const hash2 = (a, b) => {
    let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = Math.imul(h ^ (h >>> 16), 2246822519);
    return ((h ^ (h >>> 13)) >>> 0) * 2.3283064365386963e-10;
  };

  // large-scale meadow variation: lush green vs dry yellow-green patches
  const vnoise = (x, z, size, seed) => {
    const fx = x / size,
      fz = z / size;
    const ix = Math.floor(fx),
      iz = Math.floor(fz);
    let tx = fx - ix,
      tz = fz - iz;
    tx = tx * tx * (3 - 2 * tx);
    tz = tz * tz * (3 - 2 * tz);
    const sx = ix + seed * 101,
      sz = iz + seed * 211;
    const h00 = hash2(sx, sz),
      h10 = hash2(sx + 1, sz);
    const h01 = hash2(sx, sz + 1),
      h11 = hash2(sx + 1, sz + 1);
    const top = h00 + (h10 - h00) * tx;
    const bot = h01 + (h11 - h01) * tx;
    return top + (bot - top) * tz;
  };

  const colors = new Float32Array(N * 3);
  const eMin = terrain.minElev,
    eMax = terrain.maxElev;
  const span = Math.max(1, eMax - eMin);
  const spanBase = eMin + span * 0.18,
    invSpan = 1 / (span * 0.72);

  // Forest interiors: a chamfer distance field from the forest edge lets the
  // floor blend from the dark green rim into brown a few metres in
  // (slowroads-style). Baked into the vertex colours, so it costs nothing at
  // runtime.
  const forestMask = new Uint8Array(N);
  for (let k0 = 0; k0 < N; k0 += 65536) {
    const k1 = Math.min(N, k0 + 65536);
    for (let k = k0; k < k1; k++) {
      const bi = bakeMask[k];
      if (bi && bakeList[bi - 1].forest) forestMask[k] = 1;
    }
    await slice();
  }
  const FAR = 1e6;
  const edgeDist = new Float32Array(N);
  for (let k0 = 0; k0 < N; k0 += 65536) {
    const k1 = Math.min(N, k0 + 65536);
    for (let k = k0; k < k1; k++) edgeDist[k] = forestMask[k] ? FAR : 0;
    await slice();
  }
  const D1 = 1,
    D2 = Math.SQRT2;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      let d = edgeDist[k];
      if (i > 0 && edgeDist[k - 1] + D1 < d) d = edgeDist[k - 1] + D1;
      if (j > 0) {
        if (edgeDist[k - nx] + D1 < d) d = edgeDist[k - nx] + D1;
        if (i > 0 && edgeDist[k - nx - 1] + D2 < d)
          d = edgeDist[k - nx - 1] + D2;
        if (i < nx - 1 && edgeDist[k - nx + 1] + D2 < d)
          d = edgeDist[k - nx + 1] + D2;
      }
      edgeDist[k] = d;
    }
    if ((j & 7) === 7) await slice();
  }
  for (let j = nz - 1; j >= 0; j--) {
    for (let i = nx - 1; i >= 0; i--) {
      const k = j * nx + i;
      let d = edgeDist[k];
      if (i < nx - 1 && edgeDist[k + 1] + D1 < d) d = edgeDist[k + 1] + D1;
      if (j < nz - 1) {
        if (edgeDist[k + nx] + D1 < d) d = edgeDist[k + nx] + D1;
        if (i < nx - 1 && edgeDist[k + nx + 1] + D2 < d)
          d = edgeDist[k + nx + 1] + D2;
        if (i > 0 && edgeDist[k + nx - 1] + D2 < d)
          d = edgeDist[k + nx - 1] + D2;
      }
      edgeDist[k] = d;
    }
    if ((j & 7) === 7) await slice();
  }
  const cellM = (SX + SZ) * 0.5;
  const FOREST_FLOOR = lin(0x565a40); // muted moss-brown floor under the canopy
  const forestBlend = (k) => {
    const t = Math.min(1, Math.max(0, (edgeDist[k] * cellM - 2) / 12));
    return t * t * (3 - 2 * t);
  };

  for (let j = 0; j < nz; j++) {
    const z = Z0 + j * SZ;
    for (let i = 0; i < nx; i++) {
      const x = X0 + i * SX;
      const k = j * nx + i;
      const e = heights[k];
      let t = (e - spanBase) * invSpan;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      let r, g, b;
      if (t < 0.5) {
        const f = t * 2;
        r = LOW[0] + (MID[0] - LOW[0]) * f;
        g = LOW[1] + (MID[1] - LOW[1]) * f;
        b = LOW[2] + (MID[2] - LOW[2]) * f;
      } else {
        const f = (t - 0.5) * 2;
        r = MID[0] + (HIGH[0] - MID[0]) * f;
        g = MID[1] + (HIGH[1] - MID[1]) * f;
        b = MID[2] + (HIGH[2] - MID[2]) * f;
      }
      // bare summits
      if (t > 0.82) {
        const f = ((t - 0.82) / 0.18) * 0.45;
        r += (ROCK[0] - r) * f;
        g += (ROCK[1] - g) * f;
        b += (ROCK[2] - b) * f;
      }

      const n1 = hash2(i, j);
      const n2 = hash2(i + 517, j + 263);
      const shade = 0.94 + 0.12 * n1;
      r *= shade;
      g *= shade;
      b *= shade;

      // patchy grass: broad dry / lush / shaded swathes (ignored on rock)
      const gA = vnoise(x, z, 260, 3);
      const gB = vnoise(x, z, 85, 18);
      const gu = (t - 0.72) / 0.2;
      const grassy = 1 - (gu < 0 ? 0 : gu > 1 ? 1 : gu);
      if (grassy > 0) {
        let f = (gA > 0.48 ? gA - 0.48 : 0) * 0.9 * grassy;
        r += (DRY[0] - r) * f;
        g += (DRY[1] - g) * f;
        b += (DRY[2] - b) * f;
        f = (gA < 0.46 ? 0.46 - gA : 0) * 0.8 * grassy;
        r += (LUSH[0] - r) * f;
        g += (LUSH[1] - g) * f;
        b += (LUSH[2] - b) * f;
        const m =
          (0.9 + 0.2 * (gB - 0.5) + 0.1) * (1 - grassy) +
          grassy * (0.86 + 0.26 * gB);
        r *= m;
        g *= m;
        b *= m;
      }

      // Urban fabric defaults to paving, but land-cover green inside urban
      // polygons (tree cover, grass, scrub) must stay natural so we don't
      // scatter trees over concrete.
      if (urbanMask[k] && !(lcm && lcm[k] >= 1 && lcm[k] <= 3)) paveMask[k] = 1;
      // urban paving replaces the grass between buildings
      if (paveMask[k]) {
        const f = 0.25 + 0.5 * n2;
        r = PAVE[0] + (PAVE_WORN[0] - PAVE[0]) * f;
        g = PAVE[1] + (PAVE_WORN[1] - PAVE[1]) * f;
        b = PAVE[2] + (PAVE_WORN[2] - PAVE[2]) * f;
        const m = 0.93 + 0.12 * n1;
        r *= m;
        g *= m;
        b *= m;
      }

      // baked green areas (forest, farmland, meadow, scrub)
      const bi = bakeMask[k];
      if (bi) {
        const entry = bakeList[bi - 1];
        let fr = entry.rgb[0],
          fg = entry.rgb[1],
          fb = entry.rgb[2];
        if (entry.forest) {
          // dark green rim blending into the brown floor a few metres in
          const t = forestBlend(k) * 0.72;
          fr += (FOREST_FLOOR[0] - fr) * t;
          fg += (FOREST_FLOOR[1] - fg) * t;
          fb += (FOREST_FLOOR[2] - fb) * t;
        }
        const f = entry.frac;
        r += (fr - r) * f;
        g += (fg - g) * f;
        b += (fb - b) * f;
        const m = 0.92 + 0.16 * n2;
        r *= m;
        g *= m;
        b *= m;
      }

      // Land-cover raster (Copernicus/LCM): force green where the source says green.
      // Skip urban paved fabric (roads/yards inside mapped urban areas) so the city
      // stays readable, and skip mapped forest: OSM already places it, and the
      // override would wipe the forest-floor shading baked above.
      const inForest = bi && bakeList[bi - 1].forest;
      if (
        lcm &&
        !paveMask[k] &&
        !inForest &&
        !(bi && bakeList[bi - 1].landfill)
      ) {
        const lc = lcm[k];
        if (lc) {
          let lr, lg, lb, lf;
          if (lc === 1) {
            lr = 0.28;
            lg = 0.4;
            lb = 0.27;
            lf = 0.92;
          } // forest
          else if (lc === 2) {
            lr = 0.55;
            lg = 0.64;
            lb = 0.45;
            lf = 0.88;
          } // grass
          else if (lc === 3) {
            lr = 0.5;
            lg = 0.57;
            lb = 0.42;
            lf = 0.85;
          } // scrub
          else {
            lr = 0.7;
            lg = 0.64;
            lb = 0.48;
            lf = 0.82;
          } // farmland
          r += (lr - r) * lf;
          g += (lg - g) * lf;
          b += (lb - b) * lf;
          const m = 0.93 + 0.14 * n2;
          r *= m;
          g *= m;
          b *= m;
        }
      }

      // dark riverbed under water polygons
      const wi = waterMask[k];
      if (wi) {
        r += (BED[0] - r) * 0.82;
        g += (BED[1] - g) * 0.82;
        b += (BED[2] - b) * 0.82;
        const m = 0.85 + 0.3 * n2;
        r *= m;
        g *= m;
        b *= m;
      }

      const o = k * 3;
      colors[o] = r;
      colors[o + 1] = g;
      colors[o + 2] = b;
    }
    if ((j & 7) === 7) await slice();
  }

  // Farmland mask for the ground shader: blends the field detail map in on
  // top of the generic grass grain. The forest mask carries the same
  // edge→interior blend used for the floor colour, so the litter texture only
  // takes over inside the woods.
  const farmMask = new Float32Array(N);
  const forestMaskOut = new Float32Array(N);
  const landfillMask = new Float32Array(N);
  for (let k0 = 0; k0 < N; k0 += 65536) {
    const k1 = Math.min(N, k0 + 65536);
    for (let k = k0; k < k1; k++) {
      const bi = bakeMask[k];
      if (!bi) continue;
      if (bakeList[bi - 1].farm) farmMask[k] = 1;
      else if (bakeList[bi - 1].forest) forestMaskOut[k] = forestBlend(k);
      else if (bakeList[bi - 1].landfill) landfillMask[k] = 1;
    }
    await slice();
  }
  return {
    colors,
    pave: paveMask,
    farm: farmMask,
    forest: forestMaskOut,
    landfill: landfillMask,
  };
}

export async function buildTerrainMesh(
  terrain,
  colors,
  pave = null,
  farm = null,
  forest = null,
  landfill = null,
) {
  const slice = createTimeSlicer();
  const { nx, nz, heights, x0, z0, stepX, stepZ } = terrain;
  const count = nx * nz;
  const pos = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const UV_SCALE = 1 / 9; // detail texture tiles every 9 m
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const x = x0 + i * stepX,
        z = z0 + j * stepZ;
      pos[k * 3] = x;
      pos[k * 3 + 1] = heights[k];
      pos[k * 3 + 2] = z;
      uv[k * 2] = x * UV_SCALE;
      uv[k * 2 + 1] = z * UV_SCALE;
    }
    if ((j & 7) === 7) await slice();
  }
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let p = 0;
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i,
        b = a + 1,
        c = a + nx,
        d = c + 1;
      idx[p++] = a;
      idx[p++] = c;
      idx[p++] = b;
      idx[p++] = b;
      idx[p++] = c;
      idx[p++] = d;
    }
    if ((j & 7) === 7) await slice();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute(
    "aPave",
    new THREE.BufferAttribute(pave || new Float32Array(count), 1),
  );
  geo.setAttribute(
    "aFarm",
    new THREE.BufferAttribute(farm || new Float32Array(count), 1),
  );
  geo.setAttribute(
    "aForest",
    new THREE.BufferAttribute(forest || new Float32Array(count), 1),
  );
  geo.setAttribute(
    "aLfill",
    new THREE.BufferAttribute(landfill || new Float32Array(count), 1),
  );
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  await computeIndexedNormals(geo, pos, count, idx, slice);
  if (terrain.fine && terrain.fineRef)
    await addFineCells(
      geo,
      terrain,
      colors,
      pave,
      farm,
      forest,
      idx,
      UV_SCALE,
      slice,
    );
  // Each chunk gets explicit bounds below, so the full mesh never needs a
  // bounding sphere computed over every vertex.

  const grassTex = await makeGrassTexture(8);
  grassTex.repeat.set(1, 1); // UVs already in world-scale units
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    map: grassTex,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute float aPave;\nvarying float vPave;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvPave = aPave;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vPave;")
      .replace(
        "#include <map_fragment>",
        `#ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D(map, vMapUv);
          // Reduce grass detail on paved/urban terrain, keep it on natural ground.
          float grassMix = mix(1.0, 0.35, clamp(vPave, 0.0, 1.0));
          sampledDiffuseColor.rgb = mix(vec3(0.82), sampledDiffuseColor.rgb, grassMix);
          diffuseColor *= sampledDiffuseColor;
        #endif`,
      );
  };
  mat.customProgramCacheKey = () => "terrain-grass-detail";
  // Split the finished terrain into spatial chunks while sharing the same
  // vertex buffers. Each chunk gets its own index buffer and tight bounds, so
  // Three.js can frustum-cull terrain outside the camera view. This preserves
  // the exact original surface, including road-refined cells and vertex paint.
  const group = new THREE.Group();
  group.name = "terrain";
  // Keep the material accessible to the scene setup (which adds the detail maps).
  group.material = mat;

  const CHUNK_CELLS = 128;
  const cols = Math.ceil((nx - 1) / CHUNK_CELLS);
  const rows = Math.ceil((nz - 1) / CHUNK_CELLS);
  const chunkCount = cols * rows;
  const posAttr = geo.getAttribute("position");
  const indexAttr = geo.getIndex();
  const indices = indexAttr.array;
  const positions = posAttr.array;
  const counts = new Uint32Array(chunkCount);

  const chunkForTriangle = (a, b, c) => {
    const x = (positions[a * 3] + positions[b * 3] + positions[c * 3]) / 3;
    const z =
      (positions[a * 3 + 2] + positions[b * 3 + 2] + positions[c * 3 + 2]) / 3;
    const cx = Math.max(
      0,
      Math.min(cols - 1, Math.floor((x - x0) / (stepX * CHUNK_CELLS))),
    );
    const cz = Math.max(
      0,
      Math.min(rows - 1, Math.floor((z - z0) / (stepZ * CHUNK_CELLS))),
    );
    return cz * cols + cx;
  };

  // First pass: count indices per chunk, allowing compact typed index buffers.
  let passTris = 0;
  for (let p = 0; p < indices.length; p += 3) {
    const ci = chunkForTriangle(indices[p], indices[p + 1], indices[p + 2]);
    counts[ci] += 3;
    if ((++passTris & 4095) === 0) await slice();
  }

  const chunkIndices = new Array(chunkCount);
  const cursors = new Uint32Array(chunkCount);
  for (let i = 0; i < chunkCount; i++)
    chunkIndices[i] = new Uint32Array(counts[i]);

  // Second pass: distribute triangles. No vertices are rebuilt or altered.
  passTris = 0;
  for (let p = 0; p < indices.length; p += 3) {
    const a = indices[p],
      b = indices[p + 1],
      c = indices[p + 2];
    const ci = chunkForTriangle(a, b, c);
    const out = chunkIndices[ci];
    let q = cursors[ci];
    out[q++] = a;
    out[q++] = b;
    out[q++] = c;
    cursors[ci] = q;
    if ((++passTris & 4095) === 0) await slice();
  }

  const sharedAttributes = {};
  for (const name of Object.keys(geo.attributes))
    sharedAttributes[name] = geo.getAttribute(name);

  let nonEmptyChunks = 0;
  for (let cz = 0; cz < rows; cz++) {
    for (let cx = 0; cx < cols; cx++) {
      const ci = cz * cols + cx;
      if (!counts[ci]) continue;
      await slice();
      const xMin = x0 + cx * CHUNK_CELLS * stepX;
      const xMax = x0 + Math.min(nx - 1, (cx + 1) * CHUNK_CELLS) * stepX;
      const zMin = z0 + cz * CHUNK_CELLS * stepZ;
      const zMax = z0 + Math.min(nz - 1, (cz + 1) * CHUNK_CELLS) * stepZ;
      let yMin = Infinity,
        yMax = -Infinity;
      const chunkIndex = chunkIndices[ci];
      for (let k = 0; k < chunkIndex.length; k++) {
        const y = positions[chunkIndex[k] * 3 + 1];
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;
      }

      const chunkGeo = new THREE.BufferGeometry();
      for (const [name, attr] of Object.entries(sharedAttributes))
        chunkGeo.setAttribute(name, attr);
      chunkGeo.setIndex(new THREE.BufferAttribute(chunkIndex, 1));
      const center = new THREE.Vector3(
        (xMin + xMax) * 0.5,
        (yMin + yMax) * 0.5,
        (zMin + zMax) * 0.5,
      );
      const radius = Math.sqrt(
        ((xMax - xMin) * 0.5) ** 2 +
          ((yMax - yMin) * 0.5) ** 2 +
          ((zMax - zMin) * 0.5) ** 2,
      );
      chunkGeo.boundingSphere = new THREE.Sphere(center, radius);
      chunkGeo.boundingBox = new THREE.Box3(
        new THREE.Vector3(xMin, yMin, zMin),
        new THREE.Vector3(xMax, yMax, zMax),
      );

      const mesh = new THREE.Mesh(chunkGeo, mat);
      mesh.receiveShadow = true;
      mesh.name = `terrain-${cx}-${cz}`;
      mesh.userData.terrainChunk = { x: cx, z: cz, indices: counts[ci] };
      // Coarse LOD index: stride-4 grid over this chunk (~1/16 the
      // triangles). Road-refined fine cells are dropped at range,
      // where they are sub-pixel anyway.
      {
        const stride = 4;
        const i0 = cx * CHUNK_CELLS,
          i1 = Math.min(nx - 1, (cx + 1) * CHUNK_CELLS);
        const j0 = cz * CHUNK_CELLS,
          j1 = Math.min(nz - 1, (cz + 1) * CHUNK_CELLS);
        const coarse = [];
        for (let j = j0; j < j1; j += stride) {
          const jj = Math.min(j + stride, j1);
          for (let i = i0; i < i1; i += stride) {
            const ii = Math.min(i + stride, i1);
            const a = j * nx + i,
              b = j * nx + ii,
              c2 = jj * nx + i,
              d = jj * nx + ii;
            coarse.push(a, c2, b, b, c2, d);
          }
        }
        mesh.userData.fullIndex = chunkGeo.getIndex();
        mesh.userData.coarseIndex = new THREE.BufferAttribute(
          new Uint32Array(coarse),
          1,
        );
        mesh.userData.center = center;
        mesh.userData.coarse = false;
      }
      group.add(mesh);
      nonEmptyChunks++;
    }
  }

  // Distance LOD: chunks whose centre is >1.8 km away swap to the
  // coarse index (hysteresis 200 m). Most of the 3.9M terrain tris
  // live in distant chunks; this cuts them by ~16x at range.
  group.userData.update = (camPos) => {
    for (const mesh of group.children) {
      const c = mesh.userData.center;
      if (!c) continue;
      const d = Math.hypot(c.x - camPos.x, c.z - camPos.z);
      const wantCoarse = mesh.userData.coarse ? d > 1600 : d > 1800;
      if (wantCoarse !== mesh.userData.coarse) {
        mesh.userData.coarse = wantCoarse;
        mesh.geometry.setIndex(
          wantCoarse ? mesh.userData.coarseIndex : mesh.userData.fullIndex,
        );
      }
    }
  };
  group.userData.chunkCount = nonEmptyChunks;
  group.userData.chunkCells = CHUNK_CELLS;
  group.userData.vertexCount = posAttr.count;
  group.userData.triangleCount = indices.length / 3;
  return group;
}

// Cooperative equivalent of BufferGeometry.computeVertexNormals for indexed
// geometry: same face-normal accumulation and normalization, but split into
// time slices so the 1024² terrain doesn't block the main thread for ~0.3 s.
async function computeIndexedNormals(geo, pos, count, idx, slice) {
  const nor = new Float32Array(count * 3);
  const triCount = idx.length / 3;
  const TRI_CHUNK = 8192;
  for (let t0 = 0; t0 < triCount; t0 += TRI_CHUNK) {
    const t1 = Math.min(triCount, t0 + TRI_CHUNK);
    for (let t = t0; t < t1; t++) {
      const a = idx[t * 3] * 3,
        b = idx[t * 3 + 1] * 3,
        c = idx[t * 3 + 2] * 3;
      const cbx = pos[c] - pos[b],
        cby = pos[c + 1] - pos[b + 1],
        cbz = pos[c + 2] - pos[b + 2];
      const abx = pos[a] - pos[b],
        aby = pos[a + 1] - pos[b + 1],
        abz = pos[a + 2] - pos[b + 2];
      // cb × ab, matching Vector3.cross(cb, ab) in three.js.
      const nx = cby * abz - cbz * aby;
      const ny = cbz * abx - cbx * abz;
      const nz = cbx * aby - cby * abx;
      nor[a] += nx;
      nor[a + 1] += ny;
      nor[a + 2] += nz;
      nor[b] += nx;
      nor[b + 1] += ny;
      nor[b + 2] += nz;
      nor[c] += nx;
      nor[c + 1] += ny;
      nor[c + 2] += nz;
    }
    await slice();
  }
  for (let i0 = 0; i0 < count; i0 += 16384) {
    const i1 = Math.min(count, i0 + 16384);
    for (let i = i0; i < i1; i++) {
      const o = i * 3;
      const x = nor[o],
        y = nor[o + 1],
        z = nor[o + 2];
      const s = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
      nor[o] = x * s;
      nor[o + 1] = y * s;
      nor[o + 2] = z * s;
    }
    await slice();
  }
  geo.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
}

// Road-refined cells (terrain.fine, built by roads/design.js): the coarse triangles of these cells are
// dropped and replaced by S x S sub-cells that follow the road. Border vertices lie exactly on the
// coarse cell edges, so the mesh stays watertight. Attributes are interpolated from the coarse nodes;
// normals come from the surface itself so the seams don't show.
async function addFineCells(
  geo,
  terrain,
  colors,
  pave,
  farm,
  forest,
  idx,
  UV_SCALE,
  slice,
) {
  const { nx, nz, x0, z0, stepX, stepZ, fine, fineRef, heights } = terrain;
  const S = fine.S,
    S1 = S + 1,
    nCells = fine.n;
  const nV = nCells * S1 * S1;
  const pos0 = geo.getAttribute("position"),
    nor0 = geo.getAttribute("normal"),
    uv0 = geo.getAttribute("uv");
  const n0 = pos0.count;
  const pos = new Float32Array((n0 + nV) * 3),
    nor = new Float32Array((n0 + nV) * 3),
    uv = new Float32Array((n0 + nV) * 2);
  const col = new Float32Array((n0 + nV) * 3),
    aP = new Float32Array(n0 + nV),
    aF = new Float32Array(n0 + nV),
    aR = new Float32Array(n0 + nV);
  await slice();
  // Copy the existing coarse attributes one buffer at a time (~120 MB total)
  // so the copies are split across slices instead of one blocking task.
  pos.set(pos0.array);
  await slice();
  nor.set(nor0.array);
  await slice();
  uv.set(uv0.array);
  await slice();
  col.set(colors);
  await slice();
  if (pave) {
    aP.set(pave);
    await slice();
  }
  if (farm) {
    aF.set(farm);
    await slice();
  }
  if (forest) {
    aR.set(forest);
    await slice();
  }
  // Preallocate the index buffer: pouring ~10M indices through a plain JS
  // array and copying it to a typed array at the end was a ~0.4 s blocking
  // task by itself.
  const totalCells = (nx - 1) * (nz - 1);
  const newIdx = new Uint32Array((totalCells - nCells + nCells * S * S) * 6);
  let ip = 0;
  const e = 2.5;
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const k = j * nx + i,
        r = fineRef[k];
      const a = k,
        b = k + 1,
        c = k + nx,
        d = c + 1;
      if (!r) {
        newIdx[ip++] = a;
        newIdx[ip++] = c;
        newIdx[ip++] = b;
        newIdx[ip++] = b;
        newIdx[ip++] = c;
        newIdx[ip++] = d;
        continue;
      }
      const base = n0 + (r - 1) * S1 * S1;
      for (let sj = 0; sj <= S; sj++)
        for (let si = 0; si <= S; si++) {
          const tx = si / S,
            tz = sj / S,
            v = base + sj * S1 + si;
          const x = x0 + (i + tx) * stepX,
            z = z0 + (j + tz) * stepZ;
          pos[v * 3] = x;
          pos[v * 3 + 1] = fine.H[(r - 1) * S1 * S1 + sj * S1 + si];
          pos[v * 3 + 2] = z;
          uv[v * 2] = x * UV_SCALE;
          uv[v * 2 + 1] = z * UV_SCALE;
          const w0 = (1 - tx) * (1 - tz),
            w1 = tx * (1 - tz),
            w2 = (1 - tx) * tz,
            w3 = tx * tz;
          for (let q = 0; q < 3; q++)
            col[v * 3 + q] =
              colors[a * 3 + q] * w0 +
              colors[b * 3 + q] * w1 +
              colors[c * 3 + q] * w2 +
              colors[d * 3 + q] * w3;
          if (pave)
            aP[v] = pave[a] * w0 + pave[b] * w1 + pave[c] * w2 + pave[d] * w3;
          if (farm)
            aF[v] = farm[a] * w0 + farm[b] * w1 + farm[c] * w2 + farm[d] * w3;
          if (forest)
            aR[v] =
              forest[a] * w0 + forest[b] * w1 + forest[c] * w2 + forest[d] * w3;
          const hl = terrain.heightAt(x - e, z),
            hr = terrain.heightAt(x + e, z),
            hd = terrain.heightAt(x, z - e),
            hu = terrain.heightAt(x, z + e);
          const nl = Math.hypot(hl - hr, 2 * e, hd - hu) || 1;
          nor[v * 3] = (hl - hr) / nl;
          nor[v * 3 + 1] = (2 * e) / nl;
          nor[v * 3 + 2] = (hd - hu) / nl;
        }
      for (let sj = 0; sj < S; sj++)
        for (let si = 0; si < S; si++) {
          const va = base + sj * S1 + si,
            vb = va + 1,
            vc = va + S1,
            vd = vc + 1;
          newIdx[ip++] = va;
          newIdx[ip++] = vc;
          newIdx[ip++] = vb;
          newIdx[ip++] = vb;
          newIdx[ip++] = vc;
          newIdx[ip++] = vd;
        }
    }
    await slice();
  }
  void heights;
  void idx;
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("aPave", new THREE.BufferAttribute(aP, 1));
  geo.setAttribute("aFarm", new THREE.BufferAttribute(aF, 1));
  geo.setAttribute("aForest", new THREE.BufferAttribute(aR, 1));
  geo.setIndex(new THREE.BufferAttribute(newIdx, 1));
}
