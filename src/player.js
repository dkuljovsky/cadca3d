// First-person walker: pointer-lock mouse look, WASD, sprint, jump, gravity,
// terrain following, building collision, plus a free-fly mode.

import * as THREE from "three";
import { pointInPoly } from "./geo.js";

const EYE = 1.7;
const WALK_SPEED = 4.4;
const SPRINT_SPEED = 10.5;
const GRAVITY = 17;
const JUMP_V = 5.6;
const RADIUS = 0.42;
const LOOK_SENS = 0.0022;
const PITCH_LIMIT = Math.PI / 2 - 0.02;
// Pointer lock can deliver bogus giant movementX/Y spikes (cursor warp on lock
// acquisition, browser edge jitter, tab-switch / focus artifacts) that snap the
// view to a random direction. Drop events right after lock/focus changes and
// reject absurd single-event deltas. Keep the cap far above a fast flick: a
// quick turn coalesced into one frame can easily exceed 100 px, and dropping
// those events made fast turns stutter.
const LOCK_SETTLE_MS = 250;
const MAX_LOOK_STEP = 160;

export class Player {
  constructor({ camera, dom, terrain, collision, spawn, lookAt, bridgeAt = null, tunnelAt = null }) {
    this.camera = camera;
    this.dom = dom;
    this.terrain = terrain;
    this.collision = collision;
    this.bridgeAt = bridgeAt;
    this.tunnelAt = tunnelAt;

    this.pos = new THREE.Vector3(spawn[0], terrain.heightAt(spawn[0], spawn[1]), spawn[1]);
    // face the town core from the spawn point, then refine to the most open view
    const la = lookAt || [0, 0];
    this.yaw = Math.atan2(spawn[0] - la[0], spawn[1] - la[1]);
    this.pitch = -0.03;
    this.pickOpenYaw();

    this.keys = new Set();
    this.locked = false;
    // Used when pointer lock is unavailable (embedded frames, some browsers):
    // the game still starts and the mouse looks around while dragged.
    this.fallback = false;
    this.fallbackActive = false;
    this.dragging = false;
    this._lockedAt = 0;
    this.fly = false;
    this.noclip = false;
    this.flySpeed = 45;
    this.vy = 0;
    this.onGround = true;
    this.speed = 0;
    this.bob = 0;
    this._vel = new THREE.Vector3(); // horizontal walk velocity
    this._flyVel = new THREE.Vector3();
    this._coyote = 0;
    this._jumpBuffer = 0;
    this._jumpCut = false;
    this._prevSpace = false;
    this._eyeH = EYE;
    this._bobAmp = 0.045;
    this._lean = 0;
    this._turnRate = 0; // rad/s EMA, for turn speed penalty
    this._landDip = 0;
    this._landDipV = 0;
    this._baseFov = camera.fov;
    this.camY = this.pos.y + EYE; // smoothed eye height, see update()
    this.lookSens = LOOK_SENS;
    this.zoom = 0; // binocular zoom 0..1 (hold Z)
    this._zoomEl = null;
    this.onAction = null;
    this.onLockChange = null;
    this.onLook = null; // (dx, dy) => true if consumed

    camera.rotation.order = "YXZ";
    camera.position.set(this.pos.x, this.pos.y + EYE, this.pos.z);
    camera.rotation.set(this.pitch, this.yaw, 0);

    this._onKeyDown = (e) => {
      if (e.repeat) return;
      const c = e.code;
      if (c === "Escape" && this.fallbackActive) { this._setFallback(false); return; }
      if ((this.locked || this.fallbackActive) && ["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].includes(c)) e.preventDefault();
      this.keys.add(c);
      if (c === "KeyF") { this.toggleFly(); if (!this.fly) this.noclip = false; }
      if (c === "KeyG") this.toggleNoclip();
      else if (this.onAction) this.onAction(c);
    };
    this._onKeyUp = (e) => this.keys.delete(e.code);
    this._onBlur = () => { this.keys.clear(); this.dragging = false; };
    this._onFocus = () => { this._lockedAt = performance.now(); };
    this._onMouseMove = (e) => {
      const active = this.locked || (this.fallbackActive && this.dragging);
      if (!active) return;
      let dx = e.movementX || 0, dy = e.movementY || 0;
      if (e.getCoalescedEvents) {
        const evs = e.getCoalescedEvents();
        if (evs.length > 1) {
          dx = 0; dy = 0;
          for (const c of evs) { dx += c.movementX || 0; dy += c.movementY || 0; }
        }
      }
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
      if (this.locked) {
        // ignore the cursor-warp events that arrive right as the lock engages
        if (performance.now() - this._lockedAt < LOCK_SETTLE_MS) return;
      }
      // Reject only genuinely absurd single-event jumps (a real quick flick is
      // a few hundred px per coalesced frame, not thousands).
      const cx = Math.max(-MAX_LOOK_STEP, Math.min(MAX_LOOK_STEP, dx));
      const cy = Math.max(-MAX_LOOK_STEP, Math.min(MAX_LOOK_STEP, dy));
      this.look(cx, cy);
    };
    this._onMouseDown = (e) => {
      if (this.fallbackActive && !this.locked) {
        this.dragging = true;
        if (e.button === 0) e.preventDefault();
      }
    };
    this._onMouseUp = () => { this.dragging = false; };
    this._onLockChange = () => {
      this.locked = document.pointerLockElement === this.dom;
      if (this.locked) {
        this._lockedAt = performance.now();
        this.fallbackActive = false;
        this.dragging = false;
        if (this.onLockChange) this.onLockChange(true);
      } else if (!this.fallbackActive) {
        this.keys.clear();
        if (this.onLockChange) this.onLockChange(false);
      }
    };
    this._onLockError = () => this._enableFallback();
    this._onWheel = (e) => {
      if (!this.fly) return;
      this.flySpeed = THREE.MathUtils.clamp(this.flySpeed * (e.deltaY < 0 ? 1.15 : 0.87), 4, 600);
    };

    document.addEventListener("keydown", this._onKeyDown);
    document.addEventListener("keyup", this._onKeyUp);
    window.addEventListener("blur", this._onBlur);
    window.addEventListener("focus", this._onFocus);
    document.addEventListener("mousemove", this._onMouseMove);
    this.dom.addEventListener("mousedown", this._onMouseDown);
    document.addEventListener("mouseup", this._onMouseUp);
    document.addEventListener("pointerlockchange", this._onLockChange);
    document.addEventListener("pointerlockerror", this._onLockError);
    document.addEventListener("wheel", this._onWheel, { passive: true });
  }

  look(dx, dy) {
    if (this.onLook?.(dx, dy)) return;
    const sens = this.lookSens / (1 + this.zoom * 3.2);
    this._turnRate = Math.min(12, this._turnRate + Math.abs(dx * sens) * 6);
    this.yaw -= dx * sens;
    this.pitch -= dy * sens;
    if (this.pitch > PITCH_LIMIT) this.pitch = PITCH_LIMIT;
    else if (this.pitch < -PITCH_LIMIT) this.pitch = -PITCH_LIMIT;
  }

  /** Turns the player toward the direction with the longest unobstructed view. */
  pickOpenYaw(range = 90) {
    let best = this.yaw, bestD = -1;
    for (let i = 0; i < 72; i++) {
      const yaw = (i / 72) * Math.PI * 2;
      const dx = -Math.sin(yaw), dz = -Math.cos(yaw);
      let d = 0;
      for (let s = 1; s <= range; s++) {
        if (this.blocked(this.pos.x + dx * s, this.pos.z + dz * s)) break;
        d = s;
      }
      if (d > bestD + 1) { bestD = d; best = yaw; }
    }
    this.yaw = best;
  }

  requestLock() {
    try {
      const p = this.dom.requestPointerLock();
      if (p && typeof p.catch === "function")
        p.catch(() => {
          // Chrome enforces a short cooldown after Esc exits pointer
          // lock; retry once before giving up to drag-look fallback.
          if (this._lockRetried) return this._enableFallback();
          this._lockRetried = true;
          setTimeout(() => { this._lockRetried = false; this.requestLock(); }, 1300);
        });
    } catch {
      this._enableFallback();
    }
  }

  _enableFallback() {
    if (this.locked) return;
    this.fallback = true; // remember that pointer lock is unavailable here
    this._setFallback(true);
  }

  _setFallback(on) {
    this.fallbackActive = on;
    this.dragging = false;
    this.keys.clear();
    if (this.onLockChange) this.onLockChange(on);
  }

  toggleNoclip() {
    this.noclip = !this.noclip;
    if (this.noclip && !this.fly) {
      this.fly = true;
    }
  }

  toggleFly() {
    this.fly = !this.fly;
    this._flyVel.set(0, 0, 0);
    this._vel.set(0, 0, 0);
    if (this.fly) {
      this.onGround = false;
      this.vy = 0;
      this.pos.y += 40; // lift off a little so the first view is aerial
    } else {
      this.onGround = false;
      this.vy = 0;
    }
  }

  /**
   * Walkable surface height at (x, z): the terrain, or a bridge deck when the
   * player is standing on / falling onto one. `yRef` is the height the feet
   * would be at if nothing changed, so decks well overhead are ignored when
   * walking underneath them.
   */
  surfaceAt(x, z, yRef) {
    const gy = this.terrain.heightAt(x, z);
    let by = gy;
    if (this.bridgeAt) {
      const br = this.bridgeAt(x, z, yRef);
      if (br > by) by = br;
    }
    const roof = this.buildingTopAt(x, z, yRef);
    if (roof > by) by = roof;
    if (this.tunnelAt) {
      const tu = this.tunnelAt(x, z, yRef, 24.0);
      if (tu) return tu.roadY;
    }
    return by;
  }

  /** highest building roof the player can stand on at (x,z), or -Infinity */
  buildingTopAt(x, z, yRef) {
    const { grid, shapes, cell } = this.collision;
    const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
    let best = -Infinity;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = grid.get(cx + dx + "," + (cz + dz));
        if (!arr) continue;
        for (let q = 0; q < arr.length; q++) {
          const s = shapes[arr[q]];
          if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
          const top = s.topY;
          if (top == null) continue;
          if (yRef < top - 1.0) continue; // must be near/above roof
          const inSolid = (px, pz) => pointInPoly(px, pz, s.p) && !(s.holes && s.holes.some((h) => pointInPoly(px, pz, h)));
          if (inSolid(x, z) && top > best) best = top;
        }
      }
    }
    return best;
  }

