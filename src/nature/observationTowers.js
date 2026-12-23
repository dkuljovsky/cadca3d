// Observation towers (rozhľadne): building=tower + tower:type=observation
// footprints and man_made=tower observation nodes. Two variants — wooden
// lattice with zigzag stairs, and stone shaft — both with a railed viewing
// platform and pyramid roof. The normal facade building is skipped in
// buildBuildings (collision kept); trees are cleared around them and
// around communication towers (see towerClearings in geo.js).

import * as THREE from "three";
import { hash01 } from "../geo.js";
import { makeSegmentMesh } from "./powerLines.js";
import { makeLodGroup, chunkCentre, LOD } from "./lod.js";

export function isObservationTower(b) {
  return b.lm?.t === "observation";
}

function centroidOf(p) {
  const n = p.length / 2 - 1;
  let x = 0, z = 0;
  for (let i = 0; i < n; i++) { x += p[i * 2]; z += p[i * 2 + 1]; }
  return [x / n, z / n];
}

export function buildObservationTowers(city, terrain, collision = null) {
  const sites = [];
  // A tower mapped both as a building outline and as a node (common in
  // OSM) must build once: footprints are collected first and win, a
  // nearby node only raises the height if it carries a taller one.
  const addSite = (site) => {
    const near = sites.find(
      (s) => Math.hypot(s.x - site.x, s.z - site.z) < 12);
    if (near) { near.h = Math.max(near.h, site.h); return; }
    sites.push(site);
  };
  for (const b of city.buildings || []) {
    if (!isObservationTower(b)) continue;
    const [x, z] = centroidOf(b.p);
    let span = 0;
    for (let i = 0; i < b.p.length; i += 2)
      span = Math.max(span, Math.hypot(b.p[i] - x, b.p[i + 1] - z));
    addSite({ x, z, h: Math.max(21, b.h || 21), span, footprint: true });
  }
  for (const t of city.observationTowers || [])
    addSite({ x: t.x, z: t.z, h: Math.max(21, t.h || 21), span: 3.2 });
  if (!sites.length) return null;

  // Footprint towers already collide via buildBuildings; node towers
  // need their own footprint in the same hash or you walk through them.
  if (collision) {
    const cell = collision.cell || 32;
    for (const site of sites) {
      if (site.footprint) continue;
      const half = Math.max(1.8, Math.min(2.8, site.span * 0.75));
      const fp = new Float32Array([
        site.x - half, site.z - half, site.x + half, site.z - half,
        site.x + half, site.z + half, site.x - half, site.z + half,
      ]);
      const si = collision.shapes.length;
      collision.shapes.push({
        p: fp,
        minX: site.x - half, maxX: site.x + half,
        minZ: site.z - half, maxZ: site.z + half,
      });
      const cx0 = Math.floor((site.x - half) / cell),
            cx1 = Math.floor((site.x + half) / cell);
      const cz0 = Math.floor((site.z - half) / cell),
            cz1 = Math.floor((site.z + half) / cell);
      for (let cz = cz0; cz <= cz1; cz++)
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cx + "," + cz;
          let arr = collision.grid.get(key);
          if (!arr) collision.grid.set(key, (arr = []));
          arr.push(si);
        }
    }
  }

  const group = makeLodGroup("observation-towers", 512);
  const segMats = new Map();
  const segMatFor = (color) => {
    const key = color.join(",");
    if (!segMats.has(key))
      segMats.set(key, new THREE.MeshStandardMaterial({
        color: new THREE.Color(...color), roughness: 0.85, metalness: 0.05 }));
    return segMats.get(key);
  };
  const boxMat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.02 });
  const WOOD = [0.55, 0.40, 0.24], WOOD_D = [0.38, 0.27, 0.16],
        STONE = [0.62, 0.52, 0.42], DARK = [0.13, 0.13, 0.14],
        ROOF = [0.16, 0.15, 0.16]; // dark shingle, as in the reference photo

  for (const site of sites) {
    const { x: cx, z: cz, h } = site;
    const ground = terrain.heightAt(cx, cz);
    const segs = [], boxes = [];
    const seg = (x1, y1, z1, x2, y2, z2, r, color) =>
      segs.push({ ax: x1, ay: ground + y1, az: z1, bx: x2, by: ground + y2, bz: z2, r, color });
    const box = (x, y, z, sx, sy, sz, color, rotY = 0) =>
      boxes.push({ x, y: ground + y, z, sx, sy, sz, color, rotY });

    // Reference style (the local rozhladna): warm masonry shaft, wide
    // timber gallery with X-lattice railing corbelled out from the shaft,
    // steep dark shingle pyramid roof with a finial.
    const platY = h - 4.4;               // gallery deck height
    const shaftHalf = Math.max(1.6, Math.min(2.4, site.span * 0.68));
    const platHalf = shaftHalf + 0.85;   // gallery overhangs the shaft
    const sections = 5;
    for (let i = 0; i < sections; i++) {
      const t0 = i / sections, t1 = (i + 1) / sections;
      const half = shaftHalf * (1 - 0.16 * t0);
      const tint = 0.92 + hash01(cx + i * 3.1) * 0.14;
      box(cx, platY * (t0 + t1) / 2, cz, half * 2, platY / sections + 0.06, half * 2,
          [STONE[0] * tint, STONE[1] * tint, STONE[2] * tint]);
    }
    // slit windows up the shaft + door with a little porch roof
    for (let i = 1; i <= 3; i++) {
      const y = (platY / 4) * i;
      box(cx, y, cz + shaftHalf * (1 - 0.16 * y / platY) + 0.03, 0.42, 0.85, 0.08, DARK);
    }
    box(cx, 1.1, cz + shaftHalf + 0.03, 0.95, 2.2, 0.1, WOOD_D);
    box(cx, 2.45, cz + shaftHalf + 0.45, 1.7, 0.09, 1.0, ROOF);
    for (const sx of [-1, 1])
      seg(cx + sx * 0.75, 0, cz + shaftHalf + 0.85, cx + sx * 0.75, 2.45, cz + shaftHalf + 0.85, 0.05, WOOD_D);

    // gallery deck + diagonal corbels back to the shaft
    box(cx, platY, cz, platHalf * 2 + 0.3, 0.24, platHalf * 2 + 0.3, WOOD_D);
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
      .map(([sx, sz]) => [cx + sx * platHalf, cz + sz * platHalf]);
    for (const [px, pz] of corners)
      seg(px, platY - 0.1, pz, cx + (px - cx) * 0.45, platY - 1.5, cz + (pz - cz) * 0.45, 0.07, WOOD_D);
    // X-lattice timber railing
    const railY = platY + 1.1;
    for (let k = 0; k < 4; k++) {
      const a = corners[k], b = corners[(k + 1) % 4];
      seg(a[0], railY, a[1], b[0], railY, b[1], 0.06, WOOD);
      seg(a[0], platY + 0.12, a[1], b[0], platY + 0.12, b[1], 0.05, WOOD);
      const panels = 3;
      for (let sIdx = 0; sIdx < panels; sIdx++) {
        const t0 = sIdx / panels, t1 = (sIdx + 1) / panels;
        const x0 = a[0] + (b[0] - a[0]) * t0, z0 = a[1] + (b[1] - a[1]) * t0;
        const x1 = a[0] + (b[0] - a[0]) * t1, z1 = a[1] + (b[1] - a[1]) * t1;
        seg(x0, platY + 0.12, z0, x1, railY, z1, 0.035, WOOD);
        seg(x0, railY, z0, x1, platY + 0.12, z1, 0.035, WOOD);
        seg(x0, platY + 0.12, z0, x0, railY, z0, 0.045, WOOD_D);
      }
    }
    // roof posts + steep dark pyramid roof + finial
    const roofY = platY + 2.5;
    for (const [px, pz] of corners)
      seg(px, platY, pz, px, roofY, pz, 0.08, WOOD_D);
    const roofGeo = new THREE.ConeGeometry(platHalf * 1.62, 3.4, 4);
    const roof = new THREE.Mesh(roofGeo, segMatFor(ROOF));
    roof.position.set(cx, ground + roofY + 1.7, cz);
    roof.rotation.y = Math.PI / 4;
    roof.castShadow = true;
    seg(cx, roofY + 3.3, cz, cx, roofY + 4.1, cz, 0.035, DARK);

    const holder = new THREE.Group();
    holder.add(roof);
    const byColor = new Map();
    for (const s of segs) {
      const key = s.color.join(",");
      if (!byColor.has(key)) byColor.set(key, []);
      byColor.get(key).push(s);
    }
    for (const list of byColor.values()) {
      const mesh = makeSegmentMesh(list, segMatFor(list[0].color), 6, true);
      if (mesh) holder.add(mesh);
    }
    if (boxes.length) {
      const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), boxMat, boxes.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(),
            e = new THREE.Euler(), sc = new THREE.Vector3(), pv = new THREE.Vector3();
      boxes.forEach((b, i) => {
        e.set(0, b.rotY, 0); q.setFromEuler(e);
        sc.set(b.sx, b.sy, b.sz); pv.set(b.x, b.y, b.z);
        m4.compose(pv, q, sc);
        mesh.setMatrixAt(i, m4);
        mesh.setColorAt(i, new THREE.Color(...b.color));
      });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      holder.add(mesh);
    }
    const cc = chunkCentre(cx, cz, 512);
    group.userData.addChunk(cc.cx, cc.cz, [{ dist: LOD.silhouette, object: holder }]);
  }
  console.log(`[towers] ${sites.length} observation tower(s)`);
  return group;
}
