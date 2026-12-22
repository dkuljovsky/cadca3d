import * as THREE from "three";
import { makeLodGroup, chunkItems, LOD } from "./lod.js";

// Firepits, chunked with distance LOD (near detail only).
export function buildFirepits(city, terrain) {
  const items = city.firepits || [];
  if (!items.length) return null;
  const group = makeLodGroup("firepits");

  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x8f8a84, roughness: 0.95, metalness: 0.02 });
  const ashMat = new THREE.MeshStandardMaterial({ color: 0x3a3633, roughness: 1.0, metalness: 0.0 });
  const logMat = new THREE.MeshStandardMaterial({ color: 0x4a3826, roughness: 1.0, metalness: 0.0 });

  const ringGeo = new THREE.TorusGeometry(0.55, 0.12, 8, 16);
  ringGeo.rotateX(Math.PI / 2);
  const innerGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.05, 12);
  innerGeo.translate(0, 0.025, 0);
  const logGeo = new THREE.CylinderGeometry(0.055, 0.065, 0.7, 6);
  logGeo.rotateZ(Math.PI / 2);
  const dummy = new THREE.Object3D();
  dummy.rotation.order = "YXZ";

  for (const chunk of chunkItems(items, (it) => it).values()) {
    const list = chunk.items;
    const rings = new THREE.InstancedMesh(ringGeo, stoneMat, list.length);
    const inners = new THREE.InstancedMesh(innerGeo, ashMat, list.length);
    const logs = new THREE.InstancedMesh(logGeo, logMat, list.length * 3);
    rings.castShadow = true;
    rings.receiveShadow = true;
    inners.receiveShadow = true;
    logs.castShadow = true;

    list.forEach((it, i) => {
      const y = terrain.heightAt(it.x, it.z);
      dummy.position.set(it.x, y + 0.12, it.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      rings.setMatrixAt(i, dummy.matrix);

      dummy.position.set(it.x, y + 0.02, it.z);
      dummy.updateMatrix();
      inners.setMatrixAt(i, dummy.matrix);

      for (let j = 0; j < 3; j++) {
        dummy.position.set(it.x, y + 0.12 + j * 0.05, it.z);
        dummy.rotation.set(0, (j / 3) * Math.PI + i, 0.12);
        dummy.updateMatrix();
        logs.setMatrixAt(i * 3 + j, dummy.matrix);
      }
    });

    const tier = new THREE.Group();
    for (const m of [rings, inners, logs]) {
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
      tier.add(m);
    }
    group.userData.addChunk(chunk.cx, chunk.cz, [
      { dist: LOD.detail + 120, object: tier },
    ]);
  }
  group.userData.count = items.length;
  return group;
}
