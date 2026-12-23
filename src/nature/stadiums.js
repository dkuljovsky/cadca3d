// Stadium details derived from OSM: grandstand buildings become stepped
// seating tiers facing the nearest pitch, and leisure=track polygons
// become running tracks with lanes. (stadiumAreas/runningTracks were
// already emitted by the pipeline but never rendered.)

import * as THREE from "three";
import { pointInPoly, ringArea, hash01 } from "../geo.js";
import { triangulateRing } from "./util.js";
import { makeLodGroup, addChunkedGeometry, chunkCentre, LOD } from "./lod.js";

function centroidOf(p) {
  const n = p.length / 2 - 1;
  let x = 0, z = 0;
  for (let i = 0; i < n; i++) { x += p[i * 2]; z += p[i * 2 + 1]; }
  return [x / n, z / n];
}

/** Pitch centres from the greens layer (for grandstand orientation). */
function pitchCentres(city) {
  const types = city.meta?.greenTypes || [];
  const out = [];
  for (const g of city.greens || [])
    if (types[g.k] === "pitch") out.push(centroidOf(g.p));
  return out;
}

/**
 * Is this building a grandstand? Explicit OSM tagging wins
 * (building=grandstand, via kind/lm after a pipeline rerun); otherwise a
 * large building inside a leisure=stadium/sports_centre polygon counts —
 * that works on existing generated data.
 */
export function isGrandstand(b, city) {
  if (b.k === "grandstand" || b.lm?.t === "grandstand") return true;
  const areas = city.stadiumAreas || [];
  if (!areas.length) return false;
  const area = Math.abs(ringArea(b.p));
  if (area < 250) return false;
  const [cx, cz] = centroidOf(b.p);
  return areas.some((a) => pointInPoly(cx, cz, a.p));
}

const SEAT_PALETTE = [
  [0.48, 0.24, 0.22], // muted red
  [0.48, 0.24, 0.22],
  [0.55, 0.54, 0.52], // grey
  [0.55, 0.54, 0.52],
  [0.30, 0.36, 0.50], // desaturated blue
  [0.62, 0.58, 0.50], // beige
];

export function buildGrandstands(city, terrain) {
  const stands = (city.buildings || []).filter((b) => isGrandstand(b, city));
  if (!stands.length) return null;
  const centres = pitchCentres(city);
  const group = makeLodGroup("grandstands", 512);
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.95, metalness: 0,
    side: THREE.DoubleSide, flatShading: true,
  });

  for (const b of stands) {
    const p = b.p;
    const n = p.length / 2 - 1;
    const [cx, cz] = centroidOf(p);
    // face the nearest pitch; fall back to facing the footprint centroid
    // from its own centre of mass offset (tiers rise away from it)
    let focus = [cx, cz], bestD = Infinity;
    for (const c of centres) {
      const d = (c[0] - cx) ** 2 + (c[1] - cz) ** 2;
      if (d < bestD) { bestD = d; focus = c; }
    }
    if (bestD > 400 * 400) focus = [cx, cz];
    let ground = Infinity;
    for (let i = 0; i < n; i++)
      ground = Math.min(ground, terrain.heightAt(p[i * 2], p[i * 2 + 1]));
    const height = Math.max(3, b.h || 6);
    const tiers = Math.max(6, Math.min(26, Math.round(height / 0.45)));
    let dMin = Infinity, dMax = -Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(p[i * 2] - focus[0], p[i * 2 + 1] - focus[1]);
      dMin = Math.min(dMin, d); dMax = Math.max(dMax, d);
    }
    const tierAt = (x, z) => {
      const d = Math.hypot(x - focus[0], z - focus[1]);
      const t = dMax > dMin ? (d - dMin) / (dMax - dMin) : 0;
      return Math.min(tiers - 1, Math.floor(t * tiers));
    };
    const yAt = (x, z) => ground + ((tierAt(x, z) + 1) / tiers) * height * 0.94;
    const colorAt = (x, z) => {
      const tier = tierAt(x, z);
      const ang = Math.atan2(z - focus[1], x - focus[0]);
      const seg = Math.floor(ang / 0.16);
      const pick = Math.floor(hash01(seg * 3.7) * SEAT_PALETTE.length);
      const base = SEAT_PALETTE[pick];
      const shade = (tier % 2 ? 0.92 : 1.0) * (0.94 + hash01(seg * 1.3 + tier * 7.1) * 0.1);
      return [base[0] * shade, base[1] * shade, base[2] * shade];
    };

    const pos = [], col = [], idx = [];
    const tri = triangulateRing(p);
    if (!tri) continue;
    const verts = [];
    const vmap = new Map();
    const addVert = (x, z) => {
      const key = Math.round(x * 50) + "," + Math.round(z * 50);
      let vi = vmap.get(key);
      if (vi !== undefined) return vi;
      vi = verts.length / 2;
      verts.push(x, z);
      vmap.set(key, vi);
      pos.push(x, yAt(x, z), z);
      col.push(...colorAt(x, z));
      return vi;
    };
    for (const pt of tri.contour) addVert(pt.x, pt.y);
    const midCache = new Map();
    const mid = (a, b2) => {
      const lo = Math.min(a, b2), hi = Math.max(a, b2), key = lo + ":" + hi;
      let m = midCache.get(key);
      if (m === undefined) {
        m = addVert((verts[lo * 2] + verts[hi * 2]) / 2,
                    (verts[lo * 2 + 1] + verts[hi * 2 + 1]) / 2);
        midCache.set(key, m);
      }
      return m;
    };
    const stack = tri.faces.map((f) => [f[0], f[1], f[2], 0]);
    while (stack.length) {
      const [a, b2, d, depth] = stack.pop();
      const ax = verts[a * 2], az = verts[a * 2 + 1];
      const bx = verts[b2 * 2], bz = verts[b2 * 2 + 1];
      const cx2 = verts[d * 2], cz2 = verts[d * 2 + 1];
      const longest = Math.max(
        (ax - bx) ** 2 + (az - bz) ** 2,
        (bx - cx2) ** 2 + (bz - cz2) ** 2,
        (cx2 - ax) ** 2 + (cz2 - az) ** 2);
      if (longest <= 2.4 * 2.4 || depth >= 10) idx.push(a, b2, d);
      else {
        let a2, bb, d2;
        const lab = (ax - bx) ** 2 + (az - bz) ** 2;
        const lbc = (bx - cx2) ** 2 + (bz - cz2) ** 2;
        const lca = (cx2 - ax) ** 2 + (cz2 - az) ** 2;
        if (lbc >= lab && lbc >= lca) { a2 = b2; bb = d; d2 = a; }
        else if (lca >= lab) { a2 = d; bb = a; d2 = b2; }
        else { a2 = a; bb = b2; d2 = d; }
        const m = mid(a2, bb);
        stack.push([m, bb, d2, depth + 1], [a2, m, d2, depth + 1]);
      }
    }
    // concrete skirt around the footprint (outer facade, no windows)
    const concrete = [0.66, 0.65, 0.62];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x1 = p[i * 2], z1 = p[i * 2 + 1], x2 = p[j * 2], z2 = p[j * 2 + 1];
      const base = pos.length / 3;
      pos.push(x1, yAt(x1, z1), z1, x2, yAt(x2, z2), z2,
               x2, ground - 1.5, z2, x1, ground - 1.5, z1);
      for (let k = 0; k < 4; k++) col.push(...concrete);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const holder = new THREE.Group();
    holder.add(mesh);
    const cc = chunkCentre(cx, cz, 512);
    group.userData.addChunk(cc.cx, cc.cz, [{ dist: LOD.silhouette, object: holder }]);
  }
  console.log(`[stadiums] ${stands.length} grandstand(s) as seating tiers`);
  return group;
}

