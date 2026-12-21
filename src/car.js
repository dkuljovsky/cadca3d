// Simcade car: ported from the vibe-racer vehicle engine and adapted to this
// world (terrain height, slopes, road surfaces, building collision).
//
// What was kept from the original handling model: the gearbox and torque
// curve, aerodynamic drag + rolling resistance, engine braking, the slip-angle
// tire curve with separate front/rear grip, weight transfer, drift initiation
// and the yaw dynamics. What stayed behind: race logic (checkpoints, laps,
// bots, multiplayer), engine audio and exhaust smoke.
//
// The original drove on a flat plane; here the car follows the terrain /
// bridge / tunnel surface, feels gravity along slopes, loses grip off-road and
// collides with the building hash.

import * as THREE from "three";

// ---------------------------------------------------------------- car mesh
// Ported from vibe-racer VehicleAssets.js: one shared set of geometries and
// materials for the low-poly car.
function buildCarAssets() {
  const assets = {};

  const bodyShape = new THREE.Shape();
  bodyShape.moveTo(-2.2, 0.3);
  bodyShape.lineTo(-2.3, 0.58);
  bodyShape.lineTo(-1.2, 0.7);
  bodyShape.lineTo(-0.5, 0.8);
  bodyShape.lineTo(1.0, 0.95);
  bodyShape.lineTo(2.2, 1.15);
  bodyShape.lineTo(2.4, 1.15);
  bodyShape.lineTo(2.4, 0.5);
  bodyShape.lineTo(2.1, 0.3);

  assets.carBodyGeo = new THREE.ExtrudeGeometry(bodyShape, {
    depth: 2.5,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: 0.1,
    bevelThickness: 0.1,
  });
  assets.carBodyGeo.translate(0, 0, -1.25);

  const glassShape = new THREE.Shape();
  glassShape.moveTo(-0.8, 0.65);
  glassShape.lineTo(-0.2, 1.25);
  glassShape.lineTo(0.8, 1.25);
  glassShape.lineTo(2.1, 1.0);
  glassShape.lineTo(0.9, 0.85);

  assets.carGlassGeo = new THREE.ExtrudeGeometry(glassShape, {
    depth: 1.8,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: 0.05,
    bevelThickness: 0.05,
  });
  assets.carGlassGeo.translate(0, 0, -0.9);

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

  assets.matGlass = new THREE.MeshStandardMaterial({
    color: 0x111111,
    flatShading: true,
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

// ---------------------------------------------------------------- car
export class Car {
  constructor({ scene, surfaceAt, blocked, roadAt = null, tunnelAt = null, color = 0xc4453c }) {
    this.surfaceAt = surfaceAt;
    this.blocked = blocked;
    this.roadAt = roadAt;
    this.tunnelAt = tunnelAt;

    // ---- physics parameters (from the original engine)
    this.engineForce = 3000;
    this.brakeForce = 35000;
    this.drag = 0.25;
    this.rollingRes = 4;
    this.mass = 1200;

    // ---- state
    this.position = new THREE.Vector3();
    this.rotation = 0;
    this.velocity = new THREE.Vector3();
    this.steering = 0;
    this.steerAngle = 0;
    this.yawVelocity = 0;
    this.v_long = 0;
    this.slopePitch = 0;
    this.vy = 0;
    this.airborne = false;
    this.gears = [
      { ratio: 3.2, maxSpeed: 75 / 3.6 },
      { ratio: 2.4, maxSpeed: 120 / 3.6 },
      { ratio: 1.8, maxSpeed: 170 / 3.6 },
      { ratio: 1.3, maxSpeed: 220 / 3.6 },
      { ratio: 1.0, maxSpeed: 300 / 3.6 },
    ];
    this.currentGear = 0;
    this.shiftCooldown = 0;
    this.speedMs = 0;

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

    const bodyMat = new THREE.MeshStandardMaterial({
      color: colorHex,
      flatShading: true,
    });
    const body = new THREE.Mesh(carBodyGeo, bodyMat);
    body.rotation.y = Math.PI / 2;
    body.castShadow = true;
    this.group.add(body);

    const glass = new THREE.Mesh(carGlassGeo, matGlass);
    glass.rotation.y = Math.PI / 2;
    glass.castShadow = true;
    this.group.add(glass);

    // tail lights glow when braking
    this.tailLightMat = new THREE.MeshStandardMaterial({
      color: 0xff0000,
      emissive: 0xff0000,
      emissiveIntensity: 0,
    });
    for (let i = 0; i < 2; i++) {
      const t = new THREE.Mesh(carTailGeo, this.tailLightMat);
      t.position.set(i < 1 ? -0.9 + i * 0.3 : 0.6 + (i - 1) * 0.3, 1, -2.5);
      this.group.add(t);
    }

    this.hlMat = new THREE.MeshStandardMaterial({
      color: 0xffffee,
      emissive: 0xffffee,
      emissiveIntensity: 0.15,
    });
    for (const sx of [0.8, -0.8]) {
      const hl = new THREE.Mesh(carHlGeo, this.hlMat);
      hl.position.set(sx, 0.6, 2.45);
      hl.rotation.x = 0.15;
      this.group.add(hl);
    }

    // wheels: steer group (front only, yaw) -> spin group (axle roll) -> meshes
    this.frontWheelGroups = [];
    this.wheelSpins = [];
    const wheels = [
      { geo: carWheelFrontGeo, rim: carRimGeoFront, pos: [1.25, 0.38, 1.5], front: true, radius: 0.38 },
      { geo: carWheelFrontGeo, rim: carRimGeoFront, pos: [-1.25, 0.38, 1.5], front: true, radius: 0.38 },
      { geo: carWheelRearGeo, rim: carRimGeoRear, pos: [1.25, 0.42, -1.4], front: false, radius: 0.42 },
      { geo: carWheelRearGeo, rim: carRimGeoRear, pos: [-1.25, 0.42, -1.4], front: false, radius: 0.42 },
    ];
    for (const w of wheels) {
      const steer = new THREE.Group();
      steer.position.set(...w.pos);
      const spin = new THREE.Group();
      spin.add(new THREE.Mesh(w.geo, matWheel));
      spin.add(new THREE.Mesh(w.rim, matRim));
      steer.add(spin);
      this.group.add(steer);
      if (w.front) this.frontWheelGroups.push(steer);
      this.wheelSpins.push({ g: spin, radius: w.radius });
    }
  }

  /** Place the car at (x, z) facing rotation (rad, +z forward at 0). */
  reset(x, y, z, rotation) {
    this.position.set(x, this.surfaceAt(x, z, y + 0.6), z);
    this.rotation = rotation;
    this.velocity.set(0, 0, 0);
    this.steering = 0;
    this.yawVelocity = 0;
    this.v_long = 0;
    this.currentGear = 0;
    this.shiftCooldown = 0;
    this.slopePitch = 0;
    this.vy = 0;
    this.airborne = false;
    this.group.visible = true;
    this.group.position.copy(this.position);
    this.group.rotation.set(0, rotation, 0);
  }

  /** Two-circle test along the car's own axis against the building hash. */
  hitBlocked(x, z) {
    const fx = Math.sin(this.rotation),
      fz = Math.cos(this.rotation);
    const yRef = this.position.y + 1.0;
    return (
      this.blocked(x + fx * 1.3, z + fz * 1.3, yRef) ||
      this.blocked(x - fx * 1.3, z - fz * 1.3, yRef)
    );
  }

  update(dt, inputs = {}) {
    let throttle = inputs.throttle || 0;
    let brake = !!inputs.brake;
    const steerTarget = inputs.steerTarget || 0;

    // pressing backwards while moving forwards is braking
    if (throttle < 0 && this.v_long > 5) {
      brake = true;
      throttle = 0;
    }

    this.steering += (steerTarget - this.steering) * (1 - Math.exp(-10 * dt));

    const fwd = new THREE.Vector3(Math.sin(this.rotation), 0, Math.cos(this.rotation));
    const right = new THREE.Vector3(Math.cos(this.rotation), 0, -Math.sin(this.rotation));
    let v_long = this.velocity.dot(fwd);
    let v_lat = this.velocity.dot(right);
    this.v_long = v_long;

    this.shiftCooldown -= dt;
    const speed = Math.abs(v_long);
    const gear = this.gears[this.currentGear];

    // ---- steering geometry
    const maxSteerAngle = THREE.MathUtils.lerp(0.45, 0.18, Math.min(1, speed / 70));
    const steerAngle = this.steering * maxSteerAngle;
    this.steerAngle = steerAngle;

    // ---- gearbox
    if (speed > gear.maxSpeed * 0.95 && this.currentGear < this.gears.length - 1 && this.shiftCooldown <= 0) {
      this.currentGear++;
      this.shiftCooldown = 0.25;
    }
    if (speed < gear.maxSpeed * 0.6 && this.currentGear > 0 && this.shiftCooldown <= 0) {
      this.currentGear--;
      this.shiftCooldown = 0.25;
    }

    // ---- slip angle + grip model (driftable)
    const safeV = Math.max(1, speed);
    const slipAngle = Math.atan2(v_lat, safeV * 0.6);
    const maxLatForceTotal = 7500 + speed * 120;
    let frontGrip = maxLatForceTotal;
    let rearGrip = maxLatForceTotal;
    if (throttle > 0.8 && speed > 20) rearGrip *= 0.75;
    if (brake && speed > 10) rearGrip *= 0.5;

    const cornerStiffness = 16000;
    const peakSlip = 0.25;
    const normalizedSlip = slipAngle / peakSlip;
    const tireForceCurve = normalizedSlip / (1 + Math.abs(normalizedSlip));
    const desiredLatForce = -tireForceCurve * cornerStiffness;
    const frontLat = THREE.MathUtils.clamp(desiredLatForce, -frontGrip, frontGrip);
    const rearLat = THREE.MathUtils.clamp(desiredLatForce, -rearGrip, rearGrip);
    let actualLatForce = (frontLat * 0.6 + rearLat * 1.4) / 2;

    // ---- drift initiation
    if (throttle > 0.7 && Math.abs(this.steering) > 0.3 && speed > 12) {
      this.yawVelocity += this.steering * 0.6 * dt;
    }

    // ---- yaw dynamics
    if (speed > 1) {
      const wheelbase = 2.8;
      const lowSpeedAssist = THREE.MathUtils.lerp(2.5, 1.0, Math.min(1, speed / 40));
      const yawAccel = (Math.max(5, Math.abs(v_long)) * Math.tan(steerAngle) * lowSpeedAssist) / wheelbase;
      this.yawVelocity += yawAccel * dt;
      this.yawVelocity *= Math.pow(0.94, dt * 120);
      const driftYaw = slipAngle * speed * 0.025;
      this.rotation += (this.yawVelocity + driftYaw) * dt;
      fwd.set(Math.sin(this.rotation), 0, Math.cos(this.rotation));
      right.set(Math.cos(this.rotation), 0, -Math.sin(this.rotation));
    }

    // ---- off-road: the original left the track; here it means no road under
    // the wheels (roadAt covers roads, paths and decks; tunnel roads are a
    // separate surface and count as road too)
    const px = this.position.x,
      pz = this.position.z,
      py = this.position.y + 0.6;
    const isOffTrack =
      this.roadAt &&
      !(this.roadAt(px, pz, py) > -Infinity) &&
      !(this.tunnelAt && this.tunnelAt(px, pz, py, 24));

    // ---- longitudinal forces
    const gearRatio = this.gears[this.currentGear].ratio;
    const gearSpeedLimit = this.gears[this.currentGear].maxSpeed;
    const speedRatio = Math.abs(v_long) / gearSpeedLimit;
    const torqueCurve = Math.sin(Math.min(1, speedRatio) * Math.PI);
    const lowSpeedBonus = 1.15 - 0.25 * speedRatio;
    const torque = this.engineForce * (0.75 + 0.25 * torqueCurve) * lowSpeedBonus;
    let f_trac = throttle * torque * gearRatio;
    if (Math.abs(v_lat) > 10 && throttle > 0.7) f_trac *= 0.7;
    f_trac = THREE.MathUtils.clamp(f_trac, -100000, 100000);
    if (Math.abs(v_lat) > 8) f_trac *= 0.8;

    const f_drag = -this.drag * v_long * Math.abs(v_long);
    const f_rr = -this.rollingRes * v_long;
    let total_long = f_trac + f_drag + f_rr;
    if (brake) total_long -= Math.sign(v_long) * this.brakeForce;
    if (brake && Math.abs(v_long) < 5) total_long *= 0.7;
    if (isOffTrack) {
      total_long -= v_long * 400;
      actualLatForce *= 0.2;
    }
    // engine braking when coasting
    if (!throttle && !brake) {
      const engineBrake = this.gears[this.currentGear].ratio * 800 * Math.min(1, Math.abs(v_long) / 20);
      total_long -= Math.sign(v_long) * engineBrake;
    }

    let accel_long = total_long / this.mass;
    // gravity along the slope (the original world was flat)
    accel_long -= 9.81 * Math.sin(this.slopePitch);
    v_long += accel_long * dt;

    // weight transfer shifts grip front/rear
    const weightTransfer = accel_long * 0.4;
    frontGrip *= 1 + weightTransfer;
    rearGrip *= 1 - weightTransfer;

    v_long = Math.min(v_long, 260 / 3.6);
    v_long = Math.max(v_long, -35 / 3.6);

    // ---- lateral forces
    v_lat += (actualLatForce / this.mass) * dt;
    if (Math.abs(v_long) < 0.1 && throttle === 0 && !brake) v_long = 0;
    if (Math.abs(v_lat) < 0.1) v_lat = 0;

    this.velocity.copy(fwd).multiplyScalar(v_long).addScaledVector(right, v_lat);

    // ---- integrate + collide with buildings
    const nx = this.position.x + this.velocity.x * dt;
    const nz = this.position.z + this.velocity.z * dt;
    if (!this.hitBlocked(nx, nz)) {
      this.position.x = nx;
      this.position.z = nz;
    } else {
      const freeX = !this.hitBlocked(nx, this.position.z);
      const freeZ = !this.hitBlocked(this.position.x, nz);
      if (freeX) this.position.x = nx;
      if (freeZ) this.position.z = nz;
      if (!freeX) this.velocity.x *= -0.25;
      if (!freeZ) this.velocity.z *= -0.25;
      if (!freeX && !freeZ) this.velocity.multiplyScalar(-0.2);
      v_long = this.velocity.dot(fwd);
      this.v_long = v_long;
    }

    // ---- ground following + slope, with a real fall off edges
    const yRef = this.position.y + 1.0;
    const gy = this.surfaceAt(this.position.x, this.position.z, yRef);
    if (this.airborne) {
      this.vy -= 9.81 * dt;
      this.position.y += this.vy * dt;
      if (this.position.y <= gy) {
        this.position.y = gy;
        this.vy = 0;
        this.airborne = false;
      }
    } else if (gy < this.position.y - 0.5) {
      this.airborne = true; // drove off an edge: fall instead of snapping
      this.vy = 0;
    } else {
      this.position.y += (gy - this.position.y) * Math.min(1, dt * 14);
      if (Math.abs(gy - this.position.y) > 3) this.position.y = gy;
    }
    const aheadH = this.surfaceAt(this.position.x + fwd.x * 2.5, this.position.z + fwd.z * 2.5, yRef);
    const behindH = this.surfaceAt(this.position.x - fwd.x * 2.5, this.position.z - fwd.z * 2.5, yRef);
    this.slopePitch = Math.atan2(aheadH - behindH, 5);
    const rightH = this.surfaceAt(this.position.x + right.x * 1.6, this.position.z + right.z * 1.6, yRef);
    const leftH = this.surfaceAt(this.position.x - right.x * 1.6, this.position.z - right.z * 1.6, yRef);
    const slopeRoll = Math.atan2(leftH - rightH, 3.2);

    // ---- apply transform (ground alignment + dynamic pitch/roll)
    this.group.position.copy(this.position);
    this.group.rotation.y = this.rotation;
    const currentRoll = THREE.MathUtils.clamp((actualLatForce / this.mass) * 0.006, -0.08, 0.08);
    this.group.rotation.z = THREE.MathUtils.lerp(this.group.rotation.z, -slopeRoll + currentRoll, 1 - Math.pow(0.9, dt * 120));
    const currentPitch = THREE.MathUtils.clamp(-accel_long * 0.0015, -0.04, 0.04);
    this.group.rotation.x = THREE.MathUtils.lerp(this.group.rotation.x, -this.slopePitch + currentPitch, 1 - Math.pow(0.9, dt * 120));

    // ---- wheels + lights
    const wheelTurn = steerAngle * 0.5;
    for (const g of this.frontWheelGroups) g.rotation.y = wheelTurn;
    for (const w of this.wheelSpins) w.g.rotation.x += (v_long / w.radius) * dt;
    if (this.tailLightMat) {
      const braking = brake || (Math.abs(v_long) > 1 && throttle < 0);
      this.tailLightMat.emissiveIntensity = THREE.MathUtils.lerp(
        this.tailLightMat.emissiveIntensity,
        braking ? 1 : 0,
        1 - Math.pow(0.8, dt * 120),
      );
    }

    this.speedMs = Math.abs(v_long);
    return { accel_long, actualLatForce };
  }
}
