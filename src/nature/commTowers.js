import * as THREE from "three";

export function buildCommTowers(city, terrain) {
  const items = city.commTowers || [];
  if (!items.length) return null;

  const group = new THREE.Group();
  group.name = "comm-towers";

  const metal = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.45, metalness: 0.7 });
  const metalDark = new THREE.MeshStandardMaterial({ color: 0x7f868d, roughness: 0.5, metalness: 0.65 });
  const dishMat = new THREE.MeshStandardMaterial({ color: 0xd8dde2, roughness: 0.35, metalness: 0.25, side: THREE.DoubleSide });

  const dummy = new THREE.Object3D();

  for (const t of items) {
    const x = t.x, z = t.z;
    const y = terrain.heightAt(x, z);
    const h = Math.max(15, Math.min(120, t.h || 35));
    const lattice = t.c === "lattice" || h >= 30;
    const g = new THREE.Group();
    g.position.set(x, y, z);

    if (lattice) {
      // tapered lattice tower: 4 legs
      const base = Math.max(1.6, h * 0.06);
      const top = Math.max(0.5, base * 0.25);
      const legGeo = new THREE.CylinderGeometry(0.08, 0.14, h, 6);
      for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const leg = new THREE.Mesh(legGeo, metal);
        leg.position.set(sx * base * 0.5, h / 2, sz * base * 0.5);
        leg.scale.set(1, 1, 1);
        // slight inward lean by rotating toward center
        leg.rotation.z = -sx * Math.atan2((base - top) * 0.5, h);
        leg.rotation.x = sz * Math.atan2((base - top) * 0.5, h);
        leg.castShadow = true; leg.receiveShadow = true;
        g.add(leg);
      }
      // horizontal braces
      const braceLevels = Math.max(4, Math.floor(h / 5));
      for (let i = 1; i <= braceLevels; i++) {
        const t01 = i / braceLevels;
        const yy = t01 * h;
        const w = base * (1 - t01) + top * t01;
        const braceGeo = new THREE.BoxGeometry(w, 0.12, 0.12);
        for (let side = 0; side < 4; side++) {
          const brace = new THREE.Mesh(braceGeo, metalDark);
          brace.position.set(0, yy, 0);
          brace.rotation.y = (side * Math.PI) / 2;
          // place on square perimeter
          if (side === 0) brace.position.z = -w / 2;
          if (side === 1) { brace.position.x = w / 2; }
          if (side === 2) brace.position.z = w / 2;
          if (side === 3) { brace.position.x = -w / 2; }
          brace.castShadow = true;
          g.add(brace);
        }
      }
      // platforms
      for (const p of [0.65, 0.82, 0.95]) {
        const yy = h * p;
        const w = (base * (1 - p) + top * p) * 1.4;
        const plat = new THREE.Mesh(new THREE.BoxGeometry(w, 0.18, w), metalDark);
        plat.position.set(0, yy, 0);
        plat.castShadow = true; plat.receiveShadow = true;
        g.add(plat);
      }
      // antennas / dishes
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2;
        const yy = h * (0.6 + i * 0.12);
        const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.8, 6), metal);
        boom.rotation.z = Math.PI / 2;
        boom.rotation.y = a;
        boom.position.set(Math.cos(a) * 0.9, yy, Math.sin(a) * 0.9);
        g.add(boom);
        const dish = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.35, 0.18, 10, 1, false), dishMat);
        dish.position.set(Math.cos(a) * 1.7, yy, Math.sin(a) * 1.7);
        dish.rotation.z = Math.PI / 2;
        dish.rotation.y = a;
        g.add(dish);
      }
      // top mast
      const topMast = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, h * 0.18, 6), metal);
      topMast.position.set(0, h + h * 0.09, 0);
      g.add(topMast);
    } else {
      // monopole
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.55, h, 10), metal);
      pole.position.set(0, h / 2, 0);
      pole.castShadow = true; pole.receiveShadow = true;
      g.add(pole);
      for (const p of [0.75, 0.9]) {
        const yy = h * p;
        const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.2, 6), metalDark);
        boom.rotation.z = Math.PI / 2;
        boom.position.set(0, yy, 0);
        g.add(boom);
      }
    }

    group.add(g);
  }

  const towerGroups = group.children.slice();
  group.userData.update = (camPos) => {
    if (!camPos) return;
    const R2 = 1800 * 1800;
    for (const g of towerGroups) {
      const dx = g.position.x - camPos.x;
      const dz = g.position.z - camPos.z;
      g.visible = dx * dx + dz * dz <= R2;
    }
  };

  return group;
}
