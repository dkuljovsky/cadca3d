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
// view to a random direction. Drop events right after lock and reject
// implausible single-event deltas. Normal mouse input arrives as many small
// events; a real single-event jump this large is a spike, not intent.
const LOCK_SETTLE_MS = 250;
const MAX_LOOK_STEP = 100;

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
    this.camY = this.pos.y + EYE; // smoothed eye height, see update()
    this.onAction = null;
    this.onLockChange = null;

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
    this._onMouseMove = (e) => {
      const active = this.locked || (this.fallbackActive && this.dragging);
      if (!active) return;
      const dx = e.movementX || 0, dy = e.movementY || 0;
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
      if (this.locked) {
        // ignore the cursor-warp events that arrive right as the lock engages
        if (performance.now() - this._lockedAt < LOCK_SETTLE_MS) return;
        if (Math.abs(dx) > MAX_LOOK_STEP || Math.abs(dy) > MAX_LOOK_STEP) return;
      }
      // in drag fallback the pointer stays visible, so giant jumps are bogus too
      if (!this.locked && (Math.abs(dx) > MAX_LOOK_STEP || Math.abs(dy) > MAX_LOOK_STEP)) return;
      this.look(dx, dy);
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
    document.addEventListener("mousemove", this._onMouseMove);
    this.dom.addEventListener("mousedown", this._onMouseDown);
    document.addEventListener("mouseup", this._onMouseUp);
    document.addEventListener("pointerlockchange", this._onLockChange);
    document.addEventListener("pointerlockerror", this._onLockError);
    document.addEventListener("wheel", this._onWheel, { passive: true });
  }

  look(dx, dy) {
    this.yaw -= dx * LOOK_SENS;
    this.pitch -= dy * LOOK_SENS;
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
      if (p && typeof p.catch === "function") p.catch(() => this._enableFallback());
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
    const k = this.keys;
    const f = (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) - (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0);
    const s = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
    const sprint = k.has("ShiftLeft") || k.has("ShiftRight");
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);

    if (this.fly) {
      const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
      // camera-relative forward (includes pitch) and horizontal right
      const fx = -sin * cp, fy = sp, fz = -cos * cp;
      const rx = cos, rz = -sin;
      const up = (k.has("Space") ? 1 : 0) - (k.has("KeyC") || k.has("ControlLeft") ? 1 : 0);
      let vx = fx * f + rx * s;
      let vy = fy * f + up;
      let vz = fz * f + rz * s;
      const len = Math.hypot(vx, vy, vz);
      if (len > 0) {
        const sp2 = (this.flySpeed * (sprint ? 3 : 1)) / len;
        vx *= sp2; vy *= sp2; vz *= sp2;
      }
      this.pos.x += vx * dt;
      this.pos.y += vy * dt;
      this.pos.z += vz * dt;
      if (!this.noclip) {
        const tuFly = this.tunnelAt ? this.tunnelAt(this.pos.x, this.pos.z, this.pos.y + 0.6, 16.0) : null;
        const gy = tuFly
          ? tuFly.roadY + 0.6
          : Math.max(
              this.terrain.heightAt(this.pos.x, this.pos.z) + 0.6,
              this.bridgeAt ? this.bridgeAt(this.pos.x, this.pos.z, this.pos.y + 0.6) + 0.02 : -Infinity
            );
        if (this.pos.y < gy) this.pos.y = gy;
      }
      if (this.pos.y > 2500) this.pos.y = 2500;
      this.speed = len > 0 ? this.flySpeed * (sprint ? 3 : 1) : 0;
      this.bob *= Math.max(0, 1 - dt * 6);
    } else {
      let mx = -sin * f + cos * s;
      let mz = -cos * f - sin * s;
      const ml = Math.hypot(mx, mz);
      const speed = sprint ? SPRINT_SPEED : WALK_SPEED;
      let moved = 0;
      if (ml > 0) {
        mx /= ml; mz /= ml;
        const step = speed * dt;
        const nx = this.pos.x + mx * step, nz = this.pos.z + mz * step;
        const footY = this.pos.y + 0.2;
        if (!this.blocked(nx, nz, footY)) { this.pos.x = nx; this.pos.z = nz; moved = step; }
        else if (!this.blocked(nx, this.pos.z, footY)) { this.pos.x = nx; moved = step; }
        else if (!this.blocked(this.pos.x, nz, footY)) { this.pos.z = nz; moved = step; }
      }
      const gy = this.surfaceAt(this.pos.x, this.pos.z, this.pos.y + 0.6);
      if (this.onGround) {
        if (gy < this.pos.y - 0.6) {
          // walked off an edge (bridge, tunnel, roof): fall, don't snap down
          this.onGround = false;
          this.vy = 0;
        } else {
          this.pos.y = gy; // small steps and slopes are followed directly
          if (k.has("Space")) { this.vy = JUMP_V; this.onGround = false; }
        }
      }
      if (!this.onGround) {
        this.vy -= GRAVITY * dt;
        this.pos.y += this.vy * dt;
        if (this.pos.y <= gy) { this.pos.y = gy; this.vy = 0; this.onGround = true; }
      }
      this.speed = dt > 0 ? moved / dt : 0;
      if (moved > 0 && this.onGround) this.bob += dt * (speed / WALK_SPEED) * 7.2;
      else this.bob *= Math.max(0, 1 - dt * 8);
    }

    const bobY = this.fly ? 0 : Math.sin(this.bob) * 0.045;
    // Low-pass the eye height so the faceted terrain / road surface (and the
    // small height steps where road ribbons overlap) reads as a slope instead
    // of a staircase, while keeping the feet exactly on the ground.
    const targetY = this.pos.y + EYE + bobY;
    const tau = this.fly ? 0.04 : 0.12;
    if (Math.abs(targetY - this.camY) > 2) this.camY = targetY;
    else this.camY += (targetY - this.camY) * (1 - Math.exp(-dt / tau));
    this.camera.position.set(this.pos.x, this.camY, this.pos.z);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }
}
