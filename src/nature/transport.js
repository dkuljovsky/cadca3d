// Transport features: platforms, bus stops and station areas, crossings,
// shelters and traffic signals.

import * as THREE from "three";
import { ringArea, hash01, pointInPoly } from "../geo.js";
import { addRibbon, subdivideFlat } from "../roads/index.js";
import { makeAsphaltTexture } from "../textures/index.js";
import { triangulateRing } from "./util.js";
import { surfaceMesh } from "./surfaces.js";
import { createTimeSlicer } from "../coop.js";
import { makeLodGroup, chunkKey, chunkCentre, addChunkedGeometry, LOD } from "./lod.js";
import { makeSegmentMesh } from "./powerLines.js";

export async function buildBusStationAreas(city, terrain, anisotropy = 8) {
  const items = (city.busStationAreas || []).map((p) => ({ p }));
  if (!items.length) return null;
  // plain tiling asphalt: the lane-marked road texture reads wrong when
  // stretched over a whole plaza
  const tex = makeAsphaltTexture(anisotropy);
  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    roughness: 0.93,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const group = makeLodGroup("bus-stations", 512);
  await surfaceMesh(items, terrain, 0.22, (x, z) => [x / 8, z / 8], mat, "bus-stations", {
    lodGroup: group, dist: LOD.paved,
  });
  return group.children.length ? group : null;
}

