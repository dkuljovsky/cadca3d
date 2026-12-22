import * as THREE from "three";
import { makeLodGroup, chunkItems, LOD } from "./lod.js";
import { getRoadOrienter } from "./transport.js";
import { createTimeSlicer } from "../coop.js";

// Wayside crosses, chunked with distance LOD and facing the nearest
// road/path (previously random rotation, always drawn).
export async function buildWaysideCrosses(city, terrain) {
  const items = city.waysideCrosses || [];
  if (!items.length) return null;
  const slice = createTimeSlicer();
  const orient = await getRoadOrienter(city, true, slice);
  const group = makeLodGroup("wayside-crosses");

  const mat = new THREE.MeshStandardMaterial({ color: 0x8a7a6a, roughness: 0.9, metalness: 0.02 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x6f6258, roughness: 0.92, metalness: 0.02 });

  const postGeo = new THREE.BoxGeometry(0.18, 1, 0.18);
  postGeo.translate(0, 0.5, 0);
  const armGeo = new THREE.BoxGeometry(0.9, 0.16, 0.16);
  armGeo.translate(0, 0.5, 0);
  const baseGeo = new THREE.BoxGeometry(0.34, 0.2, 0.34);
  baseGeo.translate(0, 0.5, 0);
  const dummy = new THREE.Object3D();

  for (const chunk of chunkItems(items, (it) => it).values()) {
    const list = chunk.items;
    const posts = new THREE.InstancedMesh(postGeo, mat, list.length);
    const arms = new THREE.InstancedMesh(armGeo, mat, list.length);
    const bases = new THREE.InstancedMesh(baseGeo, dark, list.length);
    for (const m of [posts, arms, bases]) { m.castShadow = true; m.receiveShadow = true; }

    list.forEach((it, i) => {
      const y = terrain.heightAt(it.x, it.z);
      const h = Math.max(1.6, Math.min(5, it.h || 2.4));
      const rot = orient(it.x, it.z, { maxDist: 50, seed: i }).rot;
      const baseH = 0.18;

      dummy.position.set(it.x, y, it.z);
      dummy.rotation.set(0, rot, 0);
      dummy.scale.set(1, baseH, 1);
      dummy.updateMatrix();
      bases.setMatrixAt(i, dummy.matrix);

      dummy.position.set(it.x, y + baseH, it.z);
      dummy.scale.set(1, h - baseH, 1);
      dummy.updateMatrix();
      posts.setMatrixAt(i, dummy.matrix);

      dummy.position.set(it.x, y + h - h * 0.28, it.z);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      arms.setMatrixAt(i, dummy.matrix);
    });

    const tier = new THREE.Group();
    for (const m of [posts, arms, bases]) {
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
      tier.add(m);
    }
    group.userData.addChunk(chunk.cx, chunk.cz, [
      { dist: LOD.furniture + 100, object: tier },
    ]);
  }
  group.userData.count = items.length;
  return group;
}
