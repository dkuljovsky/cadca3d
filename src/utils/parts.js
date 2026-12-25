// Placed "parts" for small street objects (crosses, shrines, shelters, stands, ...): objects are described as a list
// of named parts relative to a placement, then each part name becomes one InstancedMesh.
import * as THREE from "three";

/**
 * Add one instance of part `name` at an offset in the placement's local frame (x right, z forward, y up).
 * @param {Map<string, Object[]>} parts instances grouped by part name
 * @param {string} name
 * @param {{ x: number, y: number, z: number, rot: number }} place world position + yaw of the object
 * @param {number} ox local x offset
 * @param {number} oy local y offset
 * @param {number} oz local z offset
 * @param {{ yaw?: number, pitch?: number, roll?: number, sx?: number, sy?: number, sz?: number, color?: number }} [opts]
 */
export function addPart(parts, name, place, ox, oy, oz, opts = {}) {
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
    sx: opts.sx ?? 1,
    sy: opts.sy ?? 1,
    sz: opts.sz ?? 1,
    color: opts.color ?? null,
  });
}

/**
 * Turn the collected parts into InstancedMeshes (one per part name) and add them to their group.
 * @param {Map<string, Object[]>} parts result of addPart calls
 * @param {Record<string, { geo: THREE.BufferGeometry, mat: THREE.Material, shadow?: boolean, receive?: boolean, renderOrder?: number }>} defs
 * @param {THREE.Object3D | ((name: string) => THREE.Object3D)} target group, or a function choosing the group per part name
 */
export function buildParts(parts, defs, target) {
  const groupFor = typeof target === "function" ? target : () => target;
  const dummy = new THREE.Object3D();
  dummy.rotation.order = "YXZ"; // yaw, then local pitch/roll
  const col = new THREE.Color();
  for (const [name, list] of parts) {
    const def = defs[name];
    if (!def || !list.length) continue;
    const mesh = new THREE.InstancedMesh(def.geo, def.mat, list.length);
    mesh.castShadow = def.shadow !== false;
    mesh.receiveShadow = def.receive !== false;
    if (def.renderOrder) mesh.renderOrder = def.renderOrder;
    let anyColor = false;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(t.pitch, t.rot, t.roll);
      dummy.scale.set(t.sx, t.sy, t.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      if (t.color != null) {
        anyColor = true;
        col.setHex(t.color);
        mesh.setColorAt(i, col);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (anyColor && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.name = name;
    groupFor(name).add(mesh);
  }
}
