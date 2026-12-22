import * as THREE from "three";

// Chunked distance LOD for small structures.
//
// Builders group their instanced parts into spatial chunks, each chunk
// holding a few tier groups (near detail / mid / far silhouette). The
// returned group's userData.update(cameraPosition) toggles tier
// visibility by distance to the chunk centre, with hysteresis so tiers
// don't flicker at the boundary and a movement threshold so the check
// itself is nearly free per frame.
//
// Tier distances are "visible within" ranges for the chunk's contents;
// the chunk radius is added so items at the near edge of a chunk don't
// pop while still inside the range.

export const LOD_CELL = 384;

export function chunkKey(x, z, cell = LOD_CELL) {
  return `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
}

export function chunkCentre(x, z, cell = LOD_CELL) {
  return {
    cx: (Math.floor(x / cell) + 0.5) * cell,
    cz: (Math.floor(z / cell) + 0.5) * cell,
  };
}

// Collect items into a Map of chunkKey -> {cx, cz, items}.
export function chunkItems(items, getXZ, cell = LOD_CELL) {
  const chunks = new Map();
  for (const item of items) {
    const { x, z } = getXZ(item);
    const k = chunkKey(x, z, cell);
    let c = chunks.get(k);
    if (!c) {
      c = { ...chunkCentre(x, z, cell), items: [] };
      chunks.set(k, c);
    }
    c.items.push(item);
  }
  return chunks;
}

// A group whose children are LOD chunks. addChunk(cx, cz, tiers) where
// tiers is [{dist, object}, ...]; empty objects are skipped.
export function makeLodGroup(name, cell = LOD_CELL) {
  const group = new THREE.Group();
  group.name = name;
  const chunks = [];
  const chunkRadius = cell * 0.72;
  let lastX = Infinity;
  let lastZ = Infinity;

  group.userData.addChunk = (cx, cz, tiers) => {
    const live = tiers.filter((t) => t.object && (t.object.children?.length ?? 1) > 0);
    if (!live.length) return null;
    const chunk = new THREE.Group();
    for (const t of live) chunk.add(t.object);
    group.add(chunk);
    chunks.push({ cx, cz, tiers: live });
    return chunk;
  };

  group.userData.update = (camPos) => {
    if (!camPos) return;
    const dx = camPos.x - lastX;
    const dz = camPos.z - lastZ;
    if (dx * dx + dz * dz < 36) return; // recheck every ~6 m of travel
    lastX = camPos.x;
    lastZ = camPos.z;
    for (const chunk of chunks) {
      const ddx = chunk.cx - camPos.x;
      const ddz = chunk.cz - camPos.z;
      const dist = Math.sqrt(ddx * ddx + ddz * ddz) - chunkRadius;
      for (const tier of chunk.tiers) {
        // Hysteresis: hide a little beyond the show distance.
        const limit = tier.object.visible ? tier.dist * 1.1 : tier.dist;
        tier.object.visible = dist <= limit;
      }
    }
  };

  group.userData.chunkCount = () => chunks.length;
  // Force the next update to run (e.g. after a teleport).
  group.userData.invalidate = () => {
    lastX = Infinity;
    lastZ = Infinity;
  };
  return group;
}

// Standard tier distances (metres) by object size.
export const LOD = {
  detail: 300, // timetable cases, bin, bench supports, fence mesh
  furniture: 700, // shelter frame/roof/bench, memorial, fountain
  sign: 950, // bus sign pole, traffic signal head
  structure: 1500, // comm-tower panels/dishes, gas-station canopy
  silhouette: 2400, // comm-tower lattice/monopole body
  paved: 2600, // parking lots, plazas, bus-station asphalt
  ground: 4200, // green overlays, water polygons (fog-limited)
};

// Split merged triangle geometry into spatial chunks by triangle
// centroid. This is the cheap way to LOD the big ground-surface
// builders (greens, water, parking): they keep generating one merged
// vertex stream, and each chunk becomes its own mesh so the renderer
// frustum-culls it and the LOD update distance-culls it, instead of
// drawing the whole city's surfaces every frame. Normals are computed
// on the full geometry first (when not supplied) so chunk seams don't
// shade differently. Triangles crossing a chunk border stay whole in
// one chunk; the bounding sphere still covers them.
export function splitByChunk(data, cell = 512) {
  const { pos, idx } = data;
  if (!idx?.length) return [];
  let nor = data.nor;
  if (!nor) {
    nor = new Array(pos.length).fill(0);
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const a = idx[i] * 3, b = idx[i + 1] * 3, d = idx[i + 2] * 3;
      const abx = pos[b] - pos[a], aby = pos[b + 1] - pos[a + 1], abz = pos[b + 2] - pos[a + 2];
      const adx = pos[d] - pos[a], ady = pos[d + 1] - pos[a + 1], adz = pos[d + 2] - pos[a + 2];
      const nx = aby * adz - abz * ady;
      const ny = abz * adx - abx * adz;
      const nz = abx * ady - aby * adx;
      for (const v of [a, b, d]) {
        nor[v] += nx; nor[v + 1] += ny; nor[v + 2] += nz;
      }
    }
    for (let i = 0; i < nor.length; i += 3) {
      const l = Math.hypot(nor[i], nor[i + 1], nor[i + 2]) || 1;
      nor[i] /= l; nor[i + 1] /= l; nor[i + 2] /= l;
    }
  }
  const chunks = new Map();
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], d = idx[i + 2];
    const cx = (pos[a * 3] + pos[b * 3] + pos[d * 3]) / 3;
    const cz = (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[d * 3 + 2]) / 3;
    const k = chunkKey(cx, cz, cell);
    let ch = chunks.get(k);
    if (!ch) {
      ch = {
        ...chunkCentre(cx, cz, cell),
        pos: [], nor: [], uv: data.uv?.length ? [] : null, col: data.col?.length ? [] : null,
        idx: [], vmap: new Map(),
      };
      chunks.set(k, ch);
    }
    for (const v of [a, b, d]) {
      let nv = ch.vmap.get(v);
      if (nv === undefined) {
        nv = ch.pos.length / 3;
        ch.vmap.set(v, nv);
        ch.pos.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
        ch.nor.push(nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2]);
        if (ch.uv) ch.uv.push(data.uv[v * 2], data.uv[v * 2 + 1]);
        if (ch.col) ch.col.push(data.col[v * 3], data.col[v * 3 + 1], data.col[v * 3 + 2]);
      }
      ch.idx.push(nv);
    }
  }
  for (const ch of chunks.values()) delete ch.vmap;
  return [...chunks.values()];
}

// Add merged geometry to an LOD group as per-chunk meshes.
// Returns the number of chunks added.
export function addChunkedGeometry(lodGroup, data, mat, opts = {}) {
  const {
    cell = 512, dist = LOD.ground, name = "surface",
    renderOrder = 0, receiveShadow = true, castShadow = false,
  } = opts;
  const chunks = splitByChunk(data, cell);
  for (const ch of chunks) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(ch.pos, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(ch.nor, 3));
    if (ch.uv) geo.setAttribute("uv", new THREE.Float32BufferAttribute(ch.uv, 2));
    if (ch.col) geo.setAttribute("color", new THREE.Float32BufferAttribute(ch.col, 3));
    geo.setIndex(ch.idx);
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.receiveShadow = receiveShadow;
    mesh.castShadow = castShadow;
    if (renderOrder) mesh.renderOrder = renderOrder;
    const tier = new THREE.Group();
    tier.add(mesh);
    lodGroup.userData.addChunk(ch.cx, ch.cz, [{ dist, object: tier }]);
  }
  return chunks.length;
}
