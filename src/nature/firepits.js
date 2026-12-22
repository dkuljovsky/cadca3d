import * as THREE from "three";

export function buildFirepits(city, terrain) {
  const items = city.firepits || [];
  if (!items.length) return null;
  const group = new THREE.Group();
  group.name = "firepits";

  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x8f8a84, roughness: 0.95, metalness: 0.02 });
  const ashMat = new THREE.MeshStandardMaterial({ color: 0x3a3633, roughness: 1.0, metalness: 0.0 });
  const n = items.length;

  const ringGeo = new THREE.TorusGeometry(0.55, 0.12, 8, 16);
  ringGeo.rotateX(Math.PI / 2);
  const innerGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.05, 12);
  innerGeo.translate(0, 0.025, 0);

  const rings = new THREE.InstancedMesh(ringGeo, stoneMat, n);
  const inners = new THREE.InstancedMesh(innerGeo, ashMat, n);
  rings.castShadow = true; rings.receiveShadow = true;
  inners.receiveShadow = true;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < n; i++) {
    const it = items[i];
    const y = terrain.heightAt(it.x, it.z);
    dummy.position.set(it.x, y + 0.12, it.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    rings.setMatrixAt(i, dummy.matrix);

    dummy.position.set(it.x, y + 0.02, it.z);
    dummy.updateMatrix();
    inners.setMatrixAt(i, dummy.matrix);
  }

  rings.instanceMatrix.needsUpdate = true;
  inners.instanceMatrix.needsUpdate = true;
  rings.computeBoundingSphere();
  inners.computeBoundingSphere();
  group.add(rings, inners);
  return group;
}