export function buildPlatforms(city, terrain) {
  const items = city.platforms || [];
  if (!items.length) return null;
  const group = makeLodGroup("platforms");
  const c = new THREE.Color(0xc8c4bc);
  const rc = new THREE.Color(0x9ea3a8);
  let count = 0;

  // Per-chunk collectors: merged surface/roof geometry plus instanced
  // canopy structure (posts, beams, fascia) and furniture (benches,
  // signs, light strips).
  const chunks = new Map();
  const chunkFor = (x, z) => {
    const k = chunkKey(x, z);
    let ch = chunks.get(k);
    if (!ch) {
      ch = {
        ...chunkCentre(x, z),
        pos: [], uv: [], idx: [], col: [],
        roofPos: [], roofUv: [], roofIdx: [], roofCol: [],
        posts: [], beams: [], benches: [], signs: [], lights: [],
      };
      chunks.set(k, ch);
    }
    return ch;
  };

  const addRoofSlab = (ch, contour, roofY, over = 0.25) => {
    let cx = 0, cz = 0;
    for (const pt of contour) { cx += pt.x; cz += pt.y; }
    cx /= contour.length; cz /= contour.length;
    const expanded = contour.map((pt) => {
      const dx = pt.x - cx, dz = pt.y - cz, l = Math.hypot(dx, dz) || 1;
      return { x: pt.x + (dx / l) * over, y: pt.y + (dz / l) * over };
    });
    const tri = triangulateRing(
      expanded.flatMap((p) => [p.x, p.y]).concat([expanded[0].x, expanded[0].y]),
    );
    if (!tri) return null;
    const shade = 0.92 + hash01(count * 3.1) * 0.1;
    const base = ch.roofPos.length / 3;
    for (const pt of tri.contour) {
      ch.roofPos.push(pt.x, roofY, pt.y);
      ch.roofUv.push(pt.x / 4, pt.y / 4);
      ch.roofCol.push(rc.r * shade, rc.g * shade, rc.b * shade);
    }
    for (const f of tri.faces) ch.roofIdx.push(base + f[0], base + f[1], base + f[2]);
    const base2 = ch.roofPos.length / 3;
    for (const pt of tri.contour) {
      ch.roofPos.push(pt.x, roofY - 0.1, pt.y);
      ch.roofUv.push(pt.x / 4, pt.y / 4);
      ch.roofCol.push(rc.r * shade * 0.68, rc.g * shade * 0.68, rc.b * shade * 0.68);
    }
    for (const f of tri.faces) ch.roofIdx.push(base2 + f[0], base2 + f[2], base2 + f[1]);
    return expanded;
  };

  // Canopy structure for a polygon platform: post rows along the
  // principal axis, longitudinal + cross beams, fascia around the roof
  // edge, benches, hanging sign and a light strip.
  const addPolygonCanopy = (ch, contour, ring, platH, roofY) => {
    let cx = 0, cz = 0;
    for (const pt of contour) { cx += pt.x; cz += pt.y; }
    cx /= contour.length; cz /= contour.length;
    // Principal axis from covariance.
    let sxx = 0, sxz = 0, szz = 0;
    for (const pt of contour) {
      const dx = pt.x - cx, dz = pt.y - cz;
      sxx += dx * dx; sxz += dx * dz; szz += dz * dz;
    }
    const theta = 0.5 * Math.atan2(2 * sxz, sxx - szz);
    let ax = Math.cos(theta), az = Math.sin(theta);
    // Ensure axis is the long direction.
    const extent = (ux, uz) => {
      let mn = Infinity, mx = -Infinity;
      for (const pt of contour) {
        const t = (pt.x - cx) * ux + (pt.y - cz) * uz;
        mn = Math.min(mn, t); mx = Math.max(mx, t);
      }
      return [mn, mx];
    };
    let [tMin, tMax] = extent(ax, az);
    let [nMin, nMax] = extent(-az, ax);
    if (nMax - nMin > tMax - tMin) {
      [ax, az] = [-az, ax];
      [tMin, tMax] = [nMin, nMax];
      [nMin, nMax] = extent(-az, ax);
    }
    const length = tMax - tMin;
    const width = nMax - nMin;
    const nx = -az, nz = ax;
    const rot = Math.atan2(-az, ax); // local +X along platform
    const underY = roofY - 0.12;
    const rows = width >= 3.4 ? [-1, 1] : [0];
    const rowOff = Math.max(0.6, width / 2 - 0.7);
    const spacing = 6;
    const stations = [];
    for (let t = tMin + 1.2; t <= tMax - 1.0; t += spacing) stations.push(t);
    if (!stations.length) stations.push((tMin + tMax) / 2);

    const postTops = rows.map(() => []);
    stations.forEach((t, si) => {
      for (let ri = 0; ri < rows.length; ri++) {
        const off = rows[ri] * rowOff;
        const px = cx + ax * t + nx * off;
        const pz = cz + az * t + nz * off;
        if (!pointInPoly(px, pz, ring)) continue;
        const baseY = terrain.heightAt(px, pz) + platH;
        ch.posts.push({ x: px, y: baseY, z: pz, h: Math.max(1.8, underY - baseY) });
        postTops[ri].push({ x: px, y: underY, z: pz, si });
      }
      // Cross beam at each station.
      const aOff = rows[0] * rowOff - 0.3;
      const bOff = rows[rows.length - 1] * rowOff + 0.3;
      ch.beams.push({
        ax: cx + ax * t + nx * aOff, ay: underY, az: cz + az * t + nz * aOff,
        bx: cx + ax * t + nx * bOff, by: underY, bz: cz + az * t + nz * bOff,
        r: 0.07,
      });
    });
    // Longitudinal beams along each post row.
    for (const tops of postTops) {
      for (let i = 0; i + 1 < tops.length; i++) {
        if (tops[i + 1].si !== tops[i].si + 1) continue;
        ch.beams.push({
          ax: tops[i].x, ay: tops[i].y, az: tops[i].z,
          bx: tops[i + 1].x, by: tops[i + 1].y, bz: tops[i + 1].z, r: 0.06,
        });
      }
    }
    // Light strip under the roof centreline.
    ch.lights.push({
      ax: cx + ax * (tMin + 1), ay: underY - 0.06, az: cz + az * (tMin + 1),
      bx: cx + ax * (tMax - 1), by: underY - 0.06, bz: cz + az * (tMax - 1), r: 0.035,
    });
    // Benches along the centreline.
    for (let t = tMin + 6; t <= tMax - 4; t += 24) {
      const px = cx + ax * t, pz = cz + az * t;
      if (!pointInPoly(px, pz, ring)) continue;
      ch.benches.push({ x: px, y: terrain.heightAt(px, pz) + platH, z: pz, rot });
    }
    // Hanging station sign at the middle.
    ch.signs.push({ x: cx, y: underY - 0.55, z: cz, rot, hanging: true });
    return { cx, cz, rot, length, width };
  };

  for (const p of items) {
    const h = Number(p.h || 0.35);
    const covered = !!p.cv;

    if (p.line && p.line.length >= 4) {
      const midX = p.line[Math.floor(p.line.length / 4) * 2];
      const midZ = p.line[Math.floor(p.line.length / 4) * 2 + 1];
      const ch = chunkFor(midX, midZ);
      const w = Math.max(1.5, p.w || 3);
      const out = { pos: [], uv: [], idx: [] };
      addRibbon(out, subdivideFlat(p.line, 4), w, h, 4, terrain, 0, null, 2);
      const base = ch.pos.length / 3;
      for (let i = 0; i < out.pos.length; i += 3) {
        ch.pos.push(out.pos[i], out.pos[i + 1], out.pos[i + 2]);
        ch.col.push(c.r * 0.96, c.g * 0.96, c.b * 0.96);
      }
      for (let i = 0; i < out.uv.length; i++) ch.uv.push(out.uv[i]);
      for (let i = 0; i < out.idx.length; i++) ch.idx.push(base + out.idx[i]);

      // Walk the line placing posts/benches/signs.
      const pts = [];
      for (let i = 0; i + 1 < p.line.length; i += 2) pts.push([p.line[i], p.line[i + 1]]);
      let distAcc = 0;
      let nextPost = 2;
      let nextBench = 10;
      let signPlaced = false;
      const totalLen = pts.reduce((a, pt, i) =>
        i ? a + Math.hypot(pt[0] - pts[i - 1][0], pt[1] - pts[i - 1][1]) : a, 0);
      for (let i = 0; i + 1 < pts.length; i++) {
        const [ax, az] = pts[i];
        const [bx, bz] = pts[i + 1];
        const segLen = Math.hypot(bx - ax, bz - az);
        if (segLen < 0.01) continue;
        const ux = (bx - ax) / segLen, uz = (bz - az) / segLen;
        const nx = -uz, nz = ux;
        const rot = Math.atan2(-uz, ux);
        while (nextPost <= distAcc + segLen) {
          const t = nextPost - distAcc;
          const px = ax + ux * t, pz = az + uz * t;
          if (covered) {
            const rows = w >= 4 ? [-1, 1] : [0];
            for (const row of rows) {
              const off = row * (w / 2 - 0.6);
              const qx = px + nx * off, qz = pz + nz * off;
              ch.posts.push({ x: qx, y: terrain.heightAt(qx, qz) + h, z: qz, h: 2.9 });
            }
            // Cross beam + light segment.
            const beamY = terrain.heightAt(px, pz) + h + 2.88;
            ch.beams.push({
              ax: px - nx * (w / 2 + 0.2), ay: beamY, az: pz - nz * (w / 2 + 0.2),
              bx: px + nx * (w / 2 + 0.2), by: beamY, bz: pz + nz * (w / 2 + 0.2), r: 0.07,
            });
          }
          nextPost += 6;
        }
        while (nextBench <= distAcc + segLen) {
          const t = nextBench - distAcc;
          const px = ax + ux * t, pz = az + uz * t;
          ch.benches.push({ x: px, y: terrain.heightAt(px, pz) + h, z: pz, rot });
          nextBench += 24;
        }
        if (!signPlaced && distAcc + segLen >= totalLen / 2) {
          const t = Math.max(0, totalLen / 2 - distAcc);
          const px = ax + ux * t, pz = az + uz * t;
          const baseY = terrain.heightAt(px, pz) + h;
          ch.signs.push({
            x: px, y: covered ? baseY + 2.35 : baseY + 2.0, z: pz, rot,
            hanging: covered,
          });
          if (!covered) ch.posts.push({ x: px, y: baseY, z: pz, h: 2.3 });
          signPlaced = true;
        }
        distAcc += segLen;
      }

      if (covered) {
        const rout = { pos: [], uv: [], idx: [] };
        addRibbon(rout, subdivideFlat(p.line, 4), w + 0.5, h + 3.05, 4, terrain, 0, null, 2);
        const rb = ch.roofPos.length / 3;
        for (let i = 0; i < rout.pos.length; i += 3) {
          ch.roofPos.push(rout.pos[i], rout.pos[i + 1], rout.pos[i + 2]);
          ch.roofCol.push(rc.r * 0.95, rc.g * 0.95, rc.b * 0.95);
        }
        for (let i = 0; i < rout.uv.length; i++) ch.roofUv.push(rout.uv[i]);
        for (let i = 0; i < rout.idx.length; i++) ch.roofIdx.push(rb + rout.idx[i]);
        // Fascia + light strip along both edges / centreline.
        const sub = subdivideFlat(p.line, 6);
        for (let i = 0; i + 3 < sub.length; i += 2) {
          const ax = sub[i], az = sub[i + 1], bx = sub[i + 2], bz = sub[i + 3];
          const segLen = Math.hypot(bx - ax, bz - az) || 1;
          const nx = -(bz - az) / segLen, nz = (bx - ax) / segLen;
          for (const side of [-1, 1]) {
            const off = side * (w / 2 + 0.25);
            ch.beams.push({
              ax: ax + nx * off, ay: terrain.heightAt(ax, az) + h + 2.95, az: az + nz * off,
              bx: bx + nx * off, by: terrain.heightAt(bx, bz) + h + 2.95, bz: bz + nz * off,
              r: 0.09,
            });
          }
          ch.lights.push({
            ax, ay: terrain.heightAt(ax, az) + h + 2.86, az,
            bx, by: terrain.heightAt(bx, bz) + h + 2.86, bz, r: 0.035,
          });
        }
      }
      count++;
      continue;
    }

    const ring = p.p;
    if (!ring || ring.length < 6) continue;
    if (Math.abs(ringArea(ring)) < 3) continue;
    const tri = triangulateRing(ring);
    if (!tri) continue;
    const contour = tri.contour;
    let cx = 0, cz = 0;
    for (const pt of contour) { cx += pt.x; cz += pt.y; }
    cx /= contour.length; cz /= contour.length;
    const ch = chunkFor(cx, cz);
    const base = ch.pos.length / 3;
    const shade = 0.93 + hash01(count * 2.7) * 0.1;
    for (const pt of contour) {
      const y = terrain.heightAt(pt.x, pt.y) + h;
      ch.pos.push(pt.x, y, pt.y);
      ch.uv.push(pt.x / 2, pt.y / 2);
      ch.col.push(c.r * shade, c.g * shade, c.b * shade);
    }
    for (const f of tri.faces) ch.idx.push(base + f[0], base + f[1], base + f[2]);
    // Platform edge curb.
    for (let i = 0; i < contour.length; i++) {
      const a = contour[i], b = contour[(i + 1) % contour.length];
      const ay = terrain.heightAt(a.x, a.y) + h, by = terrain.heightAt(b.x, b.y) + h;
      const ay0 = terrain.heightAt(a.x, a.y) + 0.02, by0 = terrain.heightAt(b.x, b.y) + 0.02;
      const o = ch.pos.length / 3;
      ch.pos.push(a.x, ay, a.y, b.x, by, b.y, b.x, by0, b.y, a.x, ay0, a.y);
      ch.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
      for (let k = 0; k < 4; k++) ch.col.push(c.r * shade * 0.75, c.g * shade * 0.75, c.b * shade * 0.75);
      ch.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
    }

    if (covered) {
      // Flat canopy at median platform height (slope-proof).
      const heights = contour.map((pt) => terrain.heightAt(pt.x, pt.y)).sort((a, b) => a - b);
      const medY = heights[Math.floor(heights.length / 2)];
      const roofY = medY + h + 3.05;
      const expanded = addRoofSlab(ch, contour, roofY, 0.25);
      if (expanded) {
        // Fascia beam around the roof edge.
        for (let i = 0; i < expanded.length; i++) {
          const a = expanded[i], b = expanded[(i + 1) % expanded.length];
          ch.beams.push({ ax: a.x, ay: roofY - 0.08, az: a.y, bx: b.x, by: roofY - 0.08, bz: b.y, r: 0.09 });
        }
      }
      addPolygonCanopy(ch, contour, ring, h, roofY);
    } else if (p.train) {
      // Uncovered train platform still gets benches + a sign post.
      const baseY = terrain.heightAt(cx, cz) + h;
      ch.benches.push({ x: cx, y: baseY, z: cz, rot: hash01(count * 7.7) * Math.PI });
      ch.signs.push({ x: cx, y: baseY + 2.0, z: cz, rot: 0, hanging: false });
      ch.posts.push({ x: cx, y: baseY, z: cz, h: 2.3 });
    }
    count++;
  }
  if (!count) return null;

  const surfaceMat = new THREE.MeshStandardMaterial({
    color: 0xd0ccc4, vertexColors: true, roughness: 0.95, metalness: 0.0,
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.82, metalness: 0.08,
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -3,
  });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x4a5054, roughness: 0.55, metalness: 0.5 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x8a6544, roughness: 0.9, metalness: 0.02 });
  const signMat = new THREE.MeshStandardMaterial({ color: 0x1c4e89, roughness: 0.6, metalness: 0.1 });
  const signFaceMat = new THREE.MeshStandardMaterial({ color: 0xf4f2ea, roughness: 0.8, metalness: 0.0 });
  const lightMat = new THREE.MeshStandardMaterial({
    color: 0xfff2cf, emissive: 0xffe9b0, emissiveIntensity: 0.9, roughness: 0.4,
  });
  const dummy = new THREE.Object3D();
  dummy.rotation.order = "YXZ";
  const instanced = (geo, mat, list, place, name) => {
    if (!list.length) return null;
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    list.forEach((it, i) => {
      place(dummy, it);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    return mesh;
  };
  const postGeo = new THREE.BoxGeometry(0.14, 1, 0.14);
  postGeo.translate(0, 0.5, 0);
  const benchSeatGeo = new THREE.BoxGeometry(2.2, 0.08, 0.5);
  const benchSupportGeo = new THREE.BoxGeometry(0.08, 0.46, 0.44);
  const signGeo = new THREE.BoxGeometry(1.9, 0.42, 0.07);
  const signFaceGeo = new THREE.BoxGeometry(1.7, 0.26, 0.02);

  for (const ch of chunks.values()) {
    const far = new THREE.Group();
    const near = new THREE.Group();
    if (ch.idx.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(ch.pos, 3));
      geo.setAttribute("uv", new THREE.Float32BufferAttribute(ch.uv, 2));
      geo.setAttribute("color", new THREE.Float32BufferAttribute(ch.col, 3));
      geo.setIndex(ch.idx);
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, surfaceMat);
      mesh.receiveShadow = true;
      mesh.name = "platform-surfaces";
      far.add(mesh);
    }
    if (ch.roofIdx.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(ch.roofPos, 3));
      geo.setAttribute("uv", new THREE.Float32BufferAttribute(ch.roofUv, 2));
      geo.setAttribute("color", new THREE.Float32BufferAttribute(ch.roofCol, 3));
      geo.setIndex(ch.roofIdx);
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, roofMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = "platform-roofs";
      far.add(mesh);
    }
    const posts = instanced(postGeo, steelMat, ch.posts, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0, 0, 0);
      d.scale.set(1, it.h, 1);
    }, "canopyPosts");
    if (posts) far.add(posts);
    const beams = makeSegmentMesh(ch.beams, steelMat, 6, true);
    if (beams) { beams.name = "canopyBeams"; far.add(beams); }

    const seats = instanced(benchSeatGeo, woodMat, ch.benches, (d, it) => {
      d.position.set(it.x, it.y + 0.47, it.z);
      d.rotation.set(0, it.rot, 0);
      d.scale.set(1, 1, 1);
    }, "platformBenches");
    if (seats) near.add(seats);
    const supports = [];
    for (const b of ch.benches) {
      const c = Math.cos(b.rot), s = Math.sin(b.rot);
      for (const side of [-0.85, 0.85]) {
        supports.push({ x: b.x + c * side, y: b.y + 0.23, z: b.z - s * side, rot: b.rot });
      }
    }
    const supMesh = instanced(benchSupportGeo, steelMat, supports, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0, it.rot, 0);
      d.scale.set(1, 1, 1);
    }, "benchSupports");
    if (supMesh) near.add(supMesh);

    const signs = instanced(signGeo, signMat, ch.signs, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0, it.rot, 0);
      d.scale.set(1, 1, 1);
    }, "platformSigns");
    if (signs) near.add(signs);
    const faces = [];
    for (const sgn of ch.signs) {
      for (const side of [-1, 1]) {
        faces.push({
          x: sgn.x + Math.sin(sgn.rot) * 0.045 * side,
          y: sgn.y,
          z: sgn.z + Math.cos(sgn.rot) * 0.045 * side,
          rot: sgn.rot,
        });
      }
    }
    const faceMesh = instanced(signFaceGeo, signFaceMat, faces, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0, it.rot, 0);
      d.scale.set(1, 1, 1);
    }, "signFaces");
    if (faceMesh) { faceMesh.castShadow = false; near.add(faceMesh); }

    const lights = makeSegmentMesh(ch.lights, lightMat, 5, false);
    if (lights) { lights.name = "lightStrips"; lights.receiveShadow = false; near.add(lights); }

    group.userData.addChunk(ch.cx, ch.cz, [
      { dist: LOD.structure, object: far },
      { dist: LOD.detail + 220, object: near },
    ]);
  }
  group.userData.count = count;
  return group;
}

