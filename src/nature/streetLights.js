// Street lamps along roads tagged lit=yes: instanced posts with an arm over
// the carriageway, a glowing head, a warm halo sprite and an additive light
// pool on the road surface. A small fixed pool of PointLights follows the
// nearest lamps (updated every frame), giving real local illumination on the
// road, pavements, walls and vehicles without hundreds of draw calls / lights.
// Switched on at dusk via userData.setNight() from the time-of-day presets.

import * as THREE from "three";

const SPACING = 26; // metres between lamps along a lit road
const MAX_LAMPS = 1600;
const POLE_H = 6.6;
const ARM_LEN = 1.6;

// Dynamic local lights: only the nearest few are active, repositioned to the
// closest lamps each frame. Their cutoff keeps distant lamps at zero.
const DEFAULT_LIGHTS = 8;
const LIGHT_RANGE = 42;
const LIGHT_INTENSITY = 42; // candela (physical units)
const LIGHT_DECAY = 1.9;
const LIGHT_COLOR = 0xffce9a;
const LIGHT_Y_OFFSET = POLE_H - 0.5;

const HALO_SIZE = 0.85; // world-space diameter of the glow sprite (metres)

function makePoolTexture() {
  const S = 128;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, "rgba(255,230,185,0.85)");
  g.addColorStop(0.28, "rgba(255,214,155,0.55)");
  g.addColorStop(0.62, "rgba(255,196,130,0.18)");
  g.addColorStop(1, "rgba(255,190,120,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const haloVertexShader = /* glsl */ `
  uniform float uProjScale;
  attribute float aSize;
  varying float vFade;

  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float depth = max(-mv.z, 0.5);
    gl_PointSize = clamp(aSize * uProjScale / depth, 2.0, 180.0);
    // Fade a little in the last few metres so a lamp right overhead does not
    // become a huge solid disc.
    vFade = smoothstep(1.5, 5.0, depth);
  }
`;

const haloFragmentShader = /* glsl */ `
  uniform float uNight;
  varying float vFade;

  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    float core = exp(-r2 * 8.5);
    float halo = exp(-r2 * 3.0) * 0.16;
    float edge = 1.0 - smoothstep(0.72, 1.0, r2);
    float shape = (core + halo) * edge / 1.16;
    vec3 col = vec3(1.0, 0.78, 0.48) * (shape * 0.9 * uNight * vFade);
    gl_FragColor = vec4(col, 1.0);

    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function buildStreetLights(city, terrain, opts = {}) {
  const roadAt = opts.roadAt || null;
  const offRoad = opts.offRoad || null;
  const lightSlots = Math.max(1, Math.min(12, opts.lightCount ?? DEFAULT_LIGHTS));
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
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -16,
  });

  const poles = new THREE.InstancedMesh(poleGeo, poleMat, n);
  const arms = new THREE.InstancedMesh(armGeo, poleMat, n);
  const heads = new THREE.InstancedMesh(headGeo, headMat, n);
  const poolGeo = new THREE.CircleGeometry(4.6, 24);
  poolGeo.rotateX(-Math.PI / 2);
  const pools = new THREE.InstancedMesh(poolGeo, poolMat, n);
  pools.renderOrder = 6;

  // Per-lamp world positions for the head halo sprites and dynamic lights.
  const haloPositions = new Float32Array(n * 3);
  const haloMeters = new Float32Array(n);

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

    const hx = L.x + L.dirX * ARM_LEN,
      hz = L.z + L.dirZ * ARM_LEN;
    L.lx = hx;
    L.ly = base + LIGHT_Y_OFFSET;
    L.lz = hz;
    haloPositions[i * 3] = hx;
    haloPositions[i * 3 + 1] = base + POLE_H - 0.18;
    haloPositions[i * 3 + 2] = hz;
    haloMeters[i] = HALO_SIZE;

    // pool centred under the lamp head, on the road surface
    const ry = roadAt ? roadAt(hx, hz, 9999) : -Infinity;
    const py = (ry > -Infinity ? ry : terrain.heightAt(hx, hz)) + 0.06;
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

  // ---- glowing halo sprites at the lamp heads (additive, depth-tested)
  const haloGeo = new THREE.BufferGeometry();
  haloGeo.setAttribute("position", new THREE.BufferAttribute(haloPositions, 3));
  haloGeo.setAttribute("aSize", new THREE.BufferAttribute(haloMeters, 1));
  haloGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(-600, 440, 400), 4000);
  const haloUniforms = {
    uNight: { value: 0 },
    uProjScale: { value: 1200 },
  };
  const haloMat = new THREE.ShaderMaterial({
    name: "LampHaloShader",
    uniforms: haloUniforms,
    vertexShader: haloVertexShader,
    fragmentShader: haloFragmentShader,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    toneMapped: true,
    fog: false,
  });
  const halos = new THREE.Points(haloGeo, haloMat);
  halos.name = "lamp-halos";
  halos.frustumCulled = false;
  halos.renderOrder = 5;
  group.add(halos);

  // ---- fixed pool of local lights following the nearest lamps
  const localLights = [];
  for (let i = 0; i < lightSlots; i++) {
    const light = new THREE.PointLight(
      LIGHT_COLOR,
      0,
      LIGHT_RANGE,
      LIGHT_DECAY,
    );
    light.position.set(0, -10000, 0);
    light.castShadow = false;
    group.add(light);
    localLights.push(light);
  }
  const nearestIdx = new Int32Array(lightSlots);
  const nearestD2 = new Float64Array(lightSlots);
  const range2 = LIGHT_RANGE * LIGHT_RANGE;
  let nightLevel = 0;

  group.userData.count = n;
  group.userData.setNight = (v) => {
    const k = Math.max(0, Math.min(1, v));
    nightLevel = k;
    headMat.emissiveIntensity = k * 1.9;
    poolMat.opacity = k * 0.4;
    pools.visible = k > 0.01;
    haloUniforms.uNight.value = k;
    halos.visible = k > 0.01;
    if (k <= 0.001) for (const light of localLights) light.intensity = 0;
  };
  // Called every frame from the main loop: camera position + viewport/projection
  // info used to size the head halos in physical pixels.
  group.userData.update = (camPos, viewportHeightPx, projectionY) => {
    haloUniforms.uProjScale.value = viewportHeightPx * projectionY * 0.5;
    if (nightLevel <= 0.001) return;

    nearestIdx.fill(-1);
    nearestD2.fill(range2);
    const last = lightSlots - 1;
    for (let i = 0; i < n; i++) {
      const L = lamps[i];
      const dx = L.lx - camPos.x,
        dy = L.ly - camPos.y,
        dz = L.lz - camPos.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= nearestD2[last]) continue;
      let j = last;
      while (j > 0 && d2 < nearestD2[j - 1]) {
        nearestD2[j] = nearestD2[j - 1];
        nearestIdx[j] = nearestIdx[j - 1];
        j--;
      }
      nearestD2[j] = d2;
      nearestIdx[j] = i;
    }
    for (let j = 0; j < lightSlots; j++) {
      const light = localLights[j];
      const idx = nearestIdx[j];
      if (idx < 0) {
        light.intensity = 0;
        continue;
      }
      const L = lamps[idx];
      light.position.set(L.lx, L.ly, L.lz);
      light.intensity = nightLevel * LIGHT_INTENSITY;
    }
  };
  return group;
}
