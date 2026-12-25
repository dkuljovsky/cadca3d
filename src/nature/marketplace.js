// amenity=marketplace: rows of canopy stalls inside the mapped polygon.
import * as THREE from "three";
import { pointInPoly, hash01 } from "../geo.js";
import { makeLodGroup, LOD } from "./lod.js";

const AWNINGS = [0xc4453c, 0x2e6b4f, 0x2c5f8a, 0xd98a2b, 0x7a4a8a, 0xe8e2d4];

export function buildMarketplaces(city, terrain) {
  const areas = city.marketplaces || [];
  console.info(`[marketplaces] ${areas.length} marketplace areas in data`);
  if (!areas.length) return null;
  const group = makeLodGroup("marketplaces");
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  boxGeo.translate(0, 0.5, 0);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0.05 });
  const parts = []; // {x,y,z,rot,sx,sy,sz,color}
  const push = (x, y, z, rot, sx, sy, sz, color) =>
    parts.push({ x, y, z, rot, sx, sy, sz, color });

  for (const p of areas) {
    // principal axis from the longest edge
    let best = 0, ang = 0, cx = 0, cz = 0, n = 0;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1];
      const l = dx * dx + dz * dz;
      if (l > best) { best = l; ang = Math.atan2(dz, dx); }
      cx += p[i]; cz += p[i + 1]; n++;
    }
    cx /= n; cz /= n;
    const ux = Math.cos(ang), uz = Math.sin(ang);
    const vx = -uz, vz = ux;
    let minA = 1e9, maxA = -1e9, minB = 1e9, maxB = -1e9;
    for (let i = 0; i + 1 < p.length; i += 2) {
      const dx = p[i] - cx, dz = p[i + 1] - cz;
      const a = dx * ux + dz * uz, b = dx * vx + dz * vz;
      minA = Math.min(minA, a); maxA = Math.max(maxA, a);
      minB = Math.min(minB, b); maxB = Math.max(maxB, b);
    }
    const rot = -ang;
    let seed = cx * 0.13 + cz * 0.29;
    for (let b = minB + 2.2; b < maxB - 1.5; b += 4.6) {
      for (let a = minA + 2.0; a < maxA - 1.5; a += 3.4) {
        seed += 1.7;
        if (hash01(seed) < 0.18) continue; // gaps between stalls
        const x = cx + ux * a + vx * b, z = cz + uz * a + vz * b;
        if (!pointInPoly(x, z, p)) continue;
        const y = terrain.heightAt(x, z);
        const awning = AWNINGS[Math.floor(hash01(seed * 3.1) * AWNINGS.length)];
        // counter, canopy on four posts, crates
        push(x, y, z, rot, 2.6, 0.95, 1.1, 0x8a6b4a);
        push(x, y + 0.95, z, rot, 2.7, 0.08, 1.25, 0xd8d2c4);
        for (const [da, db] of [[-1.25, -0.55], [1.25, -0.55], [-1.25, 0.55], [1.25, 0.55]]) {
          const px = x + ux * da + vx * db, pz = z + uz * da + vz * db;
          push(px, terrain.heightAt(px, pz), pz, rot, 0.07, 2.35, 0.07, 0x5a5e62);
        }
        push(x, y + 2.3, z, rot, 3.0, 0.12, 1.7, awning);
        push(x + ux * 1.5, y, z + uz * 1.5, rot, 0.55, 0.55, 0.55, 0xa8845c);
        push(x - ux * 1.5, y, z - uz * 1.5, rot, 0.5, 0.4, 0.5, 0x7a9a4a);
      }
    }
  }
  if (!parts.length) return null;
  const mesh = new THREE.InstancedMesh(boxGeo, mat, parts.length);
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  parts.forEach((pt, i) => {
    dummy.position.set(pt.x, pt.y, pt.z);
    dummy.rotation.set(0, pt.rot, 0);
    dummy.scale.set(pt.sx, pt.sy, pt.sz);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    mesh.setColorAt(i, col.setHex(pt.color));
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  const holder = new THREE.Group();
  holder.add(mesh);
  let mx = 0, mz = 0;
  for (const pt of parts) { mx += pt.x; mz += pt.z; }
  group.userData.addChunk(mx / parts.length, mz / parts.length,
    [{ dist: LOD.structure, object: holder }]);
  return group;
}