export async function buildCrossings(city, terrain, roadSurfaceAt = null) {
  const slice = createTimeSlicer();
  const pts = city.crossings || [];
  if (!pts.length) return null;
  const classes = city.meta?.roadClasses || [];
  const PATH = new Set(["footway","path","cycleway","steps","pedestrian","track"]);
  const roadGrid = new Map();
  const cell = 24;
  const addSeg = (ax,az,bx,bz,hw) => {
    const minX=Math.min(ax,bx)-hw,maxX=Math.max(ax,bx)+hw,minZ=Math.min(az,bz)-hw,maxZ=Math.max(az,bz)+hw;
    const i0=Math.floor(minX/cell),i1=Math.floor(maxX/cell),j0=Math.floor(minZ/cell),j1=Math.floor(maxZ/cell);
    const seg={ax,az,bx,bz,hw};
    for(let j=j0;j<=j1;j++) for(let i=i0;i<=i1;i++){ const k=i+","+j; let a=roadGrid.get(k); if(!a) roadGrid.set(k,(a=[])); a.push(seg); }
  };
  let rCount = 0;
  for (const r of (city.roads || [])) {
    if ((rCount++ & 7) === 0) await slice();
    const cls = classes[r.k]; if (!cls || PATH.has(cls.name)) continue;
    if (r.b > 0 || r.tu) continue; // skip bridge decks / tunnels
    const hw = (r.w || cls.width) / 2;
    const p=r.p; for(let i=0;i+3<p.length;i+=2) addSeg(p[i],p[i+1],p[i+2],p[i+3],hw);
  }
  const nearest = (x,z) => {
    const arr = roadGrid.get(Math.floor(x/cell)+","+Math.floor(z/cell));
    if(!arr) return null;
    let best=null;
    for (const s of arr) {
      const dx=s.bx-s.ax,dz=s.bz-s.az,l2=dx*dx+dz*dz;
      let t=l2>0?((x-s.ax)*dx+(z-s.az)*dz)/l2:0; t=t<0?0:t>1?1:t;
      const px=s.ax+dx*t,pz=s.az+dz*t; const ex=px-x,ez=pz-z; const d2=ex*ex+ez*ez;
      if(!best||d2<best.d2) best={seg:s,t,d2,px,pz};
    }
    if(!best || best.d2 > 25) return null; // within 5m
    return best;
  };

  const out={pos:[],uv:[],idx:[]};
  let count=0;
  for (let i=0;i<pts.length;i++) {
    if ((i & 7) === 7) await slice();
    const x=pts[i][0], z=pts[i][1];
    const hit = nearest(x,z);
    if(!hit) continue;
    const s = hit.seg;
    const dx=s.bx-s.ax,dz=s.bz-s.az; const len=Math.hypot(dx,dz)||1;
    const tx=dx/len,tz=dz/len; // along road
    const nx=-tz,nz=tx; // across
    const hw = Math.max(1.8, Math.min(s.hw - 0.15, 4.5));
    const along = 1.5;
    const stripeW = 0.5;
    const stripes = Math.max(4, Math.floor((hw*2)/stripeW));
    const roadY = (px, pz) => {
      const ty = terrain.heightAt(px, pz);
      if (roadSurfaceAt) {
        const ry = roadSurfaceAt(px, pz, ty + 5);
        if (Number.isFinite(ry) && ry > -1000) return ry;
      }
      return ty + 0.2;
    };
    const baseY = Math.max(roadY(x, z), roadY(x + nx * hw, z + nz * hw), roadY(x - nx * hw, z - nz * hw)) + 0.02;
    for (let k=0;k<stripes;k++) {
      if (k%2===0) continue;
      const a0 = -hw + (k/stripes)*(hw*2);
      const a1 = -hw + ((k+1)/stripes)*(hw*2);
      const x0=x+nx*a0-tx*along, z0=z+nz*a0-tz*along;
      const x1=x+nx*a1-tx*along, z1=z+nz*a1-tz*along;
      const x2=x+nx*a1+tx*along, z2=z+nz*a1+tz*along;
      const x3=x+nx*a0+tx*along, z3=z+nz*a0+tz*along;
      const o=out.pos.length/3;
      out.pos.push(x0,baseY,z0, x1,baseY,z1, x2,baseY,z2, x3,baseY,z3);
      out.uv.push(0,0,1,0,1,1,0,1);
      out.idx.push(o,o+1,o+2,o,o+2,o+3);
    }
    count++;
  }
  if(!out.idx.length) return null;
  const mat = new THREE.MeshStandardMaterial({
    color: 0xf0eee8, roughness: 0.9, metalness: 0.0, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6, depthWrite: false,
  });
  const group = makeLodGroup("zebra-crossings");
  addChunkedGeometry(group, { pos: out.pos, uv: out.uv, idx: out.idx }, mat, {
    dist: LOD.detail + 500, name: "zebra-crossings",
  });
  group.userData.count = count;
  return group;
}

