// Tunnel profile solver, interior/portal geometry, and surface/collision queries.

import * as THREE from "three";
import { pointInPoly } from "../geo.js";
import { makeRoadTexture, makeTunnelMaps } from "../textures/index.js";
import { makeLodGroup, addChunkedGeometry } from "../nature/lod.js";

const ROAD_CLEARANCE = 9.0;
const RAIL_CLEARANCE = 9.5;
const PORTAL_DEPTH = 4.5;
const WIDTH_SCALE = 1.5;
const ARCH_SEGMENTS = 8;
// Same lift above the terrain/design profile as the ground ribbons the
// tunnel joins, so the floor height query, rendered floor and approach road
// all meet without a step at the portal.
const ROAD_FLOOR_OFFSET = 0.2;
const RAIL_FLOOR_OFFSET = 0.17;
const PROFILE_STEP = 3; // m between floor profile samples
const PROFILE_RELAX = 40; // iterations of endpoint-pinned profile smoothing

function toPairs(flat) {
  if (!flat || flat.length < 4) return [];
  const pts = [];
  for (let i = 0; i < flat.length - 1; i += 2) {
    pts.push([flat[i], flat[i + 1]]);
  }
  return pts;
}

function polyArc(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dz = pts[i][1] - pts[i - 1][1];
    cum.push(cum[i - 1] + Math.hypot(dx, dz));
  }
  return { cum, total: cum[cum.length - 1] };
}

function archPoint(x, z, nx, nz, y0, halfW, wallH, crownH, t) {
  // t in [-1, 1]: -1 = left foot, 0 = crown, +1 = right foot
  const angle = Math.PI * 0.5 * (1 - t); // PI at left, PI/2 at crown, 0 at right
  const lat = Math.cos(angle) * halfW;
  const sinA = Math.sin(angle);
  const y = y0 + (sinA < 0.35 ? (sinA / 0.35) * wallH : wallH + ((sinA - 0.35) / 0.65) * (crownH - wallH));
  return [x + nx * lat, y, z + nz * lat];
}

/**
 * OSM marks some short or shallow ways tunnel=yes (an underpass below a railway bridge, say) that
 * buildTunnelRecord rejects, and a rejected tunnel leaves a hole in the road network. Those ways are
 * demoted to ordinary surface ways; call before anything reads `tu`.
 * @returns {number} number of ways demoted
 */
export function demoteTrivialTunnels(city, terrain) {
  let n = 0;
  for (const [list, kind] of [[city.roads, "road"], [city.rails, "rail"]]) {
    for (const r of list || []) {
      if (!r.tu || !r.p) continue;
      if (buildTunnelRecord(r, kind, r.w || 8, terrain)) continue;
      r.tu = 0; n++;
    }
  }
  return n;
}

