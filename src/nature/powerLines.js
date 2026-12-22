import * as THREE from "three";

const UP = new THREE.Vector3(0, 1, 0);
const CELL = 320; // spatial chunk size (m)
const DRAW_DIST = 1400; // hide chunks beyond this
const DRAW_DIST_SQ = DRAW_DIST * DRAW_DIST;

function keyFor(x, z) {
  return `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
}

function addCylinder(mesh, dummy, i, x, y, z, rot, sx, sy, sz) {
  dummy.position.set(x, y, z);
  dummy.rotation.set(0, rot, 0);
  dummy.scale.set(sx, sy, sz);
  dummy.updateMatrix();
  mesh.setMatrixAt(i, dummy.matrix);
}

function makeWireMesh(segments, radius, mat) {
  if (!segments.length) return null;
  const geo = new THREE.CylinderGeometry(radius, radius, 1, 5, 1, true);
  geo.translate(0, 0.5, 0); // along +Y
  const mesh = new THREE.InstancedMesh(geo, mat, segments.length);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  const dummy = new THREE.Object3D();
  const dir = new THREE.Vector3();
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    dir.set(s.bx - s.ax, s.by - s.ay, s.bz - s.az);
    const len = dir.length();
    if (len < 0.01) {
      dummy.scale.set(0, 0, 0);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      continue;
    }
    dir.multiplyScalar(1 / len);
    dummy.position.set(s.ax, s.ay, s.az);
    dummy.scale.set(1, len, 1);
    dummy.quaternion.setFromUnitVectors(UP, dir);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

function makePoleMeshes(items, kind) {
  // returns array of meshes to add
  const meshes = [];
  const dummy = new THREE.Object3D();
  if (kind === "pole") {
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x7a6a58, roughness: 0.92, metalness: 0.03 });
    const armMat = new THREE.MeshStandardMaterial({ color: 0x6f665d, roughness: 0.9, metalness: 0.05 });
    const insMat = new THREE.MeshStandardMaterial({ color: 0x7f8a8a, roughness: 0.45, metalness: 0.15 });
    const poleGeo = new THREE.CylinderGeometry(0.11, 0.17, 9.0, 6);
    poleGeo.translate(0, 4.5, 0);
    const poleMesh = new THREE.InstancedMesh(poleGeo, woodMat, items.length);
    poleMesh.castShadow = true; poleMesh.receiveShadow = true;

    const armGeo = new THREE.BoxGeometry(2.4, 0.1, 0.12);
    const arms = new THREE.InstancedMesh(armGeo, armMat, items.length);
    arms.castShadow = true; arms.receiveShadow = true;

    // small top crossarm for some variety
    const arm2Geo = new THREE.BoxGeometry(1.4, 0.08, 0.1);
    const arms2 = new THREE.InstancedMesh(arm2Geo, armMat, items.length);
    arms2.castShadow = true; arms2.receiveShadow = true;

    const insGeo = new THREE.CylinderGeometry(0.05, 0.05, 0.18, 6);
    const ins = new THREE.InstancedMesh(insGeo, insMat, items.length * 2);
    ins.castShadow = false; ins.receiveShadow = false;

    for (let i = 0; i < items.length; i++) {
      const p = items[i];
      const rot = p.rot ?? ((i * 1.618034) % (Math.PI * 2));
      addCylinder(poleMesh, dummy, i, p.x, p.y, p.z, rot, 1, 1, 1);
      addCylinder(arms, dummy, i, p.x, p.y + 8.2, p.z, rot, 1, 1, 1);
      addCylinder(arms2, dummy, i, p.x, p.y + 7.1, p.z, rot, 1, 1, 1);
      // insulators at crossarm ends
      const c = Math.cos(rot), s = Math.sin(rot);
      for (let j = 0; j < 2; j++) {
        const side = j === 0 ? -1 : 1;
        dummy.position.set(p.x + c * 1.0 * side, p.y + 8.35, p.z - s * 1.0 * side);
        dummy.rotation.set(0, rot, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        ins.setMatrixAt(i * 2 + j, dummy.matrix);
      }
    }
    for (const m of [poleMesh, arms, arms2, ins]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); meshes.push(m); }
  } else if (kind === "tower") {
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x8c8f93, roughness: 0.55, metalness: 0.5 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x666a6e, roughness: 0.6, metalness: 0.45 });
    // main mast
    const mastGeo = new THREE.CylinderGeometry(0.22, 0.75, 22.0, 6);
    mastGeo.translate(0, 11.0, 0);
    const mast = new THREE.InstancedMesh(mastGeo, metalMat, items.length);
    mast.castShadow = true; mast.receiveShadow = true;
    // 3 crossarms
    const armGeo = new THREE.BoxGeometry(6.0, 0.22, 0.22);
    const arms = new THREE.InstancedMesh(armGeo, metalMat, items.length * 3);
    arms.castShadow = true; arms.receiveShadow = true;
    // diagonal braces (simple)
    const braceGeo = new THREE.BoxGeometry(0.16, 3.2, 0.16);
    const braces = new THREE.InstancedMesh(braceGeo, darkMat, items.length * 2);
    braces.castShadow = true; braces.receiveShadow = false;
    for (let i = 0; i < items.length; i++) {
      const p = items[i];
      const rot = p.rot ?? ((i * 1.618034) % (Math.PI * 2));
      addCylinder(mast, dummy, i, p.x, p.y, p.z, rot, 1, 1, 1);
      for (let j = 0; j < 3; j++) {
        const h = 14.5 + j * 3.0;
        const w = 1.0 - j * 0.1;
        dummy.position.set(p.x, p.y + h, p.z);
        dummy.rotation.set(0, rot, 0);
        dummy.scale.set(w, 1, 1);
        dummy.updateMatrix();
        arms.setMatrixAt(i * 3 + j, dummy.matrix);
      }
      for (let j = 0; j < 2; j++) {
        const side = j === 0 ? -1 : 1;
        dummy.position.set(p.x + Math.cos(rot) * 1.4 * side, p.y + 6.5, p.z - Math.sin(rot) * 1.4 * side);
        dummy.rotation.set(0.25 * side, rot, 0.18 * side);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        braces.setMatrixAt(i * 2 + j, dummy.matrix);
      }
    }
    for (const m of [mast, arms, braces]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); meshes.push(m); }
  } else if (kind === "portal") {
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x8c8f93, roughness: 0.55, metalness: 0.5 });
    addCylinderMeshes(meshes, items, 0.16, 0.24, 10.5, metalMat);
    const armGeo = new THREE.BoxGeometry(3.0, 0.14, 0.14);
    const arms = new THREE.InstancedMesh(armGeo, metalMat, items.length);
    arms.castShadow = true; arms.receiveShadow = true;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < items.length; i++) {
      const p = items[i];
      addCylinder(arms, dummy, i, p.x, p.y + 9.6, p.z, p.rot ?? ((i * 1.618034) % (Math.PI * 2)), 1, 1, 1);
    }
    arms.instanceMatrix.needsUpdate = true; arms.computeBoundingSphere(); meshes.push(arms);
  }
  return meshes;
}

function addCylinderMeshes(meshes, list, rTop, rBot, h, mat) {
  if (!list.length) return;
  const geo = new THREE.CylinderGeometry(rTop, rBot, h, 6);
  geo.translate(0, h / 2, 0);
  const mesh = new THREE.InstancedMesh(geo, mat, list.length);
  mesh.castShadow = true; mesh.receiveShadow = true;
  const dummy = new THREE.Object3D();
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    addCylinder(mesh, dummy, i, p.x, p.y, p.z, p.rot ?? ((i * 1.618034) % (Math.PI * 2)), 1, 1, 1);
  }
  mesh.instanceMatrix.needsUpdate = true; mesh.computeBoundingSphere(); meshes.push(mesh);
}

function makeSagSegments(ax, ay, az, bx, by, bz, sag, steps) {
  const out = [];
  let px = ax, py = ay, pz = az;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = ax + (bx - ax) * t;
    const z = az + (bz - az) * t;
    const y = ay + (by - ay) * t - sag * 4 * t * (1 - t);
    out.push({ ax: px, ay: py, az: pz, bx: x, by: y, bz: z });
    px = x; py = y; pz = z;
  }
  return out;
}

export function buildPowerLines(city, terrain) {
  const poles = (city.powerPoles || []).map((p) => ({ ...p }));
  const lines = city.powerLines || [];
  if (!poles.length && !lines.length) return null;

  const group = new THREE.Group();
  group.name = "power-lines";

  // terrain height for poles
  for (const p of poles) p.y = terrain.heightAt(p.x, p.z);

  // index poles for snapping/attachment height
  const poleIndex = new Map();
  for (const p of poles) {
    const k = `${Math.round(p.x * 2)},${Math.round(p.z * 2)}`; // 0.5m grid
    if (!poleIndex.has(k)) poleIndex.set(k, p);
  }
  const findPole = (x, z) => {
    // check nearby cells
    const ix = Math.round(x * 2), iz = Math.round(z * 2);
    for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
      const p = poleIndex.get(`${ix + dx},${iz + dz}`);
      if (p && Math.hypot(p.x - x, p.z - z) <= 2.5) return p;
    }
    return null;
  };

  // Orient poles/towers from the power-line direction passing through them.
  for (const line of lines) {
    const pts = line.p;
    if (!pts || pts.length < 4) continue;
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const x = pts[i], z = pts[i + 1];
      const p = findPole(x, z);
      if (!p || p.rot != null) continue;
      let i0 = i - 2, i1 = i + 2;
      // use previous/next point on the same line for tangent
      if (i0 < 0) i0 = i;
      if (i1 >= pts.length) i1 = i;
      const dx = pts[i1] - pts[i0];
      const dz = pts[i1 + 1] - pts[i0 + 1];
      if (Math.hypot(dx, dz) > 0.01) p.rot = Math.atan2(dx, dz);
    }
  }

  const attachHeight = (x, z, isMajor) => {
    const p = findPole(x, z);
    if (p) {
      if (p.k === "tower") return { y: p.y + 18.0, x: p.x, z: p.z, pole: p };
      if (p.k === "portal") return { y: p.y + 9.8, x: p.x, z: p.z, pole: p };
      return { y: p.y + 8.2, x: p.x, z: p.z, pole: p };
    }
    return { y: terrain.heightAt(x, z) + (isMajor ? 18.0 : 8.1), x, z, pole: null };
  };

  // build wire segments
  const minorSegs = [];
  const majorSegs = [];
  for (const line of lines) {
    const pts = line.p;
    if (!pts || pts.length < 4) continue;
    const isMajor = line.k === "line";
    const offsets = isMajor ? [-1.8, 0, 1.8] : [0];
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax0 = pts[i], az0 = pts[i + 1], bx0 = pts[i + 2], bz0 = pts[i + 3];
      const A = attachHeight(ax0, az0, isMajor);
      const B = attachHeight(bx0, bz0, isMajor);
      const dx = B.x - A.x, dz = B.z - A.z;
      const span = Math.hypot(dx, dz) || 1;
      const px = -dz / span, pz = dx / span;
      const sag = Math.min(1.8, Math.max(0.12, span * (isMajor ? 0.012 : 0.02)));
      const steps = span > 60 ? 6 : span > 25 ? 4 : 2;
      for (const ox of offsets) {
        const ax = A.x + px * ox, az = A.z + pz * ox;
        const bx = B.x + px * ox, bz = B.z + pz * ox;
        const segs = makeSagSegments(ax, A.y, az, bx, B.y, bz, sag, steps);
        (isMajor ? majorSegs : minorSegs).push(...segs);
      }
    }
  }

  // chunk by cell
  const chunks = new Map();
  const getChunk = (x, z) => {
    const k = keyFor(x, z);
    let c = chunks.get(k);
    if (!c) {
      c = { x: (Math.floor(x / CELL) + 0.5) * CELL, z: (Math.floor(z / CELL) + 0.5) * CELL, pole: [], tower: [], portal: [], minor: [], major: [] };
      chunks.set(k, c);
    }
    return c;
  };

  for (const p of poles) {
    const kind = p.k === "tower" ? "tower" : p.k === "portal" ? "portal" : "pole";
    getChunk(p.x, p.z)[kind].push(p);
  }
  for (const s of minorSegs) getChunk((s.ax + s.bx) * 0.5, (s.az + s.bz) * 0.5).minor.push(s);
  for (const s of majorSegs) getChunk((s.ax + s.bx) * 0.5, (s.az + s.bz) * 0.5).major.push(s);

  const wireMatMinor = new THREE.MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.45, metalness: 0.7 });
  const wireMatMajor = new THREE.MeshStandardMaterial({ color: 0x2f2f2f, roughness: 0.4, metalness: 0.75 });

  const chunkGroups = [];
  for (const c of chunks.values()) {
    const g = new THREE.Group();
    g.position.set(0, 0, 0);
    // poles
    for (const kind of ["pole", "tower", "portal"]) {
      const list = c[kind];
      if (!list.length) continue;
      for (const m of makePoleMeshes(list, kind)) g.add(m);
    }
    // wires
    const minorMesh = makeWireMesh(c.minor, 0.035, wireMatMinor);
    if (minorMesh) g.add(minorMesh);
    const majorMesh = makeWireMesh(c.major, 0.055, wireMatMajor);
    if (majorMesh) g.add(majorMesh);
    if (!g.children.length) continue;
    g.userData.cx = c.x;
    g.userData.cz = c.z;
    group.add(g);
    chunkGroups.push(g);
  }

  group.userData.update = (camPos) => {
    if (!camPos) return;
    for (const g of chunkGroups) {
      const dx = g.userData.cx - camPos.x;
      const dz = g.userData.cz - camPos.z;
      g.visible = dx * dx + dz * dz <= DRAW_DIST_SQ;
    }
  };
  group.userData.chunkCount = chunkGroups.length;

  return group;
}