// ---------------------------------------------------------- orientation
//
// Shared nearest-road orientation for street furniture. Local frame for
// everything built here: +X along the road, +Z toward the road (the
// "front" of a shelter/sign/bench), so the back wall sits at -Z.
// rot is the Y rotation that produces that frame; local offsets map to
// world as x' = x + cos(rot)*ox + sin(rot)*oz,
//          z' = z - sin(rot)*ox + cos(rot)*oz.

const orienterCache = new WeakMap(); // city -> { roads, paths } promises

export async function getRoadOrienter(city, includePaths, slice) {
  let entry = orienterCache.get(city);
  if (!entry) orienterCache.set(city, (entry = {}));
  const key = includePaths ? "paths" : "roads";
  if (!entry[key]) entry[key] = buildRoadOrienter(city, includePaths, slice);
  return entry[key];
}

async function buildRoadOrienter(city, includePaths, slice) {
  const roadClasses = city.meta?.roadClasses || [];
  const PATH = new Set(["footway", "path", "cycleway", "steps", "pedestrian", "track"]);
  const grid = new Map();
  const cell = 24;
  const addSeg = (ax, az, bx, bz, hw) => {
    const minX = Math.min(ax, bx) - hw, maxX = Math.max(ax, bx) + hw;
    const minZ = Math.min(az, bz) - hw, maxZ = Math.max(az, bz) + hw;
    const i0 = Math.floor(minX / cell), i1 = Math.floor(maxX / cell);
    const j0 = Math.floor(minZ / cell), j1 = Math.floor(maxZ / cell);
    const seg = { ax, az, bx, bz, hw, seen: 0 };
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = i + "," + j;
        let a = grid.get(k);
        if (!a) grid.set(k, (a = []));
        a.push(seg);
      }
    }
  };
  let rCount = 0;
  for (const r of city.roads || []) {
    if (slice && (rCount++ & 7) === 0) await slice();
    const cls = roadClasses[r.k];
    if (!cls) continue;
    if (!includePaths && PATH.has(cls.name)) continue;
    if (r.b > 0 || r.tu) continue; // bridge decks / tunnels
    const hw = (r.w || cls.width || 3) / 2;
    const p = r.p;
    for (let i = 0; i + 3 < p.length; i += 2) addSeg(p[i], p[i + 1], p[i + 2], p[i + 3], hw);
  }

  let queryToken = 0;
  const nearest = (x, z, maxDist) => {
    const token = ++queryToken;
    const cx = Math.floor(x / cell);
    const cz = Math.floor(z / cell);
    const rad = Math.max(1, Math.ceil(maxDist / cell));
    let best = null;
    for (let j = cz - rad; j <= cz + rad; j++) {
      for (let i = cx - rad; i <= cx + rad; i++) {
        const arr = grid.get(i + "," + j);
        if (!arr) continue;
        for (const s of arr) {
          if (s.seen === token) continue;
          s.seen = token;
          const dx = s.bx - s.ax, dz = s.bz - s.az;
          const l2 = dx * dx + dz * dz;
          let t = l2 > 0 ? ((x - s.ax) * dx + (z - s.az) * dz) / l2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const px = s.ax + dx * t, pz = s.az + dz * t;
          const ex = x - px, ez = z - pz;
          const d2 = ex * ex + ez * ez;
          if (!best || d2 < best.d2) best = { seg: s, px, pz, d2 };
        }
      }
    }
    return best && best.d2 <= maxDist * maxDist ? best : null;
  };

  // Orientation facing the nearest road/path, or a deterministic
  // fallback when nothing is close enough.
  return (x, z, { maxDist = 25, seed = 0 } = {}) => {
    const hit = nearest(x, z, maxDist);
    if (hit) {
      const s = hit.seg;
      const dx = s.bx - s.ax, dz = s.bz - s.az;
      const len = Math.hypot(dx, dz) || 1;
      const tx = dx / len, tz = dz / len;
      let nx = -tz, nz = tx; // road -> point (the "back" direction)
      const side = (x - hit.px) * nx + (z - hit.pz) * nz >= 0 ? 1 : -1;
      nx *= side; nz *= side;
      if (Math.abs(x - hit.px) < 0.05 && Math.abs(z - hit.pz) < 0.05) {
        // Point sits on the centreline; pick a side deterministically.
        nx = -tz; nz = tx;
      }
      const rot = Math.atan2(-nx, -nz); // local +Z faces the road
      return { rot, nx, nz, tx, tz, dist: Math.sqrt(hit.d2), hw: s.hw, px: hit.px, pz: hit.pz, hit: true };
    }
    const rot = hash01(seed * 13.7 + x * 0.01 + z * 0.017) * Math.PI * 2;
    return {
      rot,
      nx: -Math.sin(rot), nz: -Math.cos(rot),
      tx: Math.cos(rot), tz: -Math.sin(rot),
      dist: Infinity, hw: 0, px: x, pz: z, hit: false,
    };
  };
}

