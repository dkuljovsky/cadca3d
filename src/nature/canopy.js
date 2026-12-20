import * as THREE from "three";
import { ringArea, pointInPoly, hash01 } from "../geo.js";

// Far-distance forest canopy: cheap chunked "crown blanket" over forest/scrub
// polygons so wooded areas read as forest beyond individual tree range.
export function buildForestCanopy(city, terrain) {
  const types = city.meta.greenTypes || [];
  const polys = [];
  for (const g of city.greens || []) {
    const t = types[g.k];
    if (t !== "forest" && t !== "scrub") continue;
    const p = g.p;
    if (!p || p.length < 6) continue;
    const area = Math.abs(ringArea(p));
    if (area < 120) continue;
    let minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      const x = p[i],
        z = p[i + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    polys.push({ p, t, minX, maxX, minZ, maxZ });
  }
  if (!polys.length) return null;

  const CHUNK = 500;
  const chunks = new Map();
  const getChunk = (x, z) => {
    const cx = Math.floor(x / CHUNK),
      cz = Math.floor(z / CHUNK);
    const key = cx + "," + cz;
    let c = chunks.get(key);
    if (!c) {
      c = { cx, cz, pos: [], col: [], idx: [] };
      chunks.set(key, c);
    }
    return c;
  };

  // --- Tunables -----------------------------------------------------------
  const CELL = 16; // base cell size
  const JITTER = 0.42; // 0..0.5, how far cell corners wander
  const CROWN_COUNT = 5; // apexes per cell (1 center + 4 satellites)
  const CROWN_SPREAD = 0.42; // satellite offset as fraction of CELL
  const SKIRT_DROP = [3.0, 6.5]; // min/max drop of skirt below crown rim

  // A cheap 2D value-noise-ish height field, deterministic per position.
  const fbm = (x, z) => {
    let h = 0,
      amp = 1,
      freq = 1,
      norm = 0;
    for (let o = 0; o < 3; o++) {
      h += amp * hash01(x * freq + 13.1 * (o + 1), z * freq - 7.3 * (o + 1));
      norm += amp;
      amp *= 0.5;
      freq *= 2.13;
    }
    return h / norm; // 0..1
  };

  // Per-cell deterministic jittered corner.
  const jitterCorner = (ix, iz) => {
    const jx =
      (hash01(ix * 0.731 + 1.3, iz * 0.731 - 2.1) - 0.5) * 2 * JITTER * CELL;
    const jz =
      (hash01(ix * 0.731 - 4.7, iz * 0.731 + 5.9) - 0.5) * 2 * JITTER * CELL;
    return [ix * CELL + jx, iz * CELL + jz];
  };

  for (const poly of polys) {
    const { p, t, minX, maxX, minZ, maxZ } = poly;
    const isScrub = t === "scrub";
    const baseH = isScrub ? 7.0 : 17.0;
    const amp = isScrub ? 2.4 : 6.0;
    const cr = isScrub ? 0.25 : 0.17;
    const cg = isScrub ? 0.36 : 0.31;
    const cb = isScrub ? 0.2 : 0.16;

    // Height of the *canopy surface* at a world point (not terrain).
    const crownY = (px, pz) => {
      const n = fbm(px * 0.035, pz * 0.035); // broad undulation
      const m = hash01(px * 0.19 + 3.7, pz * 0.19 - 8.2); // fine chop
      return (
        terrain.heightAt(px, pz) +
        baseH +
        (n - 0.5) * amp * 2 +
        (m - 0.5) * amp * 0.9
      );
    };

    // Color of the crown at a world point: darker in dips, lighter on tops,
    // plus a little hue drift so adjacent cells aren't identical.
    const crownCol = (px, pz, y, ground) => {
      const rel = (y - ground - baseH) / (amp * 2); // ~-0.5..0.5
      const k = 0.86 + rel * 0.28; // vertical shading
      const hue = hash01(px * 0.07 + 9.1, pz * 0.07 - 2.4);
      const r = cr * k * (0.92 + hue * 0.12);
      const g = cg * k * (0.94 + hue * 0.1);
      const b = cb * k * (0.9 + hue * 0.14);
      return [r, g, b];
    };

    // Iterate cells in a jittered grid. We iterate a bit beyond the bbox
    // because jitter can push corners outside.
    const startX = Math.floor(minX / CELL) - 1;
    const endX = Math.floor(maxX / CELL) + 1;
    const startZ = Math.floor(minZ / CELL) - 1;
    const endZ = Math.floor(maxZ / CELL) + 1;

    for (let iz = startZ; iz <= endZ; iz++) {
      for (let ix = startX; ix <= endX; ix++) {
        // Cell center in world space (with slight jitter so the grid is not
        // locked to the world axes).
        const jcx =
          (ix + 0.5) * CELL +
          (hash01(ix * 1.31, iz * 1.31) - 0.5) * CELL * 0.35;
        const jcz =
          (iz + 0.5) * CELL +
          (hash01(ix * 1.31 + 5.0, iz * 1.31 - 3.0) - 0.5) * CELL * 0.35;

        if (!pointInPoly(jcx, jcz, p)) continue;

        // Four jittered corners. Each corner is shared by the 4 cells that
        // touch it only if we don't jitter it; here we accept tiny cracks
        // because skirts hide them at distance.
        const [x00, z00] = jitterCorner(ix, iz);
        const [x10, z10] = jitterCorner(ix + 1, iz);
        const [x11, z11] = jitterCorner(ix + 1, iz + 1);
        const [x01, z01] = jitterCorner(ix, iz + 1);

        // Cull cells that are mostly outside the polygon. We keep the cell if
        // any corner is inside, or if the center is inside (checked above).
        const insideAny =
          pointInPoly(x00, z00, p) ||
          pointInPoly(x10, z10, p) ||
          pointInPoly(x11, z11, p) ||
          pointInPoly(x01, z01, p);
        if (!insideAny && !pointInPoly(jcx, jcz, p)) continue;

        const g00 = terrain.heightAt(x00, z00);
        const g10 = terrain.heightAt(x10, z10);
        const g11 = terrain.heightAt(x11, z11);
        const g01 = terrain.heightAt(x01, z01);

        const y00 = crownY(x00, z00);
        const y10 = crownY(x10, z10);
        const y11 = crownY(x11, z11);
        const y01 = crownY(x01, z01);

        // --- Crown apexes: a center apex plus 4 satellites. The satellites
        // are what turns a pyramid into a lumpy crown.
        const apexes = [];
        const centerY =
          crownY(jcx, jcz) + 2.0 + hash01(jcx * 0.13, jcz * 0.13) * 2.0;
        apexes.push({
          x: jcx,
          z: jcz,
          y: centerY,
          c: crownCol(jcx, jcz, centerY, terrain.heightAt(jcx, jcz)),
        });
        for (let s = 0; s < CROWN_COUNT - 1; s++) {
          const ang =
            (s / (CROWN_COUNT - 1)) * Math.PI * 2 +
            hash01(ix + s * 7.1, iz - s * 3.3) * 0.9;
          const rad =
            CELL *
            CROWN_SPREAD *
            (0.55 + hash01(ix * 2.1 + s, iz * 2.1 - s) * 0.65);
          const ax = jcx + Math.cos(ang) * rad;
          const az = jcz + Math.sin(ang) * rad;
          // Only add satellite if it's still in the polygon (keeps edge ragged).
          if (!pointInPoly(ax, az, p)) continue;
          const gy = terrain.heightAt(ax, az);
          const ay = crownY(ax, az) + 1.0 + hash01(ax * 0.17, az * 0.17) * 2.5;
          apexes.push({ x: ax, z: az, y: ay, c: crownCol(ax, az, ay, gy) });
        }

        const b = getChunk(jcx, jcz);

        // --- Base quad (the crown rim). We record its indices first, then
        // fan the apexes on top of it.
        const rimBase = b.pos.length / 3;
        const rimPts = [
          [x00, y00, z00, g00],
          [x10, y10, z10, g10],
          [x11, y11, z11, g11],
          [x01, y01, z01, g01],
        ];
        for (const [rx, ry, rz, rg] of rimPts) {
          b.pos.push(rx, ry, rz);
          const [r, g, bl] = crownCol(rx, rz, ry, rg);
          // Rim slightly darker than apex — cheap ambient occlusion.
          b.col.push(r * 0.82, g * 0.82, bl * 0.82);
        }

        // Push apexes as additional vertices.
        const apexIdx = [];
        for (const a of apexes) {
          const i = b.pos.length / 3;
          b.pos.push(a.x, a.y, a.z);
          b.col.push(a.c[0], a.c[1], a.c[2]);
          apexIdx.push(i);
        }

        // Side triangles: connect each rim edge to the nearest apexes.
        // We simply fan the rim to the closest apex (by 2D distance) and to
        // the center apex, which gives a faceted but lumpy crown.
        for (let e = 0; e < 4; e++) {
          const r0 = rimBase + e;
          const r1 = rimBase + ((e + 1) % 4);
          const p0 = rimPts[e];
          const p1 = rimPts[(e + 1) % 4];
          const emx = (p0[0] + p1[0]) * 0.5;
          const emz = (p0[2] + p1[2]) * 0.5;

          // nearest apex to this edge midpoint
          let best = apexIdx[0],
            bestD = Infinity;
          for (let ai = 0; ai < apexes.length; ai++) {
            const a = apexes[ai];
            const d = (a.x - emx) * (a.x - emx) + (a.z - emz) * (a.z - emz);
            if (d < bestD) {
              bestD = d;
              best = apexIdx[ai];
            }
          }
          // center apex (index 0) is always a reasonable fallback
          const center = apexIdx[0];
          b.idx.push(r0, best, r1);
          if (best !== center) {
            // Also bridge to the center so we don't get holes when the
            // nearest apex is a satellite.
            b.idx.push(r0, center, best);
            b.idx.push(r1, best, center);
          }
        }

        // --- Skirt on *every* cell edge. This is the big one: it makes the
        // canopy read as a volume with depth rather than a flat sheet, and it
        // hides the seams between cells.
        const skirt = (ax, ay, az, qx, qy, qz, sseed) => {
          const nA = hash01(ax * 0.21 + sseed, az * 0.21 - sseed);
          const nB = hash01(qx * 0.21 + sseed + 3.1, qz * 0.21 - sseed - 2.7);
          const dropA = SKIRT_DROP[0] + nA * (SKIRT_DROP[1] - SKIRT_DROP[0]);
          const dropB = SKIRT_DROP[0] + nB * (SKIRT_DROP[1] - SKIRT_DROP[0]);
          const ay0 = Math.max(terrain.heightAt(ax, az) + 0.6, ay - dropA);
          const qy0 = Math.max(terrain.heightAt(qx, qz) + 0.6, qy - dropB);
          const sbase = b.pos.length / 3;
          const sr = cr * 0.55,
            sg = cg * 0.58,
            sb = cb * 0.55;
          b.pos.push(ax, ay, az, qx, qy, qz, qx, qy0, qz, ax, ay0, az);
          // Top of skirt matches rim (already darkened), bottom is deepest.
          b.col.push(
            cr * 0.82,
            cg * 0.82,
            cb * 0.82,
            cr * 0.82,
            cg * 0.82,
            cb * 0.82,
            sr,
            sg,
            sb,
            sr,
            sg,
            sb,
          );
          b.idx.push(sbase, sbase + 1, sbase + 2, sbase, sbase + 2, sbase + 3);
        };
        // Only skirt edges that face *outward* or are on the boundary, to
        // avoid doubling up interior skirts (they'd z-fight). We detect
        // outwardness by checking if the midpoint is outside the polygon.
        const skirtIfEdge = (ax, ay, az, qx, qy, qz, seed) => {
          const mx = (ax + qx) * 0.5,
            mz = (az + qz) * 0.5;
          // Push slightly outward along the edge normal to test.
          const ex = qx - ax,
            ez = qz - az;
          const len = Math.hypot(ex, ez) || 1;
          const nx = -ez / len,
            nz = ex / len;
          const insideNear = pointInPoly(mx + nx * 1.5, mz + nz * 1.5, p);
          const insideFar = pointInPoly(mx - nx * 1.5, mz - nz * 1.5, p);
          if (!insideNear || !insideFar) skirt(ax, ay, az, qx, qy, qz, seed);
        };
        skirtIfEdge(x00, y00, z00, x10, y10, z10, 1.1);
        skirtIfEdge(x10, y10, z10, x11, y11, z11, 2.2);
        skirtIfEdge(x11, y11, z11, x01, y01, z01, 3.3);
        skirtIfEdge(x01, y01, z01, x00, y00, z00, 4.4);
      }
    }
  }

  const group = new THREE.Group();
  group.name = "forest-canopy-far";
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    flatShading: true,
    side: THREE.DoubleSide,
  });
  for (const c of chunks.values()) {
    if (!c.pos.length) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(c.pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(c.col, 3));
    geo.setIndex(c.idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = true;
    mesh.userData.center = new THREE.Vector3(
      (c.cx + 0.5) * CHUNK,
      0,
      (c.cz + 0.5) * CHUNK,
    );
    mesh.userData.radius = (CHUNK * Math.SQRT2) / 2;
    group.add(mesh);
  }

  group.userData.update = (cam) => {
    const px = cam.position.x,
      pz = cam.position.z;
    for (const m of group.children) {
      const d = Math.hypot(m.userData.center.x - px, m.userData.center.z - pz);
      const fullyInsideTreeRange = d + m.userData.radius < 1950;
      m.visible = !fullyInsideTreeRange;
    }
  };
  return group;
}
