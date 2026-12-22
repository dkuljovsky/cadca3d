import * as THREE from "three";

export function buildChimneys(city, terrain) {
  const items = city.chimneys || [];
  if (!items.length) return null;

  const group = new THREE.Group();
  group.name = "chimneys";

  const brickMat = new THREE.MeshStandardMaterial({ color: 0xe8e6e2, roughness: 0.92, metalness: 0.02 });
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0x9a9490, roughness: 0.92, metalness: 0.03 });
  const bandMat = new THREE.MeshStandardMaterial({ color: 0xcfcac6, roughness: 0.9, metalness: 0.02 });
  const capMat = new THREE.MeshStandardMaterial({ color: 0xb8b4b0, roughness: 0.85, metalness: 0.06 });

  // Main tapered shaft
  const bodyGeo = new THREE.CylinderGeometry(0.55, 1.0, 1, 14);
  bodyGeo.translate(0, 0.5, 0);
  // Crown ring
  const capGeo = new THREE.CylinderGeometry(0.75, 0.6, 1, 14);
  capGeo.translate(0, 0.5, 0);
  // Decorative bands
  const bandGeo = new THREE.CylinderGeometry(0.82, 0.86, 1, 14);
  bandGeo.translate(0, 0.5, 0);

  const bodies = new THREE.InstancedMesh(bodyGeo, brickMat, items.length);
  const caps = new THREE.InstancedMesh(capGeo, capMat, items.length);
  const bands = new THREE.InstancedMesh(bandGeo, bandMat, items.length * 2);

  for (const m of [bodies, caps, bands]) {
    m.castShadow = true;
    m.receiveShadow = true;
  }

  const dummy = new THREE.Object3D();
  for (let i = 0; i < items.length; i++) {
    const c = items[i];
    const y = terrain.heightAt(c.x, c.z);
    const h = Math.max(10, Math.min(150, c.h || 25));
    // Industrial chimney proportions: visible base diameter.
    const baseD = Math.max(2.2, Math.min(10, c.d || Math.max(2.8, h * 0.09)));
    const topD = baseD * 0.58;
    const baseR = baseD / 2;
    const topR = topD / 2;

    // Shaft (geometry is top=0.55, bottom=1.0 so scale to actual radii/height)
    dummy.position.set(c.x, y, c.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(baseR, h, baseR);
    dummy.updateMatrix();
    bodies.setMatrixAt(i, dummy.matrix);

    // Crown
    const capH = Math.max(0.8, h * 0.035);
    dummy.position.set(c.x, y + h - capH * 0.2, c.z);
    dummy.scale.set(topR * 1.55, capH, topR * 1.55);
    dummy.updateMatrix();
    caps.setMatrixAt(i, dummy.matrix);

    // Two light bands
    for (let b = 0; b < 2; b++) {
      const t = 0.72 - b * 0.22; // relative height
      const bandY = y + h * t;
      const rAt = baseR * (1 - t) + topR * t; // approximate radius at height
      const bandH = Math.max(0.7, h * 0.035);
      dummy.position.set(c.x, bandY, c.z);
      dummy.scale.set(rAt * 1.24, bandH, rAt * 1.24);
      dummy.updateMatrix();
      bands.setMatrixAt(i * 2 + b, dummy.matrix);
    }
  }

  bodies.instanceMatrix.needsUpdate = true;
  caps.instanceMatrix.needsUpdate = true;
  bands.instanceMatrix.needsUpdate = true;
  bodies.computeBoundingSphere();
  caps.computeBoundingSphere();
  bands.computeBoundingSphere();
  group.add(bodies, caps, bands);

  return group;
}