// Compass bearing (OSM `direction`, degrees clockwise from north) ->
// Y rotation whose local +Z faces that way. North is -Z in this world.
function rotFromBearing(deg) {
  const n = Number(deg);
  if (!Number.isFinite(n)) return null;
  return Math.PI - (n * Math.PI) / 180;
}

// Push a point out of the carriageway to the roadside: OSM often maps
// bus stops/signals on the road centreline or in a lane. Returns the
// point unchanged when already clear of the road edge + clearance.
export function roadsidePoint(o, x, z, clearance = 0.7) {
  if (!o.hit || o.dist >= o.hw + clearance) return { x, z, moved: false };
  const d = o.hw + clearance;
  return { x: o.px + o.nx * d, z: o.pz + o.nz * d, moved: true };
}

// ------------------------------------------------------------ part kits
//
// A tiny instanced-part collector: builders push transformed parts in a
// placement's local frame, then each part type becomes one
// InstancedMesh. This keeps shelters/bus stops to ~15 draw calls total
// regardless of count.

function makeParts() {
  return new Map();
}

function addPart(parts, name, place, ox, oy, oz, opts = {}) {
  const c = Math.cos(place.rot);
  const s = Math.sin(place.rot);
  let arr = parts.get(name);
  if (!arr) parts.set(name, (arr = []));
  arr.push({
    x: place.x + c * ox + s * oz,
    y: place.y + oy,
    z: place.z - s * ox + c * oz,
    rot: place.rot + (opts.yaw || 0),
    pitch: opts.pitch || 0,
    roll: opts.roll || 0,
    sx: opts.sx ?? 1,
    sy: opts.sy ?? 1,
    sz: opts.sz ?? 1,
    color: opts.color ?? null,
  });
}

function buildParts(parts, defs, target) {
  const groupFor = typeof target === "function" ? target : () => target;
  const dummy = new THREE.Object3D();
  dummy.rotation.order = "YXZ"; // yaw, then local pitch/roll
  const col = new THREE.Color();
  for (const [name, list] of parts) {
    const def = defs[name];
    if (!def || !list.length) continue;
    const mesh = new THREE.InstancedMesh(def.geo, def.mat, list.length);
    mesh.castShadow = def.shadow !== false;
    mesh.receiveShadow = def.receive !== false;
    if (def.renderOrder) mesh.renderOrder = def.renderOrder;
    let anyColor = false;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(t.pitch, t.rot, t.roll);
      dummy.scale.set(t.sx, t.sy, t.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      if (t.color != null) {
        anyColor = true;
        col.setHex(t.color);
        mesh.setColorAt(i, col);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (anyColor && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.name = name;
    groupFor(name).add(mesh);
  }
}

// LOD tiers for shelter/bus-stop parts: frame+roof+seat read at
// distance; glass, rails, timetable, bin and supports are near detail.
const SHELTER_NEAR_PARTS = new Set([
  "pad", "glassBack", "glassSide", "rail", "mullion",
  "timetable", "timetablePaper", "bin", "benchBack", "benchSupport",
]);
const CABIN_NEAR_PARTS = new Set([
  "wallRail", "tableTop", "tableLeg", "benchSeat", "benchSupport",
]);

// Per-chunk part collectors for LOD grouping.
function chunkPartsMap() {
  const map = new Map();
  return {
    get(x, z) {
      const k = chunkKey(x, z);
      let c = map.get(k);
      if (!c) {
        c = { ...chunkCentre(x, z), parts: makeParts(), signs: [] };
        map.set(k, c);
      }
      return c;
    },
    values: () => map.values(),
  };
}

// Build one chunk's parts into near/mid tier groups on the LOD group.
function addPartsChunk(lodGroup, chunk, defs, nearParts, extraTiers = []) {
  const near = new THREE.Group();
  const mid = new THREE.Group();
  buildParts(chunk.parts, defs, (name) => (nearParts.has(name) ? near : mid));
  lodGroup.userData.addChunk(chunk.cx, chunk.cz, [
    ...extraTiers,
    { dist: LOD.furniture, object: mid },
    { dist: LOD.detail + 40, object: near },
  ]);
}

const ROOF_COLORS = [0x8b9094, 0x6f7d74, 0x5d6d7e, 0x7a6a5c, 0x4f5a52, 0x9a958c];
const FRAME_COLORS = [0x3f464c, 0x2f4a3e, 0x33506e, 0x5a4632, 0x6b6f72];

function shelterPartDefs() {
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.45 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, metalness: 0.25 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0xbdd3de, roughness: 0.12, metalness: 0.1,
    transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide,
  });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x8a6544, roughness: 0.9, metalness: 0.02 });
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0xb5b1a9, roughness: 0.96, metalness: 0.0 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x33383c, roughness: 0.7, metalness: 0.3 });
  const paperMat = new THREE.MeshStandardMaterial({ color: 0xf2efe4, roughness: 0.9, metalness: 0.0 });
  const postGeo = new THREE.BoxGeometry(0.09, 1, 0.09);
  postGeo.translate(0, 0.5, 0);
  return {
    post: { geo: postGeo, mat: frameMat },
    roof: { geo: new THREE.BoxGeometry(1, 0.1, 1), mat: roofMat },
    fascia: { geo: new THREE.BoxGeometry(1, 0.24, 0.06), mat: frameMat },
    glassBack: { geo: new THREE.BoxGeometry(1, 1, 0.04), mat: glassMat, shadow: false, receive: false, renderOrder: 3 },
    glassSide: { geo: new THREE.BoxGeometry(0.04, 1, 1), mat: glassMat, shadow: false, receive: false, renderOrder: 3 },
    rail: { geo: new THREE.BoxGeometry(1, 0.07, 0.07), mat: frameMat },
    mullion: { geo: new THREE.BoxGeometry(0.06, 1, 0.06), mat: frameMat },
    benchSeat: { geo: new THREE.BoxGeometry(1, 0.07, 0.42), mat: woodMat },
    benchBack: { geo: new THREE.BoxGeometry(1, 0.4, 0.06), mat: woodMat },
    benchSupport: { geo: new THREE.BoxGeometry(0.07, 0.46, 0.38), mat: darkMat },
    pad: { geo: new THREE.BoxGeometry(1, 0.1, 1), mat: concreteMat, shadow: false },
    timetable: { geo: new THREE.BoxGeometry(0.64, 0.88, 0.07), mat: darkMat },
    timetablePaper: { geo: new THREE.BoxGeometry(0.52, 0.74, 0.02), mat: paperMat, shadow: false },
    bin: { geo: new THREE.CylinderGeometry(0.25, 0.2, 0.64, 10), mat: darkMat },
  };
}

