import * as THREE from "three";

export function buildWaysideCrosses(city, terrain) {
  const items = city.waysideCrosses || [];
  if (!items.length) return null;

  const group = new THREE.Group();
  group.name = "wayside-crosses";

  const mat = new THREE.MeshStandardMaterial({ color: 0x8a7a6a, roughness: 0.9, metalness: 0.02 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x6f6258, roughness: 0.92, metalness: 0.02 });

  // Vertical post (base at y=0 in local mesh space, translated to terrain)
  const postGeo = new THREE.BoxGeometry(0.18, 1, 0.18);
  postGeo.translate(0, 0.5, 0);
  // Horizontal arm
  const armGeo = new THREE.BoxGeometry(0.9, 0.16, 0.16);
  armGeo.translate(0, 0.5, 0);
  // Small pedestal/base
  const baseGeo = new THREE.BoxGeometry(0.34, 0.2, 0.34);
  baseGeo.translate(0, 0.5, 0);

  const posts = new THREE.InstancedMesh(postGeo, mat, items.length);
  const arms = new THREE.InstancedMesh(armGeo, mat, items.length);
  const bases = new THREE.InstancedMesh(baseGeo, dark, items.length);
  for (const m of [posts, arms, bases]) { m.castShadow = true; m.receiveShadow = true; }

  const dummy = new THREE.Object3D();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const y = terrain.heightAt(it.x, it.z);
    const h = Math.max(1.6, Math.min(5, it.h || 2.4));
    const rot = (i * 1.618034) % (Math.PI * 2);
    const postH = h;
    const baseH = 0.18;

    dummy.position.set(it.x, y, it.z);
    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(1, baseH, 1);
    dummy.updateMatrix();
    bases.setMatrixAt(i, dummy.matrix);

    dummy.position.set(it.x, y + baseH, it.z);
    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(1, postH - baseH, 1);
    dummy.updateMatrix();
    posts.setMatrixAt(i, dummy.matrix);

    // Arm near top
    const armY = y + postH - h * 0.28;
    dummy.position.set(it.x, armY, it.z);
    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    arms.setMatrixAt(i, dummy.matrix);
  }

  for (const m of [posts, arms, bases]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); group.add(m); }
  return group;
}
