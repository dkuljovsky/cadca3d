// Tunnel profile solver, interior/portal geometry, and surface/collision queries.

import * as THREE from "three";
import { pointInPoly } from "../geo.js";
import { ribbonGeometry } from "./ribbons.js";
import { makeRoadTexture, makeTunnelMaps } from "../textures/index.js";

const ROAD_CLEARANCE = 9.0;
const RAIL_CLEARANCE = 9.5;
const PORTAL_DEPTH = 4.5;
const WIDTH_SCALE = 1.5;
const ARCH_SEGMENTS = 8;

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
  const yStart = terrain.heightAt(pts[0][0], pts[0][1]) - 0.1;
  const yEnd = terrain.heightAt(pts[pts.length - 1][0], pts[pts.length - 1][1]) - 0.1;

  const roadY = pts.map(([x, z], i) => {
    const t = total > 0 ? cum[i] / total : 0.5;
    const base = yStart + (yEnd - yStart) * t;
    const arch = Math.sin(Math.PI * t);
    const depth = Math.min(16, Math.max(2.5, total * 0.11)) * arch;
    const terY = terrain.heightAt(x, z);
    const maxAllowed = terY - (clearance * 0.65) * arch;
    return Math.min(base - depth, maxAllowed);
  });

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
  const roadBuf = { pos: [], uv: [], idx: [] };
  const boreBuf = { pos: [], uv: [], idx: [] };
  const portalBuf = { pos: [], idx: [] };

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

  const buildMeshes = (rec) => {
    const { pts, cum, halfW, clearance, roadY } = rec;
    const n = pts.length;
    const wallH = clearance * 0.55;
    const crownH = clearance;

    // 1. Continuous roadway ribbon inside the tunnel
    const rBase = roadBuf.pos.length / 3;
    for (let i = 0; i < n; i++) {
      const [x, z] = pts[i];
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(n - 1, i + 1)];
      const dx = next[0] - prev[0];
      const dz = next[1] - prev[1];
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;
      const endBoost = (i === 0 || i === n - 1) ? 0.35 : 0.16;
      const y = roadY[i] + endBoost;

      roadBuf.pos.push(
        x - nx * (halfW * 0.98), y, z - nz * (halfW * 0.98),
        x + nx * (halfW * 0.98), y, z + nz * (halfW * 0.98),
      );
      const v = cum[i] / 12;
      roadBuf.uv.push(0, v, 1, v);
      if (i < n - 1) {
        const a = rBase + i * 2;
        roadBuf.idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }

    // 2. White arch bore (full tube so terrain grass is never visible inside)
    const ringCount = ARCH_SEGMENTS + 1;
    const bBase = boreBuf.pos.length / 3;
    for (let i = 0; i < n; i++) {
      const [x, z] = pts[i];
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(n - 1, i + 1)];
      const dx = next[0] - prev[0];
      const dz = next[1] - prev[1];
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;
      const y0 = roadY[i];

      for (let s = 0; s < ringCount; s++) {
        const t = -1 + (2 * s) / ARCH_SEGMENTS;
        const p = archPoint(x, z, nx, nz, y0, halfW, wallH, crownH, t);
        boreBuf.pos.push(p[0], p[1], p[2]);
        // lining texture: ~2.5 tiles around the arch, one every 8 m along
        boreBuf.uv.push((s / ARCH_SEGMENTS) * 2.5, cum[i] / 8);
      }

      if (i < n - 1) {
        for (let s = 0; s < ARCH_SEGMENTS; s++) {
          const a = bBase + i * ringCount + s;
          const b = bBase + (i + 1) * ringCount + s;
          boreBuf.idx.push(a, a + 1, b, a + 1, b + 1, b);
        }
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
    if (!rec) continue;
    records.push(rec);
    buildMeshes(rec);
  }
  for (const r of city.rails || []) {
    if (!r.tu) continue;
    const rec = buildTunnelRecord(r, "rail", r.w || 4.2, terrain);
    if (!rec) continue;
    records.push(rec);
    buildMeshes(rec);
  }

  const group = new THREE.Group();
  group.name = "tunnels";

  if (boreBuf.idx.length) {
    const lining = makeTunnelMaps(anisotropy);
    const boreMesh = new THREE.Mesh(
      ribbonGeometry(boreBuf),
      new THREE.MeshStandardMaterial({
        map: lining.map,
        bumpMap: lining.bumpMap,
        bumpScale: 0.8,
        roughness: 0.9,
        metalness: 0,
        // faint fill so the bore isn't pitch black at night
        emissive: 0x14171c,
        side: THREE.DoubleSide,
        depthWrite: true,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -6,
      }),
    );
    boreMesh.name = "tunnel-bores";
    boreMesh.renderOrder = 4;
    group.add(boreMesh);
  }
  if (roadBuf.idx.length) {
    const roadTex = makeRoadTexture(8);
    const roadMesh = new THREE.Mesh(
      ribbonGeometry(roadBuf),
      new THREE.MeshStandardMaterial({
        map: roadTex,
        roughness: 0.92,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -8,
      }),
    );
    roadMesh.receiveShadow = true;
    roadMesh.renderOrder = 5;
    roadMesh.name = "tunnel-roads";
    group.add(roadMesh);
  }
  if (portalBuf.idx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(portalBuf.pos, 3));
    geo.setIndex(portalBuf.idx);
    geo.computeVertexNormals();
    const portalMesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        color: 0x7c7870,
        roughness: 0.9,
        side: THREE.DoubleSide,
      }),
    );
    portalMesh.castShadow = true;
    portalMesh.receiveShadow = true;
    portalMesh.name = "tunnel-portals";
    group.add(portalMesh);
  }

  function queryTunnelAt(x, z, yRef, yTol = 6.0) {
    let best = null;
    for (const rec of records) {
      const b = rec.bounds;
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      const { pts, roadY, halfW, clearance } = rec;
      for (let i = 0; i < pts.length - 1; i++) {
        const pr = projectToSegment(x, z, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
        if (pr.dist <= halfW + 1.5) {
          const y = roadY[i] + (roadY[i + 1] - roadY[i]) * pr.t;
          if (yRef == null || Math.abs(y - yRef) <= yTol) {
            const score = Math.abs(y - (yRef ?? y));
            if (!best || score < best.score) {
              best = {
                score,
                inTunnel: true,
                kind: rec.kind,
                roadY: y,
                ceilingY: y + clearance,
                halfW: rec.halfW,
                distFromAxis: pr.dist,
              };
            }
          }
        }
      }
    }
    return best;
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
  return { group, records, queryTunnelAt, isNearTunnel, addCollision };
}