function buildTunnelRecord(item, kind, width, terrain) {
  const pts = toPairs(item.p);
  if (pts.length < 2) return null;

  const { cum, total } = polyArc(pts);
  if (total < 18) return null;
  const midIdx = Math.floor(pts.length / 2);
  const midTerY = terrain.heightAt(pts[midIdx][0], pts[midIdx][1]);
  const midDepth = midTerY - (terrain.heightAt(pts[0][0], pts[0][1]) + terrain.heightAt(pts[pts.length - 1][0], pts[pts.length - 1][1])) * 0.5;
  if (midDepth < 1.2 && total < 45) return null;

  const clearance = kind === "rail" ? RAIL_CLEARANCE : ROAD_CLEARANCE;
  const scaledWidth = Math.max(kind === "rail" ? 7.0 : 14.5, width * WIDTH_SCALE);
  const halfW = scaledWidth * 0.5;
  const floorOffset = kind === "rail" ? RAIL_FLOOR_OFFSET : ROAD_FLOOR_OFFSET;
  const yStart = terrain.heightAt(pts[0][0], pts[0][1]) + floorOffset;
  const yEnd = terrain.heightAt(pts[pts.length - 1][0], pts[pts.length - 1][1]) + floorOffset;
  // Keep portal grades reasonable: short tunnels used to dive up to ~35%
  // because the dip scaled linearly with length. The cover bound below still
  // pushes the floor down where terrain demands it.
  const depth = Math.min(16, Math.max(1.2, total * 0.035));

  // Sample the floor every ~3 m and relax it with pinned portals. OSM tunnel
  // ways can have vertices 190 m apart; interpolating roadY only at those
  // vertices produced long straight ramps with sharp kinks that felt bumpy
  // at driving speed. The dense smoothed samples drive the mesh, the terrain
  // cutout and the ground query so all three agree exactly.
  const sampleCount = Math.max(2, Math.ceil(total / PROFILE_STEP) + 1);
  const sampleStep = total / (sampleCount - 1);
  const samples = new Array(sampleCount);
  let seg = 0;
  for (let i = 0; i < sampleCount; i++) {
    const d = i * sampleStep;
    while (seg < pts.length - 2 && cum[seg + 1] < d) seg++;
    const segLen = Math.max(1e-6, cum[seg + 1] - cum[seg]);
    const lt = Math.max(0, Math.min(1, (d - cum[seg]) / segLen));
    const x = pts[seg][0] + (pts[seg + 1][0] - pts[seg][0]) * lt;
    const z = pts[seg][1] + (pts[seg + 1][1] - pts[seg][1]) * lt;
    const t = total > 0 ? d / total : 0.5;
    const arch = Math.sin(Math.PI * t);
    const base = yStart + (yEnd - yStart) * t;
    const maxAllowed = terrain.heightAt(x, z) + floorOffset - clearance * 0.65 * arch;
    samples[i] = { x, z, d, y: Math.min(base - depth * arch, maxAllowed) };
  }
  samples[0].y = yStart;
  samples[sampleCount - 1].y = yEnd;
  for (let it = 0; it < PROFILE_RELAX; it++) {
    let prev = samples[0].y;
    for (let i = 1; i < sampleCount - 1; i++) {
      const cur = samples[i].y;
      samples[i].y = 0.25 * prev + 0.5 * cur + 0.25 * samples[i + 1].y;
      prev = cur;
    }
  }
  for (let i = 0; i < sampleCount; i++) {
    const a = samples[Math.max(0, i - 1)];
    const b = samples[Math.min(sampleCount - 1, i + 1)];
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    samples[i].tx = dx / len; samples[i].tz = dz / len;
    samples[i].nx = -dz / len; samples[i].nz = dx / len;
  }
  const profileAt = (d) => {
    const f = Math.max(0, Math.min(sampleCount - 1, d / sampleStep));
    const i = Math.min(sampleCount - 2, Math.floor(f));
    const t = f - i;
    return samples[i].y + (samples[i + 1].y - samples[i].y) * t;
  };
  // Per-original-vertex heights from the smoothed profile (portal placement).
  const roadY = cum.map((d) => profileAt(d));

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const pad = halfW + 7;
  for (const [x, z] of pts) {
    if (x - pad < minX) minX = x - pad;
    if (x + pad > maxX) maxX = x + pad;
    if (z - pad < minZ) minZ = z - pad;
    if (z + pad > maxZ) maxZ = z + pad;
  }

  return {
    kind,
    pts,
    cum,
    total,
    width: scaledWidth,
    halfW,
    clearance,
    roadY,
    samples,
    bounds: { minX, maxX, minZ, maxZ },
  };
}

function projectToSegment(px, pz, ax, az, bx, bz) {
  const vx = bx - ax;
  const vz = bz - az;
  const len2 = vx * vx + vz * vz;
  const t = len2 > 1e-6
    ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / len2))
    : 0;
  const qx = ax + vx * t;
  const qz = az + vz * t;
  return { t, dist: Math.hypot(px - qx, pz - qz) };
}

