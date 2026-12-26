// Car for the walkable map: a planar single-track model (front/rear axle with
// a saturating tyre curve, weight transfer, friction ellipse, traction
// control, automatic gearbox, engine + drag + rolling resistance) on top of a
// 4-wheel ground sampler (slope plane, suspension, free fall over crests,
// per-axle road / grass grip). Also here: the chase camera and a small
// synthesised engine sound.

import * as THREE from "three";
import { clamp } from "./utils/math.js";

// ---------------------------------------------------------------- car mesh
// Corvette C6-inspired shape, built as smooth lofts rather than a plain
// extruded slab: keyed half-width / shoulder / centreline profiles along the
// length with round wheel-arch cut-outs, a separate glass canopy with a
// body-coloured roof, A-pillars and rear sail panels, plus the C6's signature
// exposed headlights and four round tail lamps.

const BODY_FLOOR = 0.17;
const BODY_SILL = 0.20;
// Bottom edge sweeps up toward the tail (and slightly toward the corners) so
// the rear fascia clears the road instead of sitting flat on it.
const REAR_LIFT = 0.16;
const REAR_CORNER_LIFT = 0.05;
const REAR_SWEEP_Z0 = -1.70;
const REAR_SWEEP_Z1 = -2.20;

function bodyFloor(z, x, halfWidth) {
  const t = Math.max(0, Math.min(1, (REAR_SWEEP_Z0 - z) / (REAR_SWEEP_Z0 - REAR_SWEEP_Z1)));
  if (t <= 0) return BODY_FLOOR;
  const s = t * t * (3 - 2 * t);
  const xr = Math.min(1, Math.abs(x) / halfWidth);
  return BODY_FLOOR + s * (REAR_LIFT + REAR_CORNER_LIFT * xr * xr);
}

// Keyed profiles run rear (-z) to front (+z). Units are metres in car space:
// x = half-width, y = height above the ground, z = length (+z is forward).
const BODY_W_KEYS = [
  [-2.20, 0.915], [-2.12, 0.945], [-1.98, 0.965], [-1.75, 1.000],
  [-1.45, 1.010], [-1.15, 0.975], [-0.80, 0.915], [-0.30, 0.880],
  [0.30, 0.875], [0.80, 0.885], [1.15, 0.915], [1.45, 0.935],
  [1.60, 0.915], [1.85, 0.890], [2.00, 0.860], [2.10, 0.835], [2.20, 0.780],
];
const BODY_C_KEYS = [
  [-2.20, 0.86], [-2.12, 0.885], [-2.00, 0.90], [-1.75, 0.92],
  [-1.45, 0.92], [-1.00, 0.91], [-0.50, 0.90], [0.20, 0.90],
  [0.65, 0.89], [1.00, 0.85], [1.45, 0.79], [1.70, 0.76],
  [1.90, 0.72], [2.05, 0.68], [2.15, 0.635], [2.20, 0.60],
];
const BODY_H_KEYS = [
  [-2.20, 0.88], [-2.12, 0.91], [-2.00, 0.94], [-1.75, 0.965],
  [-1.45, 0.975], [-1.15, 0.95], [-0.80, 0.925], [-0.30, 0.91],
  [0.30, 0.905], [0.80, 0.90], [1.00, 0.90], [1.20, 0.915],
  [1.45, 0.925], [1.60, 0.895], [1.80, 0.82], [2.00, 0.74],
  [2.15, 0.665], [2.20, 0.62],
];

// Canopy (greenhouse) keyed profiles: base half-width, roof half-width and
// roof height. Its base is buried in the body shell so glass emerges cleanly
// from the beltline / deck.
const CANOPY_WB_KEYS = [
  [-1.88, 0.735], [-1.60, 0.745], [-1.25, 0.735], [-0.80, 0.715],
  [-0.40, 0.70], [0.00, 0.70], [0.30, 0.71], [0.60, 0.72], [0.88, 0.72],
];
const CANOPY_WT_KEYS = [
  [-1.88, 0.71], [-1.60, 0.675], [-1.25, 0.645], [-0.80, 0.61],
  [-0.40, 0.58], [0.00, 0.57], [0.16, 0.57], [0.30, 0.595],
  [0.55, 0.645], [0.88, 0.70],
];
const CANOPY_YR_KEYS = [
  [-1.88, 0.885], [-1.75, 0.90], [-1.55, 0.955], [-1.25, 1.03],
  [-1.00, 1.10], [-0.75, 1.18], [-0.50, 1.235], [-0.25, 1.255],
  [-0.05, 1.245], [0.12, 1.21], [0.28, 1.14], [0.45, 1.055],
  [0.62, 0.975], [0.78, 0.91], [0.88, 0.865],
];

