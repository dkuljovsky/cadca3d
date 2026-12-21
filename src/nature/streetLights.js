// Street lamps along roads tagged lit=yes: instanced posts with an arm over
// the carriageway, a glowing head and an additive light pool on the road
// surface. Switched on at dusk via userData.setNight() from the time-of-day
// presets (real per-lamp lights would be hundreds of draw calls).

import * as THREE from "three";

const SPACING = 26; // metres between lamps along a lit road
const MAX_LAMPS = 1600;
const POLE_H = 6.6;
const ARM_LEN = 1.6;

function makePoolTexture() {
  const S = 128;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, "rgba(255,214,150,0.95)");
  g.addColorStop(0.45, "rgba(255,200,130,0.38)");
  g.addColorStop(1, "rgba(255,190,120,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function buildStreetLights(city, terrain, opts = {}) {
  const roadAt = opts.roadAt || null;
  const offRoad = opts.offRoad || null;
  const classes = city.meta?.roadClasses || [];
  // ---- lamp positions: evenly spaced along every lit road, sides alternating
  const lamps = [];
  for (const r of city.roads || []) {
    if (!r.lt || lamps.length >= MAX_LAMPS) continue;
    const cls = classes[r.k];
    if (!cls) continue;
    const hw = (r.w || cls.width) / 2;
    const p = r.p;
    let walked = 0;
    let next = SPACING * 0.5;
    const side = -1; // right-hand side of the way only
    for (let i = 0; i + 3 < p.length && lamps.length < MAX_LAMPS; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-3) continue;
      const tx = (bx - ax) / len, tz = (bz - az) / len;
      while (next <= walked + len && lamps.length < MAX_LAMPS) {
        const t = (next - walked) / len;
        const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
        const nx = -tz * side, nz = tx * side;
        let lx = x + nx * (hw + 0.7), lz = z + nz * (hw + 0.7);
        // A junction or a wider rendered carriageway can still put the lamp
        // on the road: step outward until clear, or skip it.
        if (offRoad) {
          let ok = offRoad(lx, lz, 0.4);
          for (let q = 0; !ok && q < 10; q++) {
            lx += nx * 0.9;
            lz += nz * 0.9;
            ok = offRoad(lx, lz, 0.4);
          }
          if (!ok) {
            next += SPACING;
            continue;
          }
        }
        lamps.push({ x: lx, z: lz, dirX: -nx, dirZ: -nz });
        next += SPACING;
      }
      walked += len;
    }
  }
  if (!lamps.length) return null;

  const group = new THREE.Group();
  group.name = "street-lights";
  const n = lamps.length;

  // ---- shared geometry / materials
  const poleGeo = new THREE.CylinderGeometry(0.07, 0.1, POLE_H, 6);
  poleGeo.translate(0, POLE_H / 2, 0);
  const armGeo = new THREE.BoxGeometry(0.08, 0.08, ARM_LEN);
  armGeo.translate(0, POLE_H - 0.1, ARM_LEN / 2);
  const headGeo = new THREE.BoxGeometry(0.5, 0.14, 0.3);
  headGeo.translate(0, POLE_H - 0.22, ARM_LEN);

  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x3d4145,
    roughness: 0.7,
    metalness: 0.4,
  });
  // emissive bulb face: intensity driven by the time of day
  const headMat = new THREE.MeshStandardMaterial({
    color: 0x2b2b28,
    emissive: 0xffd8a0,
    emissiveIntensity: 0,
    roughness: 0.5,
  });
  const poolMat = new THREE.MeshBasicMaterial({
    map: makePoolTexture(),
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -12,
  });

  const poles = new THREE.InstancedMesh(poleGeo, poleMat, n);
  const arms = new THREE.InstancedMesh(armGeo, poleMat, n);
  const heads = new THREE.InstancedMesh(headGeo, headMat, n);
  const poolGeo = new THREE.CircleGeometry(3.4, 18);
  poolGeo.rotateX(-Math.PI / 2);
  const pools = new THREE.InstancedMesh(poolGeo, poolMat, n);
  pools.renderOrder = 6;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < n; i++) {
    const L = lamps[i];
    const base = terrain.heightAt(L.x, L.z);
    const rot = Math.atan2(L.dirX, L.dirZ);
    dummy.position.set(L.x, base, L.z);
    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    poles.setMatrixAt(i, dummy.matrix);
    arms.setMatrixAt(i, dummy.matrix);
    heads.setMatrixAt(i, dummy.matrix);
    // pool centred under the lamp head, on the road surface
    const hx = L.x + L.dirX * ARM_LEN,
      hz = L.z + L.dirZ * ARM_LEN;
    const ry = roadAt ? roadAt(hx, hz, 9999) : -Infinity;
    const py = (ry > -Infinity ? ry : terrain.heightAt(hx, hz)) + 0.05;
    dummy.position.set(hx, py, hz);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    pools.setMatrixAt(i, dummy.matrix);
  }
  for (const m of [poles, arms, heads, pools]) {
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
    group.add(m);
  }

  group.userData.count = n;
  group.userData.setNight = (v) => {
    const k = Math.max(0, Math.min(1, v));
    headMat.emissiveIntensity = k * 1.6;
    poolMat.opacity = k * 0.45;
    pools.visible = k > 0.01;
  };
  return group;
}