export function buildTunnels(city, terrain, classes, anisotropy = 8) {
  const records = [];
  const roadBuf = { pos: [], uv: [], col: [], idx: [] };
  const boreBuf = { pos: [], uv: [], col: [], idx: [] };
  const portalBuf = { pos: [], uv: [], col: [], idx: [] };
  const fixtureBuf = { pos: [], idx: [] };   // emissive ceiling light panels
  const reflectorBuf = { pos: [], idx: [] }; // amber wall delineators
  const poolBuf = { pos: [], uv: [], idx: [] }; // additive light pools on road
  const fixturePos = []; // world positions for the pooled point lights

  // Building footprints near portals: a tunnel mouth that would be punched
  // through a building is skipped instead.
  const B_CELL = 32;
  const bGrid = new Map();
  for (const b of city.buildings || []) {
    const p = b.p;
    if (!p || p.length < 6) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] < minX) minX = p[i];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minZ) minZ = p[i + 1];
      if (p[i + 1] > maxZ) maxZ = p[i + 1];
    }
    const rec = { p, minX, maxX, minZ, maxZ };
    const i0 = Math.floor(minX / B_CELL), i1 = Math.floor(maxX / B_CELL);
    const j0 = Math.floor(minZ / B_CELL), j1 = Math.floor(maxZ / B_CELL);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const key = i + "," + j;
        let arr = bGrid.get(key);
        if (!arr) bGrid.set(key, (arr = []));
        arr.push(rec);
      }
  }
  const insideBuilding = (x, z) => {
    const arr = bGrid.get(Math.floor(x / B_CELL) + "," + Math.floor(z / B_CELL));
    if (!arr) return false;
    for (const b of arr) {
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      if (pointInPoly(x, z, b.p)) return true;
    }
    return false;
  };
  // Ways that simply run through a building footprint (e.g. a footpath mapped
  // through a shopping centre) are not drivable tunnels: don't carve a bore
  // and road surface under the building for them.
  const mostlyInsideBuilding = (rec) => {
    const sm = rec.samples;
    let n = 0;
    for (let i = 0; i < sm.length; i++)
      if (insideBuilding(sm[i].x, sm[i].z)) n++;
    return n * 2 > sm.length;
  };

  const buildMeshes = (rec) => {
    const { pts, halfW, clearance, roadY, samples } = rec;
    const n = pts.length;
    const totalLen = rec.total;
    const wallH = clearance * 0.55;
    const crownH = clearance;

    // Daylight falloff: full brightness at the portals, ~10% deep inside.
    // Baked into vertex colours because the bore doesn't receive shadows
    // (sun/hemisphere would otherwise light the interior like outdoors).
    const daylight = (d) => {
      const fromPortal = Math.min(d, totalLen - d);
      return 0.1 + 0.9 * Math.exp(-fromPortal / 16);
    };
    const floorYAt = (dd) => {
      let i = 0;
      while (i < samples.length - 2 && samples[i + 1].d < dd) i++;
      const a = samples[i], b = samples[i + 1];
      const t = Math.max(0, Math.min(1, (dd - a.d) / Math.max(0.001, b.d - a.d)));
      return a.y + (b.y - a.y) * t;
    };

    // 1. Continuous roadway ribbon inside the tunnel
    const rBase = roadBuf.pos.length / 3;
    samples.forEach((sm, i) => {
      const y = sm.y;
      roadBuf.pos.push(
        sm.x - sm.nx * (halfW * 0.98), y, sm.z - sm.nz * (halfW * 0.98),
        sm.x + sm.nx * (halfW * 0.98), y, sm.z + sm.nz * (halfW * 0.98),
      );
      const v = sm.d / 12;
      roadBuf.uv.push(0, v, 1, v);
      const f = Math.max(0.12, daylight(sm.d));
      roadBuf.col.push(f, f, f * 1.04, f, f, f * 1.04);
      if (i < samples.length - 1) {
        const a = rBase + i * 2;
        roadBuf.idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    });

    // 2. Arch bore (full tube so terrain grass is never visible inside)
    const ringCount = ARCH_SEGMENTS + 1;
    const bBase = boreBuf.pos.length / 3;
    samples.forEach((sm, i) => {
      const f = daylight(sm.d);
      for (let sIdx = 0; sIdx < ringCount; sIdx++) {
        const t = -1 + (2 * sIdx) / ARCH_SEGMENTS;
        const p = archPoint(sm.x, sm.z, sm.nx, sm.nz, sm.y, halfW, wallH, crownH, t);
        boreBuf.pos.push(p[0], p[1], p[2]);
        // lining texture: 2 tiles around the arch, one every 8 m along
        boreBuf.uv.push((sIdx / ARCH_SEGMENTS) * 2, sm.d / 8);
        const crownSoot = 1 - 0.3 * (1 - t * t); // crown darker than walls
        const cf = f * crownSoot;
        boreBuf.col.push(cf, cf, cf * 1.05);
      }
      if (i < samples.length - 1) {
        for (let sIdx = 0; sIdx < ARCH_SEGMENTS; sIdx++) {
          const a = bBase + i * ringCount + sIdx;
          const b = bBase + (i + 1) * ringCount + sIdx;
          boreBuf.idx.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
    });

    // 2b. Ceiling light fixtures every 12 m, amber wall delineators offset
    // by half a spacing, and an additive pool of light on the roadway.
    const addBox = (buf, cx, cy, cz, tx, tz, nx, nz, halfLen, halfWid, halfH) => {
      const base = buf.pos.length / 3;
      for (const sy of [-1, 1])
        for (const [st, sn] of [[-1, -1], [1, -1], [1, 1], [-1, 1]])
          buf.pos.push(
            cx + tx * st * halfLen + nx * sn * halfWid,
            cy + sy * halfH,
            cz + tz * st * halfLen + nz * sn * halfWid,
          );
      const quads = [[0, 1, 2, 3], [7, 6, 5, 4], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
      for (const [a, b, c2, d2] of quads) buf.idx.push(base + a, base + b, base + c2, base + a, base + c2, base + d2);
    };
    for (let d = 6; d < totalLen - 3; d += 12) {
      // interpolate the sample frame at distance d
      let i = 0;
      while (i < samples.length - 2 && samples[i + 1].d < d) i++;
      const a = samples[i], b = samples[i + 1];
      const t = Math.max(0, Math.min(1, (d - a.d) / Math.max(0.001, b.d - a.d)));
      const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t, y = a.y + (b.y - a.y) * t;
      const tx = a.tx, tz = a.tz, nx = a.nx, nz = a.nz;
      const crownY = y + crownH - 0.32;
      addBox(fixtureBuf, x, crownY, z, tx, tz, nx, nz, 1.3, 0.28, 0.07);
      fixturePos.push([x, crownY - 0.3, z]);
      // light pool on the road (corners follow the sloped floor profile so it
      // doesn't sink under the road or show up as a thin intersection line)
      const pBase = poolBuf.pos.length / 3;
      for (const [st, sn] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const pd = d + st * 4.2;
        poolBuf.pos.push(
          x + tx * st * 4.2 + nx * sn * halfW * 0.62,
          floorYAt(pd) + 0.05,
          z + tz * st * 4.2 + nz * sn * halfW * 0.62,
        );
        poolBuf.uv.push((st + 1) / 2, (sn + 1) / 2);
      }
      poolBuf.idx.push(pBase, pBase + 1, pBase + 2, pBase, pBase + 2, pBase + 3);
      // delineators halfway to the next fixture
      const d2 = d + 6;
      if (d2 < totalLen - 3) {
        let j = 0;
        while (j < samples.length - 2 && samples[j + 1].d < d2) j++;
        const a2 = samples[j], b2 = samples[j + 1];
        const t2 = Math.max(0, Math.min(1, (d2 - a2.d) / Math.max(0.001, b2.d - a2.d)));
        const x2 = a2.x + (b2.x - a2.x) * t2, z2 = a2.z + (b2.z - a2.z) * t2, y2 = a2.y + (b2.y - a2.y) * t2;
        for (const side of [-1, 1])
          addBox(reflectorBuf,
            x2 + a2.nx * side * (halfW - 0.18), y2 + 0.95, z2 + a2.nz * side * (halfW - 0.18),
            a2.tx, a2.tz, a2.nx, a2.nz, 0.09, 0.05, 0.14);
      }
    }

    // 3. Arch-shaped portal collar matching the exact tube profile (open center)
    const addArchPortal = (idxPt, dirSign) => {
      const [x, z] = pts[idxPt];
      const other = pts[idxPt + dirSign] || pts[0];
      const dx = (other[0] - x) * dirSign;
      const dz = (other[1] - z) * dirSign;
      const len = Math.hypot(dx, dz) || 1;
      const tx = dx / len;
      const tz = dz / len;
      const nx = -tz;
      const nz = tx;

      // never punch a portal collar through a building
      if (
        insideBuilding(x, z) ||
        insideBuilding(x + nx * halfW, z + nz * halfW) ||
        insideBuilding(x - nx * halfW, z - nz * halfW)
      )
        return;

      const y0 = roadY[idxPt] - 1.2;
      const outerHalfW = halfW + 2.2;
      const outerWallH = wallH + 1.4;
      const outerCrownH = crownH + 2.4;
      const d = PORTAL_DEPTH;

      const innerFront = [];
      const outerFront = [];
      const innerBack = [];
      const outerBack = [];

      for (let s = 0; s < ringCount; s++) {
        const t = -1 + (2 * s) / ARCH_SEGMENTS;
        const inP = archPoint(x, z, nx, nz, y0, halfW, wallH, crownH, t);
        const outP = archPoint(x, z, nx, nz, y0, outerHalfW, outerWallH, outerCrownH, t);
        innerFront.push(inP);
        outerFront.push(outP);
        innerBack.push([inP[0] + tx * d, inP[1], inP[2] + tz * d]);
        outerBack.push([outP[0] + tx * d, outP[1], outP[2] + tz * d]);
      }

      const base = portalBuf.pos.length / 3;
      const allPts = [...innerFront, ...outerFront, ...innerBack, ...outerBack];
      for (const p of allPts) portalBuf.pos.push(p[0], p[1], p[2]);
      // lining texture around the collar; back (inside) end darker
      const groups = [0, 0, 1, 1]; // front groups bright, back groups shaded
      for (let g = 0; g < 4; g++)
        for (let sIdx = 0; sIdx < ringCount; sIdx++) {
          portalBuf.uv.push((sIdx / ARCH_SEGMENTS) * 2, groups[g] * (PORTAL_DEPTH / 8));
          const f = groups[g] ? 0.5 : 1.0;
          portalBuf.col.push(f, f, f);
        }

      const offInF = 0;
      const offOutF = ringCount;
      const offInB = ringCount * 2;
      const offOutB = ringCount * 3;

      for (let s = 0; s < ARCH_SEGMENTS; s++) {
        // Front face collar
        const f0 = base + offInF + s, f1 = f0 + 1;
        const o0 = base + offOutF + s, o1 = o0 + 1;
        portalBuf.idx.push(f0, o0, o1, f0, o1, f1);

        // Back face collar
        const b0 = base + offInB + s, b1 = b0 + 1;
        const ob0 = base + offOutB + s, ob1 = ob0 + 1;
        portalBuf.idx.push(b0, ob1, ob0, b0, b1, ob1);

        // Outer arch roof
        portalBuf.idx.push(o0, ob0, ob1, o0, ob1, o1);

        // Inner arch soffit
        portalBuf.idx.push(f0, f1, b1, f0, b1, b0);
      }
    };
    addArchPortal(0, 1);
    addArchPortal(n - 1, -1);
  };

  for (const r of city.roads || []) {
    if (!r.tu) continue;
    const cls = classes[r.k];
    if (!cls) continue;
    const rec = buildTunnelRecord(r, "road", r.w || cls.width || 8, terrain);
    if (!rec || mostlyInsideBuilding(rec)) continue;
    records.push(rec);
    buildMeshes(rec);
  }
  for (const r of city.rails || []) {
    if (!r.tu) continue;
    const rec = buildTunnelRecord(r, "rail", r.w || 4.2, terrain);
    if (!rec || mostlyInsideBuilding(rec)) continue;
    records.push(rec);
    buildMeshes(rec);
  }

  const group = makeLodGroup("tunnels", 512);

  if (boreBuf.idx.length) {
    const lining = makeTunnelMaps(anisotropy);
    const boreMat = new THREE.MeshStandardMaterial({
        map: lining.map,
        bumpMap: lining.bumpMap,
        bumpScale: 0.9,
        roughness: 0.95,
        metalness: 0,
        vertexColors: true, // baked daylight falloff from the portals
        emissive: 0x05070a,
        side: THREE.DoubleSide,
        depthWrite: true,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -6,
      });
    addChunkedGeometry(group,
      { pos: boreBuf.pos, uv: boreBuf.uv, col: boreBuf.col, idx: boreBuf.idx },
      boreMat,
      { cell: 512, dist: 3200, name: "tunnel-bores", renderOrder: 4, receiveShadow: false });
  }
  if (roadBuf.idx.length) {
    const roadTex = makeRoadTexture(8);
    const roadMat = new THREE.MeshStandardMaterial({
        map: roadTex,
        roughness: 0.92,
        vertexColors: true,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -8,
      });
    addChunkedGeometry(group,
      { pos: roadBuf.pos, uv: roadBuf.uv, col: roadBuf.col, idx: roadBuf.idx },
      roadMat,
      { cell: 512, dist: 3200, name: "tunnel-roads", renderOrder: 5 });
  }
  if (portalBuf.idx.length) {
    const lining = makeTunnelMaps(anisotropy);
    const portalMat = new THREE.MeshStandardMaterial({
      map: lining.map,
      bumpMap: lining.bumpMap,
      bumpScale: 0.7,
      color: 0xa8a49a,
      roughness: 0.92,
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    addChunkedGeometry(group,
      { pos: portalBuf.pos, uv: portalBuf.uv, col: portalBuf.col, idx: portalBuf.idx },
      portalMat,
      { cell: 512, dist: 2600, name: "tunnel-portals", castShadow: true });
  }

  if (fixtureBuf.idx.length) {
    const fixtureMat = new THREE.MeshBasicMaterial({ color: 0xffe9c0 });
    addChunkedGeometry(group, fixtureBuf, fixtureMat,
      { cell: 512, dist: 1600, name: "tunnel-lights", renderOrder: 6, receiveShadow: false });
    const reflectorMat = new THREE.MeshBasicMaterial({ color: 0xff9a2a });
    addChunkedGeometry(group, reflectorBuf, reflectorMat,
      { cell: 512, dist: 900, name: "tunnel-delineators", renderOrder: 6, receiveShadow: false });
    // soft radial gradient for the roadway light pools
    const [pc, pctx] = (() => {
      const cv = document.createElement("canvas");
      cv.width = cv.height = 128;
      return [cv, cv.getContext("2d")];
    })();
    const grad = pctx.createRadialGradient(64, 64, 4, 64, 64, 64);
    grad.addColorStop(0, "rgba(255,214,150,0.55)");
    grad.addColorStop(0.55, "rgba(255,196,120,0.22)");
    grad.addColorStop(1, "rgba(255,190,110,0)");
    pctx.fillStyle = grad;
    pctx.fillRect(0, 0, 128, 128);
    const poolTex = new THREE.CanvasTexture(pc);
    // The road is polygon-offset towards the camera; give the pool the same
    // treatment (stronger than the road) or it clips into the asphalt in
    // jagged patches at grazing angles.
    const poolMat = new THREE.MeshBasicMaterial({
      map: poolTex, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -12,
    });
    addChunkedGeometry(group, poolBuf, poolMat,
      { cell: 512, dist: 1200, name: "tunnel-light-pools", renderOrder: 7, receiveShadow: false });
  }

  // Pooled point lights: a handful of real lights that hop to the fixtures
  // nearest the camera, so walls/road/car actually catch the tunnel
  // lighting without paying for a light per fixture.
  const lightPool = [];
  for (let i = 0; i < 4; i++) {
    const pl = new THREE.PointLight(0xffd9a0, 0, 42, 1.7);
    group.add(pl);
    lightPool.push(pl);
  }
  let lastLightCam = null;
  const updateLights = (camPos) => {
    if (!fixturePos.length) return;
    if (lastLightCam && camPos.distanceToSquared(lastLightCam) < 9) return;
    lastLightCam = camPos.clone();
    const near = fixturePos
      .map((p) => [(p[0] - camPos.x) ** 2 + (p[1] - camPos.y) ** 2 + (p[2] - camPos.z) ** 2, p])
      .filter(([d2]) => d2 < 90 * 90)
      .sort((a, b) => a[0] - b[0])
      .slice(0, lightPool.length);
    lightPool.forEach((pl, i) => {
      if (i < near.length) {
        pl.position.set(near[i][1][0], near[i][1][1], near[i][1][2]);
        pl.intensity = 90;
      } else {
        pl.intensity = 0;
      }
    });
  };
  const lodUpdate = group.userData.update;
  group.userData.update = (camPos) => {
    lodUpdate(camPos);
    updateLights(camPos);
  };

  function queryTunnelAt(x, z, yRef, yTol = 6.0) {
    let best = null;
    for (const rec of records) {
      const b = rec.bounds;
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      const { samples, halfW, clearance } = rec;
      const last = samples.length - 1;
      for (let i = 0; i < last; i++) {
        const a = samples[i], c = samples[i + 1];
        const vx = c.x - a.x, vz = c.z - a.z;
        const len2 = vx * vx + vz * vz || 1e-9;
        const rawT = ((x - a.x) * vx + (z - a.z) * vz) / len2;
        // The floor mesh ends at the portal planes; don't project an apron of
        // tunnel floor onto the approach beyond them.
        if ((i === 0 && rawT < 0) || (i === last - 1 && rawT > 1)) continue;
        // Interior segments may only overhang a little at joints (mitered
        // bends); otherwise their clamped endpoints would let a point up to
        // halfW outside the portal pick up the tunnel floor height.
        const segLen = Math.sqrt(len2);
        const along = rawT * segLen;
        if (along < -0.75 || along > segLen + 0.75) continue;
        const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
        const qx = a.x + vx * t, qz = a.z + vz * t;
        const dist = Math.hypot(x - qx, z - qz);
        if (dist > halfW + 1.5) continue;
        const y = a.y + (c.y - a.y) * t;
        if (yRef == null || Math.abs(y - yRef) <= yTol) {
          // Pick the nearest piece of centreline, not whichever segment's
          // height happens to sit closest to yRef: clamped endpoints of
          // segments several metres ahead/behind are also within halfW, and
          // choosing by height made the floor jump between profile samples.
          const score = dist + (yRef == null ? 0 : Math.abs(y - yRef) * 1e-4);
          if (!best || score < best.score) {
            best = {
              score,
              inTunnel: true,
              kind: rec.kind,
              roadY: y,
              ceilingY: y + clearance,
              halfW: rec.halfW,
              distFromAxis: dist,
            };
          }
        }
      }
    }
    return best;
  }

  // Cutout segments shared by the terrain shader and runtime queries. Keep
  // the set <= 256 so it fits the shader's 2 x 256 float texture; the stride
  // coarsens if the network ever exceeds that.
  let cutStride = 3;
  let cutGroups;
  let cutoutSegments;
  for (;;) {
    cutGroups = records.map((rec) => {
      const segs = [];
      const sm = rec.samples;
      for (let i = 0; i < sm.length - 1; i += cutStride) {
        const a = sm[i], b = sm[Math.min(sm.length - 1, i + cutStride)];
        segs.push({
          ax: a.x, az: a.z, yA: a.y,
          bx: b.x, bz: b.z, yB: b.y,
          halfW: rec.halfW, ceil: rec.clearance,
        });
      }
      return { bounds: rec.bounds, segs };
    });
    cutoutSegments = cutGroups.flatMap((g) => g.segs);
    if (cutoutSegments.length <= 256) break;
    cutStride++;
  }

  /** Whether the terrain shader discards the surface at (x, z, y) for a tunnel cutout. */
  function isTerrainCut(x, z, y, pad = 0) {
    for (let g = 0; g < cutGroups.length; g++) {
      const grp = cutGroups[g];
      const b = grp.bounds;
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      const segs = grp.segs;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        const vx = s.bx - s.ax, vz = s.bz - s.az;
        const l2 = vx * vx + vz * vz;
        let t = l2 > 1e-9 ? ((x - s.ax) * vx + (z - s.az) * vz) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const dx = x - (s.ax + vx * t), dz = z - (s.az + vz * t);
        const d2 = dx * dx + dz * dz;
        const hw = s.halfW + pad;
        if (d2 >= hw * hw) continue;
        const roadY = s.yA + (s.yB - s.yA) * t;
        // pad represents horizontal uncertainty of the sampled cell: the arch
        // gets higher toward the centre, so test the ceiling at the closest
        // point a tuft from this cell could occupy (d - pad), not just at d.
        const de = Math.max(0, Math.sqrt(d2) - pad);
        const nx = Math.min(1, de / s.halfW);
        const archH = s.ceil * (0.45 + 0.55 * Math.sqrt(Math.max(0, 1 - nx * nx)));
        // also widen the vertical band slightly for terrain slope within a cell
        if (y <= roadY - 1.2 - pad) continue;
        if (y < roadY + archH + pad) return true;
      }
    }
    return false;
  }

  const corridors = records.map((rec) => {
    const pad = rec.halfW + 7.5;
    const segs = [];
    for (let i = 0; i < rec.pts.length - 1; i++) {
      segs.push({
        ax: rec.pts[i][0],
        az: rec.pts[i][1],
        bx: rec.pts[i + 1][0],
        bz: rec.pts[i + 1][1],
        r: pad,
      });
    }
    return { bounds: rec.bounds, segs, pad };
  });

  function isNearTunnel(x, z, extraPad = 0) {
    for (const c of corridors) {
      const b = c.bounds;
      if (
        x < b.minX - extraPad ||
        x > b.maxX + extraPad ||
        z < b.minZ - extraPad ||
        z > b.maxZ + extraPad
      ) {
        continue;
      }
      for (const s of c.segs) {
        const pr = projectToSegment(x, z, s.ax, s.az, s.bx, s.bz);
        if (pr.dist <= s.r + extraPad) return true;
      }
    }
    return false;
  }

  /**
   * Register the bore side walls in the building collision hash so the player
   * can't walk through the tunnel lining into the hillside. Call once after
   * the buildings (which own the collision object) are built.
   */
  function addCollision(collision) {
    if (!collision || !records.length) return;
    const { shapes, grid } = collision;
    const cell = collision.cell || 32;
    const addPoly = (pts) => {
      const fp = new Float32Array(pts);
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < fp.length; i += 2) {
        const x = fp[i], z = fp[i + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      const si = shapes.length;
      shapes.push({ p: fp, minX, maxX, minZ, maxZ });
      const cx0 = Math.floor(minX / cell), cx1 = Math.floor(maxX / cell);
      const cz0 = Math.floor(minZ / cell), cz1 = Math.floor(maxZ / cell);
      for (let cz = cz0; cz <= cz1; cz++)
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cx + "," + cz;
          let arr = grid.get(key);
          if (!arr) grid.set(key, (arr = []));
          arr.push(si);
        }
    };
    const THICK = 1.2; // collision depth behind the lining
    for (const rec of records) {
      const { pts, halfW } = rec;
      for (let i = 0; i < pts.length - 1; i++) {
        const [ax, az] = pts[i];
        const [bx, bz] = pts[i + 1];
        const dx = bx - ax, dz = bz - az;
        const len = Math.hypot(dx, dz) || 1;
        const nx = -dz / len, nz = dx / len;
        for (const side of [-1, 1]) {
          const ix = nx * side * (halfW - 0.1), iz = nz * side * (halfW - 0.1);
          const ox = nx * side * (halfW + THICK), oz = nz * side * (halfW + THICK);
          addPoly([
            ax + ix, az + iz,
            bx + ix, bz + iz,
            bx + ox, bz + oz,
            ax + ox, az + oz,
          ]);
        }
      }
    }
  }

  console.info(`[tunnels] built ${records.length} records, boreTris=${boreBuf.idx.length / 3}, roadTris=${roadBuf.idx.length / 3}, portalTris=${portalBuf.idx.length / 3}`);
  return {
    group,
    records,
    queryTunnelAt,
    isNearTunnel,
    isTerrainCut,
    cutoutSegments,
    addCollision,
  };
}
