import * as THREE from "three";

const CELL = 400;
const DRAW_DIST2 = 1400 * 1400;

export function buildHuntingStands(city, terrain) {
  const items = city.huntingStands || [];
  if (!items.length) return null;

  const group = new THREE.Group();
  group.name = "hunting-stands";

  const woodMat = new THREE.MeshStandardMaterial({ color: 0x7a5a3a, roughness: 0.95, metalness: 0.02 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x5b4633, roughness: 0.95, metalness: 0.02 });

  const chunks = new Map();
  for (const it of items) {
    const k = `${Math.floor(it.x / CELL)},${Math.floor(it.z / CELL)}`;
    let a = chunks.get(k);
    if (!a) { a = []; chunks.set(k, a); }
    a.push(it);
  }

  const chunkGroups = [];
  for (const [k, list] of chunks) {
    const [cx, cz] = k.split(",").map(Number);
    const cg = new THREE.Group();
    cg.userData.cx = (cx + 0.5) * CELL;
    cg.userData.cz = (cz + 0.5) * CELL;

    const dummy = new THREE.Object3D();
    const legGeo = new THREE.BoxGeometry(0.18, 1, 0.18);
    legGeo.translate(0, 0.5, 0);
    const legs = new THREE.InstancedMesh(legGeo, woodMat, list.length * 4);
    legs.castShadow = true; legs.receiveShadow = true;

    const platGeo = new THREE.BoxGeometry(1.4, 0.12, 1.4);
    const plats = new THREE.InstancedMesh(platGeo, woodMat, list.length);
    plats.castShadow = true; plats.receiveShadow = true;

    const boxGeo = new THREE.BoxGeometry(1.2, 1.2, 1.2);
    boxGeo.translate(0, 0.6, 0);
    const boxes = new THREE.InstancedMesh(boxGeo, darkMat, list.length);
    boxes.castShadow = true; boxes.receiveShadow = true;

    const roofGeo = new THREE.ConeGeometry(1.05, 0.7, 4);
    roofGeo.translate(0, 0.35, 0);
    roofGeo.rotateY(Math.PI / 4);
    const roofs = new THREE.InstancedMesh(roofGeo, woodMat, list.length);
    roofs.castShadow = true; roofs.receiveShadow = true;

    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      const y = terrain.heightAt(it.x, it.z);
      const h = Math.max(3, Math.min(12, it.h || 5));
      const rot = (i * 1.618034) % (Math.PI * 2);
      const cos = Math.cos(rot), sin = Math.sin(rot);
      const off = 0.45;
      const offs = [[-off, -off], [off, -off], [off, off], [-off, off]];
      for (let j = 0; j < 4; j++) {
        const ox = offs[j][0], oz = offs[j][1];
        const rx = ox * cos - oz * sin;
        const rz = ox * sin + oz * cos;
        dummy.position.set(it.x + rx, y, it.z + rz);
        dummy.rotation.set(0, rot, 0);
        dummy.scale.set(1, h, 1);
        dummy.updateMatrix();
        legs.setMatrixAt(i * 4 + j, dummy.matrix);
      }
      dummy.position.set(it.x, y + h, it.z);
      dummy.rotation.set(0, rot, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      plats.setMatrixAt(i, dummy.matrix);

      dummy.position.set(it.x, y + h + 0.06, it.z);
      dummy.rotation.set(0, rot, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      boxes.setMatrixAt(i, dummy.matrix);

      dummy.position.set(it.x, y + h + 1.26, it.z);
      dummy.rotation.set(0, rot, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      roofs.setMatrixAt(i, dummy.matrix);
    }

    for (const m of [legs, plats, boxes, roofs]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); cg.add(m); }
    group.add(cg);
    chunkGroups.push(cg);
  }

  group.userData.update = (camPos) => {
    if (!camPos) return;
    for (const cg of chunkGroups) {
      const dx = cg.userData.cx - camPos.x;
      const dz = cg.userData.cz - camPos.z;
      cg.visible = dx * dx + dz * dz <= DRAW_DIST2;
    }
  };

  return group;
}
