import * as THREE from "three";
import { clamp } from "../utils/math.js";

// Overhead power infrastructure.
//
// Towers are procedural lattice structures built from instanced beam
// segments (legs, face bracing, truss crossarms), sized from the OSM
// voltage / circuits / height tags when the pipeline provides them and
// from sensible Slovak defaults when it does not (older city.json files
// carry none of those tags). Conductors connect attachment point to
// attachment point — the bottom of each insulator string — so wires
// actually meet the crossarms, including at angle towers.

const UP = new THREE.Vector3(0, 1, 0);
const CELL = 320; // spatial chunk size (m)
const DRAW_DIST = 1700; // hide chunks beyond this
const DRAW_DIST_SQ = DRAW_DIST * DRAW_DIST;


function keyFor(x, z) {
  return `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
}

// ---------------------------------------------------------------- specs

// Voltage in kV. Pipeline stores kV already; tolerate raw volts too.
function voltageKv(v) {
  const n = Number(v) || 0;
  if (!n) return 0;
  return n > 1000 ? n / 1000 : n;
}

function specFor(p) {
  const kind = p.k === "tower" ? "tower" : p.k === "portal" ? "portal" : "pole";
  const kv = voltageKv(p.v);
  const circuits = Math.max(1, Math.min(4, Number(p.c) || (kind === "tower" ? 2 : 1)));
  let h = Number(p.h) || 0;
  if (!(h > 3)) {
    if (kind === "tower") {
      h = kv >= 380 ? 55 : kv >= 200 ? 42 : kv >= 100 ? 30 : kv >= 35 ? 24 : 28;
    } else if (kind === "portal") {
      h = kv >= 100 ? 24 : 17;
    } else {
      h = kv >= 35 ? 14 : kv >= 10 ? 11.5 : 9.5;
    }
  }
  h = clamp(h, 6, 80);
  // Insulator string length grows with voltage.
  const insLen = kind === "tower" ? clamp(0.9 + kv / 110, 1.2, 4.2) : 0.35;
  return { kind, kv, circuits, h, insLen };
}

// Attachment points in tower-local coords: x across the line, y up,
// z along the line. Ordered level-by-level so index i on one tower
// pairs with index i on the next.
function localAttachments(spec) {
  const { kind, h, circuits, insLen } = spec;
  if (kind === "tower") {
    const arm = clamp(h * 0.22, 3.4, 13); // crossarm half-width
    if (circuits >= 2) {
      // Double circuit: three levels, one phase each side.
      const out = [];
      for (const f of [0.66, 0.79, 0.92]) {
        for (const side of [-1, 1]) {
          out.push({ x: side * arm, y: h * f - insLen, z: 0, armY: h * f, side });
        }
      }
      return out;
    }
    // Single circuit, delta arrangement: two low phases, one high.
    const lowY = h * 0.76;
    const highY = h * 0.92;
    return [
      { x: -arm, y: lowY - insLen, z: 0, armY: lowY, side: -1 },
      { x: arm, y: lowY - insLen, z: 0, armY: lowY, side: 1 },
      { x: 0, y: highY - insLen, z: 0, armY: highY, side: 0 },
    ];
  }
  if (kind === "portal") {
    const y = h - 0.6;
    return [-2.4, 0, 2.4].map((x) => ({ x, y: y - insLen, z: 0, armY: y, side: Math.sign(x) }));
  }
  // Pole: three phases on one crossarm.
  const y = h - 0.7;
  const spread = spec.kv >= 10 ? 1.15 : 0.9;
  return [-spread, 0, spread].map((x) => ({ x, y: y - insLen, z: 0, armY: y, side: Math.sign(x) }));
}

// Local (x across, z along) -> world, for a pole rotated by rot where
// local +Z is the line tangent (sin rot, cos rot).
function localToWorld(p, lx, ly, lz) {
  const c = Math.cos(p.rot || 0);
  const s = Math.sin(p.rot || 0);
  return {
    x: p.x + c * lx + s * lz,
    y: p.y + ly,
    z: p.z - s * lx + c * lz,
  };
}

function worldAttachments(p) {
  return localAttachments(p.spec).map((a) => localToWorld(p, a.x, a.y, a.z));
}

// ------------------------------------------------------- segment meshes

// One InstancedMesh of unit cylinders stretched between segment ends.
// Segments: {ax,ay,az,bx,by,bz,r,shade?}
export function makeSegmentMesh(segments, mat, radialSegs, castShadow) {
  if (!segments.length) return null;
  const geo = new THREE.CylinderGeometry(1, 1, 1, radialSegs, 1, true);
  geo.translate(0, 0.5, 0); // along +Y, base at origin
  const mesh = new THREE.InstancedMesh(geo, mat, segments.length);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = false;
  const dummy = new THREE.Object3D();
  const dir = new THREE.Vector3();
  const col = new THREE.Color();
  let anyShade = false;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    dir.set(s.bx - s.ax, s.by - s.ay, s.bz - s.az);
    const len = dir.length();
    if (len < 0.01) {
      dummy.position.set(s.ax, s.ay, s.az);
      dummy.quaternion.identity();
      dummy.scale.set(0, 0, 0);
    } else {
      dir.multiplyScalar(1 / len);
      dummy.position.set(s.ax, s.ay, s.az);
      dummy.quaternion.setFromUnitVectors(UP, dir);
      dummy.scale.set(s.r, len, s.r);
    }
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    if (s.shade != null) {
      anyShade = true;
      col.setScalar(s.shade);
      mesh.setColorAt(i, col);
    }
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (anyShade && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

function makeSagSegments(a, b, sag, steps, r) {
  const out = [];
  let px = a.x, py = a.y, pz = a.z;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = a.x + (b.x - a.x) * t;
    const z = a.z + (b.z - a.z) * t;
    const y = a.y + (b.y - a.y) * t - sag * 4 * t * (1 - t);
    out.push({ ax: px, ay: py, az: pz, bx: x, by: y, bz: z, r });
    px = x; py = y; pz = z;
  }
  return out;
}

// ------------------------------------------------------------ tower kit

// Append lattice beams (world coords) + insulator/footing instances for
// one tower into the chunk collectors.
function addTower(p, beams, insulators, footings) {
  const { h } = p.spec;
  const shade = 0.88 + ((Math.abs(p.x * 12.9898 + p.z * 78.233) % 1) * 0.2);
  const beam = (ax, ay, az, bx, by, bz, r) => {
    const a = localToWorld(p, ax, ay, az);
    const b = localToWorld(p, bx, by, bz);
    beams.push({ ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z, r, shade });
  };

  const baseHalf = clamp(h * 0.11, 1.9, 5.2);
  const waistHalf = Math.max(0.55, baseHalf * 0.24);
  // Body levels: [heightFraction, halfWidth]
  const levels = [
    [0.0, baseHalf],
    [0.16, baseHalf * 0.82],
    [0.32, baseHalf * 0.64],
    [0.48, baseHalf * 0.47],
    [0.62, waistHalf * 1.25],
    [0.74, waistHalf * 1.1],
    [0.86, waistHalf],
    [0.95, waistHalf * 0.8],
  ].map(([f, w]) => ({ y: h * f, w }));
  const corners = (lv) => [
    [-lv.w, -lv.w], [lv.w, -lv.w], [lv.w, lv.w], [-lv.w, lv.w],
  ]; // [x, z]
  const legR = clamp(h * 0.006, 0.09, 0.22);
  const braceR = legR * 0.55;

  for (let i = 0; i < levels.length; i++) {
    const lv = levels[i];
    const cs = corners(lv);
    // Horizontal ring.
    if (i > 0) {
      for (let j = 0; j < 4; j++) {
        const a = cs[j];
        const b = cs[(j + 1) % 4];
        beam(a[0], lv.y, a[1], b[0], lv.y, b[1], braceR);
      }
    }
    if (i + 1 >= levels.length) break;
    const nx = levels[i + 1];
    const ns = corners(nx);
    for (let j = 0; j < 4; j++) {
      // Leg segment.
      beam(cs[j][0], lv.y, cs[j][1], ns[j][0], nx.y, ns[j][1], legR);
      // X-brace on each face.
      const k = (j + 1) % 4;
      beam(cs[j][0], lv.y, cs[j][1], ns[k][0], nx.y, ns[k][1], braceR);
      beam(cs[k][0], lv.y, cs[k][1], ns[j][0], nx.y, ns[j][1], braceR);
    }
  }

  // Peak above the top level, carrying the earth wire.
  const top = levels[levels.length - 1];
  for (const [cx, cz] of corners(top)) {
    beam(cx, top.y, cz, 0, h, 0, braceR);
  }

  // Crossarm trusses at each attachment level.
  const attach = localAttachments(p.spec);
  const armLevels = [...new Set(attach.map((a) => a.armY))];
  const armHalf = Math.max(...attach.map((a) => Math.abs(a.x)), 1);
  for (const armY of armLevels) {
    const sides = attach.filter((a) => a.armY === armY).map((a) => a.side);
    for (const side of sides) {
      if (side === 0) continue;
      const tipX = side * armHalf;
      const depth = 0.42; // half-depth of the arm truss at the body
      // Two truss planes (z = +/-depth at body, meeting at the tip):
      // top chord, bottom chord, and web diagonals between them.
      for (const dz of [-depth, depth]) {
        beam(0, armY + 0.85, dz, tipX, armY, 0, braceR * 1.15); // top chord
        beam(0, armY - 1.7, dz, tipX, armY - 0.15, 0, braceR * 1.15); // bottom chord
        const webs = 3;
        for (let wI = 1; wI <= webs; wI++) {
          const t = wI / (webs + 1);
          const x = tipX * t;
          const z = dz * (1 - t);
          const yTop = armY + 0.85 * (1 - t);
          const yBot = armY - 1.7 + 1.55 * t;
          beam(x, yBot, z, x, yTop, z, braceR); // vertical web
          const t2 = (wI - 1) / (webs + 1);
          beam(tipX * t2, armY - 1.7 + 1.55 * t2, dz * (1 - t2), x, yTop, z, braceR);
        }
      }
      // Cross ties between the two planes.
      for (const t of [0.33, 0.66]) {
        const x = tipX * t;
        const z = depth * (1 - t);
        const y = armY + 0.85 * (1 - t);
        beam(x, y, -z, x, y, z, braceR);
      }
    }
    if (sides.includes(0)) {
      // Centre phase hangs from the peak structure.
      beam(0, armY + 0.6, -0.4, 0, armY + 0.6, 0.4, braceR);
    }
  }

  // Insulator strings: arm tip down to the wire attachment point.
  for (const a of attach) {
    const topW = localToWorld(p, a.x, a.armY, 0);
    insulators.push({
      x: topW.x, y: topW.y, z: topW.z,
      len: p.spec.insLen,
      r: clamp(0.07 + p.spec.kv / 1600, 0.08, 0.2),
    });
  }

  // Concrete footings under the four legs.
  for (const [cx, cz] of corners(levels[0])) {
    const w = localToWorld(p, cx, 0, cz);
    footings.push({
      x: w.x, y: p.y + 0.25, z: w.z, rot: p.rot || 0,
      s: clamp(baseHalf * 0.42, 0.8, 1.9),
    });
  }
}

function addPortal(p, beams, insulators, legs) {
  const { h } = p.spec;
  const shade = 0.9;
  const beam = (ax, ay, az, bx, by, bz, r) => {
    const a = localToWorld(p, ax, ay, az);
    const b = localToWorld(p, bx, by, bz);
    beams.push({ ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z, r, shade });
  };
  const legX = 2.6;
  for (const side of [-1, 1]) {
    const base = localToWorld(p, side * legX, 0, 0);
    legs.push({ x: base.x, y: p.y, z: base.z, h, r: 0.24 });
    // Diagonal stay from leg top toward centre base.
    beam(side * legX, h - 0.4, 0, side * 0.6, h * 0.45, 0, 0.07);
  }
  // Trussed crossbeam.
  const y = h - 0.6;
  beam(-legX - 0.5, y + 0.55, 0, legX + 0.5, y + 0.55, 0, 0.09);
  beam(-legX - 0.5, y - 0.55, 0, legX + 0.5, y - 0.55, 0, 0.09);
  for (let i = 0; i <= 6; i++) {
    const x = -legX - 0.5 + (i / 6) * (legX * 2 + 1);
    beam(x, y - 0.55, 0, x, y + 0.55, 0, 0.055);
    if (i < 6) {
      const x2 = -legX - 0.5 + ((i + 1) / 6) * (legX * 2 + 1);
      beam(x, y - 0.55, 0, x2, y + 0.55, 0, 0.055);
    }
  }
  for (const a of localAttachments(p.spec)) {
    const topW = localToWorld(p, a.x, a.armY, 0);
    insulators.push({ x: topW.x, y: topW.y, z: topW.z, len: p.spec.insLen, r: 0.09 });
  }
}

function addPole(p, beams, insulators, poleBodies, crossarms) {
  const { h } = p.spec;
  const concrete = /concrete/i.test(p.m || "") || p.spec.kv >= 10;
  poleBodies.push({
    x: p.x, y: p.y, z: p.z, h,
    r: concrete ? 0.21 : 0.17,
    concrete,
  });
  const attach = localAttachments(p.spec);
  const armY = attach[0].armY + 0.12;
  const armHalf = Math.max(...attach.map((a) => Math.abs(a.x))) + 0.35;
  crossarms.push({ x: p.x, y: p.y + armY, z: p.z, rot: p.rot || 0, len: armHalf * 2 });
  // Diagonal braces from pole to crossarm.
  for (const side of [-1, 1]) {
    const a = localToWorld(p, 0, armY - 1.15, 0);
    const b = localToWorld(p, side * (armHalf - 0.25), armY, 0);
    beams.push({ ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z, r: 0.035, shade: 0.85 });
  }
  for (const a of attach) {
    const topW = localToWorld(p, a.x, a.armY + 0.12, 0);
    insulators.push({ x: topW.x, y: topW.y, z: topW.z, len: 0.47, r: 0.055 });
  }
  // Pole-top pin for the centre phase is covered by its insulator;
  // add a small earth/peak pin so the silhouette isn't flat.
  const peak = localToWorld(p, 0, h, 0);
  beams.push({
    ax: p.x, ay: p.y + h - 0.55, az: p.z,
    bx: peak.x, by: peak.y, bz: peak.z, r: 0.045, shade: 0.85,
  });
}

// ---------------------------------------------------------------- build

export function buildPowerLines(city, terrain) {
  const poles = (city.powerPoles || []).map((p) => ({ ...p }));
  const lines = (city.powerLines || []).filter(
    // Underground cables are not overhead lines. Older data has no
    // location tag; the pipeline now drops non-overhead cables, and
    // this guard covers data that carries the tag.
    (l) => l.k !== "cable" || l.loc === "overhead",
  );
  if (!poles.length && !lines.length) return null;

  const group = new THREE.Group();
  group.name = "power-lines";

  // Poles/towers mapped in a carriageway move beside the road: centre
  // pushed to road edge + footprint clearance (tower base half-width,
  // portal leg spread, pole radius). Line vertices snap to the moved
  // pole below, so conductors follow.
  {
    const classes = city.meta?.roadClasses || [];
    const PATH = new Set(["footway", "path", "cycleway", "steps", "pedestrian", "track"]);
    const CELL_R = 32;
    const grid = new Map();
    for (const r of city.roads || []) {
      if (r.b > 0 || r.tu) continue;
      const cls = classes[r.k];
      if (!cls || PATH.has(cls.name)) continue;
      const hw = (r.w || cls.width || 3) / 2;
      const rp = r.p || [];
      for (let i = 0; i + 3 < rp.length; i += 2) {
        const seg = { ax: rp[i], az: rp[i + 1], bx: rp[i + 2], bz: rp[i + 3], hw };
        const pad = hw + 8;
        const i0 = Math.floor((Math.min(seg.ax, seg.bx) - pad) / CELL_R);
        const i1 = Math.floor((Math.max(seg.ax, seg.bx) + pad) / CELL_R);
        const j0 = Math.floor((Math.min(seg.az, seg.bz) - pad) / CELL_R);
        const j1 = Math.floor((Math.max(seg.az, seg.bz) + pad) / CELL_R);
        for (let j = j0; j <= j1; j++)
          for (let i = i0; i <= i1; i++) {
            const k = i + "," + j;
            let a = grid.get(k);
            if (!a) grid.set(k, (a = []));
            a.push(seg);
          }
      }
    }
    for (const p of poles) {
      const spec = specFor(p);
      const clear = spec.kind === "tower"
        ? clamp(spec.h * 0.11, 1.9, 5.2) + 0.8
        : spec.kind === "portal" ? 3.4 : 0.8;
      const arr = grid.get(
        Math.floor(p.x / CELL_R) + "," + Math.floor(p.z / CELL_R),
      );
      if (!arr) continue;
      let best = null;
      for (const s of arr) {
        const dx = s.bx - s.ax, dz = s.bz - s.az;
        const l2 = dx * dx + dz * dz || 1e-9;
        let t = ((p.x - s.ax) * dx + (p.z - s.az) * dz) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = s.ax + dx * t, pz = s.az + dz * t;
        const ex = p.x - px, ez = p.z - pz;
        const d2 = ex * ex + ez * ez;
        if (!best || d2 < best.d2) best = { s, px, pz, d2, dx, dz };
      }
      if (!best) continue;
      const dist = Math.sqrt(best.d2);
      const need = best.s.hw + clear;
      if (dist >= need) continue;
      let nx, nz;
      if (dist > 0.05) {
        nx = (p.x - best.px) / dist;
        nz = (p.z - best.pz) / dist;
      } else {
        const len = Math.hypot(best.dx, best.dz) || 1;
        nx = -best.dz / len;
        nz = best.dx / len;
      }
      p.x = best.px + nx * need;
      p.z = best.pz + nz * need;
    }
  }

  for (const p of poles) p.y = terrain.heightAt(p.x, p.z);

  // Spatial index for snapping line vertices to pole/tower nodes.
  const GRID = 6;
  const poleGrid = new Map();
  for (const p of poles) {
    const k = `${Math.floor(p.x / GRID)},${Math.floor(p.z / GRID)}`;
    let a = poleGrid.get(k);
    if (!a) poleGrid.set(k, (a = []));
    a.push(p);
  }
  const findPole = (x, z) => {
    const cx = Math.floor(x / GRID);
    const cz = Math.floor(z / GRID);
    let best = null;
    let bestD2 = 3.2 * 3.2;
    for (let j = cz - 1; j <= cz + 1; j++) {
      for (let i = cx - 1; i <= cx + 1; i++) {
        const arr = poleGrid.get(`${i},${j}`);
        if (!arr) continue;
        for (const p of arr) {
          const dx = p.x - x;
          const dz = p.z - z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            best = p;
          }
        }
      }
    }
    return best;
  };

  // Orientation + electrical metadata from the lines through each node.
  // Tangent directions are averaged as undirected axes (doubled angle),
  // weighted toward major lines, so angle towers get the bisector of
  // their incoming/outgoing spans instead of whichever line came first.
  for (const line of lines) {
    const pts = line.p;
    if (!pts || pts.length < 4) continue;
    const weight = line.k === "line" ? 3 : 1;
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const p = findPole(pts[i], pts[i + 1]);
      if (!p) continue;
      const i0 = Math.max(0, i - 2);
      const i1 = Math.min(pts.length - 2, i + 2);
      const dx = pts[i1] - pts[i0];
      const dz = pts[i1 + 1] - pts[i0 + 1];
      if (Math.hypot(dx, dz) > 0.01) {
        const theta = Math.atan2(dx, dz);
        p._ax = (p._ax || 0) + Math.cos(2 * theta) * weight;
        p._az = (p._az || 0) + Math.sin(2 * theta) * weight;
      }
      const kv = voltageKv(line.v);
      if (kv > voltageKv(p.v)) p.v = kv;
      const circuits = Number(line.c) || 0;
      if (circuits > (Number(p.c) || 0)) p.c = circuits;
    }
  }
  for (const p of poles) {
    if (p._ax || p._az) {
      p.rot = 0.5 * Math.atan2(p._az, p._ax);
      // Canonical hemisphere so left/right phase order is consistent
      // between neighbouring towers (otherwise conductors cross).
      if (Math.sin(p.rot) < 0 || (Math.abs(Math.sin(p.rot)) < 1e-6 && Math.cos(p.rot) < 0)) {
        p.rot += Math.PI;
      }
    } else {
      p.rot = 0;
    }
    delete p._ax;
    delete p._az;
    p.spec = specFor(p);
    p.attach = worldAttachments(p);
  }

  // Attachment set for a line vertex: the node's own attachments when
  // snapped, otherwise a synthesised set matching the other end.
  const synthAttach = (x, z, line, spanDir, countHint) => {
    const isMajor = line.k === "line";
    const fake = {
      x, z, y: terrain.heightAt(x, z),
      rot: Math.atan2(spanDir.dx, spanDir.dz),
      k: isMajor ? "tower" : "pole",
      v: line.v, c: line.c,
    };
    fake.spec = specFor(fake);
    let pts = worldAttachments(fake);
    if (countHint && pts.length !== countHint) {
      // Match the far end's conductor count with a simple fan at the
      // synthesised height so pairing stays 1:1.
      const y = Math.max(...pts.map((q) => q.y));
      const spread = isMajor ? clamp(fake.spec.h * 0.22, 3.4, 13) : 1.0;
      pts = [];
      for (let i = 0; i < countHint; i++) {
        const t = countHint === 1 ? 0 : (i / (countHint - 1)) * 2 - 1;
        pts.push(localToWorld(fake, t * spread, y - fake.y, 0));
      }
    }
    return pts;
  };

  // ---- conductors
  const minorSegs = [];
  const majorSegs = [];
  for (const line of lines) {
    const pts = line.p;
    if (!pts || pts.length < 4) continue;
    const isMajor = line.k === "line";
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax0 = pts[i], az0 = pts[i + 1];
      const bx0 = pts[i + 2], bz0 = pts[i + 3];
      const span = Math.hypot(bx0 - ax0, bz0 - az0);
      if (span < 1) continue;
      const dir = { dx: (bx0 - ax0) / span, dz: (bz0 - az0) / span };
      const poleA = findPole(ax0, az0);
      const poleB = findPole(bx0, bz0);
      let attachA = poleA ? poleA.attach : null;
      let attachB = poleB ? poleB.attach : null;
      if (!attachA) attachA = synthAttach(ax0, az0, line, dir, attachB?.length);
      if (!attachB) attachB = synthAttach(bx0, bz0, line, dir, attachA.length);
      const n = Math.min(attachA.length, attachB.length);
      const sag = isMajor
        ? clamp(span * 0.02, 0.35, 4.2)
        : clamp(span * 0.016, 0.15, 1.3);
      const steps = clamp(Math.ceil(span / 22), 2, 10);
      const r = isMajor ? 0.055 : 0.038;
      for (let j = 0; j < n; j++) {
        const segs = makeSagSegments(attachA[j], attachB[j], sag, steps, r);
        (isMajor ? majorSegs : minorSegs).push(...segs);
      }
      // Earth wire between tower peaks.
      if (poleA?.spec.kind === "tower" && poleB?.spec.kind === "tower") {
        const a = { x: poleA.x, y: poleA.y + poleA.spec.h, z: poleA.z };
        const b = { x: poleB.x, y: poleB.y + poleB.spec.h, z: poleB.z };
        majorSegs.push(...makeSagSegments(a, b, sag * 0.8, steps, 0.04));
      }
    }
  }

  // ---- chunk collectors
  const chunks = new Map();
  const getChunk = (x, z) => {
    const k = keyFor(x, z);
    let c = chunks.get(k);
    if (!c) {
      c = {
        x: (Math.floor(x / CELL) + 0.5) * CELL,
        z: (Math.floor(z / CELL) + 0.5) * CELL,
        beams: [], insulators: [], footings: [],
        poleBodies: [], crossarms: [], portalLegs: [],
        minor: [], major: [],
      };
      chunks.set(k, c);
    }
    return c;
  };

  for (const p of poles) {
    const c = getChunk(p.x, p.z);
    if (p.spec.kind === "tower") addTower(p, c.beams, c.insulators, c.footings);
    else if (p.spec.kind === "portal") addPortal(p, c.beams, c.insulators, c.portalLegs);
    else addPole(p, c.beams, c.insulators, c.poleBodies, c.crossarms);
  }
  const seenSeg = new Set();
  const pushSeg = (s, kind) => {
    const k = [s.ax, s.ay, s.az, s.bx, s.by, s.bz].map((v) => Math.round(v * 4)).join(",");
    if (seenSeg.has(k)) return;
    seenSeg.add(k);
    getChunk((s.ax + s.bx) / 2, (s.az + s.bz) / 2)[kind].push(s);
  };
  for (const s of minorSegs) pushSeg(s, "minor");
  for (const s of majorSegs) pushSeg(s, "major");

  // ---- materials (shared across chunks)
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x9aa0a5, roughness: 0.52, metalness: 0.62,
  });
  const insulatorMat = new THREE.MeshStandardMaterial({
    color: 0x4d5a5e, roughness: 0.35, metalness: 0.1,
  });
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0xa9a49b, roughness: 0.95, metalness: 0.0,
  });
  const woodMat = new THREE.MeshStandardMaterial({
    color: 0x77644e, roughness: 0.95, metalness: 0.0,
  });
  const poleConcreteMat = new THREE.MeshStandardMaterial({
    color: 0x9d9a92, roughness: 0.9, metalness: 0.02,
  });
  const wireMatMinor = new THREE.MeshStandardMaterial({
    color: 0x353535, roughness: 0.45, metalness: 0.7,
  });
  const wireMatMajor = new THREE.MeshStandardMaterial({
    color: 0x2b2b2b, roughness: 0.4, metalness: 0.75,
  });

  const dummy = new THREE.Object3D();
  const instanced = (geo, mat, items, place, castShadow = true) => {
    if (!items.length) return null;
    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    for (let i = 0; i < items.length; i++) {
      place(dummy, items[i]);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    return mesh;
  };

  const chunkGroups = [];
  for (const c of chunks.values()) {
    const g = new THREE.Group();

    const beams = makeSegmentMesh(c.beams, steelMat, 5, true);
    if (beams) g.add(beams);

    // Insulators hang downward from their top point; a slightly
    // ribbed look comes free from the low radial segment count.
    const insGeo = new THREE.CylinderGeometry(1, 0.82, 1, 7, 3);
    insGeo.translate(0, -0.5, 0);
    const insulators = instanced(insGeo, insulatorMat, c.insulators, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.quaternion.identity();
      d.scale.set(it.r, it.len, it.r);
    }, false);
    if (insulators) g.add(insulators);

    const footGeo = new THREE.BoxGeometry(1, 0.55, 1);
    const footings = instanced(footGeo, concreteMat, c.footings, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0, it.rot, 0);
      d.scale.set(it.s, 1, it.s);
    });
    if (footings) g.add(footings);

    // Pole bodies, split by material.
    const poleGeo = new THREE.CylinderGeometry(0.72, 1, 1, 7);
    poleGeo.translate(0, 0.5, 0);
    for (const [list, mat] of [
      [c.poleBodies.filter((b) => b.concrete), poleConcreteMat],
      [c.poleBodies.filter((b) => !b.concrete), woodMat],
    ]) {
      const mesh = instanced(poleGeo, mat, list, (d, it) => {
        d.position.set(it.x, it.y - 0.4, it.z);
        d.quaternion.identity();
        d.scale.set(it.r, it.h + 0.4, it.r);
      });
      if (mesh) g.add(mesh);
    }

    const portalLegGeo = new THREE.CylinderGeometry(0.8, 1, 1, 8);
    portalLegGeo.translate(0, 0.5, 0);
    const portalLegs = instanced(portalLegGeo, steelMat, c.portalLegs, (d, it) => {
      d.position.set(it.x, it.y - 0.3, it.z);
      d.quaternion.identity();
      d.scale.set(it.r, it.h + 0.3, it.r);
    });
    if (portalLegs) g.add(portalLegs);

    const armGeo = new THREE.BoxGeometry(1, 0.13, 0.16);
    const crossarms = instanced(armGeo, woodMat, c.crossarms, (d, it) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(0, it.rot, 0);
      d.scale.set(it.len, 1, 1);
    });
    if (crossarms) g.add(crossarms);

    const minorMesh = makeSegmentMesh(c.minor, wireMatMinor, 5, false);
    if (minorMesh) g.add(minorMesh);
    const majorMesh = makeSegmentMesh(c.major, wireMatMajor, 5, false);
    if (majorMesh) g.add(majorMesh);

    if (!g.children.length) continue;
    g.userData.cx = c.x;
    g.userData.cz = c.z;
    group.add(g);
    chunkGroups.push(g);
  }

  let lastCamX = Infinity;
  let lastCamZ = Infinity;
  group.userData.update = (camPos) => {
    if (!camPos) return;
    const mdx = camPos.x - lastCamX;
    const mdz = camPos.z - lastCamZ;
    if (mdx * mdx + mdz * mdz < 36) return;
    lastCamX = camPos.x;
    lastCamZ = camPos.z;
    for (const g of chunkGroups) {
      const dx = g.userData.cx - camPos.x;
      const dz = g.userData.cz - camPos.z;
      const limit = g.visible ? DRAW_DIST_SQ * 1.21 : DRAW_DIST_SQ;
      g.visible = dx * dx + dz * dz <= limit;
    }
  };
  group.userData.chunkCount = chunkGroups.length;

  return group;
}
