// Car for the walkable map: a planar single-track model (front/rear axle with
// a saturating tyre curve, weight transfer, friction ellipse, traction
// control, automatic gearbox, engine + drag + rolling resistance) on top of a
// 4-wheel ground sampler (slope plane, suspension, free fall over crests,
// per-axle road / grass grip). Also here: the chase camera and a small
// synthesised engine sound.

import * as THREE from "three";

// ---------------------------------------------------------------- car mesh
// Ported from vibe-racer VehicleAssets.js: one shared set of geometries and
// materials for the low-poly car.
function buildCarAssets() {
  const assets = {};

  // Curved profile (shape +x = rear): rounded nose and tail, a hood that
  // flows into a rising beltline, and a larger multi-segment bevel so the
  // flanks roll into the top instead of meeting at a hard edge.
  const bodyShape = new THREE.Shape();
  bodyShape.moveTo(-2.12, 0.32);
  bodyShape.quadraticCurveTo(-2.38, 0.38, -2.36, 0.62); // rounded nose
  bodyShape.quadraticCurveTo(-2.33, 0.79, -1.98, 0.83); // hood leading edge
  bodyShape.quadraticCurveTo(-1.25, 0.89, -0.65, 0.93); // hood to cowl
  bodyShape.quadraticCurveTo(0.4, 0.99, 1.15, 1.06); // rising beltline
  bodyShape.quadraticCurveTo(1.9, 1.13, 2.26, 1.12); // rear deck
  bodyShape.quadraticCurveTo(2.47, 1.1, 2.45, 0.8); // rounded tail
  bodyShape.quadraticCurveTo(2.43, 0.48, 2.18, 0.34);
  bodyShape.lineTo(-2.12, 0.32);

  assets.carBodyGeo = new THREE.ExtrudeGeometry(bodyShape, {
    depth: 2.34,
    bevelEnabled: true,
    bevelSegments: 4,
    steps: 1,
    bevelSize: 0.16,
    bevelThickness: 0.16,
    curveSegments: 14,
  });
  assets.carBodyGeo.translate(0, 0, -1.17);

  const glassShape = new THREE.Shape();
  glassShape.moveTo(-0.88, 0.68);
  glassShape.quadraticCurveTo(-0.58, 1.16, -0.16, 1.3); // curved windshield
  glassShape.quadraticCurveTo(0.35, 1.39, 0.86, 1.32); // arched roof
  glassShape.quadraticCurveTo(1.62, 1.18, 2.06, 1.01); // sloping rear glass
  glassShape.quadraticCurveTo(1.25, 0.87, 0.9, 0.85);
  glassShape.lineTo(-0.88, 0.68);

  assets.carGlassGeo = new THREE.ExtrudeGeometry(glassShape, {
    depth: 1.72,
    bevelEnabled: true,
    bevelSegments: 3,
    steps: 1,
    bevelSize: 0.07,
    bevelThickness: 0.07,
    curveSegments: 14,
  });
  assets.carGlassGeo.translate(0, 0, -0.86);

  assets.carTailGeo = new THREE.CylinderGeometry(0.12, 0.12, 0.1, 16);
  assets.carTailGeo.rotateX(Math.PI / 2);
  assets.carHlGeo = new THREE.BoxGeometry(0.35, 0.15, 0.6);

  assets.carWheelFrontGeo = new THREE.CylinderGeometry(0.38, 0.38, 0.4, 16);
  assets.carWheelFrontGeo.rotateZ(Math.PI / 2);
  assets.carWheelRearGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.45, 16);
  assets.carWheelRearGeo.rotateZ(Math.PI / 2);

  assets.carRimGeoRear = new THREE.CylinderGeometry(0.28, 0.28, 0.5, 8);
  assets.carRimGeoRear.rotateZ(Math.PI / 2);
  assets.carRimGeoFront = new THREE.CylinderGeometry(0.25, 0.25, 0.45, 8);
  assets.carRimGeoFront.rotateZ(Math.PI / 2);

  assets.matGlass = new THREE.MeshPhysicalMaterial({
    color: 0x18242f,
    flatShading: true,
    roughness: 0.12,
    metalness: 0.55,
    transparent: true,
    opacity: 0.92,
  });
  assets.matWheel = new THREE.MeshStandardMaterial({
    color: 0x111111,
    flatShading: true,
    roughness: 0.9,
  });
  assets.matRim = new THREE.MeshStandardMaterial({
    color: 0xcccccc,
    metalness: 0.8,
    roughness: 0.2,
  });

  return assets;
}