  /** true if a walker standing at (x, z) would overlap a building */
  blocked(x, z, yRef = -Infinity, radius = RADIUS) {
    const { grid, shapes, cell } = this.collision;
    const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = grid.get(cx + dx + "," + (cz + dz));
        if (!arr) continue;
        for (let q = 0; q < arr.length; q++) {
          const s = shapes[arr[q]];
          if (x + radius < s.minX || x - radius > s.maxX || z + radius < s.minZ || z - radius > s.maxZ) continue;
          const inSolid = (px, pz) => pointInPoly(px, pz, s.p) && !(s.holes && s.holes.some((h) => pointInPoly(px, pz, h)));
          const hit = inSolid(x, z) || inSolid(x + radius, z) || inSolid(x - radius, z) || inSolid(x, z + radius) || inSolid(x, z - radius);
          if (!hit) continue;
          const top = s.topY;
          if (top != null && yRef >= top - 0.5) continue; // allow walking on roof
          return true;
        }
      }
    }
    return false;
  }

  update(dt) {
    if (dt <= 0) return;
    this._turnRate *= Math.exp(-dt * 3.2); // turn penalty recovers ~0.3 s
    // Binoculars: hold Z to zoom (circular vignette), release to return.
    const zoomTarget = this.keys.has("KeyZ") ? 1 : 0;
    this.zoom += (zoomTarget - this.zoom) * (1 - Math.exp(-dt * 7));
    if (this.zoom < 0.001) this.zoom = 0;
    if (typeof document !== "undefined") {
      if (!this._zoomEl) {
        const el = document.createElement("div");
        el.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:40;opacity:0;" +
          "background:radial-gradient(circle at 50% 50%, transparent 34vmin, rgba(0,0,0,0.92) 38vmin);";
        document.body.appendChild(el);
        this._zoomEl = el;
      }
      this._zoomEl.style.opacity = String(Math.min(1, this.zoom * 1.4));
    }
    if (this.fly && this.zoom > 0) {
      const fovTarget = this._baseFov / (1 + this.zoom * 3.2);
      this.camera.fov += (fovTarget - this.camera.fov) * (1 - Math.exp(-dt * 7));
      this.camera.updateProjectionMatrix();
    }
    const k = this.keys;
    const f = (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) - (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0);
    const s = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
    const sprintKey = k.has("ShiftLeft") || k.has("ShiftRight");
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    const space = k.has("Space");
    if (space && !this._prevSpace) this._jumpBuffer = 0.12; // jump buffering
    else this._jumpBuffer = Math.max(0, this._jumpBuffer - dt);
    this._prevSpace = space;

    if (this.fly) {
      const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
      // camera-relative forward (includes pitch) and horizontal right
      const fx = -sin * cp, fy = sp, fz = -cos * cp;
      const rx = cos, rz = -sin;
      const up = (space ? 1 : 0) - (k.has("KeyC") || k.has("ControlLeft") ? 1 : 0);
      let wx = fx * f + rx * s;
      let wy = fy * f + up;
      let wz = fz * f + rz * s;
      const wl = Math.hypot(wx, wy, wz);
      const targetSpeed = wl > 0 ? this.flySpeed * (sprintKey ? 3 : 1) : 0;
      if (wl > 0) { wx = (wx / wl) * targetSpeed; wy = (wy / wl) * targetSpeed; wz = (wz / wl) * targetSpeed; }
      // smooth acceleration instead of instant start/stop; fast enough
      // (tau ~0.14 s) to still feel like a camera, not a vehicle
      const blend = 1 - Math.exp(-dt * 7);
      this._flyVel.x += (wx - this._flyVel.x) * blend;
      this._flyVel.y += (wy - this._flyVel.y) * blend;
      this._flyVel.z += (wz - this._flyVel.z) * blend;
      // Substep so the ground clamp follows terrain instead of staircasing
      // at boost speed (135+ m/s is metres per frame).
      const dist = this._flyVel.length() * dt;
      const steps = Math.max(1, Math.min(48, Math.ceil(dist / 1.5)));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        this.pos.x += this._flyVel.x * h;
        this.pos.y += this._flyVel.y * h;
        this.pos.z += this._flyVel.z * h;
        if (!this.noclip) {
          const tuFly = this.tunnelAt ? this.tunnelAt(this.pos.x, this.pos.z, this.pos.y + 0.6, 16.0) : null;
          const gy = tuFly
            ? tuFly.roadY + 0.6
            : Math.max(
                this.terrain.heightAt(this.pos.x, this.pos.z) + 0.6,
                this.bridgeAt ? this.bridgeAt(this.pos.x, this.pos.z, this.pos.y + 0.6) + 0.02 : -Infinity
              );
          if (this.pos.y < gy) {
            this.pos.y = gy;
            if (this._flyVel.y < 0) this._flyVel.y = 0; // slide along the ground, don't keep pushing into it
          }
        }
        if (this.pos.y > 2500) this.pos.y = 2500;
      }
      this.speed = this._flyVel.length();
      this.bob *= Math.max(0, 1 - dt * 6);
      this._eyeH += (EYE - this._eyeH) * (1 - Math.exp(-dt * 10));
    } else {
      const crouch = k.has("ControlLeft") || k.has("KeyC");
      // sprint only when moving mostly forward (no sprint-strafing/backpedal)
      const sprinting = sprintKey && f > 0 && !crouch;
      let targetSpeed = crouch ? 2.3 : sprinting ? SPRINT_SPEED : WALK_SPEED;
      // Turning fast with the mouse gradually bleeds movement speed;
      // it recovers as the turn slows (decay in update).
      targetSpeed *= Math.max(0.45, 1 / (1 + this._turnRate * 0.22));
      if (f < 0) targetSpeed *= 0.72; // backpedalling is slower
      else if (f === 0 && s !== 0) targetSpeed *= 0.85; // pure strafe
      // wish direction in world space
      let wx = -sin * f + cos * s;
      let wz = -cos * f - sin * s;
      const wl = Math.hypot(wx, wz);
      if (wl > 0) { wx = (wx / wl) * targetSpeed; wz = (wz / wl) * targetSpeed; }

      // slope factor: climbing costs speed, descending gains a little
      if (this.onGround && wl > 0) {
        const ahead = this.surfaceAt(
          this.pos.x + (wx / targetSpeed) * 1.2,
          this.pos.z + (wz / targetSpeed) * 1.2,
          this.pos.y + 0.6
        );
        const grade = (ahead - this.pos.y) / 1.2;
        const factor = Math.max(0.55, Math.min(1.18, 1 - grade * 0.55));
        wx *= factor; wz *= factor;
      }

      // velocity with ground friction / air control instead of instant
      // start-stop: snappy on the ground, momentum-preserving in the air
      const accel = this.onGround ? 46 : 11;
      const dvx = wx - this._vel.x, dvz = wz - this._vel.z;
      const dv = Math.hypot(dvx, dvz);
      const maxDv = accel * dt;
      if (dv > 0) {
        const t = Math.min(1, maxDv / dv);
        this._vel.x += dvx * t;
        this._vel.z += dvz * t;
      }
      // move in small substeps with axis sliding (no tunnelling, no sticking)
      const moveDist = Math.hypot(this._vel.x, this._vel.z) * dt;
      const steps = Math.max(1, Math.min(24, Math.ceil(moveDist / 0.14)));
      const h = dt / steps;
      let moved = 0;
      for (let i = 0; i < steps; i++) {
        const nx = this.pos.x + this._vel.x * h;
        const nz = this.pos.z + this._vel.z * h;
        const footY = this.pos.y + 0.2;
        if (!this.blocked(nx, nz, footY)) {
          moved += Math.hypot(nx - this.pos.x, nz - this.pos.z);
          this.pos.x = nx; this.pos.z = nz;
        } else if (!this.blocked(nx, this.pos.z, footY)) {
          moved += Math.abs(nx - this.pos.x);
          this.pos.x = nx;
          this._vel.z *= 0.6;
        } else if (!this.blocked(this.pos.x, nz, footY)) {
          moved += Math.abs(nz - this.pos.z);
          this.pos.z = nz;
          this._vel.x *= 0.6;
        } else {
          this._vel.x *= 0.4; this._vel.z *= 0.4;
          break;
        }
      }

      const gy = this.surfaceAt(this.pos.x, this.pos.z, this.pos.y + 0.6);
      if (this.onGround) {
        this._coyote = 0.12;
        if (gy < this.pos.y - 0.6) {
          // walked off an edge (bridge, tunnel, roof): fall, don't snap down
          this.onGround = false;
          this.vy = 0;
        } else {
          this.pos.y = gy; // small steps and slopes are followed directly
        }
      } else {
        this._coyote = Math.max(0, this._coyote - dt);
      }
      // jump: buffered input + coyote time, so presses just before landing
      // or just after leaving a ledge still count
      if ((this.onGround || this._coyote > 0) && this._jumpBuffer > 0 && !crouch) {
        this.vy = JUMP_V;
        this.onGround = false;
        this._coyote = 0;
        this._jumpBuffer = 0;
        this._jumpCut = false;
      }
      if (!this.onGround) {
        // variable jump height: releasing Space early cuts the rise;
        // gravity is stronger on the way down for a snappier arc
        if (!space && !this._jumpCut && this.vy > 2.4) {
          this.vy = 2.4;
          this._jumpCut = true;
        }
        this.vy -= GRAVITY * (this.vy < 0 ? 1.4 : 1) * dt;
        if (this.vy < -38) this.vy = -38;
        this.pos.y += this.vy * dt;
        if (this.pos.y <= gy) {
          const impact = -this.vy;
          this.pos.y = gy;
          this.vy = 0;
          this.onGround = true;
          if (impact > 3) this._landDipV -= Math.min(2.2, (impact - 3) * 0.22);
        }
      }
      this.speed = Math.hypot(this._vel.x, this._vel.z);
      const speedFrac = this.speed / WALK_SPEED;
      if (moved > 0 && this.onGround) this.bob += dt * speedFrac * 7.2;
      else this.bob *= Math.max(0, 1 - dt * 8);
      this._bobAmp += ((this.onGround ? Math.min(0.075, 0.028 + speedFrac * 0.02) : 0) - this._bobAmp) *
        (1 - Math.exp(-dt * 8));
      // crouch lowers the eye; sprint widens FOV a touch
      this._eyeH += ((crouch ? 1.18 : EYE) - this._eyeH) * (1 - Math.exp(-dt * 12));
      const fovTarget = (this._baseFov + (sprinting && this.speed > WALK_SPEED * 1.4 ? 6 : 0)) / (1 + this.zoom * 3.2);
      if (Math.abs(this.camera.fov - fovTarget) > 0.02) {
        this.camera.fov += (fovTarget - this.camera.fov) * (1 - Math.exp(-dt * 6));
        this.camera.updateProjectionMatrix();
      }
      // strafe lean
      const leanTarget = -s * Math.min(1, this.speed / WALK_SPEED) * 0.016;
      this._lean += (leanTarget - this._lean) * (1 - Math.exp(-dt * 8));
    }

    // World edge: never leave the terrain bounds (no texture beyond).
    if (this.bounds) {
      const b = this.bounds, m = 2;
      this.pos.x = Math.max(b.x0 + m, Math.min(b.x1 - m, this.pos.x));
      this.pos.z = Math.max(b.z0 + m, Math.min(b.z1 - m, this.pos.z));
    }

    // landing dip spring (visual only)
    this._landDipV += (-90 * this._landDip - 11 * this._landDipV) * dt;
    this._landDip += this._landDipV * dt;

    const bobY = this.fly ? 0 : Math.sin(this.bob) * this._bobAmp;
    const targetY = this.pos.y + this._eyeH + bobY + this._landDip;
    if (this.fly) {
      // No eye-height smoothing in fly mode: the low-pass lagged metres
      // behind at boost speed and fought the ground clamp, which read as
      // stutter when descending fast. Substepped movement is smooth
      // enough on its own.
      this.camY = targetY;
    } else {
      // Low-pass the eye height so faceted terrain reads as a slope
      // instead of a staircase, while feet stay exactly on the ground.
      if (Math.abs(targetY - this.camY) > 2) this.camY = targetY;
      else this.camY += (targetY - this.camY) * (1 - Math.exp(-dt / 0.12));
    }
    this.camera.position.set(this.pos.x, this.camY, this.pos.z);
    this.camera.rotation.set(this.pitch, this.yaw, this.fly ? 0 : this._lean);
  }
}