/** Running tracks: reddish surface with lane lines in the oriented frame. */
function convexity(p) {
  const n = p.length / 2 - 1;
  const pts = [];
  for (let i = 0; i < n; i++) pts.push([p[i * 2], p[i * 2 + 1]]);
  const sorted = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const pt of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop();
    lower.push(pt);
  }
  for (let i = sorted.length - 1; i >= 0; i--) {
    const pt = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop();
    upper.push(pt);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  let hullArea = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    hullArea += a[0] * b[1] - b[0] * a[1];
  }
  hullArea = Math.abs(hullArea) / 2;
  return hullArea > 0 ? Math.abs(ringArea(p)) / hullArea : 0;
}

export function buildRunningTracks(city, terrain) {
  const tracks = city.runningTracks || [];
  if (!tracks.length) return null;
  const group = makeLodGroup("running-tracks", 512);
  const pos = [], col = [], idx = [];
  const ribbonPos = [], ribbonCol = [], ribbonIdx = [];
  for (const t of tracks) {
    // Tartan fill only when OSM says surface=clay. Everything else
    // (untagged circuits, asphalt, unknown) gets the outline ribbon, so
    // a racetrack in the woods never turns into a clay blanket.
    const surface = String(t.surface || "").toLowerCase();
    const isAthletics = surface.includes("clay");
    if (!isAthletics) {
      // Racetrack (motor/kart/horse/cycling): the polygon is the whole
      // grounds, so draw the circuit as an asphalt ribbon along its
      // outline instead of filling it.
      const n = t.p.length / 2 - 1;
      const [cx, cz] = centroidOf(t.p);
      const W = 3.6; // half width
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const x1 = t.p[i * 2], z1 = t.p[i * 2 + 1];
        const x2 = t.p[j * 2], z2 = t.p[j * 2 + 1];
        let ex = x2 - x1, ez = z2 - z1;
        const len = Math.hypot(ex, ez) || 1;
        ex /= len; ez /= len;
        let nx = -ez, nz = ex;
        // normal pointing toward the centroid = inside of the grounds
        if ((cx - x1) * nx + (cz - z1) * nz < 0) { nx = -nx; nz = -nz; }
        const base = ribbonPos.length / 3;
        const quad = [
          [x1, z1], [x2, z2],
          [x2 + nx * W * 2, z2 + nz * W * 2], [x1 + nx * W * 2, z1 + nz * W * 2],
        ];
        for (const [x, z] of quad) {
          ribbonPos.push(x, terrain.heightAt(x, z) + 0.16, z);
          ribbonCol.push(0.30, 0.31, 0.33); // asphalt
        }
        ribbonIdx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
      continue;
    }
    const tri = triangulateRing(t.p);
    if (!tri) continue;
    const [cx, cz] = centroidOf(t.p);
    // Lane bands follow elliptical radius in the oriented frame, so they
    // stay parallel to the oval instead of breaking up on the straights.
    const n = t.p.length / 2 - 1;
    let sxx = 0, szz = 0, sxz = 0;
    for (let i = 0; i < n; i++) {
      const dx = t.p[i * 2] - cx, dz = t.p[i * 2 + 1] - cz;
      sxx += dx * dx; szz += dz * dz; sxz += dx * dz;
    }
    const theta = 0.5 * Math.atan2(2 * sxz, sxx - szz);
    let ux = Math.cos(theta), uz = Math.sin(theta);
    const varU = sxx * ux * ux + 2 * sxz * ux * uz + szz * uz * uz;
    if (sxx + szz - varU > varU) { const tmp = ux; ux = -uz; uz = tmp; }
    const vx = -uz, vz = ux;
    let aMax = 0, bMax = 0;
    for (let i = 0; i < n; i++) {
      const dx = t.p[i * 2] - cx, dz = t.p[i * 2 + 1] - cz;
      aMax = Math.max(aMax, Math.abs(dx * ux + dz * uz));
      bMax = Math.max(bMax, Math.abs(dx * vx + dz * vz));
    }
    const verts = [];
    const vmap = new Map();
    const base = pos.length / 3;
    const addVert = (x, z) => {
      const key = Math.round(x * 50) + "," + Math.round(z * 50);
      let vi = vmap.get(key);
      if (vi !== undefined) return vi;
      vi = verts.length / 2;
      verts.push(x, z);
      vmap.set(key, vi);
      pos.push(x, terrain.heightAt(x, z) + 0.16, z);
      const dx = x - cx, dz = z - cz;
      const er = Math.hypot((dx * ux + dz * uz) / Math.max(1, aMax),
                            (dx * vx + dz * vz) / Math.max(1, bMax));
      const bandF = er * 9;
      const band = Math.floor(bandF);
      if (er > 0.55 && bandF - band < 0.10) {
        col.push(0.92, 0.90, 0.88); // white lane line
      } else {
        const shade = band % 2 ? 0.86 : 1.0;
        col.push(0.60 * shade, 0.29 * shade, 0.23 * shade); // tartan
      }
      return vi;
    };
    for (const pt of tri.contour) addVert(pt.x, pt.y);
    const midCache = new Map();
    const mid = (a, b) => {
      const lo = Math.min(a, b), hi = Math.max(a, b), key = lo + ":" + hi;
      let m = midCache.get(key);
      if (m === undefined) {
        m = addVert((verts[lo * 2] + verts[hi * 2]) / 2,
                    (verts[lo * 2 + 1] + verts[hi * 2 + 1]) / 2);
        midCache.set(key, m);
      }
      return m;
    };
    const stack = tri.faces.map((f) => [f[0], f[1], f[2], 0]);
    while (stack.length) {
      const [a, b, d, depth] = stack.pop();
      const ax = verts[a * 2], az = verts[a * 2 + 1];
      const bx = verts[b * 2], bz = verts[b * 2 + 1];
      const cx2 = verts[d * 2], cz2 = verts[d * 2 + 1];
      const lab = (ax - bx) ** 2 + (az - bz) ** 2;
      const lbc = (bx - cx2) ** 2 + (bz - cz2) ** 2;
      const lca = (cx2 - ax) ** 2 + (cz2 - az) ** 2;
      if (Math.max(lab, lbc, lca) <= 4 || depth >= 10) idx.push(base + a, base + b, base + d);
      else {
        let a2, b2, d2;
        if (lbc >= lab && lbc >= lca) { a2 = b; b2 = d; d2 = a; }
        else if (lca >= lab) { a2 = d; b2 = a; d2 = b; }
        else { a2 = a; b2 = b; d2 = d; }
        const m = mid(a2, b2);
        stack.push([m, b2, d2, depth + 1], [a2, m, d2, depth + 1]);
      }
    }
  }
  if (!idx.length && !ribbonIdx.length) return null;
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 1, metalness: 0,
    side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
  });
  if (idx.length)
    addChunkedGeometry(group, { pos, col, idx }, mat,
      { cell: 512, dist: LOD.ground, name: "running-tracks", renderOrder: 4 });
  if (ribbonIdx.length)
    addChunkedGeometry(group, { pos: ribbonPos, col: ribbonCol, idx: ribbonIdx }, mat,
      { cell: 512, dist: LOD.ground, name: "racetracks", renderOrder: 4 });
  console.log(`[stadiums] ${tracks.length} running track(s)`);
  return group;
}