// ---------------------------------------------------------------- helpers
const G = 9.81;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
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
    this.track = 2.5; // matches the mesh
    this.hCG = 0.52; // centre of gravity height (weight transfer)
    this.Iz = 2300; // yaw inertia
    this.cdA = 0.62; // drag area
    // ---- drivetrain
    this.idleRpm = 900;
    this.redRpm = 6600;
    this.peakTorque = 235; // Nm
    this.finalDrive = 3.9;
    this.wheelR = 0.32;
    this.gearRatios = [3.6, 2.2, 1.55, 1.15, 0.9];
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
    this.pitchS = 0; // smoothed body angles (visual)
    this.rollS = 0;
    this.bounce = 0; // suspension travel (visual), m
    this.bounceV = 0;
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
  }

  buildGraphics(colorHex) {
    const {
      carBodyGeo, carGlassGeo, matGlass, carTailGeo, carHlGeo,
      carWheelFrontGeo, carWheelRearGeo, matWheel,
      carRimGeoFront, carRimGeoRear, matRim,
    } = this.assets;

    const bodyMat = new THREE.MeshPhysicalMaterial({
      color: colorHex, flatShading: true,
      roughness: 0.34, metalness: 0.12, clearcoat: 0.65, clearcoatRoughness: 0.25,
    });
    // the body is a child so that it can roll / pitch on its springs while
    // the wheels stay on the road
    this.body = new THREE.Group();
    this.group.add(this.body);

    const body = new THREE.Mesh(carBodyGeo, bodyMat);
    body.rotation.y = Math.PI / 2;
    body.castShadow = true;
    this.body.add(body);

    const glass = new THREE.Mesh(carGlassGeo, matGlass);
    glass.rotation.y = Math.PI / 2;
    glass.castShadow = true;
    this.body.add(glass);

    // tail lights glow when braking; the inner lamp of each dual pair is
    // the reversing light, lit white while reverse is engaged / rolling back
    this.tailLightMat = new THREE.MeshStandardMaterial({ color: 0xff0000, emissive: 0xff0000, emissiveIntensity: 0.15 });
    this.reverseLightMat = new THREE.MeshStandardMaterial({ color: 0xf2f4ee, emissive: 0xffffff, emissiveIntensity: 0.05 });
    // dual lamps each side, pushed out flush with the tail surface
    // (they sat sunk into the bodywork at z=-2.52)
    for (const sx of [-1.04, -0.74, 0.74, 1.04]) {
      const inner = Math.abs(sx) < 0.9;
      const t = new THREE.Mesh(carTailGeo, inner ? this.reverseLightMat : this.tailLightMat);
      t.scale.setScalar(inner ? 0.72 : 0.85);
      t.position.set(sx, 0.98, -2.62);
      this.body.add(t);
    }

    this.hlMat = new THREE.MeshStandardMaterial({ color: 0xffffee, emissive: 0xffffee, emissiveIntensity: 0.15 });
    for (const sx of [0.8, -0.8]) {
      const hl = new THREE.Mesh(carHlGeo, this.hlMat);
      hl.position.set(sx, 0.62, 2.36);
      hl.rotation.x = 0.15;
      this.body.add(hl);
    }

    // ---- detail trim (same silhouette, more read at street level)
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x232527, roughness: 0.85 });
    const chromeMat = new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 0.9, roughness: 0.25 });
    const plateMat = new THREE.MeshStandardMaterial({ color: 0xeef0ee, roughness: 0.5 });
    const amberMat = new THREE.MeshStandardMaterial({ color: 0xd97c1e, emissive: 0x7a3c00, emissiveIntensity: 0.35 });
    const addBox = (mat, sx, sy, sz, x, y, z, rx = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
      m.position.set(x, y, z);
      m.rotation.x = rx;
      m.castShadow = true;
      this.body.add(m);
      return m;
    };
    // bumpers, skirts, grille, plates
    addBox(trimMat, 2.52, 0.3, 0.2, 0, 0.42, 2.42);
    addBox(trimMat, 2.52, 0.3, 0.2, 0, 0.42, -2.42);
    addBox(trimMat, 0.09, 0.2, 2.7, 1.33, 0.3, 0);
    addBox(trimMat, 0.09, 0.2, 2.7, -1.33, 0.3, 0);
    addBox(trimMat, 1.25, 0.17, 0.07, 0, 0.64, 2.48);
    addBox(chromeMat, 0.34, 0.05, 0.05, 0, 0.64, 2.52);
    addBox(plateMat, 0.52, 0.13, 0.04, 0, 0.4, 2.54);
    addBox(plateMat, 0.52, 0.13, 0.04, 0, 0.62, -2.54);
    for (const sx of [-0.89, 0.89]) addBox(trimMat, 0.62, 0.3, 0.06, sx, 0.98, -2.58);
    for (const sx of [-1.08, 1.08]) addBox(amberMat, 0.3, 0.09, 0.06, sx, 0.58, 2.48);
    // mirrors, door handles, B-pillars
    for (const side of [-1, 1]) {
      addBox(trimMat, 0.16, 0.05, 0.05, side * 1.4, 1.02, 0.62);
      addBox(bodyMat, 0.1, 0.17, 0.26, side * 1.5, 1.06, 0.62);
      addBox(chromeMat, 0.04, 0.045, 0.3, side * 1.37, 0.84, 0.25);
      addBox(chromeMat, 0.04, 0.045, 0.3, side * 1.37, 0.84, -0.95);
      addBox(trimMat, 0.05, 0.52, 0.09, side * 0.94, 1.02, -0.15);
    }
    // wheel-arch trim
    const archGeo = new THREE.TorusGeometry(0.52, 0.07, 8, 14, Math.PI);
    for (const side of [-1, 1]) for (const zz of [1.45, -1.45]) {
      const arch = new THREE.Mesh(archGeo, trimMat);
      arch.position.set(side * 1.34, 0.44, zz);
      arch.rotation.y = Math.PI / 2;
      this.body.add(arch);
    }
    // roof spoiler lip, antenna fin, exhaust
    addBox(bodyMat, 2.0, 0.06, 0.38, 0, 1.19, -2.05, 0.12);
    addBox(bodyMat, 0.05, 0.14, 0.3, 0, 1.36, -1.15, -0.25);
    // dual exhausts, one each side, chrome tip + dark bore
    for (const sx of [-0.82, 0.82]) {
      const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.3, 12), chromeMat);
      exhaust.rotation.x = Math.PI / 2;
      exhaust.position.set(sx, 0.27, -2.58);
      this.body.add(exhaust);
      const bore = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.02, 12), trimMat);
      bore.rotation.x = Math.PI / 2;
      bore.position.set(sx, 0.27, -2.73);
      this.body.add(bore);
    }
    // simple interior visible through the glass
    const cabinMat = new THREE.MeshStandardMaterial({ color: 0x2b2e33, roughness: 0.95 });
    addBox(cabinMat, 1.7, 0.24, 0.42, 0, 0.88, 0.72);
    for (const sx of [-0.42, 0.42]) {
      addBox(cabinMat, 0.56, 0.16, 0.52, sx, 0.62, -0.05);
      addBox(cabinMat, 0.56, 0.66, 0.15, sx, 0.94, -0.34, -0.16);
    }
    addBox(cabinMat, 1.5, 0.55, 0.16, 0, 0.9, -1.15, -0.14);
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.028, 8, 20), cabinMat);
    wheel.position.set(0.42, 0.94, 0.48);
    wheel.rotation.x = -0.45;
    this.body.add(wheel);

    // headlights: one spot light, only switched on at night (setNight)
    this.headlight = new THREE.SpotLight(0xfff0d0, 0, 110, 0.62, 0.7, 1.3);
    this.headlight.position.set(0, 0.9, 2.2);
    this.headlight.target.position.set(0, -0.6, 30);
    this.body.add(this.headlight, this.headlight.target);

    // wheels: steer group (front only, yaw) -> spin group (axle roll) -> meshes
    this.frontWheelGroups = [];
    this.wheelSpins = [];
    this.wheelNodes = [];
    const wheels = [
      { geo: carWheelFrontGeo, rim: carRimGeoFront, pos: [1.25, 0.38, 1.45], front: true, radius: 0.38 },
      { geo: carWheelFrontGeo, rim: carRimGeoFront, pos: [-1.25, 0.38, 1.45], front: true, radius: 0.38 },
      { geo: carWheelRearGeo, rim: carRimGeoRear, pos: [1.25, 0.42, -1.45], front: false, radius: 0.42 },
      { geo: carWheelRearGeo, rim: carRimGeoRear, pos: [-1.25, 0.42, -1.45], front: false, radius: 0.42 },
    ];
    for (const w of wheels) {
      const steer = new THREE.Group();
      steer.position.set(...w.pos);
      steer.userData.baseY = w.pos[1];
      const spin = new THREE.Group();
      spin.add(new THREE.Mesh(w.geo, matWheel));
      spin.add(new THREE.Mesh(w.rim, matRim));
      // five spokes + hub so rotation reads at speed
      const spokeMat = new THREE.MeshStandardMaterial({ color: 0x3a3f44, metalness: 0.7, roughness: 0.35 });
      for (let i = 0; i < 5; i++) {
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(w.radius * 1.15, w.radius * 0.34, w.radius * 1.5), spokeMat);
        spoke.rotation.x = (i / 5) * Math.PI;
        spin.add(spoke);
      }
      steer.add(spin);
      this.group.add(steer);
      if (w.front) this.frontWheelGroups.push(steer);
      this.wheelSpins.push({ g: spin, radius: w.radius });
      this.wheelNodes.push(steer);
    }
  }

  /** Headlights follow the lamp level of the time of day (0 day .. 1 night). */
  setNight(v) {
    this.headlight.intensity = v > 0.15 ? 900 * v : 0;
    this.hlMat.emissiveIntensity = 0.15 + 1.6 * v;
  }

  /** Place the car at (x, z) facing rotation (rad, +z forward at 0). */
  reset(x, y, z, rotation) {
    this.position.set(x, this.surfaceAt(x, z, y + 0.6), z);
    this.rotation = rotation;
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
    this.pitchS = this.rollS = 0;
    this.accLong = this.accLat = 0;
    this.skid = 0;
    this.speedMs = 0;
    this.sampleGround();
    this.position.y = this.gF = this.gPrev = this.gRaw;
    this.pitchS = this.slopePitch;
    this.rollS = this.slopeRoll;
    this.group.visible = true;
    this.applyTransform(0);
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
  hitBlocked(x, z) {
    const fx = Math.sin(this.rotation), fz = Math.cos(this.rotation);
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
    const ctl = { thr: this.throttle, reverse, brake: this.brakeLevel, hand };
    for (let i = 0; i < n; i++) this.step(h, ctl);

    this.applyTransform(dt);
    this.speedMs = Math.hypot(this.velocity.x, this.velocity.z);
    this.v_long = this.u;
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
        if (this.gear < ratios.length - 1 && (rpmNow > (c.thr > 0.6 ? 6000 : 3900))) { this.gear++; this.shiftTimer = 0.42; }
        else if (this.gear > 0 && (rpmNow < 1800 || (c.thr > 0.85 && wheelRpm * ratios[this.gear - 1] < 5600 && rpmNow < 3000))) { this.gear--; this.shiftTimer = 0.3; }
      }
      const ratio = this.gear < 0 ? this.reverseRatio : this.gearRatios[this.gear];
      let rpm = wheelRpm * ratio;
      if (Math.abs(u) < 4) rpm = Math.max(rpm, this.idleRpm + c.thr * 2800 * (1 - Math.abs(u) / 4)); // clutch slip
      rpm = clamp(rpm, this.idleRpm, this.redRpm + 200);
      this.rpm += (rpm - this.rpm) * Math.min(1, h * 18);

      let Fd = 0;
      const cut = this.shiftTimer > 0.24 ? 0.1 : 1; // torque dip while shifting
      if (c.thr > 0) {
        if (this.gear < 0) {
          if (-u < 7) Fd = -this.torqueAt(this.rpm) * c.thr * 0.8 * ratio * this.finalDrive * 0.9 / this.wheelR;
        } else if (this.rpm < this.redRpm && u < this.vMax) {
          Fd = this.torqueAt(this.rpm) * c.thr * cut * ratio * this.finalDrive * 0.9 / this.wheelR;
        }
      } else if (Math.abs(u) > 0.8 && this.gear >= 0) {
        // engine braking, stronger in low gears
        Fd = -Math.sign(u) * 0.045 * m * G * (0.3 + 0.7 * (ratio / this.gearRatios[0])) * smooth(0.8, 4, Math.abs(u));
      }

      // ---- axle loads incl. longitudinal weight transfer (from last step)
      const dN = clamp((m * this.accLong * this.hCG) / L, -0.35 * m * G, 0.35 * m * G);
      const Nf = clamp((m * G * b) / L - dN, 0.15 * m * G, 0.85 * m * G);
      const Nr = m * G - Nf;
      const availF = muF * Nf, availR = muR * Nr;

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
      // airborne: no tyre forces, only air drag and the inertia of the spin
      u -= 0.5 * 1.2 * this.cdA * u * Math.abs(u) / m * h;
      this.skid = 0;
      this.accLong *= 1 - Math.min(1, h * 6);
      this.accLat = 0;
    }

    // ---- integrate heading and position (world velocity from the new body velocity)
    this.rotation += r * h;
    const sn = Math.sin(this.rotation), cs = Math.cos(this.rotation);
    let vx = u * sn + vl * cs, vz = u * cs - vl * sn;
    const nx = this.position.x + vx * h, nz = this.position.z + vz * h;
    if (!this.hitBlocked(nx, nz)) {
      this.position.x = nx;
      this.position.z = nz;
    } else {
      const freeX = !this.hitBlocked(nx, this.position.z);
      const freeZ = !this.hitBlocked(this.position.x, nz);
      if (freeX) this.position.x = nx;
      if (freeZ) this.position.z = nz;
      if (!freeX) vx *= -0.25;
      if (!freeZ) vz *= -0.25;
      if (!freeX && !freeZ) { vx *= 0.4; vz *= 0.4; }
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

  /** Free fall / ground following. Ground is low-passed a little so that road
   * joints and kerbs do not turn into launch ramps. */
  stepVertical(h) {
    const g = this.gRaw;
    const prevF = this.gF;
    this.gF += (g - this.gF) * (1 - Math.exp(-h * 22));
    if (this.gF < g - 0.1) this.gF = g - 0.1; // never lag more than 10 cm below the surface
    const vyG = (this.gF - prevF) / h;
    if (this.airborne) {
      this.vy -= G * h;
      this.position.y += this.vy * h;
      if (this.position.y <= this.gF) {
        // landing: the suspension takes the hit, some speed is lost on a hard one
        const impact = -this.vy;
        this.position.y = this.gF;
        this.bounceV += Math.min(impact, 12) * 0.55;
        if (impact > 4) {
          this.u *= 1 - Math.min(0.15, (impact - 4) * 0.02);
          this.landed = 0;
        }
        this.vy = 0;
        this.airborne = false;
      }
    } else {
      // takes off when the ground falls away faster than gravity pulls
      const yFree = this.position.y + this.vyG * h - 0.5 * G * h * h;
      if (yFree > this.gF + 0.05) {
        this.airborne = true;
        // inherit the climb rate of the slope, not the (noisy) height step of the surface
        this.vy = Math.min(clamp(this.vyG, -6, 12), Math.max(0, this.u * Math.sin(this.slopePitch)) + 1.5);
      } else {
        this.position.y = this.gF;
        // vertical ground acceleration excites the springs (soft ride over bumps)
        const az = (vyG - this.vyG) / h;
        this.bounceV -= clamp(az, -25, 25) * h * 0.16;
      }
    }
    this.vyG = vyG;
    // body spring (visual): omega ~ 9.5 rad/s, damping ratio ~ 0.68
    // (was 0.45 — underdamped, which read as bounciness over every joint)
    this.bounceV += (-90 * this.bounce - 13 * this.bounceV) * h;
    this.bounce = clamp(this.bounce + this.bounceV * h, -0.13, 0.09);
    this.landed += h;
    // never below the surface under any wheel
    if (this.position.y < this.gMin - 0.02) this.position.y = this.gMin - 0.02;
  }

  // ------------------------------------------------------------ visuals
  applyTransform(dt) {
    const k = dt > 0 ? 1 - Math.exp(-dt * 6.5) : 1;
    // body angles: follow the plane through the wheels (spring-like), plus
    // lean from accelerations
    const pitchTarget = this.airborne ? this.pitchS * 0.98 : this.slopePitch;
    const rollTarget = this.airborne ? this.rollS * 0.98 : this.slopeRoll;
    this.pitchS += (pitchTarget - this.pitchS) * k;
    this.rollS += (rollTarget - this.rollS) * k;
    const leanPitch = clamp(-this.accLong * 0.0035, -0.04, 0.04); // nose dives under braking
    const leanRoll = clamp(this.accLat * 0.0058, -0.07, 0.07); // rolls out of the corner

    this.group.position.copy(this.position);
    this.group.rotation.y = this.rotation;
    this.group.rotation.x = -this.pitchS;
    this.group.rotation.z = this.rollS;
    this.body.position.y = this.bounce;
    this.body.rotation.x = leanPitch; // positive x = nose down
    this.body.rotation.z = -leanRoll; // lateral accel to the left leans the body right

    // wheels follow the ground individually (small offsets around the plane)
    const w = this.wheelGround, y0 = this.position.y;
    const hw = this.track / 2;
    const offs = [[this.a, hw], [this.a, -hw], [-this.b, hw], [-this.b, -hw]];
    for (let i = 0; i < 4; i++) {
      const plane = y0 + Math.tan(this.pitchS) * offs[i][0] + Math.tan(this.rollS) * offs[i][1] * 0 + Math.tan(this.rollS) * offs[i][1];
      const dy = this.airborne ? -0.12 : clamp(w[i] - plane, -0.1, 0.1);
      const node = this.wheelNodes[i];
      node.position.y += (node.userData.baseY + dy - node.position.y) * (dt ? 1 - Math.exp(-dt * 12) : 1);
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

    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    let camPos, lookAt;
    if (this.mode === "hood") {
      const sn = Math.sin(car.rotation), cs = Math.cos(car.rotation);
      camPos = new THREE.Vector3(car.position.x + sn * 0.55 + cs * 0.38, car.position.y + 1.2 + car.bounce, car.position.z + cs * 0.55 - sn * 0.38);
      lookAt = new THREE.Vector3(camPos.x + sy * 30, camPos.y - 0.4 + Math.tan(car.pitchS) * 30, camPos.z + cy * 30);
    } else {
      const dist = 6.4 + Math.min(speed, 45) * 0.045;
      const height = 2.15 + Math.min(speed, 45) * 0.012;
      // Smooth the anchor (including XZ) to avoid frame-to-frame snapping.
      const posK = this.ready ? k(9) : 1;
      this.pos.x += (car.position.x - this.pos.x) * posK;
      this.pos.z += (car.position.z - this.pos.z) * posK;
      this.pos.y += (car.position.y - this.pos.y) * (this.ready ? k(4) : 1);
      camPos = new THREE.Vector3(this.pos.x - sy * dist, this.pos.y + height, this.pos.z - cy * dist);
      lookAt = new THREE.Vector3(this.pos.x + sy * 7, this.pos.y + 1.1 + Math.min(speed, 40) * 0.01, this.pos.z + cy * 7);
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
    const fovTarget = this.baseFov + 16 * smooth(0, 50, speed) + clamp(car.accLong, 0, 6) * 0.6 + (this.mode === "hood" ? 4 : 0);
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
  }
}

// ---------------------------------------------------------------- audio
// Small synthesised engine: two oscillators following the rpm through a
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
    this.o1 = ctx.createOscillator();
    this.o1.type = "sawtooth";
    this.o2 = ctx.createOscillator();
    this.o2.type = "square";
    this.o3 = ctx.createOscillator(); // detuned twin for thickness
    this.o3.type = "sawtooth";
    const g2 = ctx.createGain();
    g2.gain.value = 0.35;
    const g3 = ctx.createGain();
    g3.gain.value = 0.22;
    // soft saturation = exhaust rasp instead of a clean synth buzz
    this.shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = i / 128 - 1;
      curve[i] = Math.tanh(2.2 * x) * 0.85;
    }
    this.shaper.curve = curve;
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
    const f = (rpm / 60) * 2; // 4-stroke, 4 cylinders: 2 firings per revolution
    this.o1.frequency.setTargetAtTime(f, t, 0.03);
    this.o2.frequency.setTargetAtTime(f * 0.5, t, 0.03);
    this.o3.frequency.setTargetAtTime(f * 1.006, t, 0.03);
    // filter opens with load, closes on overrun (engine braking burble)
    const load = car.throttle;
    this.lp.frequency.setTargetAtTime(300 + rpm * 0.42 + load * 900, t, 0.05);
    this.lp.Q.setTargetAtTime(1 + load * 1.6, t, 0.08);
    this.engGain.gain.setTargetAtTime(0.1 + 0.3 * load + 0.09 * (rpm / 6600), t, 0.05);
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
