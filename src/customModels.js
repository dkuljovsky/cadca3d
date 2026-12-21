// Custom scene overlay: data/custom.json can remove/replace buildings, add
// fences and load GLTF models with optional collision footprints.

import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

function buildingCentroid(b) {
  const p = b?.p || [];
  const n = Math.max(1, Math.floor(p.length / 2) - 1);
  let cx = 0,
    cz = 0;
  for (let i = 0; i < n; i++) {
    cx += p[i * 2];
    cz += p[i * 2 + 1];
  }
  return [cx / n, cz / n];
}

function matchesBuildingRule(b, rule) {
  if (!rule || !b) return false;
  if (rule.name && b.lm?.n === rule.name) return true;
  if (rule.lmType && b.lm?.t === rule.lmType && !rule.name) return true;
  if (Array.isArray(rule.near) && rule.near.length === 2) {
    const r = rule.r ?? rule.radius ?? 20;
    const [cx, cz] = buildingCentroid(b);
    if (Math.hypot(cx - rule.near[0], cz - rule.near[1]) <= r) return true;
  }
  return false;
}

export function applyCustomOverlay(city, custom) {
  if (!custom || typeof custom !== "object") return;
  const removals = Array.isArray(custom.removeBuildings)
    ? custom.removeBuildings
    : [];
  if (removals.length) {
    city.buildings = (city.buildings || []).filter(
      (b) => !removals.some((r) => matchesBuildingRule(b, r)),
    );
  }
  if (Array.isArray(custom.buildings)) {
    for (const b of custom.buildings) {
      if (!b) continue;
      if (b.replace) {
        city.buildings = (city.buildings || []).filter(
          (bb) => !matchesBuildingRule(bb, b.replace),
        );
        const copy = { ...b };
        delete copy.replace;
        city.buildings.push(copy);
      } else {
        city.buildings.push(b);
      }
    }
  }
  if (Array.isArray(custom.fences)) {
    city.fences = [...(city.fences || []), ...custom.fences];
  }
  if (Array.isArray(custom.models)) {
    city.models = [...(city.models || []), ...custom.models];
  }
}

function addModelCollision(collision, m, x, z, rotY, scale) {
  if (!collision || !m.collision) return;
  const c = m.collision === true ? {} : m.collision;
  const type = c.type || (c.radius || c.r ? "circle" : "box");
  let pts = [];
  if (type === "circle") {
    const r =
      Number(c.radius ?? c.r ?? 2) * (typeof scale === "number" ? scale : 1);
    const sides = Math.max(8, Number(c.sides ?? 12));
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      pts.push(x + Math.cos(a) * r, z + Math.sin(a) * r);
    }
  } else {
    const w =
      Number(c.w ?? c.width ?? 2) *
      (typeof scale === "number"
        ? scale
        : Array.isArray(scale)
          ? Number(scale[0]) || 1
          : 1);
    const d =
      Number(c.d ?? c.depth ?? 2) *
      (typeof scale === "number"
        ? scale
        : Array.isArray(scale)
          ? Number(scale[2]) || 1
          : 1);
    const hw = w / 2,
      hd = d / 2;
    const cos = Math.cos(rotY),
      sin = Math.sin(rotY);
    const ox = Number(c.ox ?? c.offsetX ?? 0);
    const oz = Number(c.oz ?? c.offsetZ ?? 0);
    const corners = [
      [-hw + ox, -hd + oz],
      [hw + ox, -hd + oz],
      [hw + ox, hd + oz],
      [-hw + ox, hd + oz],
    ];
    for (const [px, pz] of corners)
      pts.push(x + px * cos - pz * sin, z + px * sin + pz * cos);
  }
  if (pts.length < 6) return;
  const fp = new Float32Array(pts);
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < fp.length; i += 2) {
    const px = fp[i],
      pz = fp[i + 1];
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
  }
  const si = collision.shapes.length;
  collision.shapes.push({ p: fp, minX, maxX, minZ, maxZ });
  const cell = collision.cell || 32;
  const cx0 = Math.floor(minX / cell),
    cx1 = Math.floor(maxX / cell);
  const cz0 = Math.floor(minZ / cell),
    cz1 = Math.floor(maxZ / cell);
  for (let cz = cz0; cz <= cz1; cz++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      const key = cx + "," + cz;
      let arr = collision.grid.get(key);
      if (!arr) collision.grid.set(key, (arr = []));
      arr.push(si);
    }
  }
}

export async function loadCustomModels(city, terrain, scene, collision) {
  const items = city.models || [];
  if (!items.length) return;
  const loader = new GLTFLoader();
  for (const m of items) {
    if (!m?.url) continue;
    try {
      const gltf = await loader.loadAsync(m.url);
      const obj = gltf.scene || gltf.scenes?.[0];
      if (!obj) continue;
      const pos = Array.isArray(m.pos) ? m.pos : [0, 0];
      const x = Number(pos[0]) || 0;
      let y, z;
      if (pos.length >= 3) {
        y = Number(pos[1]) || 0;
        z = Number(pos[2]) || 0;
      } else {
        z = Number(pos[1]) || 0;
        y = terrain.heightAt(x, z) + (Number(m.yOffset ?? m.y) || 0);
      }
      obj.position.set(x, y, z);

      const ry = (Number(m.rot ?? m.ry ?? 0) * Math.PI) / 180;
      const rx = (Number(m.rx ?? 0) * Math.PI) / 180;
      const rz = (Number(m.rz ?? 0) * Math.PI) / 180;
      obj.rotation.set(rx, ry, rz);

      const s = m.scale ?? 1;
      if (Array.isArray(s))
        obj.scale.set(Number(s[0]) || 1, Number(s[1]) || 1, Number(s[2]) || 1);
      else obj.scale.setScalar(Number(s) || 1);

      obj.traverse((n) => {
        if (n.isMesh) {
          n.castShadow = m.castShadow !== false;
          n.receiveShadow = m.receiveShadow !== false;
        }
      });
      obj.name = m.name || "custom-model";
      scene.add(obj);
      addModelCollision(collision, m, x, z, ry, s);
      console.log(
        "[custom-model] loaded",
        m.url,
        "at",
        x.toFixed(1),
        y.toFixed(1),
        z.toFixed(1),
      );
    } catch (err) {
      console.warn("[custom-model] failed:", m.url, err);
    }
  }
}