function keyProfile(keys, z) {
  const n = keys.length;
  if (z <= keys[0][0]) return keys[0][1];
  if (z >= keys[n - 1][0]) return keys[n - 1][1];
  let i = 0;
  while (i < n - 2 && z > keys[i + 1][0]) i++;
  const z1 = keys[i][0], z2 = keys[i + 1][0];
  const t = (z - z1) / (z2 - z1);
  const t2 = t * t, t3 = t2 * t;
  const p0 = keys[Math.max(0, i - 1)][1], p1 = keys[i][1];
  const p2 = keys[i + 1][1], p3 = keys[Math.min(n - 1, i + 2)][1];
  return 0.5 * (
    2 * p1 +
    (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  );
}

function bodyParams(z) {
  return {
    W: Math.max(0.2, keyProfile(BODY_W_KEYS, z)),
    C: keyProfile(BODY_C_KEYS, z),
    H: keyProfile(BODY_H_KEYS, z),
  };
}

// Wheel arch cut-outs: front wheel centre z=+1.45 (r 0.34), rear z=-1.45
// (r 0.36). Returns the fender lip height at z and how deep into the arch.
function archInfo(z) {
  let yLip = BODY_SILL, arch = 0;
  for (const [wz, wy, ar] of [[1.45, 0.34, 0.43], [-1.45, 0.36, 0.47]]) {
    const dz = z - wz;
    if (Math.abs(dz) < ar) {
      const a = wy + Math.sqrt(ar * ar - dz * dz);
      if (a > yLip) {
        yLip = a;
        arch = Math.max(arch, Math.min(1, (a - BODY_SILL) / 0.30));
      }
    }
  }
  return { yLip, arch };
}

function bodySideX(z, y) {
  const { W, H } = bodyParams(z);
  const { yLip } = archInfo(z);
  const sideEndY = Math.max(yLip + 0.015, H - 0.055);
  const t = Math.max(0, Math.min(1, (y - yLip) / (sideEndY - yLip)));
  const xf = 0.955 + 0.05 * Math.sin(Math.PI * t) - 0.025 * t * t;
  return W * xf;
}

// Shared grid loft: rows run rear->front (increasing z), each row is a list
// of [x, y, z] points ordered counter-clockwise around the car's exterior
// when seen from the front (+z). `closed` wraps each row around.
function buildGrid(rows, closed = false) {
  const P = rows[0].length;
  const pos = [];
  for (const row of rows) for (const p of row) pos.push(p[0], p[1], p[2]);
  const idx = [];
  const lim = closed ? P : P - 1;
  for (let s = 0; s < rows.length - 1; s++) {
    for (let p = 0; p < lim; p++) {
      const p1 = (p + 1) % P;
      const a = s * P + p, b = s * P + p1;
      const c = (s + 1) * P + p, d = (s + 1) * P + p1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// Rounded rectangle in the x-y plane, extruded symmetrically along z.
function roundedRectGeo(w, h, r, depth) {
  const s = new THREE.Shape();
  const hw = w / 2, hh = h / 2;
  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + r);
  s.lineTo(hw, hh - r);
  s.quadraticCurveTo(hw, hh, hw - r, hh);
  s.lineTo(-hw + r, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - r);
  s.lineTo(-hw, -hh + r);
  s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  const g = new THREE.ExtrudeGeometry(s, {
    depth, bevelEnabled: false, curveSegments: 6,
  });
  g.translate(0, 0, -depth / 2);
  return g;
}

function buildBodyGeometry() {
  const N = 110, z0 = -2.20, z1 = 2.20;
  const zs = [];
  for (let i = 0; i <= N; i++) zs.push(z0 + (z1 - z0) * (i / N));
  const rings = [];
  for (const z of zs) {
    const { W, C, H } = bodyParams(z);
    const { yLip: archLip, arch } = archInfo(z);
    const xLip = W * 0.955;
    const xTuck = (0.78 * W) * (1 - arch) + 0.62 * arch;
    const floorAt = (x) => bodyFloor(z, x, xLip);
    const yLip = Math.max(archLip, floorAt(xLip));
    const sideEndY = Math.max(yLip + 0.015, H - 0.055);
    const half = [];
    const add = (x, y, well) => half.push({ x, y, well });
    // underside and wheel-well (ground can be seen under the car)
    add(0, floorAt(0), true);
    add(xTuck * 0.62, floorAt(xTuck * 0.62), true);
    add(xTuck, floorAt(xTuck) + 0.012, true);
    // keep every station's ring the same length (never branch on the arch)
    add(xTuck + 0.014, (floorAt(xTuck) + yLip) * 0.5, true);
    add(xTuck + 0.008, yLip, true);
    add(xLip, yLip, true);
    // body side: tumbles in toward the shoulder, bulges at mid-height
    for (let s = 1; s <= 4; s++) {
      const t = s / 4;
      const y = yLip + (sideEndY - yLip) * t;
      const xf = 0.955 + 0.05 * Math.sin(Math.PI * t) - 0.025 * t * t;
      add(W * xf, y, false);
    }
    // shoulder / fender crest
    add(W * 0.875, H, false);
    // hood / deck / beltline surface: centreline C rises to shoulder H
    for (let j = 1; j <= 3; j++) {
      const t = 1 - j / 4;
      add(W * 0.875 * t, C + (H - C) * t * t, false);
    }
    add(0, C, false);
    const ring = half.slice();
    for (let i = half.length - 2; i >= 1; i--)
      ring.push({ x: -half[i].x, y: half[i].y, well: half[i].well });
    rings.push(ring);
  }
  const P = rings[0].length;
  const pos = [];
  let maxYF = -Infinity, maxYR = -Infinity, minYF = Infinity, minYR = Infinity;
  rings.forEach((ring, s) => {
    for (const p of ring) {
      pos.push(p.x, p.y, zs[s]);
      if (s === 0) {
        if (p.y > maxYR) maxYR = p.y;
        if (p.y < minYR) minYR = p.y;
      }
      if (s === rings.length - 1) {
        if (p.y > maxYF) maxYF = p.y;
        if (p.y < minYF) minYF = p.y;
      }
    }
  });
  const skinIdx = [], wellIdx = [];
  for (let s = 0; s < rings.length - 1; s++) {
    for (let p = 0; p < P; p++) {
      const p1 = (p + 1) % P;
      const a = s * P + p, b = s * P + p1;
      const c = (s + 1) * P + p, d = (s + 1) * P + p1;
      const arr = rings[s][p].well && rings[s][p1].well ? wellIdx : skinIdx;
      arr.push(a, b, c, b, d, c);
    }
  }
  // slightly domed front and rear fascia caps
  const cF = pos.length / 3;
  pos.push(0, (minYF + maxYF) / 2, z1 + 0.02);
  const cR = pos.length / 3;
  pos.push(0, (minYR + maxYR) / 2, z0 - 0.006);
  const sFront = (rings.length - 1) * P;
  for (let p = 0; p < P; p++) {
    const p1 = (p + 1) % P;
    skinIdx.push(cF, sFront + p, sFront + p1);
    skinIdx.push(cR, p1, p);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex([...skinIdx, ...wellIdx]);
  geo.addGroup(0, skinIdx.length, 0);
  geo.addGroup(skinIdx.length, wellIdx.length, 1);
  geo.computeVertexNormals();
  return geo;
}

function canopyAt(z) {
  return {
    wb: Math.max(0.2, keyProfile(CANOPY_WB_KEYS, z)),
    wt: Math.max(0.1, keyProfile(CANOPY_WT_KEYS, z)),
    yr: keyProfile(CANOPY_YR_KEYS, z),
    h: 0.065,
    baseY: 0.84,
  };
}

function canopyRight(z) {
  const { wb, wt, yr, h, baseY } = canopyAt(z);
  const pts = [];
  for (let s = 0; s <= 4; s++) {
    const t = s / 4;
    const x = wb + (wt - wb) * (0.75 * t + 0.25 * t * t);
    pts.push([x, baseY + (yr - h - baseY) * t]);
  }
  for (let j = 1; j <= 4; j++) {
    const a = (1 - j / 4) * Math.PI / 2;
    pts.push([wt * Math.sin(a), yr - h * (1 - Math.cos(a))]);
  }
  return pts;
}

function buildCanopyGeometry() {
  const rows = [];
  for (let z = -1.88; z <= 0.881; z += 0.04) {
    const right = canopyRight(z);
    const ring = right.slice();
    for (let i = right.length - 2; i >= 0; i--) ring.push([-right[i][0], right[i][1]]);
    rows.push(ring.map(([x, y]) => [x, y, z]));
  }
  return buildGrid(rows, false);
}

// Body-coloured roof skin lying just above the glass canopy.
function buildRoofGeometry() {
  const rows = [];
  for (let z = -0.44; z <= 0.171; z += 0.04) {
    const { wt, yr, h } = canopyAt(z);
    const xt = wt * 0.93;
    const row = [];
    for (let j = 0; j <= 8; j++) {
      const u = 1 - j / 4;
      const x = xt * u;
      const r = Math.min(1, Math.abs(x / wt));
      const y = yr - h * (1 - Math.sqrt(1 - r * r)) + 0.013;
      row.push([x * 1.012, y, z]);
    }
    rows.push(row);
  }
  return buildGrid(rows, false);
}

// Body-coloured A-pillar / rear buttress skin wrapping the canopy side from
// the roof shoulder (at `innerFrac` of the roof half-width) down to the belt.
function buildCanopySide(side, z0, z1, innerFrac) {
  const rows = [];
  for (let z = z0; z <= z1 + 1e-6; z += 0.04) {
    const { wb, wt, yr, h, baseY } = canopyAt(z);
    const fs = Math.min(0.97, innerFrac);
    const pts = [];
    for (let j = 0; j <= 2; j++) {
      const fr = fs + (1 - fs) * (j / 2);
      const x = wt * fr;
      const y = yr - h * (1 - Math.sqrt(Math.max(0, 1 - fr * fr)));
      pts.push([x * 1.035 + 0.004, y + 0.014, z]);
    }
    for (let s = 3; s >= 0; s--) {
      const t = s / 4;
      const x = wb + (wt - wb) * (0.75 * t + 0.25 * t * t);
      const y = baseY + (yr - h - baseY) * t;
      pts.push([x * 1.028 + 0.003, y + 0.008, z]);
    }
    rows.push(side < 0 ? pts.map(([x, y]) => [-x, y, z]) : pts);
  }
  return buildGrid(rows, false);
}

function makeWheelAssets(radius, width, rimR) {
  // open tyre barrel + flat sidewall rings; the dark rim barrel is recessed
  // well inboard of the outer face so the twin spokes sit clearly in front
  const tireGeo = new THREE.CylinderGeometry(radius, radius, width, 28, 1, true);
  tireGeo.rotateZ(Math.PI / 2);
  const wallGeo = new THREE.RingGeometry(rimR * 0.93, radius, 28);
  wallGeo.rotateY(Math.PI / 2);
  const barrelGeo = new THREE.CylinderGeometry(rimR * 0.90, rimR * 0.90, width * 0.56, 24);
  barrelGeo.rotateZ(Math.PI / 2);
  const lipGeo = new THREE.TorusGeometry(rimR * 0.90, 0.018, 8, 28);
  lipGeo.rotateY(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(rimR * 0.25, rimR * 0.25, width * 0.88, 18);
  hubGeo.rotateZ(Math.PI / 2);
  const capGeo = new THREE.CylinderGeometry(rimR * 0.12, rimR * 0.12, width * 0.94, 16);
  capGeo.rotateZ(Math.PI / 2);
  const spokeGeo = new THREE.BoxGeometry(0.028, rimR * 0.90, 0.032);
  spokeGeo.translate(0, rimR * 0.47, 0);
  return {
    tireGeo, wallGeo, barrelGeo, lipGeo, hubGeo, capGeo, spokeGeo,
    width, rimR, faceX: width / 2 - 0.022,
  };
}

function buildCarAssets() {
  const assets = {};

  assets.carBodyGeo = buildBodyGeometry();
  assets.carCanopyGeo = buildCanopyGeometry();
  assets.carRoofGeo = buildRoofGeometry();
  assets.carPillarGeoR = buildCanopySide(1, 0.48, 0.86, 0.86);
  assets.carPillarGeoL = buildCanopySide(-1, 0.48, 0.86, 0.86);
  assets.carButtressGeoR = buildCanopySide(1, -1.86, -1.12, 0.80);
  assets.carButtressGeoL = buildCanopySide(-1, -1.86, -1.12, 0.80);

  assets.wheelFront = makeWheelAssets(0.34, 0.27, 0.232);
  assets.wheelRear = makeWheelAssets(0.36, 0.32, 0.248);

  assets.matGlass = new THREE.MeshPhysicalMaterial({
    color: 0x0a1116,
    roughness: 0.07,
    metalness: 0.22,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    transparent: true,
    opacity: 0.91,
  });
  assets.matWheel = new THREE.MeshStandardMaterial({
    color: 0x0d0d0f,
    roughness: 0.92,
    side: THREE.DoubleSide,
  });
  assets.matRim = new THREE.MeshStandardMaterial({
    color: 0xd8dde2,
    metalness: 0.88,
    roughness: 0.22,
  });
  assets.matBarrel = new THREE.MeshStandardMaterial({
    color: 0x25282b,
    metalness: 0.35,
    roughness: 0.6,
  });

  return assets;
}

// Four central exhaust tips (also where the exhaust smoke emits from).
const EXHAUST_XS = [-0.225, -0.082, 0.082, 0.225];
const EXHAUST_Y = 0.40;
const EXHAUST_Z = -2.262;

// ---------------------------------------------------------------- exhaust smoke
// World-space soft points emitted from the exhaust tips under throttle.
// One draw call; the small particle pool is simulated and faded on the CPU.
class ExhaustSmoke {
  constructor(scene) {
    this.max = 96;
    this.parts = Array.from({ length: this.max }, () => ({
      age: 1, ttl: 0, x: 0, y: -9999, z: 0,
      vx: 0, vy: 0, vz: 0, s0: 0, s1: 0, a0: 0, shade: 1,
    }));
    this.cursor = 0;
    this.tip = 0;
    this.acc = 0;
    this.pos = new Float32Array(this.max * 3);
    this.size = new Float32Array(this.max);
    this.alpha = new Float32Array(this.max);
    this.shade = new Float32Array(this.max).fill(1);
    const geo = new THREE.BufferGeometry();
    const attr = (arr, n) => {
      const a = new THREE.BufferAttribute(arr, n);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    geo.setAttribute("position", attr(this.pos, 3));
    geo.setAttribute("aSize", attr(this.size, 1));
    geo.setAttribute("aAlpha", attr(this.alpha, 1));
    geo.setAttribute("aShade", attr(this.shade, 1));
    this.geo = geo;
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uScale: { value: 500 },
        uNight: { value: 0 },
      },
      vertexShader: `
        attribute float aSize;
        attribute float aAlpha;
        attribute float aShade;
        uniform float uScale;
        varying float vAlpha;
        varying float vShade;
        void main() {
          vAlpha = aAlpha;
          vShade = aShade;
          if (aAlpha <= 0.001) {
            gl_PointSize = 0.0;
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = min(aSize * uScale / max(0.25, -mv.z), 180.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform float uNight;
        varying float vAlpha;
        varying float vShade;
        void main() {
          vec2 d = gl_PointCoord - vec2(0.5);
          float r2 = dot(d, d);
          if (r2 > 0.25) discard;
          float soft = 1.0 - smoothstep(0.015, 0.25, r2);
          float wisps = 0.88 + 0.12 * sin(d.x * 22.0 + vShade * 19.0)
                                  * sin(d.y * 19.0 - vShade * 13.0);
          soft *= wisps;
          vec3 col = mix(vec3(0.78, 0.79, 0.81), vec3(0.26, 0.28, 0.32), uNight);
          gl_FragColor = vec4(col * vShade, soft * vAlpha);
        }
      `,
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    scene.add(this.points);
    this.enabled = true;
  }

  setEnabled(v) {
    if (this.enabled === v) return;
    this.enabled = v;
    this.points.visible = v;
    if (!v) this.clear();
  }

  setNight(v) {
    this.mat.uniforms.uNight.value = Math.max(0, Math.min(1, v));
  }

  clear() {
    for (const p of this.parts) p.ttl = 0;
    this.acc = 0;
    this.alpha.fill(0);
    this.size.fill(0);
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
    this.geo.attributes.aAlpha.needsUpdate = true;
  }

  update(dt, car, tmp) {
    if (!this.enabled) return;
    const throttle = Math.max(0, Math.min(1, car.throttle));
    // More gas -> more puffs, thicker/darker and longer-lived smoke.
    if (throttle > 0.05) this.acc += dt * (2 + 15 * throttle * throttle);
    else this.acc = 0;
    const sn = Math.sin(car.rotation), cs = Math.cos(car.rotation);
    while (this.acc >= 1) {
      this.acc -= 1;
      const p = this.parts[this.cursor];
      this.cursor = (this.cursor + 1) % this.max;
      tmp.set(
        EXHAUST_XS[this.tip++ % EXHAUST_XS.length],
        EXHAUST_Y + 0.005,
        EXHAUST_Z,
      );
      car.body.localToWorld(tmp);
      const back = 2.2 + throttle * 5.5 + Math.random() * 1.2;
      const spread = 0.5 + (1 - throttle) * 0.35;
      p.age = 0;
      p.ttl = 0.42 + Math.random() * 0.38 + throttle * 0.16;
      p.x = tmp.x + (Math.random() - 0.5) * 0.025;
      p.y = tmp.y + (Math.random() - 0.5) * 0.02;
      p.z = tmp.z + (Math.random() - 0.5) * 0.025;
      p.vx = car.velocity.x * 0.72 - sn * back + cs * (Math.random() - 0.5) * spread;
      p.vz = car.velocity.z * 0.72 - cs * back - sn * (Math.random() - 0.5) * spread;
      p.vy = 0.25 + Math.random() * 0.55 + throttle * 0.25;
      p.s0 = 0.10 + Math.random() * 0.07 + throttle * 0.03;
      p.s1 = 0.32 + Math.random() * 0.22 + throttle * 0.16;
      p.a0 = 0.045 + Math.random() * 0.035 + throttle * 0.065;
      p.shade = 0.72 + Math.random() * 0.32 - throttle * 0.12;
    }

    const scale =
      Math.min(window.innerHeight, 1400) *
      0.55 *
      Math.min(window.devicePixelRatio || 1, 2);
    this.mat.uniforms.uScale.value = scale;
    const dragXZ = Math.exp(-dt * 1.7);
    const dragY = Math.exp(-dt * 1.1);
    for (let i = 0; i < this.max; i++) {
      const p = this.parts[i];
      if (p.ttl <= 0) {
        this.alpha[i] = 0;
        this.size[i] = 0;
        continue;
      }
      p.age += dt;
      if (p.age >= p.ttl) {
        p.ttl = 0;
        this.alpha[i] = 0;
        this.size[i] = 0;
        continue;
      }
      p.vx *= dragXZ;
      p.vz *= dragXZ;
      p.vy = p.vy * dragY + 0.35 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const t = p.age / p.ttl;
      const grow = 1 - (1 - t) * (1 - t);
      const fadeIn = Math.min(1, t / 0.12);
      const fadeOut = Math.pow(1 - t, 1.35);
      this.pos[i * 3] = p.x;
      this.pos[i * 3 + 1] = p.y;
      this.pos[i * 3 + 2] = p.z;
      this.size[i] = p.s0 + (p.s1 - p.s0) * grow;
      this.alpha[i] = p.a0 * fadeIn * fadeOut;
      this.shade[i] = p.shade;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
    this.geo.attributes.aAlpha.needsUpdate = true;
    this.geo.attributes.aShade.needsUpdate = true;
  }
}

// ---------------------------------------------------------------- skid marks
// World-space dark tyre ribbons left by sliding rear tyres. Cross-sections
// follow the road surface while traction is lost, then each segment fades out
// after a few seconds. One dynamic mesh; expired segments are compacted in place.
const SKID_LIFE = 4.2; // seconds before a mark is gone
const SKID_FADE = 1.6; // seconds of fade at the end
const SKID_STEP = 0.28; // min distance between ribbon cross-sections (m)
const SKID_WIDTH = 0.27; // rear tyre tread width (m)
const SKID_MAX = 1800; // two full tracks for the whole lifetime at top speed

class SkidMarks {
  constructor(scene) {
    this.segs = [];
    this.prev = [null, null];
    this.pos = new Float32Array(SKID_MAX * 12);
    this.alpha = new Float32Array(SKID_MAX * 4);
    const side = new Float32Array(SKID_MAX * 4);
    const index = new Uint16Array(SKID_MAX * 6);
    for (let i = 0; i < SKID_MAX; i++) {
      const b = i * 4;
      side[b] = -1;
      side[b + 1] = 1;
      side[b + 2] = 1;
      side[b + 3] = -1;
      const o = i * 6;
      index[o] = b;
      index[o + 1] = b + 1;
      index[o + 2] = b + 2;
      index[o + 3] = b;
      index[o + 4] = b + 2;
      index[o + 5] = b + 3;
    }
    const geo = new THREE.BufferGeometry();
    const attr = (arr, n) => {
      const a = new THREE.BufferAttribute(arr, n);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    geo.setAttribute("position", attr(this.pos, 3));
    geo.setAttribute("aAlpha", attr(this.alpha, 1));
    geo.setAttribute("aSide", new THREE.BufferAttribute(side, 1));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.setDrawRange(0, 0);
    this.geo = geo;
    this.mat = new THREE.ShaderMaterial({
      vertexShader: `
        attribute float aAlpha;
        attribute float aSide;
        varying float vAlpha;
        varying float vSide;
        void main() {
          vAlpha = aAlpha;
          vSide = aSide;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        varying float vSide;
        void main() {
          float edge = 1.0 - smoothstep(0.62, 1.0, abs(vSide));
          float a = vAlpha * edge;
          if (a <= 0.001) discard;
          gl_FragColor = vec4(0.028, 0.027, 0.025, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -8,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  clear() {
    this.segs.length = 0;
    this.prev[0] = this.prev[1] = null;
    this.geo.setDrawRange(0, 0);
    this.mesh.visible = false;
  }

  update(dt, car = null) {
    if (car) {
      const skid = car.skid || 0;
      const speed = Math.hypot(car.velocity.x, car.velocity.z);
      const active = !car.airborne && skid > 0.08 && speed > 1.2;
      if (!active) {
        this.prev[0] = this.prev[1] = null;
      } else {
        const sn = Math.sin(car.rotation), cs = Math.cos(car.rotation);
        const hw = car.track / 2;
        const half = SKID_WIDTH / 2;
        const strength = clamp((skid - 0.08) / 0.65, 0, 1);
        const alpha = 0.26 + 0.34 * strength;
        const step2 = SKID_STEP * SKID_STEP;
        for (let k = 0; k < 2; k++) {
          const side = k === 0 ? hw : -hw; // RL (+left), RR (-left)
          const wx = car.position.x - sn * car.b + cs * side;
          const wz = car.position.z - cs * car.b - sn * side;
          const wg = car.surfaceAt(wx, wz, car.position.y + 0.6);
          if (!car.onRoad(wx, wz, wg)) {
            this.prev[k] = null;
            continue;
          }
          const ox = cs * half, oz = -sn * half;
          const exL = wx + ox, ezL = wz + oz;
          const exR = wx - ox, ezR = wz - oz;
          const yL = car.surfaceAt(exL, ezL, wg + 0.6) + 0.022;
          const yR = car.surfaceAt(exR, ezR, wg + 0.6) + 0.022;
          const cur = { cx: wx, cz: wz, p: [exL, yL, ezL, exR, yR, ezR] };
          const prev = this.prev[k];
          if (!prev) {
            this.prev[k] = cur;
            continue;
          }
          const dx = wx - prev.cx, dz = wz - prev.cz;
          if (dx * dx + dz * dz < step2) continue;
          const pp = prev.p, qp = cur.p;
          if (this.segs.length >= SKID_MAX) this.segs.shift();
          this.segs.push({
            p: [
              pp[0], pp[1], pp[2], pp[3], pp[4], pp[5],
              qp[3], qp[4], qp[5], qp[0], qp[1], qp[2],
            ],
            age: 0,
            a: alpha,
          });
          this.prev[k] = cur;
        }
      }
    } else {
      this.prev[0] = this.prev[1] = null;
    }

    // age/fade active segments and compact them into the geometry buffer
    let w = 0;
    for (let i = 0; i < this.segs.length; i++) {
      const s = this.segs[i];
      s.age += dt;
      const remain = SKID_LIFE - s.age;
      if (remain <= 0) continue;
      const t = Math.min(1, remain / SKID_FADE);
      const fade = t * t * (3 - 2 * t);
      const o = w * 12, p = s.p;
      for (let j = 0; j < 12; j++) this.pos[o + j] = p[j];
      const ao = w * 4;
      const a = s.a * fade;
      this.alpha[ao] = this.alpha[ao + 1] = this.alpha[ao + 2] = this.alpha[ao + 3] = a;
      this.segs[w++] = s;
    }
    this.segs.length = w;
    this.geo.setDrawRange(0, w * 6);
    this.mesh.visible = w > 0;
    if (w > 0) {
      this.geo.attributes.position.needsUpdate = true;
      this.geo.attributes.aAlpha.needsUpdate = true;
    }
  }
}

// Suspension: four independent spring/dampers on the sprung body, relative to
// the wheel contact plane. Stiffness per wheel gives ~1.5 Hz heave, ~1.6 Hz
// pitch and ~1.8 Hz roll with ~0.65-0.8 damping ratio.
const SUS_K = 29000; // N/m per wheel
const SUS_C = 4000; // N*s/m per wheel
const SUS_BUMP_K = 170000; // progressive bump/droop stop rate
const SUS_BUMP_C = 9000; // bump/droop stop damping
const SUS_COMP_MAX = 0.085; // compression before the bump stop (m)
const SUS_DROOP_MAX = 0.085; // extension before the droop stop (m)
const SUS_I_PITCH = 2300; // sprung pitch inertia (kg*m^2)
const SUS_I_ROLL = 600; // sprung roll inertia (kg*m^2)
const SUS_HEAVE_UP = 0.11;
const SUS_HEAVE_DOWN = 0.13;
const SUS_PITCH_MAX = 0.075;
const SUS_ROLL_MAX = 0.1;

// ---------------------------------------------------------------- helpers
const G = 9.81;
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
// sign() that is continuous through zero: no jitter when something stands still
const softSign = (x, w) => clamp(x / w, -1, 1);
const angDiff = (a, b) => {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
};

// Lateral tyre force (simplified "magic formula"): rises linearly with slip
// angle, peaks near 8.7 deg and then falls to ~76 % of the peak, so a car that
// is pushed past the limit slides instead of snapping back or sticking.
const TYRE_B = 12,
  TYRE_C = 1.3; // gentler falloff past the peak: slides are catchable
const tyreLat = (alpha, D) => -D * Math.sin(TYRE_C * Math.atan(TYRE_B * alpha));

// ---------------------------------------------------------------- car
// Axes used by the physics: heading psi (== this.rotation), forward = (sin, cos),
// "left" = (cos, -sin). Positive steering / yaw rate = turning left.
export class Car {
  constructor({ scene, surfaceAt, blocked, roadAt = null, tunnelAt = null, color = 0xc4453c }) {
    this.surfaceAt = surfaceAt;
    this.blocked = blocked;
    this.roadAt = roadAt;
    this.tunnelAt = tunnelAt;

    // ---- chassis (a mid-size hatchback with ~150 hp, rear-wheel drive)
    this.mass = 1300;
    this.a = 1.45; // CG -> front axle
    this.b = 1.45; // CG -> rear axle
    this.L = this.a + this.b;
    this.track = 1.64; // matches the mesh
    this.hCG = 0.52; // centre of gravity height (weight transfer)
    this.Iz = 2300; // yaw inertia
    this.cdA = 0.62; // drag area
    // ---- drivetrain
    this.idleRpm = 900;
    this.redRpm = 6600;
    this.peakTorque = 235; // Nm
    this.finalDrive = 3.9;
    this.wheelR = 0.32;
    this.gearRatios = [3.6, 2.2, 1.55, 1.15, 0.9, 0.72]; // 6th: cruising overdrive
    this.reverseRatio = 3.4;
    this.maxBrake = 1.35; // x g pedal demand (tyre grip limits the actual decel)
    this.vMax = 58; // m/s, electronic limiter (~210 km/h)
    this.tractionControl = 0.62; // share of rear grip the throttle may use

    // ---- state
    this.position = new THREE.Vector3(); // on the ground below the CG
    this.rotation = 0;
    this.velocity = new THREE.Vector3(); // world, horizontal
    this.u = 0; // body speed along the heading
    this.vl = 0; // body speed to the left
    this.yawRate = 0;
    this.steering = 0; // -1..1 pedal-like input state
    this.steerAngle = 0; // front wheel angle (rad)
    this.gear = 0; // index into gearRatios, -1 = reverse
    this.rpm = this.idleRpm;
    this.shiftTimer = 0;
    this.throttle = 0;
    this.brakeLevel = 0;
    this.brakeLatch = 0; // 1 = S braking from forward, -1 = W braking from reverse
    this.stopHold = 0;
    this.vy = 0;
    this.airborne = false;
    this.slopePitch = 0; // plane through the wheels, nose-up positive
    this.slopeRoll = 0; // left side up positive
    this.pitchS = 0; // smoothed wheel-plane angles
    this.rollS = 0;
    this.bounce = 0; // sprung heave relative to the wheel plane (m)
    this.bounceV = 0;
    this.susPitch = 0; // sprung pitch (nose-up positive) / roll (left-up positive)
    this.susPitchV = 0;
    this.susRoll = 0;
    this.susRollV = 0;
    this.susForce = [0, 0, 0, 0]; // corner spring/damper force (N)
    this.wheelResid = [0, 0, 0, 0]; // ground height under each wheel above the plane
    this.wheelResidPrev = [0, 0, 0, 0];
    this.gF = 0; // filtered ground height under the CG
    this.gPrev = 0;
    this.vyG = 0;
    this.accLong = 0; // m/s^2 along the heading (tyres + drag)
    this.accLat = 0;
    this.slipAngle = 0; // body slip angle (rad)
    this.skid = 0; // 0..1, how hard the tyres are sliding
    this.onRoadFrac = 1;
    this.speedMs = 0;
    this.v_long = 0; // kept for compatibility with the old API
    this.landed = 0; // time since the last hard landing (for effects)
    this.wheelGround = [0, 0, 0, 0];

    // ---- graphics
    this.assets = buildCarAssets();
    this.group = new THREE.Group();
    this.group.rotation.order = "YXZ";
    this.buildGraphics(color);
    this.group.visible = false;
    scene.add(this.group);
    this.exhaustSmoke = new ExhaustSmoke(scene);
    this._smokePos = new THREE.Vector3();
    this.skidMarks = new SkidMarks(scene);
  }

  buildGraphics(colorHex) {
    const {
      carBodyGeo, carCanopyGeo, carRoofGeo,
      carPillarGeoR, carPillarGeoL, carButtressGeoR, carButtressGeoL,
      matGlass, matWheel, matRim, matBarrel, wheelFront, wheelRear,
    } = this.assets;

    // the body is a child so that it can roll / pitch on its springs while
    // the wheels stay on the road
    this.body = new THREE.Group();
    this.group.add(this.body);

    const bodyMat = new THREE.MeshPhysicalMaterial({
      color: colorHex,
      roughness: 0.3,
      metalness: 0.16,
      clearcoat: 0.86,
      clearcoatRoughness: 0.16,
      side: THREE.DoubleSide,
    });
    const underMat = new THREE.MeshStandardMaterial({ color: 0x101113, roughness: 0.95 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x151719, roughness: 0.85 });
    const chromeMat = new THREE.MeshStandardMaterial({ color: 0xd9dde1, metalness: 0.92, roughness: 0.16, side: THREE.DoubleSide });
    const plateMat = new THREE.MeshStandardMaterial({ color: 0xeef0ee, roughness: 0.5 });
    const amberMat = new THREE.MeshStandardMaterial({ color: 0xd97c1e, emissive: 0x7a3c00, emissiveIntensity: 0.35 });
    const bezelMat = new THREE.MeshStandardMaterial({ color: 0x191b1d, metalness: 0.45, roughness: 0.4 });
    const mirrorMat = new THREE.MeshStandardMaterial({ color: 0xa8bccd, metalness: 0.9, roughness: 0.08 });

    const addMesh = (geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      m.castShadow = true;
      this.body.add(m);
      return m;
    };
    const addBox = (mat, sx, sy, sz, x, y, z, rx = 0, ry = 0, rz = 0) =>
      addMesh(new THREE.BoxGeometry(sx, sy, sz), mat, x, y, z, rx, ry, rz);

    // ---- body shell, glass canopy and painted roof / pillars
    const body = new THREE.Mesh(carBodyGeo, [bodyMat, underMat]);
    body.castShadow = true;
    body.receiveShadow = true;
    this.body.add(body);

    const glass = new THREE.Mesh(carCanopyGeo, matGlass);
    glass.castShadow = false;
    this.body.add(glass);
    addMesh(carRoofGeo, bodyMat);
    addMesh(carPillarGeoR, bodyMat);
    addMesh(carPillarGeoL, bodyMat);
    addMesh(carButtressGeoR, bodyMat);
    addMesh(carButtressGeoL, bodyMat);

    // ---- rear: recessed C6-style optics with dark bezels and concentric lenses
    this.tailLightMat = new THREE.MeshPhysicalMaterial({
      color: 0x65070b, emissive: 0xff120a, emissiveIntensity: 0.18,
      roughness: 0.22, metalness: 0.18, clearcoat: 1, clearcoatRoughness: 0.08,
    });
    this.reverseLightMat = new THREE.MeshStandardMaterial({
      color: 0xaab3b7, emissive: 0xffffff, emissiveIntensity: 0.05, roughness: 0.3,
    });
    const tailDark = new THREE.MeshPhysicalMaterial({
      color: 0x25090b, metalness: 0.3, roughness: 0.3, clearcoat: 0.8,
    });
    const tailAccent = new THREE.MeshStandardMaterial({
      color: 0x8c1415, emissive: 0x620606, emissiveIntensity: 0.15,
      metalness: 0.35, roughness: 0.25,
    });
    const disc = (r, depth) => {
      const g = new THREE.CylinderGeometry(r, r, depth, 40);
      g.rotateX(Math.PI / 2);
      return g;
    };
    const tailBezelGeo = disc(0.122, 0.045);
    const tailLensGeo = disc(0.105, 0.018);
    const tailRingGeo = new THREE.TorusGeometry(0.085, 0.006, 8, 40);
    const innerRingGeo = new THREE.TorusGeometry(0.052, 0.004, 8, 32);
    const revGeo = disc(0.031, 0.012);
    const centerGeo = disc(0.039, 0.012);
    for (const sx of [-0.665, -0.40, 0.40, 0.665]) {
      const inner = Math.abs(sx) < 0.5;
      addMesh(tailBezelGeo, bezelMat, sx, 0.715, -2.19);
      addMesh(tailLensGeo, this.tailLightMat, sx, 0.715, -2.215);
      addMesh(tailRingGeo, tailAccent, sx, 0.715, -2.227);
      addMesh(innerRingGeo, tailDark, sx, 0.715, -2.228);
      addMesh(centerGeo, tailDark, sx, 0.715, -2.228);
      if (inner) addMesh(revGeo, this.reverseLightMat, sx, 0.715, -2.237);
      // Fine radial lens fluting, kept subtle rather than emissive.
      for (let k = 0; k < 16; k++) {
        const a = k * Math.PI / 8;
        addBox(tailAccent, 0.003, 0.012, 0.002,
          sx + Math.sin(a) * 0.096, 0.715 + Math.cos(a) * 0.096,
          -2.226, 0, 0, -a);
      }
    }

    // ---- rear fascia trim: recessed plate and quad centre exhaust
    addBox(trimMat, 0.46, 0.15, 0.03, 0, 0.62, -2.195);
    addBox(plateMat, 0.40, 0.105, 0.018, 0, 0.62, -2.207);
    const tipGeo = new THREE.CylinderGeometry(0.05, 0.05, 0.14, 18);
    tipGeo.rotateX(Math.PI / 2);
    const boreGeo = new THREE.CylinderGeometry(0.039, 0.039, 0.008, 16);
    boreGeo.rotateX(Math.PI / 2);
    for (const sx of EXHAUST_XS) {
      addMesh(tipGeo, chromeMat, sx, EXHAUST_Y, -2.19);
      addMesh(boreGeo, trimMat, sx, EXHAUST_Y, -2.261);
    }

    // ---- rear diffuser: upswept undertray with six vertical strakes.
    // Keep the trailing edge below the quad tips and above the road.
    const diffuserMat = new THREE.MeshStandardMaterial({
      color: 0x202327, roughness: 0.72, metalness: 0.18,
      side: THREE.DoubleSide,
    });
    const diffuserRows = [];
    for (let j = 0; j <= 8; j++) {
      const t = j / 8;
      const z = -1.72 - 0.52 * t;
      const width = 0.69 + 0.15 * t;
      const y = 0.155 + 0.155 * t * t;
      const row = [];
      for (let i = 0; i <= 8; i++) {
        const u = i / 4 - 1;
        row.push([u * width, y + 0.018 * u * u, z]);
      }
      diffuserRows.push(row);
    }
    addMesh(buildGrid(diffuserRows, false), diffuserMat);
    // Fins follow the ramp, with a tapered leading edge and rounded-looking
    // sloped trailing edge. The centre pair leave room for the exhaust tips.
    const finShape = new THREE.Shape();
    finShape.moveTo(-1.73, 0.155);
    finShape.lineTo(-2.24, 0.31);
    finShape.lineTo(-2.24, 0.18);
    finShape.lineTo(-2.17, 0.145);
    finShape.lineTo(-1.80, 0.135);
    finShape.closePath();
    const finGeo = new THREE.ExtrudeGeometry(finShape, {
      depth: 0.018, bevelEnabled: false,
    });
    // Shape coordinates are (z,y); extrusion becomes the lateral axis.
    finGeo.rotateY(-Math.PI / 2);
    for (const x of [-0.73, -0.49, -0.29, 0.29, 0.49, 0.73]) {
      addMesh(finGeo, diffuserMat, x + 0.009, 0, 0);
    }

    // ---- front fascia: splitter, wide intake, slot, fog lamps, badge
    addBox(trimMat, 1.32, 0.03, 0.11, 0, 0.165, 2.155);
    addMesh(roundedRectGeo(1.02, 0.125, 0.045, 0.045), trimMat, 0, 0.335, 2.205);
    addMesh(roundedRectGeo(0.34, 0.032, 0.014, 0.035), trimMat, 0, 0.485, 2.207);
    addMesh(roundedRectGeo(0.07, 0.02, 0.008, 0.01), chromeMat, 0, 0.525, 2.216);
    const fogBezelGeo = new THREE.CylinderGeometry(0.046, 0.046, 0.045, 18);
    fogBezelGeo.rotateX(Math.PI / 2);
    const fogLensGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.044, 16);
    fogLensGeo.rotateX(Math.PI / 2);
    const fogMat = new THREE.MeshStandardMaterial({
      color: 0xbfc8ce, roughness: 0.14, metalness: 0.4, emissive: 0x202020, emissiveIntensity: 0.2,
    });
    for (const sx of [-0.59, 0.59]) {
      addMesh(fogBezelGeo, bezelMat, sx, 0.42, 2.20);
      addMesh(fogLensGeo, fogMat, sx, 0.42, 2.202);
    }

    // ---- Swept, angular headlamp housings, conforming to the hood surface.
    // The outer tips reach back along the fenders; inner tips point at the nose.
    this.hlMat = new THREE.MeshStandardMaterial({
      color: 0xddeeff, emissive: 0xc5e5ff, emissiveIntensity: 0.25,
      roughness: 0.18, side: THREE.DoubleSide,
    });
    const lampHousing = new THREE.MeshStandardMaterial({
      color: 0x10151c, metalness: 0.55, roughness: 0.24, side: THREE.DoubleSide,
    });
    const lampReflector = new THREE.MeshStandardMaterial({
      color: 0x53616b, metalness: 0.75, roughness: 0.2, side: THREE.DoubleSide,
    });
    const projectorMat = new THREE.MeshPhysicalMaterial({
      color: 0x24333f, metalness: 0.48, roughness: 0.12,
      clearcoat: 1, clearcoatRoughness: 0.06, side: THREE.DoubleSide,
    });
    const hoodY = (x, z) => {
      const { W, C, H } = bodyParams(z);
      const u = Math.min(1, Math.abs(x) / (W * 0.875));
      return C + (H - C) * u * u;
    };
    // A tapered quadrilateral, tessellated to follow the curved hood.
    const lampPatch = (side, u0, u1, v0, v1, lift) => {
      const rows = [];
      for (let j = 0; j <= 12; j++) {
        const v = v0 + (v1 - v0) * j / 12;
        const row = [];
        for (let i = 0; i <= 4; i++) {
          const u = u0 + (u1 - u0) * i / 4;
          const inner = 0.43 + 0.11 * v;
          const outer = 0.68 + 0.075 * v;
          const x = side * (inner + (outer - inner) * u);
          const z = 2.12 - 0.43 * v - 0.075 * u;
          row.push([x, hoodY(x, z) + lift, z]);
        }
        rows.push(row);
      }
      return buildGrid(rows, false);
    };
    for (const side of [-1, 1]) {
      addMesh(lampPatch(side, 0, 1, 0, 1, 0.009), lampHousing);
      addMesh(lampPatch(side, 0.10, 0.90, 0.10, 0.88, 0.012), lampReflector);
      addMesh(lampPatch(side, 0.16, 0.84, 0.15, 0.80, 0.015), lampHousing);
        // Dark projector optics, machined rings and small glass centres.
      // Map each circular lens onto the same curved hood surface as its housing.
      const optic = (cx, cz, r0, r1, lift) => {
        const rows = [];
        for (let j = 0; j <= 4; j++) {
          const r = r0 + (r1 - r0) * j / 4;
          const row = [];
          for (let k = 0; k <= 32; k++) {
            const a = 2 * Math.PI * k / 32;
            const x = side * (cx + r * Math.cos(a));
            const z = cz + r * Math.sin(a);
            row.push([x, hoodY(x, z) + lift, z]);
          }
          rows.push(row);
        }
        return buildGrid(rows, false);
      };
      for (const [cx, cz, r] of [[0.55, 1.99, 0.061], [0.66, 1.91, 0.045]]) {
        addMesh(optic(cx, cz, 0, r, 0.024), lampReflector);
        addMesh(optic(cx, cz, r * 0.78, r * 0.93, 0.027), chromeMat);
        addMesh(optic(cx, cz, 0, r * 0.70, 0.029), projectorMat);
      }
      addMesh(lampPatch(side, 0.12, 0.88, 0.78, 0.82, 0.022), this.hlMat);
    }

    // ---- side trim: fender vent, shut lines, handles, mirrors, skirts
    const ventGeo = roundedRectGeo(0.055, 0.16, 0.022, 0.012);
    const mirrorGeo = new THREE.SphereGeometry(1, 20, 14);
    for (const side of [-1, 1]) {
      const vx = bodySideX(0.86, 0.62);
      addMesh(ventGeo, trimMat, side * (vx + 0.001), 0.62, 0.86, 0, Math.PI / 2, 0);
      for (const dz of [0.70, -0.52]) {
        const lx = bodySideX(dz, 0.59) + 0.004;
        addBox(trimMat, 0.010, 0.36, 0.014, side * lx, 0.59, dz);
      }
      const hx = bodySideX(-0.15, 0.76) + 0.008;
      addBox(chromeMat, 0.022, 0.024, 0.13, side * hx, 0.76, -0.15);
      // door mirror: short dark stalk, rounded body-coloured housing
      addBox(trimMat, 0.06, 0.02, 0.03, side * 0.895, 0.935, 0.47);
      const housing = addMesh(mirrorGeo, bodyMat, side * 0.94, 0.975, 0.46);
      housing.scale.set(0.075, 0.045, 0.085);
      addBox(mirrorMat, 0.10, 0.042, 0.01, side * 0.94, 0.978, 0.386);
      addBox(amberMat, 0.02, 0.045, 0.14, side * (bodySideX(2.04, 0.47) + 0.004), 0.47, 2.04);
      addBox(trimMat, 0.032, 0.055, 1.78, side * 0.845, 0.205, -0.02);
    }

    // ---- wheels: steer group (front only, yaw) -> spin group (axle roll)
    this.frontWheelGroups = [];
    this.wheelSpins = [];
    this.wheelNodes = [];
    const wheels = [
      { def: wheelFront, pos: [0.80, 0.34, 1.45], front: true, radius: 0.34 },
      { def: wheelFront, pos: [-0.80, 0.34, 1.45], front: true, radius: 0.34 },
      { def: wheelRear, pos: [0.86, 0.36, -1.45], front: false, radius: 0.36 },
      { def: wheelRear, pos: [-0.86, 0.36, -1.45], front: false, radius: 0.36 },
    ];
    for (const w of wheels) {
      const def = w.def;
      const steer = new THREE.Group();
      steer.position.set(...w.pos);
      steer.userData.baseY = w.pos[1];
      const spin = new THREE.Group();
      const tire = new THREE.Mesh(def.tireGeo, matWheel);
      tire.castShadow = true;
      spin.add(tire);
      for (const face of [-1, 1]) {
        const wall = new THREE.Mesh(def.wallGeo, matWheel);
        wall.position.x = face * def.width / 2;
        spin.add(wall);
      }
      spin.add(new THREE.Mesh(def.barrelGeo, matBarrel));
      for (const face of [-1, 1]) {
        const lip = new THREE.Mesh(def.lipGeo, matRim);
        lip.position.x = face * (def.faceX + 0.004);
        spin.add(lip);
        for (let k = 0; k < 5; k++) {
          const base = (k / 5) * Math.PI * 2;
          for (const off of [-0.14, 0.14]) {
            const spoke = new THREE.Mesh(def.spokeGeo, matRim);
            spoke.rotation.x = base + off;
            spoke.position.x = face * def.faceX;
            spin.add(spoke);
          }
        }
      }
      spin.add(new THREE.Mesh(def.hubGeo, matRim));
      spin.add(new THREE.Mesh(def.capGeo, trimMat));
      steer.add(spin);
      this.group.add(steer);
      if (w.front) this.frontWheelGroups.push(steer);
      this.wheelSpins.push({ g: spin, radius: w.radius });
      this.wheelNodes.push(steer);
    }

    // ---- simple dark interior seen through the tinted canopy
    const cabinMat = new THREE.MeshStandardMaterial({ color: 0x1e2125, roughness: 0.95 });
    addBox(cabinMat, 1.28, 0.15, 0.30, 0, 0.855, 0.52);
    for (const sx of [-0.36, 0.36]) {
      addBox(cabinMat, 0.46, 0.11, 0.46, sx, 0.805, -0.08);
      addBox(cabinMat, 0.44, 0.44, 0.12, sx, 0.92, -0.34, -0.18);
      addBox(cabinMat, 0.24, 0.14, 0.10, sx, 1.10, -0.42, -0.18);
    }
    const steerWheel = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.026, 8, 20), cabinMat);
    steerWheel.position.set(0.36, 0.93, 0.33);
    steerWheel.rotation.x = -0.45;
    this.body.add(steerWheel);

    // headlights: one spot light, only switched on at night (setNight)
    this.headlight = new THREE.SpotLight(0xfff0d0, 0, 110, 0.62, 0.7, 1.3);
    this.headlight.position.set(0, 0.82, 2.02);
    this.headlight.target.position.set(0, -0.6, 30);
    this.body.add(this.headlight, this.headlight.target);
  }

  /** Headlights follow the lamp level of the time of day (0 day .. 1 night). */
  setNight(v) {
    this.headlight.intensity = v > 0.15 ? 900 * v : 0;
    this.hlMat.emissiveIntensity = 0.15 + 1.6 * v;
    this.exhaustSmoke?.setNight(v);
  }

  /** Clear lingering exhaust puffs (e.g. leaving drive mode). */
  clearSmoke() {
    this.exhaustSmoke?.clear();
  }

  /** Let existing tyre marks fade while the player is back on foot. */
  fadeSkidMarks(dt) {
    this.skidMarks?.update(dt, null);
  }

  /** Low-performance mode drops the exhaust particle effect entirely. */
  setLowQuality(low) {
    this.exhaustSmoke?.setEnabled(!low);
  }

  /** Nearest nearby pose with no building overlap, for spawning/resetting by a wall. */
  freePose(x, z, rotation) {
    if (!this.hitBlocked(x, z, rotation)) return [x, z];
    for (let r = 0.75; r <= 9; r += 0.75) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const nx = x + Math.cos(a) * r, nz = z + Math.sin(a) * r;
        if (!this.hitBlocked(nx, nz, rotation)) return [nx, nz];
      }
    }
    return [x, z];
  }

  /** Place the car at (x, z) facing rotation (rad, +z forward at 0). */
  reset(x, y, z, rotation) {
    this.position.set(x, this.surfaceAt(x, z, y + 0.6), z);
    this.rotation = rotation;
    const [fx, fz] = this.freePose(x, z, rotation);
    if (fx !== x || fz !== z)
      this.position.set(fx, this.surfaceAt(fx, fz, y + 0.6), fz);
    this.velocity.set(0, 0, 0);
    this.u = this.vl = this.yawRate = 0;
    this.v_long = 0;
    this.steering = this.steerAngle = 0;
    this.gear = 0;
    this.rpm = this.idleRpm;
    this.shiftTimer = 0;
    this.throttle = this.brakeLevel = 0;
    this.brakeLatch = 0;
    this.stopHold = 0;
    this.vy = 0;
    this.vyG = 0;
    this.airborne = false;
    this.bounce = this.bounceV = 0;
    this.susPitch = this.susPitchV = 0;
    this.susRoll = this.susRollV = 0;
    this.susForce.fill(0);
    this.pitchS = this.rollS = 0;
    this.accLong = this.accLat = 0;
    this.skid = 0;
    this.speedMs = 0;
    this.sampleGround();
    this.position.y = this.gF = this.gPrev = this.gRaw;
    this.pitchS = this.slopePitch;
    this.rollS = this.slopeRoll;
    // start the wheels resting on the ground (no stale spring impulse)
    const tp = Math.tan(this.pitchS), tr = Math.tan(this.rollS);
    const hwR = this.track / 2, zR = [this.a, this.a, -this.b, -this.b], xR = [hwR, -hwR, hwR, -hwR];
    for (let i = 0; i < 4; i++) {
      const ri = this.wheelGround[i] - (this.position.y + tp * zR[i] + tr * xR[i]);
      this.wheelResid[i] = this.wheelResidPrev[i] = ri;
    }
    this.group.visible = true;
    this.applyTransform(0);
    this.exhaustSmoke?.clear();
    this.skidMarks?.clear();
  }

  // ------------------------------------------------------------ ground
  onRoad(x, z, y) {
    if (this.roadAt && this.roadAt(x, z, y + 0.6) > -Infinity) return true;
    return !!(this.tunnelAt && this.tunnelAt(x, z, y + 0.6, 24));
  }

  /** Heights under the four wheels -> mean height, slope plane, surface mix. */
  sampleGround() {
    const sn = Math.sin(this.rotation), cs = Math.cos(this.rotation);
    const fx = sn, fz = cs, lx = cs, lz = -sn;
    const yRef = this.position.y + 1.0;
    const hw = this.track / 2;
    // wheel order: FL, FR, RL, RR
    const off = [
      [this.a, hw], [this.a, -hw], [-this.b, hw], [-this.b, -hw],
    ];
    let sum = 0, minG = Infinity, road = [0, 0];
    for (let i = 0; i < 4; i++) {
      const wx = this.position.x + fx * off[i][0] + lx * off[i][1];
      const wz = this.position.z + fz * off[i][0] + lz * off[i][1];
      const g = this.surfaceAt(wx, wz, yRef);
      this.wheelGround[i] = g;
      sum += g;
      if (g < minG) minG = g;
      if (this.onRoad(wx, wz, g)) road[i < 2 ? 0 : 1] += 0.5;
    }
    const w = this.wheelGround;
    // the body must clear crests and dips between the axles too: use the centre as a floor
    this.gRaw = Math.max(sum / 4, Math.min(this.surfaceAt(this.position.x, this.position.z, yRef), sum / 4 + 0.12));
    this.gMin = minG;
    this.slopePitch = Math.atan2((w[0] + w[1] - w[2] - w[3]) / 2, this.L);
    this.slopeRoll = Math.atan2((w[0] + w[2] - w[1] - w[3]) / 2, this.track);
    this.roadFront = road[0];
    this.roadRear = road[1];
    this.onRoadFrac = (road[0] + road[1]) / 2;
  }

  /** Two-circle test along the car's own axis against the building hash. */
  hitBlocked(x, z, rot = this.rotation) {
    const fx = Math.sin(rot), fz = Math.cos(rot);
    const yRef = this.position.y + 1.0;
    return this.blocked(x + fx * 1.3, z + fz * 1.3, yRef) || this.blocked(x - fx * 1.3, z - fz * 1.3, yRef);
  }

  // ------------------------------------------------------------ engine
  torqueAt(rpm) {
    const x = (rpm - 4300) / 4300;
    return this.peakTorque * Math.max(0.3, 1 - 0.58 * x * x);
  }

  // ------------------------------------------------------------ update
  update(dt, inputs = {}) {
    dt = Math.min(dt, 0.05);
    if (dt <= 0) return null;

    // ---- pedals
    let thr = clamp(inputs.throttle || 0, -1, 1);
    let brake = inputs.brake ? 1 : 0;
    const hand = inputs.handbrake ? 1 : 0;
    let reverse = false;
    // Pressing the opposite pedal while moving brakes all the way to a stop;
    // only after a short hold at standstill does it engage the other direction.
    // (Previously S switched straight into reverse at ~4 km/h, so the car never
    // actually came to rest and lurched backwards instead.)
    if (this.brakeLatch === 1 && thr >= 0) { this.brakeLatch = 0; this.stopHold = 0; }
    if (this.brakeLatch === -1 && thr <= 0) { this.brakeLatch = 0; this.stopHold = 0; }
    if (this.brakeLatch !== 0) {
      if (Math.abs(this.u) > 0.08) this.stopHold = 0;
      else {
        this.stopHold += dt;
        if (this.stopHold >= 0.3) { this.brakeLatch = 0; this.stopHold = 0; }
      }
    }
    if (thr < 0) {
      if (this.brakeLatch === 1) { brake = Math.max(brake, -thr); thr = 0; }
      else if (this.u > 0.5) { this.brakeLatch = 1; this.stopHold = 0; brake = Math.max(brake, -thr); thr = 0; }
      else { reverse = true; thr = -thr; }
    } else if (thr > 0) {
      if (this.brakeLatch === -1) { brake = Math.max(brake, thr); thr = 0; }
      else if (this.u < -0.5) { this.brakeLatch = -1; this.stopHold = 0; brake = Math.max(brake, thr); thr = 0; }
    }
    this.throttle += (thr - this.throttle) * (1 - Math.exp(-dt * 12));
    this.brakeLevel += (brake - this.brakeLevel) * (1 - Math.exp(-dt * 16));

    // ---- steering: pedal-like. Keys ramp the wheel, releasing centres it; the lock
    // shrinks with speed (what a driver would do) so digital input cannot spin the car
    const st = clamp(inputs.steerTarget || 0, -1, 1);
    const rate = st === 0 ? 5.5 : Math.sign(st) !== Math.sign(this.steering) && this.steering !== 0 ? 7 : 2.8;
    this.steering += clamp(st - this.steering, -rate * dt, rate * dt);
    const spd = Math.abs(this.u);
    const slipBoost = 0.9 * Math.abs(this.slipAngle); // extra lock so a slide can be caught
    const lock = clamp(Math.atan((this.L * 7.6) / Math.max(spd * spd, 1)) + 0.04 + slipBoost, 0.055, 0.52);
    this.steerAngle = this.steering * lock;

    const n = Math.max(1, Math.ceil(dt * 100));
    const h = dt / n;
    const ctl = {
      thr: this.throttle,
      thrPedal: reverse ? 0 : clamp(thr, 0, 1),
      reverse,
      brake: this.brakeLevel,
      brakePedal: brake,
      hand,
    };
    for (let i = 0; i < n; i++) this.step(h, ctl);

    this.applyTransform(dt);
    this.speedMs = Math.hypot(this.velocity.x, this.velocity.z);
    this.v_long = this.u;
    this.exhaustSmoke?.update(dt, this, this._smokePos);
    this.skidMarks?.update(dt, this);
    return { accel_long: this.accLong, actualLatForce: this.accLat * this.mass };
  }

  step(h, c) {
    const sinP = Math.sin(this.rotation), cosP = Math.cos(this.rotation);
    this.sampleGround();
    const grounded = !this.airborne;
    let u = this.u, vl = this.vl, r = this.yawRate;
    const m = this.mass, a = this.a, b = this.b, L = this.L;

    // ---- vertical: attached to the filtered ground, or in free fall
    this.stepVertical(h);

    let ax = 0, ay = 0;
    if (grounded) {
      // ---- surface under each axle
      const muRoad = 1.16, muGrass = 0.68;
      const muF = muGrass + (muRoad - muGrass) * this.roadFront;
      const muR = muGrass + (muRoad - muGrass) * this.roadRear;
      const crr = 0.055 + (0.014 - 0.055) * this.onRoadFrac;

      // ---- gearbox + engine
      const wheelRpm = (Math.abs(u) / this.wheelR) * this.finalDrive * (60 / (2 * Math.PI));
      this.shiftTimer -= h;
      if (!c.reverse && this.gear < 0) this.gear = 0;
      if (c.reverse) this.gear = -1;
      else if (this.shiftTimer <= 0) {
        const ratios = this.gearRatios;
        const rpmNow = wheelRpm * ratios[this.gear];
        // Never upshift while braking: lifting off from high revs used to grab
        // a taller gear, so the box climbed a gear while slowing and then sat
        // there until revs dropped below the downshift point. Off-throttle
        // coasting may still drop one gear to avoid droning at high revs, but
        // only above a higher threshold.
        const upRpm = c.thrPedal > 0.6 ? 6000 : c.thrPedal > 0.05 ? 3900 : 4800;
        // Downshift sooner while braking so slow-downs get audible/visible
        // downshifts instead of lugging a tall gear to near idle.
        const downRpm = c.brakePedal > 0.1 ? 3000 : 2200;
        if (this.gear < ratios.length - 1 && c.brakePedal < 0.05 && rpmNow > upRpm) { this.gear++; this.shiftTimer = 0.42; }
        else if (this.gear > 0 && (rpmNow < downRpm || (c.thr > 0.85 && wheelRpm * ratios[this.gear - 1] < 5600 && rpmNow < 3000))) { this.gear--; this.shiftTimer = 0.3; }
      }
      const ratio = this.gear < 0 ? this.reverseRatio : this.gearRatios[this.gear];
      let rpm = wheelRpm * ratio;
      if (Math.abs(u) < 4) rpm = Math.max(rpm, this.idleRpm + c.thr * 2800 * (1 - Math.abs(u) / 4)); // clutch slip
      rpm = clamp(rpm, this.idleRpm, this.redRpm + 200);
      this.rpm += (rpm - this.rpm) * Math.min(1, h * 18);

      let Fd = 0;
      const cut = this.shiftTimer > 0.24 ? 0.1 : 1; // torque dip while shifting
      // the smoothed throttle decays asymptotically, so check for a nearly
      // closed pedal; otherwise engine braking was never reached
      if (c.thr > 0.02) {
        if (this.gear < 0) {
          if (-u < 7) Fd = -this.torqueAt(this.rpm) * c.thr * 0.8 * ratio * this.finalDrive * 0.9 / this.wheelR;
        } else if (this.rpm < this.redRpm && u < this.vMax) {
          Fd = this.torqueAt(this.rpm) * c.thr * cut * ratio * this.finalDrive * 0.9 / this.wheelR;
        }
      } else if (Math.abs(u) > 0.8 && this.gear >= 0) {
        // engine braking, stronger in low gears
        Fd = -Math.sign(u) * 0.045 * m * G * (0.3 + 0.7 * (ratio / this.gearRatios[0])) * smooth(0.8, 4, Math.abs(u));
      }

      // ---- corner loads from the suspension forces (bump stops, body pitch
      // and roll), normalised so the four wheels still carry the car's weight
      const W = m * G;
      const Fs = this.susForce;
      const fMean = (Fs[0] + Fs[1] + Fs[2] + Fs[3]) * 0.25;
      const baseF = (W * b) / (2 * L), baseR = (W * a) / (2 * L);
      const NL = [
        Math.max(0, baseF + Fs[0] - fMean),
        Math.max(0, baseF + Fs[1] - fMean),
        Math.max(0, baseR + Fs[2] - fMean),
        Math.max(0, baseR + Fs[3] - fMean),
      ];
      let sumNL = NL[0] + NL[1] + NL[2] + NL[3];
      if (sumNL < 0.2 * W) { NL[0] = NL[1] = baseF; NL[2] = NL[3] = baseR; sumNL = W; }
      const loadK = W / sumNL;
      for (let i = 0; i < 4; i++) NL[i] *= loadK;
      const Nf = NL[0] + NL[1], Nr = NL[2] + NL[3];
      // slightly load-sensitive tyres: a heavily unloaded inside wheel gives
      // back a little axle grip (roll/pitch transfer changes cornering balance)
      const asymF = Nf > 1 ? (NL[0] - NL[1]) / Nf : 0;
      const asymR = Nr > 1 ? (NL[2] - NL[3]) / Nr : 0;
      const availF = muF * Nf * (1 - 0.3 * asymF * asymF);
      const availR = muR * Nr * (1 - 0.3 * asymR * asymR);

      // ---- braking: brake force follows the dynamic axle loads (electronic
      // brake distribution), biased a little further to the front so the rear
      // never saturates first. Sign is continuous so a stopped car cannot
      // jitter around zero.
      const sg = softSign(u, 0.4);
      const frontShare = clamp(Nf / (m * G) + 0.04, 0.58, 0.82);
      const demand = c.brake * this.maxBrake * m * G;
      const FbF = Math.min(frontShare * demand, availF * 0.98);
      let FbR = Math.min((1 - frontShare) * demand, availR * 0.98);
      if (c.hand > 0) FbR = Math.max(FbR, 0.8 * availR * c.hand);
      // drive split 40/60 front/rear: pure RWD saturated the rear axle's
      // friction ellipse under power and the tail stepped out too easily.
      // Traction control caps only the drive component, never the brakes.
      const tcMaxF = this.tractionControl * availF;
      const tcMaxR = this.tractionControl * availR;
      let driveF = clamp(0.4 * Fd, -tcMaxF, tcMaxF);
      let driveR = clamp(0.6 * Fd, -tcMaxR, tcMaxR);
      let FxF = -sg * FbF + driveF;
      let FxR = -sg * FbR + driveR;
      FxF = clamp(FxF, -availF * 0.995, availF * 0.995);
      FxR = clamp(FxR, -availR * 0.995, availR * 0.995);

      // ---- friction ellipse -> what is left for cornering
      const DF = Math.max(Math.sqrt(Math.max(0, availF * availF - FxF * FxF)), 0.25 * availF);
      let DR = Math.max(Math.sqrt(Math.max(0, availR * availR - FxR * FxR)), 0.2 * availR);
      DR *= 1 - 0.6 * c.hand;

      // ---- slip angles -> lateral tyre forces
      const d = this.steerAngle, cd = Math.cos(d), sd = Math.sin(d);
      const vfy = vl + a * r, vry = vl - b * r;
      const vfLong = u * cd + vfy * sd, vfLat = -u * sd + vfy * cd;
      const alphaF = Math.atan2(vfLat, Math.max(Math.abs(vfLong), 1.2));
      const alphaR = Math.atan2(vry, Math.max(Math.abs(u), 1.2));
      let FyF = tyreLat(alphaF, DF);
      let FyR = tyreLat(alphaR, DR);
      // a tyre force must not overshoot the velocity it is acting on within one step
      const capF = (0.45 * m * Math.abs(vfLat)) / h, capR = (0.45 * m * Math.abs(vry)) / h;
      FyF = clamp(FyF, -capF, capF);
      FyR = clamp(FyR, -capR, capR);

      // wheel frame -> body frame (front axle)
      const FxFb = FxF * cd - FyF * sd, FyFb = FxF * sd + FyF * cd;

      // ---- resistances + slope
      const drag = 0.5 * 1.2 * this.cdA * u * Math.abs(u);
      const roll = crr * m * G * softSign(u, 0.5);
      const gx = -m * G * Math.sin(this.slopePitch);
      const gy = -m * G * Math.sin(this.slopeRoll);

      const Fx = FxFb + FxR - drag - roll + gx;
      const Fy = FyFb + FyR + gy;
      let Mz = a * FyFb - b * FyR - (700 + 55 * Math.abs(u)) * r;
      // mild stability control: when the body slip angle grows (and the
      // handbrake isn't asking for a slide), yaw the nose toward the
      // velocity vector so the slide is caught instead of spinning
      if (u > 3 && c.hand === 0) {
        const slipNow = Math.atan2(vl, Math.max(u, 2));
        if (Math.abs(slipNow) > 0.09)
          Mz += clamp((slipNow - Math.sign(slipNow) * 0.09) * 9000, -2600, 2600);
      }
      ax = Fx / m;
      ay = Fy / m;
      this.accLong += (ax - this.accLong) * Math.min(1, h * 10);
      this.accLat = ay;

      const u0 = u;
      u += (ax + r * vl) * h;
      vl += (ay - r * u0) * h;
      r += (Mz / this.Iz) * h;

      // low speed: blend towards the kinematic bicycle so the car can turn at a crawl
      const kb = 1 - smooth(1.5, 4.5, Math.abs(u));
      if (kb > 0) {
        const rK = (u * Math.tan(d)) / L;
        r += (rK - r) * kb * Math.min(1, h * 14);
        vl -= vl * kb * Math.min(1, h * 6);
      }

      // braking / rolling resistance can stop the car but never reverse it
      if (c.thr === 0 && (Math.sign(u) !== Math.sign(u0) || Math.abs(u) < 0.03) && (c.brake > 0 || c.hand > 0 || Math.abs(u0) < 1.5)) u = 0;
      // parked on a gentle slope: static friction holds the car
      if (c.thr === 0 && Math.abs(u) < 0.25 && Math.abs(vl) < 0.25 && Math.abs(Math.sin(this.slopePitch)) < 0.13 && Math.abs(Math.sin(this.slopeRoll)) < 0.2 && (c.brake > 0 || c.hand > 0 || this.onRoadFrac > 0.5)) {
        u *= 1 - Math.min(1, h * 8);
        vl *= 1 - Math.min(1, h * 8);
        r *= 1 - Math.min(1, h * 8);
        if (Math.abs(u) < 0.02) u = 0;
        if (Math.abs(vl) < 0.02) vl = 0;
      }

      // how hard are the tyres sliding (effects)
      this.skid = clamp(Math.max(Math.abs(alphaR) / 0.16, Math.abs(alphaF) / 0.18, (Math.abs(FxR) / Math.max(availR, 1) > 0.95 ? 0.8 : 0), c.brake > 0.9 && Math.abs(u) > 8 && FbF >= availF * 0.97 ? 0.7 : 0) - 0.5, 0, 1) * 2;
      this.skid = Math.min(1, this.skid);
    } else {
      // airborne: no tyre forces; drag acts opposite the world velocity
      const sp = Math.hypot(u, vl);
      if (sp > 1e-3) {
        const kd = (0.5 * 1.2 * this.cdA * sp * h) / m;
        u -= u * kd;
        vl -= vl * kd;
      }
      this.skid = 0;
      this.accLong *= 1 - Math.min(1, h * 6);
      this.accLat = 0;
    }

    // ---- integrate heading and position (world velocity from the new body velocity)
    const nextRot = this.rotation + r * h;
    if (r !== 0 && this.hitBlocked(this.position.x, this.position.z, nextRot)) {
      // turning into a wall must not put the body inside it; once overlapped
      // every candidate move is blocked and the car is stuck for good
      r = 0;
    } else {
      this.rotation = nextRot;
    }
    // In the air the chassis may keep yawing, but the centre of mass keeps
    // following the direction it took off in: counter-rotate the body-frame
    // velocity so the world-space velocity does not turn with the body.
    const airStep = !grounded || this.airborne;
    if (airStep && r !== 0) {
      const dr = r * h, cdr = Math.cos(dr), sdr = Math.sin(dr);
      const un = u * cdr + vl * sdr;
      const vn = -u * sdr + vl * cdr;
      u = un;
      vl = vn;
    }
    const sn = Math.sin(this.rotation), cs = Math.cos(this.rotation);
    let vx = u * sn + vl * cs, vz = u * cs - vl * sn;
    const nx = this.position.x + vx * h, nz = this.position.z + vz * h;
    if (!this.hitBlocked(nx, nz)) {
      this.position.x = nx;
      this.position.z = nz;
    } else {
      const freeX = !this.hitBlocked(nx, this.position.z);
      const freeZ = !this.hitBlocked(this.position.x, nz);
      // Never apply both axis moves when the diagonal itself is blocked: that
      // lands the car inside corners and every later move stays blocked.
      if (
        freeX &&
        (!freeZ || Math.abs(nx - this.position.x) >= Math.abs(nz - this.position.z))
      ) {
        this.position.x = nx;
        vz *= -0.25;
      } else if (freeZ) {
        this.position.z = nz;
        vx *= -0.25;
      } else {
        vx *= -0.1;
        vz *= -0.1;
      }
      u = vx * sn + vz * cs;
      vl = vx * cs - vz * sn;
      r *= 0.6;
    }
    this.velocity.set(vx, 0, vz);
    this.u = u;
    this.vl = vl;
    this.yawRate = r;
    this.slipAngle = Math.atan2(vl, Math.max(Math.abs(u), 2));
    void ay;
  }

  /** Free fall / ground following, plus the sprung-body suspension solve. */
  stepVertical(h) {
    const g = this.gRaw;
    const prevF = this.gF;
    this.gF += (g - this.gF) * (1 - Math.exp(-h * 22));
    if (this.gF < g - 0.1) this.gF = g - 0.1; // never lag more than 10 cm below the surface
    const vyG = (this.gF - prevF) / h;
    const wasAirborne = this.airborne;
    if (this.airborne) {
      this.vy -= G * h;
      this.position.y += this.vy * h;
      if (this.position.y <= this.gF) {
        // landing: the body drops onto the springs, which absorb the hit
        const impact = -this.vy;
        this.position.y = this.gF;
        this.bounceV -= Math.min(impact, 12) * 0.3;
        if (impact > 4) {
          const loss = 1 - Math.min(0.15, (impact - 4) * 0.02);
          this.u *= loss;
          this.vl *= loss;
          this.landed = 0;
        }
        this.vy = 0;
        this.airborne = false;
      }
    } else {
      // Takes off when the ground falls away faster than gravity pulls.
      // Ballistic prediction must use the PREVIOUS ground velocity
      // (this.vyG): using the current step's vyG includes the cliff drop
      // itself, so the car was glued down every slope break.
      const yFree = this.position.y + clamp(this.vyG, -3, 12) * h - 0.5 * G * h * h;
      if (yFree > this.gF + 0.08) {
        this.airborne = true;
        // inherit the climb rate of the slope, not the (noisy) height step of the surface
        this.vy = Math.min(clamp(this.vyG, -3, 12), Math.max(0, this.u * Math.sin(this.slopePitch)) + 1.5);
      } else {
        this.position.y = this.gF;
      }
    }
    this.vyG = vyG;
    this.landed += h;

    const hw = this.track / 2;
    const zs = [this.a, this.a, -this.b, -this.b];
    const xs = [hw, -hw, hw, -hw];
    if (this.airborne) {
      // no ground force in the air: let the suspension relax toward its normal
      // ride height while the wheels hang
      const kr = 1 - Math.exp(-h * 6);
      this.bounce -= this.bounce * kr;
      this.susPitch -= this.susPitch * kr;
      this.susRoll -= this.susRoll * kr;
      const kd = Math.exp(-h * 8);
      this.bounceV *= kd;
      this.susPitchV *= kd;
      this.susRollV *= kd;
      this.susForce.fill(0);
    } else {
      // never below the surface under any wheel
      if (this.position.y < this.gMin - 0.02) this.position.y = this.gMin - 0.02;
      // wheel-plane orientation eases toward the plane through the wheels
      const kp = 1 - Math.exp(-h * 6.5);
      this.pitchS += (this.slopePitch - this.pitchS) * kp;
      this.rollS += (this.slopeRoll - this.rollS) * kp;
      const tp = Math.tan(this.pitchS), tr = Math.tan(this.rollS);
      const y0 = this.position.y;
      // 4 independent springs + dampers -> heave / pitch / roll of the body
      let Fsum = 0, Mp = 0, Mr = 0;
      for (let i = 0; i < 4; i++) {
        const ri = this.wheelGround[i] - (y0 + tp * zs[i] + tr * xs[i]);
        const riPrev = wasAirborne ? ri : this.wheelResidPrev[i];
        const rd = clamp((ri - riPrev) / h, -4, 4);
        this.wheelResid[i] = ri;
        this.wheelResidPrev[i] = ri;
        const q = this.bounce + this.susPitch * zs[i] + this.susRoll * xs[i];
        const qd = this.bounceV + this.susPitchV * zs[i] + this.susRollV * xs[i];
        const comp = ri - q;
        const compV = clamp(rd - qd, -3, 3);
        let F = SUS_K * comp + SUS_C * compV;
        if (comp > SUS_COMP_MAX) {
          const x = comp - SUS_COMP_MAX;
          F += SUS_BUMP_K * x + SUS_BUMP_C * Math.max(0, compV);
        } else if (comp < -SUS_DROOP_MAX) {
          const x = comp + SUS_DROOP_MAX;
          F += SUS_BUMP_K * x + SUS_BUMP_C * Math.min(0, compV);
        }
        this.susForce[i] = F;
        Fsum += F;
        Mp += F * zs[i];
        Mr += F * xs[i];
      }
      const m = this.mass;
      this.bounceV += (Fsum / m) * h;
      this.susPitchV += ((Mp + m * this.accLong * this.hCG) / SUS_I_PITCH) * h;
      this.susRollV += ((Mr + m * this.accLat * this.hCG) / SUS_I_ROLL) * h;
      this.bounce += this.bounceV * h;
      this.susPitch += this.susPitchV * h;
      this.susRoll += this.susRollV * h;
      // hard travel limits (the progressive stops normally keep it inside)
      if (this.bounce > SUS_HEAVE_UP) { this.bounce = SUS_HEAVE_UP; if (this.bounceV > 0) this.bounceV = 0; }
      else if (this.bounce < -SUS_HEAVE_DOWN) { this.bounce = -SUS_HEAVE_DOWN; if (this.bounceV < 0) this.bounceV = 0; }
      if (this.susPitch > SUS_PITCH_MAX) { this.susPitch = SUS_PITCH_MAX; if (this.susPitchV > 0) this.susPitchV = 0; }
      else if (this.susPitch < -SUS_PITCH_MAX) { this.susPitch = -SUS_PITCH_MAX; if (this.susPitchV < 0) this.susPitchV = 0; }
      if (this.susRoll > SUS_ROLL_MAX) { this.susRoll = SUS_ROLL_MAX; if (this.susRollV > 0) this.susRollV = 0; }
      else if (this.susRoll < -SUS_ROLL_MAX) { this.susRoll = -SUS_ROLL_MAX; if (this.susRollV < 0) this.susRollV = 0; }
    }
  }

  // ------------------------------------------------------------ visuals
  applyTransform(dt) {
    this.group.position.copy(this.position);
    this.group.rotation.y = this.rotation;
    this.group.rotation.x = -this.pitchS;
    this.group.rotation.z = this.rollS;
    this.body.position.y = this.bounce;
    this.body.rotation.x = -this.susPitch; // positive susPitch = nose up
    this.body.rotation.z = this.susRoll; // positive susRoll = left side up

    // wheels follow the ground individually around the body (suspension travel)
    for (let i = 0; i < 4; i++) {
      const target = this.airborne
        ? -0.12
        : clamp(this.wheelResid[i], -SUS_DROOP_MAX, SUS_COMP_MAX + 0.03);
      const node = this.wheelNodes[i];
      node.position.y += (node.userData.baseY + target - node.position.y) * (dt ? 1 - Math.exp(-dt * 14) : 1);
    }

    // wheels + lights
    const wheelTurn = this.steerAngle;
    for (const g of this.frontWheelGroups) g.rotation.y = wheelTurn;
    if (dt > 0) for (const wsp of this.wheelSpins) wsp.g.rotation.x += (this.u / wsp.radius) * dt;
    const braking = this.brakeLevel > 0.1 || (this.u > 1 && this.throttle === 0 && false);
    const lightK = dt ? 1 - Math.pow(0.8, dt * 120) : 1;
    this.tailLightMat.emissiveIntensity = THREE.MathUtils.lerp(this.tailLightMat.emissiveIntensity, braking ? 1.6 : this.headlight.intensity > 0 ? 0.5 : 0.1, lightK);
    const reversing = this.gear < 0 || this.u < -0.5;
    this.reverseLightMat.emissiveIntensity = THREE.MathUtils.lerp(this.reverseLightMat.emissiveIntensity, reversing ? 1.8 : 0.05, lightK);
  }
}

// ---------------------------------------------------------------- chase camera
// Third-person camera like the one in slow driving games: it sits behind the car
// on the direction the car is actually travelling (so it swings out in a drift
// instead of showing the roof), widens the field of view with speed, leans
// slightly into corners and never goes below the ground.
export class ChaseCamera {
  constructor(camera, surfaceAt) {
    this.camera = camera;
    this.surfaceAt = surfaceAt;
    this.mode = "chase"; // "chase" | "hood"
    this.yaw = 0;
    this.pos = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.fov = 62;
    this.roll = 0;
    this.baseFov = camera.fov;
    this.ready = false;
    // Manual orbit around the car (mouse/touch drag while driving).
    // After a short idle period it eases back to the default chase view.
    this.orbitYaw = 0;
    this.orbitPitch = 0;
    this.orbitYawT = 0; // targets: mouse writes these, update() eases to them
    this.orbitPitchT = 0;
    this.orbitIdle = 999;
    this.orbitReturnDelay = 1.8;
  }

  orbitBy(yawDelta, pitchDelta) {
    this.orbitYawT = angDiff(this.orbitYawT + yawDelta, 0);
    this.orbitPitchT = clamp(this.orbitPitchT + pitchDelta, -0.45, 0.75);
    this.orbitIdle = 0;
  }

  resetOrbit() {
    this.orbitYaw = 0;
    this.orbitPitch = 0;
    this.orbitYawT = 0; // targets: mouse writes these, update() eases to them
    this.orbitPitchT = 0;
    this.orbitIdle = 999;
  }

  toggle() {
    this.mode = this.mode === "chase" ? "hood" : "chase";
    this.ready = false;
  }

  snap() {
    this.ready = false;
  }

  update(dt, car) {
    const cam = this.camera;
    const speed = car.speedMs;
    const k = (rate) => 1 - Math.exp(-dt * rate);

    // Return manual orbit to the default view after inactivity.
    this.orbitIdle += dt;
    if (this.orbitIdle > this.orbitReturnDelay) {
      // ease the targets home; the smoothing below follows
      const t = k(2.5);
      this.orbitYawT += angDiff(0, this.orbitYawT) * t;
      this.orbitPitchT += (0 - this.orbitPitchT) * t;
      if (Math.abs(this.orbitYawT) < 0.0005) this.orbitYawT = 0;
      if (Math.abs(this.orbitPitchT) < 0.0005) this.orbitPitchT = 0;
    }
    // smooth mouse orbit (raw pointer-lock deltas are jittery); fast
    // enough to feel direct, slow enough to kill steppiness
    const ok = k(18);
    this.orbitYaw += angDiff(this.orbitYawT, this.orbitYaw) * ok;
    this.orbitPitch += (this.orbitPitchT - this.orbitPitch) * ok;

    // Direction the camera looks along: blend heading toward velocity direction
    // smoothly (no hard speed threshold, which caused snaps around ~2 m/s).
    const velYaw = Math.atan2(car.velocity.x, car.velocity.z);
    const dv = angDiff(velYaw, car.rotation);
    const velTrust = smooth(1.5, 6, speed); // 0 when nearly stopped, 1 when moving
    const reverseBlend = smooth(-0.5, 2.0, car.u); // 0 in reverse, 1 moving forward
    const follow = 0.55 * smooth(3, 14, speed) * velTrust * reverseBlend;
    const targetYaw = car.rotation + dv * follow;
    if (!this.ready) {
      this.yaw = targetYaw;
      this.pos.copy(car.position);
      this.fov = this.baseFov;
    }
    this.yaw += angDiff(targetYaw, this.yaw) * k(this.mode === "hood" ? 10 : 3.2);

    const camYaw = this.yaw + this.orbitYaw;
    const sy = Math.sin(camYaw), cy = Math.cos(camYaw);
    const fy = Math.sin(this.yaw), fcy = Math.cos(this.yaw);
    const pitchOff = this.orbitPitch;
    let camPos, lookAt;
    if (this.mode === "hood") {
      const sn = Math.sin(car.rotation), cs = Math.cos(car.rotation);
      camPos = new THREE.Vector3(car.position.x + sn * 0.55 + cs * 0.38, car.position.y + 1.2 + car.bounce, car.position.z + cs * 0.55 - sn * 0.38);
      lookAt = new THREE.Vector3(camPos.x + sy * 30, camPos.y - 0.4 + Math.tan(car.pitchS) * 30 - pitchOff * 8, camPos.z + cy * 30);
    } else {
      const dist = 6.4 + Math.min(speed, 45) * 0.03;
      const height = 2.15 + Math.min(speed, 45) * 0.012;
      // Smooth the anchor (including XZ) to avoid frame-to-frame snapping.
      const posK = this.ready ? k(9) : 1;
      this.pos.x += (car.position.x - this.pos.x) * posK;
      this.pos.z += (car.position.z - this.pos.z) * posK;
      this.pos.y += (car.position.y - this.pos.y) * (this.ready ? k(4) : 1);
      const lift = pitchOff * 2.2;
      camPos = new THREE.Vector3(this.pos.x - sy * dist, this.pos.y + height + lift, this.pos.z - cy * dist);
      // While orbited, keep the car centered; otherwise look down the road.
      const orbitAmt = Math.min(1, Math.abs(this.orbitYaw) / 0.6);
      const lookDist = 7 * (1 - orbitAmt);
      const lookY = this.pos.y + 1.1 + Math.min(speed, 40) * 0.01 - pitchOff * 1.8;
      lookAt = new THREE.Vector3(this.pos.x + fy * lookDist, lookY, this.pos.z + fcy * lookDist);
      // keep above the ground / road / deck
      const gy = this.surfaceAt(camPos.x, camPos.z, camPos.y + 0.5);
      if (camPos.y < gy + 0.9) camPos.y = gy + 0.9;
    }

    if (!this.ready) cam.position.copy(camPos);
    else cam.position.lerp(camPos, this.mode === "hood" ? 1 : k(6.5));
    this.look.copy(this.ready ? this.look.lerp(lookAt, k(7)) : lookAt);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.look);

    // lean into corners
    const rollTarget = clamp(-car.accLat * 0.0035 - car.yawRate * speed * 0.0004, -0.05, 0.05);
    this.roll += (rollTarget - this.roll) * k(4);
    cam.rotateZ(this.roll);

    // field of view grows with speed (and a touch under hard acceleration)
    const fovTarget = this.baseFov + 10.7 * smooth(0, 50, speed) + clamp(car.accLong, 0, 6) * 0.4 + (this.mode === "hood" ? 4 : 0);
    this.fov += (fovTarget - this.fov) * k(2.5);
    if (Math.abs(cam.fov - this.fov) > 0.02) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
    this.ready = true;
  }

  /** Restore the walking field of view. */
  release() {
    if (this.camera.fov !== this.baseFov) {
      this.camera.fov = this.baseFov;
      this.camera.updateProjectionMatrix();
    }
    this.ready = false;
    this.resetOrbit();
  }
}

// ---------------------------------------------------------------- audio
// Synthesised V8 engine: harmonic exhaust pulses following rpm through a
// low-pass, plus wind and tyre-noise from a looping noise buffer. Created
// lazily (browsers only allow audio after a user gesture); muted with B.
export class CarAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.volume = 0.5;
  }

  start() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    // gentle compression glues engine/wind/tyre layers and stops clipping
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -18;
    this.comp.ratio.value = 4;
    this.comp.attack.value = 0.004;
    this.comp.release.value = 0.18;
    this.master.connect(this.comp).connect(ctx.destination);

    this.lp = ctx.createBiquadFilter();
    this.lp.type = "lowpass";
    this.lp.frequency.value = 500;
    this.lp.Q.value = 1.2;
    this.engGain = ctx.createGain();
    this.engGain.gain.value = 0;
    // A cross-plane V8-inspired exhaust pulse train. Harmonic balance gives
    // the low fundamental weight while retaining a throaty midrange.
    const real = new Float32Array(33);
    const imag = new Float32Array(33);
    const harmonics = [0, 1, 0.62, 0.36, 0.24, 0.15, 0.11, 0.08,
      0.06, 0.045, 0.035, 0.028, 0.02];
    for (let i = 1; i < harmonics.length; i++) imag[i] = harmonics[i];
    const exhaustWave = ctx.createPeriodicWave(real, imag);
    this.o1 = ctx.createOscillator();
    this.o1.setPeriodicWave(exhaustWave);
    this.o2 = ctx.createOscillator();
    this.o2.type = "sine"; // low half-order rumble
    this.o3 = ctx.createOscillator();
    this.o3.setPeriodicWave(exhaustWave);
    const g2 = ctx.createGain();
    g2.gain.value = 0.34;
    const g3 = ctx.createGain();
    g3.gain.value = 0.12;
    this.shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = 2 * i / (curve.length - 1) - 1;
      curve[i] = Math.tanh(1.7 * x) * 0.85;
    }
    this.shaper.curve = curve;
    this.shaper.oversample = "2x";
    this.o1.connect(this.shaper).connect(this.lp);
    this.o3.connect(g3).connect(this.shaper);
    this.o2.connect(g2).connect(this.lp);
    this.lp.connect(this.engGain).connect(this.master);
    this.o1.start();
    this.o2.start();
    this.o3.start();

    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const mkNoise = (type, freq, q) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f).connect(g).connect(this.master);
      src.start();
      return { f, g };
    };
    this.wind = mkNoise("lowpass", 700, 0.4);
    this.tyre = mkNoise("bandpass", 1500, 2.5);
    this.road = mkNoise("lowpass", 180, 0.7);
    this.intake = mkNoise("bandpass", 900, 1.1); // induction hiss under load
  }

  update(car, active) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const on = active && !this.muted;
    this.master.gain.setTargetAtTime(on ? this.volume * 0.5 : 0, t, 0.08);
    if (!on) return;
    const rpm = car.rpm;
    const f = Math.max(12, (rpm / 60) * 4); // four firings per revolution, four-stroke V8
    this.o1.frequency.setTargetAtTime(f, t, 0.03);
    this.o2.frequency.setTargetAtTime(f * 0.5, t, 0.03);
    this.o3.frequency.setTargetAtTime(f * 1.002, t, 0.03);
    // filter opens with load, closes on overrun (engine braking burble)
    const load = car.throttle;
    this.lp.frequency.setTargetAtTime(180 + rpm * 0.22 + load * 650, t, 0.05);
    this.lp.Q.setTargetAtTime(0.7 + load * 0.8, t, 0.08);
    this.engGain.gain.setTargetAtTime(0.16 + 0.28 * load + 0.07 * (rpm / 6600), t, 0.05);
    this.intake.f.frequency.setTargetAtTime(500 + rpm * 0.38, t, 0.06);
    this.intake.g.gain.setTargetAtTime(load * 0.055 * Math.min(1, rpm / 3000), t, 0.06);
    const v = car.speedMs;
    this.wind.g.gain.setTargetAtTime(Math.min(0.5, (v * v) / 4200), t, 0.1);
    this.wind.f.frequency.setTargetAtTime(400 + v * 18, t, 0.1);
    this.road.g.gain.setTargetAtTime(Math.min(0.22, v / 130) * (car.onRoadFrac > 0.5 ? 1 : 1.6), t, 0.1);
    this.tyre.g.gain.setTargetAtTime(car.airborne ? 0 : car.skid * 0.35 * Math.min(1, v / 8), t, 0.04);
    this.tyre.f.frequency.setTargetAtTime(1100 + car.skid * 900, t, 0.05);
  }

  toggleMute() {
    this.muted = !this.muted;
    return this.muted;
  }
}