// One public-transport shelter: framed glass back + both ends, pitched
// opaque roof with fascia, slatted bench, timetable case, pad.
// place.y is the pad top; local +Z faces the road.
function addShelterKit(parts, place, { length = 3.8, bench = true, bin = false, timetable = true, seed = 0 } = {}) {
  const L = length;
  const half = L / 2;
  const roofColor = ROOF_COLORS[Math.floor(hash01(seed * 3.1 + place.x * 0.013) * ROOF_COLORS.length) % ROOF_COLORS.length];
  const frameColor = FRAME_COLORS[Math.floor(hash01(seed * 5.7 + place.z * 0.011) * FRAME_COLORS.length) % FRAME_COLORS.length];
  const F = { color: frameColor };

  addPart(parts, "pad", place, 0, -0.06, 0.05, { sx: L + 0.7, sy: 1.6, sz: 2.15 });
  for (const sx of [-1, 1]) {
    for (const sz of [-0.62, 0.62]) {
      // Posts extend below the pad so slopes don't leave them floating.
      addPart(parts, "post", place, sx * (half - 0.14), -0.3, sz, { sy: 2.72, ...F });
    }
  }
  // Roof: slight pitch, front edge higher so rain sheds to the back.
  addPart(parts, "roof", place, 0, 2.46, 0.04, { sx: L + 0.45, sz: 1.8, pitch: -0.055, color: roofColor });
  addPart(parts, "fascia", place, 0, 2.38, 0.9, { sx: L + 0.45, ...F });
  addPart(parts, "fascia", place, 0, 2.3, -0.82, { sx: L + 0.45, ...F });

  // Glass back (away from the road) and both ends, with rails/mullions.
  addPart(parts, "glassBack", place, 0, 1.34, -0.62, { sx: L - 0.3, sy: 1.32 });
  for (const sx of [-1, 1]) {
    addPart(parts, "glassSide", place, sx * (half - 0.14), 1.34, -0.02, { sy: 1.32, sz: 1.18 });
  }
  addPart(parts, "rail", place, 0, 2.02, -0.62, { sx: L - 0.2, ...F });
  addPart(parts, "rail", place, 0, 0.66, -0.62, { sx: L - 0.2, ...F });
  const mullions = Math.max(1, Math.round(L / 1.3) - 1);
  for (let i = 0; i < mullions; i++) {
    const x = -half + ((i + 1) / (mullions + 1)) * L;
    addPart(parts, "mullion", place, x, 1.34, -0.62, { sy: 1.36, ...F });
  }

  if (bench) addBench(parts, place, -0.34, L - 1.1);
  if (timetable) {
    addPart(parts, "timetable", place, half - 0.55, 1.42, -0.56, {});
    addPart(parts, "timetablePaper", place, half - 0.55, 1.42, -0.51, {});
  }
  if (bin) addPart(parts, "bin", place, half + 0.5, 0.32, 0.55, {});
}

// Bench facing +Z (the road), seat centre at local z = zOff.
function addBench(parts, place, zOff, length) {
  addPart(parts, "benchSeat", place, 0, 0.47, zOff, { sx: length });
  addPart(parts, "benchBack", place, 0, 0.84, zOff - 0.24, { sx: length, pitch: -0.16 });
  for (const sx of [-1, 1]) {
    addPart(parts, "benchSupport", place, sx * (length / 2 - 0.18), 0.23, zOff - 0.02, {});
  }
}

// Ground height for a placement: average of centre + corners so pads
// sit sensibly on slopes instead of floating/burying at the centre.
function groundY(terrain, x, z, rot, halfL, halfD) {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  let sum = terrain.heightAt(x, z);
  let n = 1;
  for (const [ox, oz] of [[-halfL, -halfD], [halfL, -halfD], [-halfL, halfD], [halfL, halfD]]) {
    sum += terrain.heightAt(x + c * ox + s * oz, z - s * ox + c * oz);
    n++;
  }
  return sum / n;
}

// Spatial dedupe: true when a point was already claimed within radius.
function makeDeduper(radius) {
  const cell = radius;
  const grid = new Map();
  return {
    claim(x, z) {
      const cx = Math.floor(x / cell);
      const cz = Math.floor(z / cell);
      for (let j = cz - 1; j <= cz + 1; j++) {
        for (let i = cx - 1; i <= cx + 1; i++) {
          const arr = grid.get(i + "," + j);
          if (!arr) continue;
          for (const [px, pz] of arr) {
            if ((px - x) * (px - x) + (pz - z) * (pz - z) < radius * radius) return false;
          }
        }
      }
      const k = cx + "," + cz;
      let arr = grid.get(k);
      if (!arr) grid.set(k, (arr = []));
      arr.push([x, z]);
      return true;
    },
  };
}

export async function buildShelters(city, terrain) {
  const items = city.shelters || [];
  if (!items.length) return null;
  const slice = createTimeSlicer();
  const group = makeLodGroup("shelters");

  const pt = [];
  const cabins = [];
  for (const s of items) {
    const t = String(s.t || "").toLowerCase();
    if (t === "public_transport") pt.push(s);
    else cabins.push(s);
  }

  // ---- public-transport shelters
  if (pt.length) {
    const orient = await getRoadOrienter(city, false, slice);
    // A bus stop tagged shelter=yes already builds a shelter kit;
    // don't build a second one for the same physical shelter.
    const dedupe = makeDeduper(14);
    for (const s of city.busStops || []) {
      if (s.shelter) dedupe.claim(s.x, s.z);
    }
    const chunks = chunkPartsMap();
    let placed = 0;
    for (let i = 0; i < pt.length; i++) {
      if ((i & 15) === 15) await slice();
      const s = pt[i];
      if (!dedupe.claim(s.x, s.z)) continue;
      const bearing = rotFromBearing(s.dir);
      const o = orient(s.x, s.z, { maxDist: 30, seed: i });
      const rot = bearing ?? o.rot;
      const rp = roadsidePoint(o, s.x, s.z, 1.7);
      s.x = rp.x; s.z = rp.z;
      const cap = Number(s.cap) || 0;
      const length = cap > 0 ? Math.max(3, Math.min(6.5, 2.2 + cap * 0.45)) : 4.2;
      const place = {
        x: s.x, z: s.z, rot,
        y: groundY(terrain, s.x, s.z, rot, length / 2, 0.9) + 0.08,
      };
      addShelterKit(chunks.get(s.x, s.z).parts, place, {
        length,
        bench: s.bench !== false,
        bin: !!s.bin,
        seed: i + 1,
      });
      placed++;
    }
    if (placed) {
      const defs = shelterPartDefs();
      for (const chunk of chunks.values()) {
        addPartsChunk(group, chunk, defs, SHELTER_NEAR_PARTS);
      }
    }
  }

  // ---- wooden shelters (picnic / forest / basic hut)
  if (cabins.length) {
    const orient = await getRoadOrienter(city, true, slice);
    const dedupe = makeDeduper(5);
    const chunks = chunkPartsMap();
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x7d5c3c, roughness: 0.95, metalness: 0.02 });
    const woodDarkMat = new THREE.MeshStandardMaterial({ color: 0x5d4430, roughness: 0.95, metalness: 0.02 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x64452c, roughness: 0.95, metalness: 0.02 });
    const defs = {
      floor: { geo: new THREE.BoxGeometry(1, 0.16, 1), mat: woodDarkMat },
      wallBack: { geo: new THREE.BoxGeometry(1, 1, 0.12), mat: woodMat },
      wallSide: { geo: new THREE.BoxGeometry(0.12, 1, 1), mat: woodMat },
      wallRail: { geo: new THREE.BoxGeometry(1, 0.09, 0.05), mat: woodDarkMat },
      roofSlab: { geo: new THREE.BoxGeometry(1, 0.12, 1), mat: roofMat },
      post: { geo: (() => { const g = new THREE.BoxGeometry(0.16, 1, 0.16); g.translate(0, 0.5, 0); return g; })(), mat: woodDarkMat },
      tableTop: { geo: new THREE.BoxGeometry(1, 0.07, 0.8), mat: woodMat },
      tableLeg: { geo: new THREE.BoxGeometry(0.09, 0.72, 0.7), mat: woodDarkMat },
      benchSeat: { geo: new THREE.BoxGeometry(1, 0.06, 0.32), mat: woodMat },
      benchSupport: { geo: new THREE.BoxGeometry(0.08, 0.44, 0.3), mat: woodDarkMat },
    };

    let placed = 0;
    for (let i = 0; i < cabins.length; i++) {
      if ((i & 15) === 15) await slice();
      const s = cabins[i];
      if (!dedupe.claim(s.x, s.z)) continue;
      const type = String(s.t || "").toLowerCase();
      const bearing = rotFromBearing(s.dir);
      // Open front faces the nearest path/track/road.
      const rot = bearing ?? orient(s.x, s.z, { maxDist: 70, seed: i + 40 }).rot;
      const cap = Number(s.cap) || 0;
      const W = cap > 0 ? Math.max(2.8, Math.min(5.2, 2.4 + cap * 0.35)) : 3.5;
      const D = 2.7;
      const place = {
        x: s.x, z: s.z, rot,
        y: groundY(terrain, s.x, s.z, rot, W / 2, D / 2),
      };
      const parts = chunks.get(s.x, s.z).parts;
      const picnic = type === "picnic_shelter" || type === "picnic";
      const wallH = 1.95;
      const eaveY = picnic ? 2.25 : wallH + 0.12;

      addPart(parts, "floor", place, 0, 0.02, 0, { sx: W, sz: D });
      if (!picnic) {
        // Back + side walls (front open), with horizontal plank rails.
        addPart(parts, "wallBack", place, 0, 0.1 + wallH / 2, -D / 2 + 0.06, { sx: W, sy: wallH });
        for (const sx of [-1, 1]) {
          addPart(parts, "wallSide", place, sx * (W / 2 - 0.06), 0.1 + wallH / 2, 0.05, { sy: wallH, sz: D - 0.22 });
        }
        for (const ry of [0.55, 1.1, 1.65]) {
          addPart(parts, "wallRail", place, 0, ry, -D / 2 - 0.01, { sx: W });
        }
      }
      // Front posts (picnic shelters get all four corners).
      const postXs = [-W / 2 + 0.14, W / 2 - 0.14];
      for (const px of postXs) {
        addPart(parts, "post", place, px, -0.25, D / 2 - 0.16, { sy: eaveY + 0.35 });
        if (picnic) addPart(parts, "post", place, px, -0.25, -D / 2 + 0.16, { sy: eaveY + 0.35 });
      }
      // Gabled roof: two slabs meeting at a ridge along X.
      const roofPitch = 0.42;
      const slabLen = (D / 2 + 0.45) / Math.cos(roofPitch);
      const ridgeY = eaveY + Math.tan(roofPitch) * (D / 2 + 0.2);
      for (const sz of [-1, 1]) {
        addPart(parts, "roofSlab", place, 0, (eaveY + ridgeY) / 2 + 0.05, sz * (D / 4 + 0.08), {
          sx: W + 0.7, sz: slabLen, pitch: sz * roofPitch,
        });
      }
      // Table + benches inside.
      const tableL = Math.min(1.9, W - 1.2);
      addPart(parts, "tableTop", place, 0, 0.78, picnic ? 0 : 0.25, { sx: tableL });
      for (const sx of [-1, 1]) {
        addPart(parts, "tableLeg", place, sx * (tableL / 2 - 0.15), 0.4, picnic ? 0 : 0.25, {});
        addPart(parts, "benchSeat", place, 0, 0.47, (picnic ? 0 : 0.25) + sx * 0.72, { sx: tableL });
        addPart(parts, "benchSupport", place, -tableL / 2 + 0.2, 0.24, (picnic ? 0 : 0.25) + sx * 0.72, {});
        addPart(parts, "benchSupport", place, tableL / 2 - 0.2, 0.24, (picnic ? 0 : 0.25) + sx * 0.72, {});
      }
      placed++;
    }
    if (placed) {
      for (const chunk of chunks.values()) {
        addPartsChunk(group, chunk, defs, CABIN_NEAR_PARTS);
      }
    }
  }

  return group.children.length ? group : null;
}

// Bus-stop sign face: yellow plate, blue border, simple bus pictogram.
function makeBusSignTexture() {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 96;
  const g = c.getContext("2d");
  g.fillStyle = "#f2d24b";
  g.fillRect(0, 0, 128, 96);
  g.strokeStyle = "#2456a6";
  g.lineWidth = 10;
  g.strokeRect(5, 5, 118, 86);
  g.fillStyle = "#1c1c1c";
  // Bus body, windows, wheels.
  g.fillRect(28, 22, 72, 42);
  g.fillStyle = "#f2d24b";
  g.fillRect(34, 28, 26, 16);
  g.fillRect(66, 28, 28, 16);
  g.fillRect(34, 50, 60, 5);
  g.fillStyle = "#1c1c1c";
  for (const wx of [42, 86]) {
    g.beginPath();
    g.arc(wx, 68, 8, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export async function buildBusStops(city, terrain) {
  const slice = createTimeSlicer();
  const stops = city.busStops || [];
  if (!stops.length) return null;
  const group = makeLodGroup("bus-stops");

  const orient = await getRoadOrienter(city, false, slice);

  const poleMat = new THREE.MeshStandardMaterial({ color: 0x8a8d90, roughness: 0.5, metalness: 0.55 });
  const signMat = new THREE.MeshStandardMaterial({ color: 0x2f6fb3, roughness: 0.65, metalness: 0.1 });
  const signTex = makeBusSignTexture();
  const signFaceMat = new THREE.MeshStandardMaterial({
    color: signTex ? 0xffffff : 0xf2d24b,
    map: signTex || null,
    roughness: 0.75, metalness: 0.05,
  });
  const plateMat = new THREE.MeshStandardMaterial({ color: 0xf4f2ea, roughness: 0.85, metalness: 0.0 });

  const poleGeo = new THREE.CylinderGeometry(0.045, 0.06, 2.7, 8);
  poleGeo.translate(0, 1.35, 0);
  const signGeo = new THREE.BoxGeometry(0.58, 0.44, 0.04);
  const faceGeo = new THREE.PlaneGeometry(0.54, 0.4);
  const plateGeo = new THREE.BoxGeometry(0.44, 0.2, 0.03);

  // Collect per LOD chunk: sign transforms + shelter/bench parts.
  const chunks = chunkPartsMap();
  for (let i = 0; i < stops.length; i++) {
    if ((i & 15) === 15) await slice();
    const s0 = stops[i];
    const o = orient(s0.x, s0.z, { maxDist: 25, seed: i });
    const rp = roadsidePoint(o, s0.x, s0.z, 0.7);
    const s = { ...s0, x: rp.x, z: rp.z };
    const rot = o.rot;
    const y = terrain.heightAt(s.x, s.z);
    const chunk = chunks.get(s.x, s.z);
    chunk.signs.push({ x: s.x, y, z: s.z, rot });

    if (s.shelter) {
      // Shelter beside the pole, set back from the kerb: its front
      // edge roughly aligns with the pole, glass back away from road.
      const length = 3.8;
      const cx = -length / 2 - 0.55;
      const cz = -0.85;
      const c = Math.cos(rot);
      const sn = Math.sin(rot);
      const wx = s.x + c * cx + sn * cz;
      const wz = s.z - sn * cx + c * cz;
      const shelterPlace = {
        x: wx, z: wz, rot,
        y: groundY(terrain, wx, wz, rot, length / 2, 0.9) + 0.08,
      };
      addShelterKit(chunk.parts, shelterPlace, {
        length,
        bench: true,
        bin: !!s.bin,
        seed: i + 7,
      });
    } else if (s.bench) {
      const benchPlace = {
        x: s.x - Math.cos(rot) * 1.15 + Math.sin(rot) * -0.65,
        z: s.z + Math.sin(rot) * 1.15 + Math.cos(rot) * -0.65,
        rot,
        y: y + 0.02,
      };
      addPart(chunk.parts, "pad", benchPlace, 0, -0.04, 0, { sx: 2.2, sy: 1.2, sz: 1.1 });
      addBench(chunk.parts, benchPlace, 0, 1.8);
      if (s.bin) addPart(chunk.parts, "bin", benchPlace, 1.35, 0.32, 0.25, {});
    }
  }

  const defs = shelterPartDefs();
  const dummy = new THREE.Object3D();
  dummy.rotation.order = "YXZ";
  for (const chunk of chunks.values()) {
    const signs = chunk.signs;
    const far = new THREE.Group();
    const poleMesh = new THREE.InstancedMesh(poleGeo, poleMat, signs.length);
    const signMesh = new THREE.InstancedMesh(signGeo, signMat, signs.length);
    const faceMesh = new THREE.InstancedMesh(faceGeo, signFaceMat, signs.length * 2);
    const plateMesh = new THREE.InstancedMesh(plateGeo, plateMat, signs.length);
    poleMesh.name = "signPole";
    signMesh.name = "sign";
    faceMesh.name = "signFace";
    plateMesh.name = "signPlate";
    for (const m of [poleMesh, signMesh, faceMesh, plateMesh]) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
    signs.forEach((s, i) => {
      dummy.scale.set(1, 1, 1);
      dummy.position.set(s.x, s.y - 0.15, s.z);
      dummy.rotation.set(0, s.rot, 0);
      dummy.updateMatrix();
      poleMesh.setMatrixAt(i, dummy.matrix);
      // Sign at the top of the pole, pictogram on both faces.
      dummy.position.set(s.x, s.y + 2.42, s.z);
      dummy.updateMatrix();
      signMesh.setMatrixAt(i, dummy.matrix);
      for (let f = 0; f < 2; f++) {
        const dir = f === 0 ? 1 : -1;
        dummy.position.set(
          s.x + Math.sin(s.rot) * 0.025 * dir,
          s.y + 2.42,
          s.z + Math.cos(s.rot) * 0.025 * dir,
        );
        dummy.rotation.set(0, s.rot + (f === 0 ? 0 : Math.PI), 0);
        dummy.updateMatrix();
        faceMesh.setMatrixAt(i * 2 + f, dummy.matrix);
      }
      // Name/timetable plate below the sign.
      dummy.position.set(s.x, s.y + 2.02, s.z);
      dummy.rotation.set(0, s.rot, 0);
      dummy.updateMatrix();
      plateMesh.setMatrixAt(i, dummy.matrix);
    });
    for (const m of [poleMesh, signMesh, faceMesh, plateMesh]) {
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
      far.add(m);
    }
    addPartsChunk(group, chunk, defs, SHELTER_NEAR_PARTS, [
      { dist: LOD.sign, object: far },
    ]);
  }
  group.userData.count = stops.length;
  return group;
}

export async function buildTrafficSignals(city, terrain) {
  const items = city.trafficSignals || [];
  if (!items.length) return null;
  const slice = createTimeSlicer();
  const orient = await getRoadOrienter(city, false, slice);
  const group = makeLodGroup("traffic-signals");
  const chunkTiers = new Map(); // chunkKey -> {cx, cz, far, near}
  const tiersFor = (x, z) => {
    const k = chunkKey(x, z);
    let c = chunkTiers.get(k);
    if (!c) {
      c = { ...chunkCentre(x, z), far: new THREE.Group(), near: new THREE.Group() };
      chunkTiers.set(k, c);
    }
    return c;
  };

  const poleMat = new THREE.MeshStandardMaterial({ color: 0x6b6f73, roughness: 0.7, metalness: 0.5 });
  const boxMat = new THREE.MeshStandardMaterial({ color: 0x24282b, roughness: 0.8, metalness: 0.2 });
  // One lamp lit at a time; the rest are dark glass.
  const lampMats = {
    redOn: new THREE.MeshStandardMaterial({ color: 0xff3b30, emissive: 0xff2a20, emissiveIntensity: 1.4, roughness: 0.35 }),
    amberOn: new THREE.MeshStandardMaterial({ color: 0xffcc00, emissive: 0xffb000, emissiveIntensity: 1.2, roughness: 0.35 }),
    greenOn: new THREE.MeshStandardMaterial({ color: 0x34c759, emissive: 0x20a040, emissiveIntensity: 1.2, roughness: 0.35 }),
    redOff: new THREE.MeshStandardMaterial({ color: 0x4a1712, roughness: 0.4 }),
    amberOff: new THREE.MeshStandardMaterial({ color: 0x4a3a10, roughness: 0.4 }),
    greenOff: new THREE.MeshStandardMaterial({ color: 0x123a20, roughness: 0.4 }),
  };

  const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 3.4, 8);
  poleGeo.translate(0, 1.7, 0);
  const boxGeo = new THREE.BoxGeometry(0.36, 0.96, 0.3);
  const hoodGeo = new THREE.BoxGeometry(0.4, 0.05, 0.34);
  const lampGeo = new THREE.CircleGeometry(0.105, 12);

  for (let idx = 0; idx < items.length; idx++) {
    if ((idx & 15) === 15) await slice();
    const it = items[idx];
    const o = orient(it.x, it.z, { maxDist: 30, seed: idx + 3 });
    // Signals mapped in the carriageway (centre of junction) belong on
    // a mast arm: pole at the roadside, head hung over the road.
    const inRoad = o.hit && o.dist < o.hw + 0.3;
    const rp = roadsidePoint(o, it.x, it.z, 0.55);
    const x = rp.x, z = rp.z;
    const y = terrain.heightAt(x, z);
    const g = new THREE.Group();
    g.position.set(x, y, z);
    // Face approaching traffic: front is opposite the travel direction
    // on this side of the road (right-hand traffic).
    g.rotation.y = o.hit ? Math.atan2(-o.nz, o.nx) : o.rot;

    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.castShadow = true;
    pole.receiveShadow = true;
    if (inRoad) pole.scale.y = 1.65; // mast height for the arm
    g.add(pole);

    const box = new THREE.Mesh(boxGeo, boxMat);
    box.position.set(0, 3.1, 0.1);
    box.castShadow = true;
    g.add(box);
    if (inRoad) {
      // arm from pole top toward the road centre (+local direction of
      // -n, expressed in the signal group's frame), head hung at its end
      const armLen = Math.max(1.2, o.hw - 0.4);
      const localYaw = Math.atan2(-o.nx, -o.nz) - g.rotation.y;
      const arm = new THREE.Group();
      arm.rotation.y = localYaw;
      const beam = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, armLen), poleMat);
      beam.position.set(0, 5.55, armLen / 2);
      beam.castShadow = true;
      arm.add(beam);
      const brace = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, armLen * 0.72), poleMat);
      brace.position.set(0, 5.15, armLen * 0.36);
      brace.rotation.x = -0.62;
      arm.add(brace);
      const drop = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.5, 0.05), poleMat);
      drop.position.set(0, 5.3, armLen);
      arm.add(drop);
      const head = new THREE.Mesh(boxGeo, boxMat);
      head.position.set(0, 4.55, armLen);
      head.rotation.y = -localYaw;
      head.castShadow = true;
      arm.add(head);
      g.add(arm);
    }
    const detail = new THREE.Group();
    detail.position.copy(g.position);
    detail.rotation.copy(g.rotation);

    const state = hash01(idx * 7.3 + x * 0.021);
    const lit = state < 0.55 ? "green" : state < 0.92 ? "red" : "amber";
    const lamps = [
      ["red", 3.4],
      ["amber", 3.1],
      ["green", 2.8],
    ];
    for (const [name, yy] of lamps) {
      const hood = new THREE.Mesh(hoodGeo, boxMat);
      hood.position.set(0, yy + 0.13, 0.3);
      hood.rotation.x = 0.35;
      detail.add(hood);
      const lamp = new THREE.Mesh(lampGeo, lampMats[name + (lit === name ? "On" : "Off")]);
      lamp.position.set(0, yy, 0.256);
      detail.add(lamp);
    }

    if (it.crossing) {
      const pbox = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.42, 0.16), boxMat);
      pbox.position.set(0.24, 1.35, 0.06);
      pbox.castShadow = true;
      detail.add(pbox);
      const pedMat = lit === "red" ? lampMats.greenOn : lampMats.redOn;
      const ped = new THREE.Mesh(new THREE.CircleGeometry(0.07, 10), pedMat);
      ped.position.set(0.24, 1.42, 0.145);
      detail.add(ped);
    }

    const tiers = tiersFor(x, z);
    tiers.far.add(g);
    tiers.near.add(detail);
  }
  for (const c of chunkTiers.values()) {
    group.userData.addChunk(c.cx, c.cz, [
      { dist: LOD.sign, object: c.far },
      { dist: LOD.detail + 80, object: c.near },
    ]);
  }

  group.userData.count = items.length;
  return group;
}
