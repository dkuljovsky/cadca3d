// Assembles the road, path, rail, bridge, embankment, and tunnel meshes for the city.

import * as THREE from "three";
import {
  makeRoadTexture,
  makeRoadBump,
  makeCobbleMaps,
  makeUnpavedRoadMaps,
  makePathTexture,
  makePathBump,
  makeBallastMaps,
} from "../textures/index.js";
import {
  PATH_CLASSES,
  MAJOR_CLASSES,
  subdivideFlat,
  addSteps,
  addRibbon,
} from "./ribbons.js";
import { narrowRoadClass, roadLanesOf, roadWidthOf } from "./roadWidth.js";
import { computeElevatedLevels } from "./corridor.js";
import { bridgeDecks, addBridgeStructure } from "./bridges.js";
import { addDeckSegments, makeRoadSurfaceAt } from "./decks.js";
import { buildTunnels } from "./tunnels.js";
import { createTimeSlicer } from "../coop.js";
import { makeLodGroup, addChunkedGeometry, LOD } from "../nature/lod.js";

// ------------------------------------------------------------------ assembly

/**
 * Subdivided road/rail ways and the one vertical bridge-deck solve for the whole network. Exposed so
 * the road design pass (design.js) can read the deck heights before the terrain is graded, and
 * buildRoads() then reuses exactly the same decks.
 */
export async function prepareBridgeDecks(city, terrain) {
  const slice = createTimeSlicer();
  const classes = city.meta.roadClasses;
  // Subdivide long segments so ground ribbons follow the terrain closely.
  // (Endpoints stay bit-identical, so bridge chain detection still matches.)
  const roadWays = new Array(city.roads.length);
  for (let i = 0; i < city.roads.length; i++) {
    await slice();
    const r = city.roads[i];
    const p = subdivideFlat(r.p, 5);
    const nodeByXY = new Map();
    if (r.nd) for (let j = 0; j + 1 < r.p.length; j += 2)
      if (r.nd[j / 2] != null)
        nodeByXY.set(Math.round(r.p[j] * 10) + "," + Math.round(r.p[j + 1] * 10), r.nd[j / 2]);
    const nd = r.nd ? p.reduce((ids, value, j) => {
      if ((j & 1) === 0) ids.push(nodeByXY.get(Math.round(value * 10) + "," + Math.round(p[j + 1] * 10)) ?? null);
      return ids;
    }, []) : undefined;
    roadWays[i] = {
      ...r,
      p,
      ...(nd ? { nd } : {}),
      isSteps: classes[r.k]?.name === "steps",
    };
  }
  const railWays = new Array(city.rails.length);
  for (let i = 0; i < city.rails.length; i++) {
    await slice();
    const r = city.rails[i];
    railWays[i] = { ...r, p: subdivideFlat(r.p, 6) };
  }

  // ---- vehicle roads & paths
  const roadKind = (r) => {
    const n = classes[r.k].name;
    return PATH_CLASSES.has(n)
      ? "path"
      : MAJOR_CLASSES.has(n)
        ? "major"
        : "minor";
  };
  // Uniform base heights so connecting roads/paths don't "jump" at class boundaries.
  const roadBaseY = (r) => (PATH_CLASSES.has(classes[r.k].name) ? 0.16 : 0.2);
  // One vertical solve for roads AND rails together, so decks over/under each other separate properly.
  const nRoad = roadWays.length;
  const decks = await bridgeDecks(
    roadWays.concat(railWays),
    (i) => (i < nRoad ? roadKind(roadWays[i]) : "rail"),
    (i) => (i < nRoad ? roadBaseY(roadWays[i]) : 0.17),
    terrain,
    (i) =>
      i < nRoad
        ? roadWidthOf(roadWays[i], classes[roadWays[i].k], classes) / 2
        : 2.45,
  );
  return { roadWays, railWays, decks, nRoad, roadKind, roadBaseY };
}

export async function buildRoads(city, terrain, anisotropy = 8, pre = null) {
  const slice = createTimeSlicer();
  // Building footprints: paths mapped through buildings (indoor mall
  // corridors etc.) must not draw a ribbon over/through the building.
  const bldGrid = new Map();
  for (const b of city.buildings || []) {
    const p = b.p;
    if (!p || p.length < 6) continue;
    let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] < minX) minX = p[i]; if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minZ) minZ = p[i + 1]; if (p[i + 1] > maxZ) maxZ = p[i + 1];
    }
    const rec = { p, minX, maxX, minZ, maxZ };
    for (let gx = Math.floor(minX / 100); gx <= Math.floor(maxX / 100); gx++)
      for (let gz = Math.floor(minZ / 100); gz <= Math.floor(maxZ / 100); gz++) {
        const key = gx + "," + gz;
        if (!bldGrid.has(key)) bldGrid.set(key, []);
        bldGrid.get(key).push(rec);
      }
  }
  const insideBuilding = (x, z) => {
    const cx = Math.floor(x / 100), cz = Math.floor(z / 100);
    for (let gx = cx - 1; gx <= cx + 1; gx++)
      for (let gz = cz - 1; gz <= cz + 1; gz++) {
        const arr = bldGrid.get(gx + "," + gz);
        if (!arr) continue;
        for (const b of arr) {
          if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
          let inside = false;
          const p = b.p, n = p.length / 2;
          for (let i = 0, j = n - 1; i < n; j = i++) {
            const xi = p[i * 2], zi = p[i * 2 + 1], xj = p[j * 2], zj = p[j * 2 + 1];
            if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
          }
          if (inside) return true;
        }
      }
    return false;
  };
  // vehicle roads are bucketed by surface + painted markings (see below)
  const roadBuckets = new Map();
  const roadBucket = (surface, marking) => {
    const key = surface + ":" + marking;
    let b = roadBuckets.get(key);
    if (!b)
      roadBuckets.set(
        key,
        (b = { pos: [], uv: [], idx: [], surface, marking }),
      );
    return b;
  };
  const paths = { pos: [], uv: [], idx: [] };
  // tracks split by OSM tracktype: grade2 = gravel, grade3/4 = dirt,
  // grade5 = soft/overgrown
  const pathGravel = { pos: [], uv: [], idx: [] };
  const pathDirt = { pos: [], uv: [], idx: [] };
  const pathSoft = { pos: [], uv: [], idx: [] };
  const pathCobble = { pos: [], uv: [], idx: [] }; // pedestrian ways: square setts
  const ballast = { pos: [], uv: [], idx: [] };
  const steel = { pos: [], uv: [], idx: [] };
  const concrete = { pos: [], idx: [] };
  const skirt = { pos: [], uv: [], idx: [], col: [] }; // roads/rails: terrain-colored
  const skirtPath = { pos: [], uv: [], idx: [] };
  const skirtPathGravel = { pos: [], uv: [], idx: [] };
  const skirtPathDirt = { pos: [], uv: [], idx: [] };
  const skirtPathSoft = { pos: [], uv: [], idx: [] };
  const skirtPathCobble = { pos: [], uv: [], idx: [] };
  const deckSegs = [];
  const groundSegs = [];
  const classes = city.meta.roadClasses;

  // One width for everything that has to know how wide a road really renders:
  // lanes (when tagged) drive it, wider lanes plus shoulders on major roads,
  // residential/unclassified/service default to a single lane. A single lane
  // there is still a street, never narrower than half a 2-lane primary ribbon.
  const narrowClass = narrowRoadClass;
  const roadLanes = roadLanesOf;
  const roadWidth = roadWidthOf;

  const { roadWays, railWays, decks, nRoad, roadKind, roadBaseY } =
    pre || (await prepareBridgeDecks(city, terrain));
  const serviceBuckets = new Map(); // marking -> buffer (service roads keep their own offset/order)
  const serviceBucket = (marking) => {
    let b = serviceBuckets.get(marking);
    if (!b)
      serviceBuckets.set(marking, (b = { pos: [], uv: [], idx: [], marking }));
    return b;
  };

  // ---- bridge deck index (built before the geometry loop so parapets can be
  // suppressed while building): a parapet that crosses another bridge's
  // roadway at deck level is skipped, otherwise joined bridges show crossing
  // walls.
  const DECK_CELL = 24;
  const deckGrid = new Map();
  const addDeckSeg = (ax, az, bx, bz, ya, yb, hw, layer = 0) => {
    const pad = hw + 2;
    const i0 = Math.floor((Math.min(ax, bx) - pad) / DECK_CELL),
      i1 = Math.floor((Math.max(ax, bx) + pad) / DECK_CELL);
    const j0 = Math.floor((Math.min(az, bz) - pad) / DECK_CELL),
      j1 = Math.floor((Math.max(az, bz) + pad) / DECK_CELL);
    const seg = { ax, az, bx, bz, ya, yb, hw, layer };
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const key = i + "," + j;
        let arr = deckGrid.get(key);
        if (!arr) deckGrid.set(key, (arr = []));
        arr.push(seg);
      }
  };
  let deckIdx = 0;
  for (const [di, bd] of decks) {
    if ((deckIdx++ & 15) === 0) await slice();
    const w = di < nRoad ? roadWays[di] : railWays[di - nRoad];
    const hw = di < nRoad ? (w.w || classes[w.k].width) / 2 + 0.35 : 2.45;
    for (let i = 0; i < bd.deck.length - 1; i++)
      addDeckSeg(
        w.p[i * 2],
        w.p[i * 2 + 1],
        w.p[(i + 1) * 2],
        w.p[(i + 1) * 2 + 1],
        bd.deck[i],
        bd.deck[i + 1],
        hw,
        w.b || 0,
      );
  }
  // true when (x, z) is well inside a bridge roadway at height y
  const bridgeInterior = (x, z, y) => {
    const arr = deckGrid.get(
      Math.floor(x / DECK_CELL) + "," + Math.floor(z / DECK_CELL),
    );
    if (!arr) return false;
    for (const s of arr) {
      const lo = Math.min(s.ya, s.yb),
        hi = Math.max(s.ya, s.yb);
      if (y < lo - 1.8 || y > hi + 1.8) continue;
      const dx = s.bx - s.ax,
        dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - s.ax) * dx + (z - s.az) * dz) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = x - (s.ax + dx * t),
        ez = z - (s.az + dz * t);
      // interior only: a parapet along its own edge sits at ~hw
      if (ex * ex + ez * ez < (s.hw - 1.0) * (s.hw - 1.0)) return true;
    }
    return false;
  };

  // Nearest bridge deck edge to (x,z): signed distance from the deck
  // edge (negative = over the roadway) + deck height there. Lets fence
  // placement tell a wall ON the deck edge from one on the ground
  // beside/under the bridge, which proximity alone cannot.
  const deckEdgeAt = (x, z, maxLayer = Infinity) => {
    const arr = deckGrid.get(
      Math.floor(x / DECK_CELL) + "," + Math.floor(z / DECK_CELL),
    );
    if (!arr) return null;
    let best = null;
    for (const s of arr) {
      if ((s.layer || 0) > maxLayer) continue;
      const dx = s.bx - s.ax, dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - s.ax) * dx + (z - s.az) * dz) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = x - (s.ax + dx * t), ez = z - (s.az + dz * t);
      const dist = Math.hypot(ex, ez);
      const edge = dist - s.hw;
      if (edge > 6) continue;
      if (!best || Math.abs(edge) < Math.abs(best.edge))
        best = { edge, y: s.ya + (s.yb - s.ya) * t };
    }
    return best;
  };

  // ---- corridor levels for elevated roads (see corridor.js)
  const elevatedLevel = computeElevatedLevels(
    roadWays,
    classes,
    decks,
    terrain,
  );

  // ---- road segment index: used to push footways out of roads and to keep
  // bridge piers from standing in another road's surface
  const SEG_CELL = 32;
  const segGrid = new Map();
  for (let wi = 0; wi < roadWays.length; wi++) {
    if ((wi & 15) === 0) await slice();
    const r = roadWays[wi];
    const cls = classes[r.k];
    if (!cls || r.tu) continue;
    const isPath = PATH_CLASSES.has(cls.name);
    const hw = roadWidth(r, cls, classes) / 2;
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      const ax = r.p[i],
        az = r.p[i + 1],
        bx = r.p[i + 2],
        bz = r.p[i + 3];
      const pad = hw + 4;
      const i0 = Math.floor((Math.min(ax, bx) - pad) / SEG_CELL),
        i1 = Math.floor((Math.max(ax, bx) + pad) / SEG_CELL);
      const j0 = Math.floor((Math.min(az, bz) - pad) / SEG_CELL),
        j1 = Math.floor((Math.max(az, bz) + pad) / SEG_CELL);
      const seg = { ax, az, bx, bz, hw, wi, isPath, lv: r.b > 0 ? 1 : 0, first: i === 0, last: i + 4 >= r.p.length };
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const key = i + "," + j;
          let arr = segGrid.get(key);
          if (!arr) segGrid.set(key, (arr = []));
          arr.push(seg);
        }
    }
  }
  // Railways join the same index so bridge piers stay out of the track corridor
  // too. `isRail` keeps the road-only queries (sidewalk offsets, skirt/end
  // trimming, carriageway tests) from treating rails as carriageways.
  for (let wi = 0; wi < railWays.length; wi++) {
    if ((wi & 15) === 0) await slice();
    const r = railWays[wi];
    if (r.tu) continue;
    const hw = 2.45;
    const wiKey = nRoad + wi;
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      const ax = r.p[i],
        az = r.p[i + 1],
        bx = r.p[i + 2],
        bz = r.p[i + 3];
      const pad = hw + 4;
      const i0 = Math.floor((Math.min(ax, bx) - pad) / SEG_CELL),
        i1 = Math.floor((Math.max(ax, bx) + pad) / SEG_CELL);
      const j0 = Math.floor((Math.min(az, bz) - pad) / SEG_CELL),
        j1 = Math.floor((Math.max(az, bz) + pad) / SEG_CELL);
      const seg = {
        ax, az, bx, bz, hw, wi: wiKey, isPath: false, isRail: true,
        lv: r.b > 0 ? 1 : 0,
        first: i === 0,
        last: i + 4 >= r.p.length,
      };
      for (let j = j0; j <= j1; j++)
        for (let i2 = i0; i2 <= i1; i2++) {
          const key = i2 + "," + j;
          let arr = segGrid.get(key);
          if (!arr) segGrid.set(key, (arr = []));
          arr.push(seg);
        }
    }
  }
  // One-way carriageways that start/end on a two-way road (a dual carriageway splitting into two one-way
  // bridges, say): each one meets the two-way road in ITS lane (right-hand traffic), not on the centre line.
  // Only the drawn geometry moves; the vertex count and the shared node stay untouched.
  const nodeKey = (x, z) => Math.round(x * 10) + "," + Math.round(z * 10);
  const twoWayAt = new Map(); // node -> widest two-way carriageway ending/passing there
  for (let wi = 0; wi < roadWays.length; wi++) {
    const r = roadWays[wi], cls = classes[r.k];
    if (!cls || r.tu || r.ow || PATH_CLASSES.has(cls.name)) continue;
    const w2 = roadWidth(r, cls, classes), p = r.p;
    for (const [x, z] of [[p[0], p[1]], [p[p.length - 2], p[p.length - 1]]]) {
      const k = nodeKey(x, z);
      if (!(twoWayAt.get(k) >= w2)) twoWayAt.set(k, w2);
    }
  }
  const laneAlignedP = (r, width) => {
    if (!r.ow || r.p.length < 6) return r.p;
    const p = r.p, n = p.length / 2, rev = r.ow < 0;
    const q = Array.from(p);
    let any = false;
    for (const atEnd of [false, true]) {
      const e = atEnd ? n - 1 : 0;
      const w2 = twoWayAt.get(nodeKey(p[e * 2], p[e * 2 + 1]));
      if (!(w2 > width + 0.6)) continue;
      const off = Math.min(6, (w2 - width) / 2);
      // heading of travel at this end
      const i0 = atEnd ? n - 2 : 0, i1 = atEnd ? n - 1 : 1;
      let hx = p[i1 * 2] - p[i0 * 2], hz = p[i1 * 2 + 1] - p[i0 * 2 + 1];
      if (rev) { hx = -hx; hz = -hz; }
      const hl = Math.hypot(hx, hz) || 1;
      const rx = -hz / hl, rz = hx / hl; // right of the direction of travel (x east, z south)
      let L = 0; for (let k = 1; k < n; k++) L += Math.hypot(p[k * 2] - p[k * 2 - 2], p[k * 2 + 1] - p[k * 2 - 1]);
      const T = Math.min(30, L * 0.6);
      let sAcc = 0;
      for (let k = 0; k < n; k++) {
        const kk = atEnd ? n - 1 - k : k;
        if (k) sAcc += Math.hypot(p[kk * 2] - p[(atEnd ? kk + 1 : kk - 1) * 2], p[kk * 2 + 1] - p[(atEnd ? kk + 1 : kk - 1) * 2 + 1]);
        if (sAcc >= T) break;
        const u = 1 - sAcc / T, f = u * u * (3 - 2 * u);
        q[kk * 2] += rx * off * f; q[kk * 2 + 1] += rz * off * f;
        any = true;
      }
    }
    return any ? q : r.p;
  };
  // Embankment skirts must not run across another road: true when (x, z) lies on a ground carriageway
  // that the skirt's own top edge (tx, tz) is not already part of / beside.
  skirt.block = (x, z, tx, tz) => {
    const arr = segGrid.get(Math.floor(x / SEG_CELL) + "," + Math.floor(z / SEG_CELL));
    if (!arr) return false;
    for (const s of arr) {
      if (s.isPath || s.isRail) continue;
      const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz || 1e-9;
      const dist = (px, pz) => {
        let t = ((px - s.ax) * dx + (pz - s.az) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
        return Math.hypot(px - (s.ax + dx * t), pz - (s.az + dz * t));
      };
      if (dist(tx, tz) < s.hw + 0.3) continue; // the road this skirt belongs to (or runs right beside)
      if (dist(x, z) < s.hw + 0.3) return true;
    }
    return false;
  };
  const nearestRoadSeg = (x, z) => {
    const arr = segGrid.get(
      Math.floor(x / SEG_CELL) + "," + Math.floor(z / SEG_CELL),
    );
    if (!arr) return null;
    let best = null;
    for (const s of arr) {
      if (s.isPath || s.isRail) continue; // only vehicle roads push sidewalks out
      const dx = s.bx - s.ax,
        dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - s.ax) * dx + (z - s.az) * dz) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = s.ax + dx * t,
        pz = s.az + dz * t;
      const ex = x - px,
        ez = z - pz;
      const d2 = ex * ex + ez * ez;
      if (!best || d2 < best.d2) best = { d2, s, px, pz, dx, dz };
    }
    return best;
  };
  // true when no other road passes through a pier footprint at (x, z)
  const pierClear = (x, z, selfIdx, radius) => {
    const arr = segGrid.get(
      Math.floor(x / SEG_CELL) + "," + Math.floor(z / SEG_CELL),
    );
    if (!arr) return true;
    for (const s of arr) {
      if (s.wi === selfIdx) continue;
      const dx = s.bx - s.ax,
        dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - s.ax) * dx + (z - s.az) * dz) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = x - (s.ax + dx * t),
        ez = z - (s.az + dz * t);
      const rr = s.hw + radius;
      if (ex * ex + ez * ez < rr * rr) return false;
    }
    return true;
  };
  // true when (x, z) is clear of every carriageway (paths/sidewalks ignored)
  const offCarriageway = (x, z, margin = 0.5) => {
    const arr = segGrid.get(
      Math.floor(x / SEG_CELL) + "," + Math.floor(z / SEG_CELL),
    );
    if (!arr) return true;
    for (const s of arr) {
      if (s.isPath || s.isRail) continue;
      const dx = s.bx - s.ax,
        dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - s.ax) * dx + (z - s.az) * dz) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = x - (s.ax + dx * t),
        ez = z - (s.az + dz * t);
      if (ex * ex + ez * ez < (s.hw + margin) * (s.hw + margin)) return false;
    }
    return true;
  };
  // A footway / track that ends on a road is drawn only up to the carriageway edge (it used to run on to the
  // centreline, as a raised tongue lying on the asphalt).
  const trimPathEnds = (p) => {
    const gap = (x, z) => {
      const h = nearestRoadSeg(x, z);
      return h ? Math.sqrt(h.d2) - h.s.hw : Infinity;
    };
    const q = Array.from(p);
    for (const atEnd of [false, true]) {
      for (let guard = 0; guard < 6 && q.length > 4; guard++) {
        const n = q.length / 2;
        const e = atEnd ? n - 1 : 0, f = atEnd ? n - 2 : 1; // end vertex, its inner neighbour
        const ex = q[e * 2], ez = q[e * 2 + 1];
        if (gap(ex, ez) > -0.2) break; // end is not inside a carriageway
        const fx = q[f * 2], fz = q[f * 2 + 1];
        if (gap(fx, fz) <= -0.2) { // neighbour inside too: drop the end vertex and look again
          q.splice(e * 2, 2);
          continue;
        }
        let lo = 0, hi = 1; // t from the inner neighbour (outside) to the end (inside)
        for (let it = 0; it < 14; it++) {
          const t = (lo + hi) / 2;
          if (gap(fx + (ex - fx) * t, fz + (ez - fz) * t) > -0.1) lo = t; else hi = t;
        }
        q[e * 2] = fx + (ex - fx) * hi;
        q[e * 2 + 1] = fz + (ez - fz) * hi;
        break;
      }
    }
    return q.length >= 4 ? q : p;
  };
  // A minor road that starts/ends on a wider carriageway is cut back to that carriageway's edge (it used to
  // run on to the centre line and lie on the asphalt, climbing above it). Vertex count is kept, only the end
  // vertex slides along its own segment; `off` = how far the start vertex moved (for the designed profile).
  const trimRoadEnds = (p, selfIdx, hwSelf) => {
    const dirSelf = [0, 0]; // direction of the end being trimmed (only a continuation is exempt, see gap)
    const gap = (x, z) => {
      const arr = segGrid.get(Math.floor(x / SEG_CELL) + "," + Math.floor(z / SEG_CELL));
      if (!arr) return Infinity;
      let best = Infinity;
      for (const s of arr) {
        if (s.isPath || s.isRail || s.wi === selfIdx || s.hw <= hwSelf + 0.4) continue;
        const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz || 1e-9;
        let t = ((x - s.ax) * dx + (z - s.az) * dz) / l2;
        // past the open end of a way there is no carriageway: a road continuing into another
        // (end to end) must not be cut back by the width of the other one
        // (only a true continuation: the other way leaves the node in the direction we arrive from)
        const cont = (dx * dirSelf[0] + dz * dirSelf[1]) / Math.sqrt(l2);
        if ((t <= 1e-4 && s.first && cont > 0.3) || (t >= 1 - 1e-4 && s.last && cont < -0.3)) continue;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(x - (s.ax + dx * t), z - (s.az + dz * t)) - s.hw;
        if (d < best) best = d;
      }
      return best;
    };
    const q = Array.from(p);
    let off = 0;
    const n = q.length / 2;
    if (n < 3) return { p, off };
    for (const atEnd of [false, true]) {
      const e = atEnd ? n - 1 : 0, f = atEnd ? n - 2 : 1;
      const ex = q[e * 2], ez = q[e * 2 + 1], fx = q[f * 2], fz = q[f * 2 + 1];
      const dl = Math.hypot(ex - fx, ez - fz) || 1;
      dirSelf[0] = (ex - fx) / dl; dirSelf[1] = (ez - fz) / dl;
      if (gap(ex, ez) > -0.2 || gap(fx, fz) <= -0.2) continue;
      let lo = 0, hi = 1;
      for (let it = 0; it < 14; it++) {
        const t = (lo + hi) / 2;
        if (gap(fx + (ex - fx) * t, fz + (ez - fz) * t) > -0.1) lo = t; else hi = t;
      }
      q[e * 2] = fx + (ex - fx) * hi;
      q[e * 2 + 1] = fz + (ez - fz) * hi;
      if (!atEnd) off = Math.hypot(ex - q[0], ez - q[1]);
    }
    return { p: q, off };
  };
  const offsetFromRoad = (p, halfW) => {
    const n = p.length / 2;
    const need = new Float64Array(n);
    const ax = new Float64Array(n),
      az = new Float64Array(n);
    let any = false;
    for (let i = 0; i < n; i++) {
      const x = p[i * 2],
        z = p[i * 2 + 1];
      const hit = nearestRoadSeg(x, z);
      if (!hit) continue;
      // parallel-ish only: a crossing must stay a crossing
      const i0 = Math.max(0, i - 1),
        i1 = Math.min(n - 1, i + 1);
      const pdx = p[i1 * 2] - p[i0 * 2],
        pdz = p[i1 * 2 + 1] - p[i0 * 2 + 1];
      const pl = Math.hypot(pdx, pdz) || 1;
      const sl = Math.hypot(hit.dx, hit.dz) || 1;
      const cosA = (pdx / pl) * (hit.dx / sl) + (pdz / pl) * (hit.dz / sl);
      if (Math.abs(cosA) < 0.5) continue;
      const want = hit.s.hw + halfW + 0.3 - Math.sqrt(hit.d2);
      if (want <= 0) continue;
      let ex = x - hit.px,
        ez = z - hit.pz;
      const el = Math.hypot(ex, ez);
      if (el < 1e-3) {
        // path exactly on the centreline: step to the left of the road
        ex = -hit.dz / sl;
        ez = hit.dx / sl;
      } else {
        ex /= el;
        ez /= el;
      }
      ax[i] = ex;
      az[i] = ez;
      need[i] = Math.min(want, 12);
      any = true;
    }
    if (!any) return p;
    // smooth the required shift so the path bends instead of kinking
    const out = p.slice();
    const K = 4;
    for (let i = 0; i < n; i++) {
      let s = 0,
        w = 0;
      for (let q = Math.max(0, i - K); q <= Math.min(n - 1, i + K); q++) {
        const ww = 1 - Math.abs(q - i) / (K + 1);
        s += need[q] * ww;
        w += ww;
      }
      const shift = s / w;
      if (shift <= 0.01) continue;
      out[i * 2] = p[i * 2] + ax[i] * shift;
      out[i * 2 + 1] = p[i * 2 + 1] + az[i] * shift;
    }
    return out;
  };

  const tunnelWay = (r) => !!r.tu;
  const junctionEnds = []; // {x,z,hw,y,idx}
  const roadVerts = [];    // {x,z,hw,y,idx} every vehicle-road vertex
  for (let idx = 0; idx < roadWays.length; idx++) {
    if ((idx & 7) === 0) await slice();
    const r = roadWays[idx];
    const cls = classes[r.k];
    if (!cls) continue;
    if (r.tu) continue; // tunnels are underground: don't draw road surface on terrain
    const isPath = PATH_CLASSES.has(cls.name);
    const isSteps = cls.name === "steps";
    const isService = cls.name === "service";
    const lanes = roadLanes(r, cls);
    const width = roadWidth(r, cls, classes);
    const oneWay = !!r.ow;
    // track surface: grade1 (and untagged) stays as before, grade2 gravel,
    // grade3/4 dirt, grade5 soft ground
    const trackGrade = isPath && cls.name === "track" ? r.tt || 1 : 0;
    // road surface: asphalt with painted markings, or cobble / unpaved without.
    // Tagged lanes decide the markings even on one-way roads (a one-way road
    // with 2+ lanes still has dashed lane dividers); untagged one-way roads
    // stay unmarked.
    const surface = r.sf || 0;
    const marking =
      surface !== 0
        ? 0
        : lanes >= 2
          ? lanes
          : lanes === 1
            ? 0
            : oneWay
              ? 0
              : 2;
    const out = isPath
      ? surface === 4
        ? paths
        : surface === 1
          ? pathCobble
        : surface === 2
          ? pathGravel
          : surface === 3
            ? pathDirt
            : cls.name === "pedestrian"
              ? pathCobble
              : trackGrade === 2
          ? pathGravel
          : trackGrade === 5
            ? pathSoft
            : trackGrade >= 3
              ? pathDirt
              : paths
      : isService
        ? serviceBucket(marking)
        : roadBucket(surface, marking);
    const skirtOut = isPath
      ? surface === 1
        ? skirtPathCobble
        : surface === 2
          ? skirtPathGravel
          : surface === 3
            ? skirtPathDirt
            : cls.name === "pedestrian"
              ? skirtPathCobble
              : trackGrade === 2
          ? skirtPathGravel
          : trackGrade === 5
            ? skirtPathSoft
            : trackGrade >= 3
              ? skirtPathDirt
              : skirtPath
      : skirt;
    const bd = decks.get(idx);
    if (!isPath && !tunnelWay(r)) {
      const nPts = r.p.length / 2;
      // pads must sit on the designed road surface, not on the terrain (a cut or fill leaves them buried)
      const prof = !bd && pre && pre.design ? pre.design.profile(idx) : null;
      let arc = 0;
      for (let vi = 0; vi < nPts; vi++) {
        const x = r.p[vi * 2], z = r.p[vi * 2 + 1];
        if (vi) arc += Math.hypot(x - r.p[vi * 2 - 2], z - r.p[vi * 2 - 1]);
        const rec = {
          x, z, hw: width / 2, idx,\n          nodeId: r.nd?.[vi] ?? null,
          y: bd ? bd.deck[vi] : prof ? prof(arc) + 0.2 : terrain.heightAt(x, z) + 0.2,
        };
        // unit directions leaving this vertex along the way (used to tell a real junction from a straight run)
        rec.arms = [];
        for (const k of [vi - 1, vi + 1]) {
          if (k < 0 || k >= nPts) continue;
          const ddx = r.p[k * 2] - x, ddz = r.p[k * 2 + 1] - z, dl = Math.hypot(ddx, ddz) || 1;
          rec.arms.push([ddx / dl, ddz / dl]);
        }
        roadVerts.push(rec);
        if (vi === 0 || vi === nPts - 1) junctionEnds.push(rec);
      }
    }
    // footways / paths / cycleways mapped inside a road's width are pushed
    // out to its side (see offsetFromRoad above)
    const walkPath =
      isPath &&
      (cls.name === "footway" || cls.name === "path" || cls.name === "cycleway")
        ? offsetFromRoad(r.p, width / 2)
        : r.p;
    if (bd) {
      const bp = laneAlignedP(r, width);
      // Footway/path/cycleway bridges mapped inside a parallel road bridge's
      // footprint are pushed out to its side, like ground footways above, so
      // the sidewalk bridge renders beside the road bridge rather than on it.
      const dp =
        isPath &&
        (cls.name === "footway" || cls.name === "path" || cls.name === "cycleway")
          ? offsetFromRoad(bp, width / 2)
          : bp;
      addRibbon(
        out,
        dp,
        width,
        0,
        isPath ? 3 : 12,
        terrain,
        0,
        (i) => bd.deck[i],
      );
      // Small stream crossings get parapets + underside but no piers; only tiny culverts stay a bare deck.
      if (bd.len >= 3.5)
        addBridgeStructure(
          concrete,
          dp,
          bd.deck,
          width,
          roadKind(r),
          {
            capStart: bd.first,
            capEnd: bd.last,
            noPiers: bd.small,
            parapetClear: (x, z, y) => !bridgeInterior(x, z, y),
            pierClear: (x, z, rad) => pierClear(x, z, idx, rad),
          },
          terrain,
        );
      addDeckSegments(
        deckSegs,
        dp,
        bd.deck,
        width / 2 + (isPath ? 0.05 : 0.35),
        r.b || 0,
      );
    } else if (isSteps) {
      const stepYOff = 0.16;
      const sr = decks.pathRamps?.get(idx);
      const stepProf = sr ? sr.y : null;
      addSteps(
        out,
        r.p,
        Math.max(1.2, width),
        stepYOff,
        terrain,
        stepProf,
      );
      for (let i = 0; i < r.p.length / 2 - 1; i++) {
        const ax = r.p[i * 2],
          az = r.p[i * 2 + 1],
          bx = r.p[(i + 1) * 2],
          bz = r.p[(i + 1) * 2 + 1];
        groundSegs.push({
          ax,
          az,
          bx,
          bz,
          ya: stepProf ? stepProf[i] : terrain.heightAt(ax, az) + stepYOff,
          yb: stepProf ? stepProf[i + 1] : terrain.heightAt(bx, bz) + stepYOff,
          hw: Math.max(1.2, width) / 2,
        });
      }
    } else {
      // Smooth the height profile so roads/paths follow the grade, not terrain bumps.
      const isMotorway =
        cls.name === "motorway" || cls.name === "motorway_link";
      const smooth = isPath ? 3 : isMotorway ? 10 : 5;
      // Sidewalks sit 14 cm above the carriageway (curb); the ribbon
      // skirt forms the vertical curb face. Other paths stay below
      // carriageways so crossings hide under asphalt.
      const yOff = r.sw ? 0.34 : isPath ? 0.16 : isService ? 0.22 : 0.2; // paths above park/green overlays (0.12), below carriageways (0.2)
      const lvl = elevatedLevel.get(idx) || null;
      // designed vertical profile (design.js): the terrain was graded to it, draw exactly on it
      const dprof = pre && pre.design ? pre.design.profile(idx) : null;
      let dArc = null;
      if (dprof) {
        dArc = new Float32Array(r.p.length / 2);
        for (let i = 1; i < dArc.length; i++)
          dArc[i] =
            dArc[i - 1] +
            Math.hypot(
              r.p[i * 2] - r.p[i * 2 - 2],
              r.p[i * 2 + 1] - r.p[i * 2 - 1],
            );
      }
      // `arcsOf` (optional): arc length along the way for every vertex of `pp`, when `pp` is a densified / cut copy
      // of the way (service roads), so the designed profile is still sampled at the right place.
      const drawGround = (pp, lv = null, arcOff = 0, arcsOf = null) => {
        let arcs = dArc;
        if (arcsOf) arcs = arcsOf;
        else if (dprof && arcOff && pp.length === r.p.length) {
          arcs = new Float32Array(dArc.length);
          arcs[0] = arcOff;
          for (let i = 1; i < arcs.length; i++) arcs[i] = arcs[i - 1] + Math.hypot(pp[i * 2] - pp[i * 2 - 2], pp[i * 2 + 1] - pp[i * 2 - 1]);
        }
        return dprof && (arcsOf || pp.length === r.p.length)
          ? addRibbon(
              out,
              pp,
              width,
              0,
              isPath ? 3 : 12,
              terrain,
              0,
              (i) => dprof(arcs[i]) + yOff,
              0,
              false,
              groundSegs,
              width / 2,
              skirtOut,
              null,
              isPath,
            )
          : addRibbon(
              out,
              pp,
              width,
              yOff,
              isPath ? 3 : 12,
              terrain,
              0,
              null,
              smooth,
              isMotorway,
              groundSegs,
              width / 2,
              skirtOut,
              lv,
              isPath,
            );
      };
      const rp = decks.ramps.get(idx);
      if (rp) {
        // approach road climbing an embankment to a lifted bridge head; the rest stays on the ground
        const m = r.p.length / 2;
        const a = rp.from === 0 ? 0 : rp.cut;
        const b = rp.from === 0 ? rp.cut : m - 1;
        if (b > a) {
          addRibbon(
            out,
            r.p.slice(a * 2, b * 2 + 2),
            width,
            0,
            12,
            terrain,
            0,
            (i) => rp.y[a + i],
            0,
            true, // taller embankment skirts on the approach to a lifted deck
            groundSegs,
            width / 2,
            skirtOut,
            null,
            isPath,
          );
        }
        const [g0, g1] = rp.from === 0 ? [b, m - 1] : [0, a];
        if (g1 > g0)
          drawGround(
            r.p.slice(g0 * 2, g1 * 2 + 2),
            lvl ? lvl.slice(g0, g1 + 1) : null,
          );
      } else if (isPath || isService) {
        // draw only the runs outside buildings
        const tr = !isPath && !lvl ? trimRoadEnds(walkPath, idx, width / 2) : null;
        const raw = !dprof && !lvl ? trimPathEnds(walkPath) : tr ? tr.p : walkPath;
        // densify so a long segment crossing a building is caught
        const pp = [];
        // arc length along the way of every densified vertex (start offset = how far the start was trimmed)
        const pa = [];
        let cum = tr ? tr.off : 0;
        for (let i = 0; i < raw.length - 2; i += 2) {
          const ax = raw[i], az = raw[i + 1], bx = raw[i + 2], bz = raw[i + 3];
          const segL = Math.hypot(bx - ax, bz - az);
          const steps = Math.max(1, Math.ceil(segL / 3));
          for (let k = 0; k < steps; k++) {
            pp.push(ax + ((bx - ax) * k) / steps, az + ((bz - az) * k) / steps);
            pa.push(cum + (segL * k) / steps);
          }
          cum += segL;
        }
        pp.push(raw[raw.length - 2], raw[raw.length - 1]);
        pa.push(cum);
        // a way pushed out of the carriageway no longer has r.p's arc lengths:
        // project every vertex back onto r.p so the design profile is sampled where it was solved
        if (dprof && walkPath !== r.p) {
          const op = r.p, sa = [0];
          for (let i = 0; i < op.length - 2; i += 2)
            sa.push(sa[sa.length - 1] + Math.hypot(op[i + 2] - op[i], op[i + 3] - op[i + 1]));
          for (let j = 0; j < pa.length; j++) {
            const px = pp[j * 2], pz = pp[j * 2 + 1];
            let best = Infinity, ba = pa[j];
            for (let i = 0; i < op.length - 2; i += 2) {
              const dx = op[i + 2] - op[i], dz = op[i + 3] - op[i + 1], l2 = dx * dx + dz * dz;
              const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - op[i]) * dx + (pz - op[i + 1]) * dz) / l2)) : 0;
              const d = Math.hypot(px - op[i] - t * dx, pz - op[i + 1] - t * dz);
              if (d < best) { best = d; ba = sa[i / 2] + t * Math.sqrt(l2); }
            }
            pa[j] = ba;
          }
        }
        let run = [], runArcs = [];
        const flush = () => { if (run.length >= 4) drawGround(run, null, 0, dprof && !lvl ? Float32Array.from(runArcs) : null); run = []; runArcs = []; };
        for (let i = 0; i < pp.length; i += 2) {
          // paths inside a carriageway are not rendered (crossings are
          // the zebra's job); densified vertices make the cut clean
          if (insideBuilding(pp[i], pp[i + 1]) ||
              (isPath && !offCarriageway(pp[i], pp[i + 1], -0.7))) flush();
          else { run.push(pp[i], pp[i + 1]); runArcs.push(pa[i / 2]); }
        }
        flush();
      } else if (!isPath && !lvl && dprof) {
        const tr = trimRoadEnds(walkPath, idx, width / 2);
        drawGround(tr.p, null, tr.off);
      } else drawGround(walkPath, lvl);
    }
  }

  // ---- railways (ballast bed + two steel rails, elevated on bridges)
  for (let idx = 0; idx < railWays.length; idx++) {
    await slice();
    const r = railWays[idx];
    if (r.tu) continue; // tunnels are underground
    const bd = decks.get(nRoad + idx);
    if (bd) {
      addRibbon(ballast, r.p, 2.8, 0, 3, terrain, 0, (i) => bd.deck[i]);
      addRibbon(steel, r.p, 0.14, 0, 8, terrain, 0.72, (i) => bd.deck[i] + 0.1);
      addRibbon(
        steel,
        r.p,
        0.14,
        0,
        8,
        terrain,
        -0.72,
        (i) => bd.deck[i] + 0.1,
      );
      if (!bd.small && bd.len >= 3.5)
        addBridgeStructure(
          concrete,
          r.p,
          bd.deck,
          4.2,
          "rail",
          {
            capStart: bd.first,
            capEnd: bd.last,
            parapetClear: (x, z, y) => !bridgeInterior(x, z, y),
            pierClear: (x, z, rad) => pierClear(x, z, nRoad + idx, rad),
          },
          terrain,
        );
      addDeckSegments(deckSegs, r.p, bd.deck, 2.45, r.b || 0);
    } else {
      // settled ground rails draw on the exact profile graded by settleRailBeds();
      // if the pass did not run, fall back to draping on the terrain as before.
      const drawRailGround = (pp, ys = null) => {
        if (ys) {
          addRibbon(ballast, pp, 2.8, 0, 3, terrain, 0, (i) => ys[i]);
          addRibbon(steel, pp, 0.14, 0, 8, terrain, 0.72, (i) => ys[i] + 0.1);
          addRibbon(steel, pp, 0.14, 0, 8, terrain, -0.72, (i) => ys[i] + 0.1);
        } else {
          addRibbon(ballast, pp, 2.8, 0.17, 3, terrain, 0, null, 4);
          addRibbon(steel, pp, 0.14, 0.27, 8, terrain, 0.72, null, 4);
          addRibbon(steel, pp, 0.14, 0.27, 8, terrain, -0.72, null, 4);
        }
      };
      const rp = decks.ramps.get(nRoad + idx);
      const ry = pre?.railDesign?.get(idx) || null;
      if (rp) {
        // track climbing an embankment to a lifted bridge head
        const m = r.p.length / 2;
        const a = rp.from === 0 ? 0 : rp.cut;
        const b = rp.from === 0 ? rp.cut : m - 1;
        if (b > a) {
          const pp = r.p.slice(a * 2, b * 2 + 2);
          addRibbon(
            ballast,
            pp,
            2.8,
            0,
            3,
            terrain,
            0,
            (i) => rp.y[a + i],
            0,
            true, // taller embankment skirts on the approach to a lifted deck
            groundSegs,
            2.45,
            skirt,
          );
          addRibbon(
            steel,
            pp,
            0.14,
            0,
            8,
            terrain,
            0.72,
            (i) => rp.y[a + i] + 0.1,
          );
          addRibbon(
            steel,
            pp,
            0.14,
            0,
            8,
            terrain,
            -0.72,
            (i) => rp.y[a + i] + 0.1,
          );
        }
        const [g0, g1] = rp.from === 0 ? [b, m - 1] : [0, a];
        if (g1 > g0)
          drawRailGround(
            r.p.slice(g0 * 2, g1 * 2 + 2),
            ry ? ry.slice(g0, g1 + 1) : null,
          );
      } else drawRailGround(r.p, ry);
    }
  }

  await slice();
  // Junction pads: where carriageways meet (notably two single lanes
  // merging into a dual carriageway) the ribbons leave wedge gaps and
  // overlapping seams. An unmarked asphalt fan at the shared node,
  // sized to the widest arm, covers the join.
  {
    const padBuf = roadBucket(0, 0);
    let pads = 0;
    // A merge node is often an interior vertex of the dual carriageway
    // that the single lanes end at, not a shared endpoint of all arms:
    // match each road end against vertices of OTHER roads nearby.
    const vGrid = new Map();
    for (const v of roadVerts) {
      const key = Math.floor(v.x / 8) + "," + Math.floor(v.z / 8);
      let arr = vGrid.get(key);
      if (!arr) vGrid.set(key, (arr = []));
      arr.push(v);
    }
    const padDone = new Set();
    for (const end of junctionEnds) {
      let maxHw = end.hw, y = end.y, arms = 0;
      const nodeArms = end.arms.map((a) => [a[0], a[1], end.idx, end.hw]);
      for (let gx = -1; gx <= 1; gx++) for (let gz = -1; gz <= 1; gz++) {
        const arr = vGrid.get(
          (Math.floor(end.x / 8) + gx) + "," + (Math.floor(end.z / 8) + gz));
        if (!arr) continue;
        for (const v of arr) {
          if (v.idx === end.idx) continue;
          // Exact OSM node identity is authoritative when both ways retain it.
          // Keep the proximity fallback for clipped endpoints and legacy data.
          if (end.nodeId != null && v.nodeId != null) {
            if (end.nodeId !== v.nodeId) continue;
          } else if (Math.hypot(v.x - end.x, v.z - end.z) > 5) continue;
          arms++;
          for (const a of v.arms) nodeArms.push([a[0], a[1], v.idx, v.hw]);
          maxHw = Math.max(maxHw, v.hw);
          y = Math.min(y, v.y);
        }
      }
      if (!arms || maxHw < 3.2) continue;
      // a straight run (arms of different ways pointing in opposite directions) leaves no wedge to fill
      let maxDot = -1;
      for (let i = 0; i < nodeArms.length; i++)
        for (let j = i + 1; j < nodeArms.length; j++)
          if (nodeArms[i][2] !== nodeArms[j][2])
            maxDot = Math.max(maxDot, nodeArms[i][0] * nodeArms[j][0] + nodeArms[i][1] * nodeArms[j][1]);
      if (maxDot < -0.94) continue;
      const key = Math.round(end.x / 4) + "," + Math.round(end.z / 4);
      if (padDone.has(key)) continue;
      padDone.add(key);
      // Fill the wedge between every two angularly adjacent arms. Each arm's cap has a left and a
      // right corner; the gap is closed by a quad centre - cornerA - miter - cornerB (or a triangle
      // when the edges meet too far out), so the pad stays inside the road outline.
      const cx = end.x, cz = end.z, yy = y - 0.06;
      const sorted = nodeArms.map((q) => ({ dx: q[0], dz: q[1], hw: q[3], ang: Math.atan2(q[1], q[0]) })).sort((p, q) => p.ang - q.ang);
      const push = (x, z) => { padBuf.pos.push(x, yy, z); padBuf.uv.push((x - cx) / (4.4 * maxHw) + 0.5, (z - cz) / (4.4 * maxHw) + 0.5); };
      let made = false;
      for (let i = 0; i < sorted.length; i++) {
        const A = sorted[i], B = sorted[(i + 1) % sorted.length];
        let gap = B.ang - A.ang;
        if (gap <= 0) gap += Math.PI * 2;
        if (sorted.length < 2 || gap < 0.15 || gap > 3.05) continue; // overlapping arms / straight side
        // gap lies CCW from A (towards B): in x-z plane with atan2(z,x) the CCW normal of A is (-dz, dx)
        const p1x = cx + (-A.dz) * A.hw, p1z = cz + A.dx * A.hw;
        const p2x = cx + B.dz * B.hw, p2z = cz + (-B.dx) * B.hw;
        // miter: intersection of the two edge lines p1 + t*A and p2 + u*B
        const det = A.dx * B.dz - A.dz * B.dx;
        let mx = null, mz = 0;
        if (Math.abs(det) > 1e-3) {
          const t = ((p2x - p1x) * B.dz - (p2z - p1z) * B.dx) / det;
          const mxx = p1x + A.dx * t, mzz = p1z + A.dz * t;
          if (t > 0 && Math.hypot(mxx - cx, mzz - cz) < 2.2 * Math.max(A.hw, B.hw)) { mx = mxx; mz = mzz; }
        }
        const base = padBuf.pos.length / 3;
        push(cx, cz); push(p1x, p1z);
        if (mx !== null) push(mx, mz);
        push(p2x, p2z);
        const n = mx !== null ? 4 : 3;
        for (let k = 1; k < n - 1; k++) padBuf.idx.push(base, base + k + 1, base + k);
        made = true;
      }
      if (!made) continue;
      pads++;
    }
    console.info(`[roads] junction pads: ${pads}`);
  }

  // Chunked LOD: every bucket buffer becomes per-512 m-chunk meshes
  // (frustum + distance culled) instead of one city-wide mesh each.
  const group = makeLodGroup("roads", 512);
  const addBucket = (buf, mat, name, dist, opts = {}) => {
    if (!buf.idx.length) return 0;
    return addChunkedGeometry(group,
      { pos: buf.pos, uv: buf.uv, col: buf.col, idx: buf.idx }, mat,
      { cell: 512, dist, name, ...opts });
  };

  // One mesh per vehicle surface bucket: asphalt (with centre line / lane
  // dividers), cobblestone and unpaved each get their own material.
  let roadMat = null;
  for (const b of roadBuckets.values()) {
    if (!b.idx.length) continue;
    await slice();
    let map, bumpMap;
    if (b.surface === 1) {
      ({ map, bumpMap } = makeCobbleMaps(anisotropy));
    } else if (b.surface === 2 || b.surface === 3) {
      ({ map, bumpMap } = makeUnpavedRoadMaps(anisotropy));
    } else {
      map = makeRoadTexture(anisotropy, {
        centerLine: b.marking >= 2,
        lanes: b.marking,
      });
      bumpMap = makeRoadBump(anisotropy);
    }
    const mat = new THREE.MeshStandardMaterial({
      map,
      bumpMap,
      bumpScale: 0.9,
      roughness: 0.93,
      metalness: 0.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    addBucket(b, mat, `roads-vehicle-${b.surface}-${b.marking}`, LOD.ground);
    if (!roadMat) roadMat = mat;
  }
  console.info(
    `[roads] vehicle quads: ${[...roadBuckets.values()]
      .map((b) => `s${b.surface}m${b.marking}=${b.idx.length / 6}`)
      .join(" ")}`,
  );

  // One mesh per path surface: concrete (footways + track grade1), gravel
  // (track grade2) and dirt (track grade3/4).
  const addPathMesh = async (buf, variant, name) => {
    if (!buf.idx.length) return null;
    await slice();
    const mat = new THREE.MeshStandardMaterial({
      map: makePathTexture(anisotropy, variant),
      bumpMap: makePathBump(anisotropy, variant),
      bumpScale: 0.7,
      roughness: 0.97,
      metalness: 0.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    addBucket(buf, mat, name, LOD.paved);
    return mat;
  };
  const pathMat = (await addPathMesh(paths, "default", "roads-paths")) || null;
  await addPathMesh(pathGravel, "gravel", "roads-paths-gravel");
  await addPathMesh(pathDirt, "dirt", "roads-paths-dirt");
  await addPathMesh(pathSoft, "soft", "roads-paths-soft");
  await addPathMesh(pathCobble, "cobble", "roads-paths-cobble");
  const addPathSkirtMesh = async (buf, variant, name) => {
    if (!buf.idx.length) return null;
    await slice();
    const mat = new THREE.MeshStandardMaterial({
      map: makePathTexture(anisotropy, variant),
      bumpMap: makePathBump(anisotropy, variant),
      bumpScale: 0.7,
      roughness: 0.97,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    addBucket(buf, mat, name, 1800);
    return mat;
  };
  await addPathSkirtMesh(skirtPath, "default", "roads-paths-skirt");
  await addPathSkirtMesh(skirtPathGravel, "gravel", "roads-paths-gravel-skirt");
  await addPathSkirtMesh(skirtPathDirt, "dirt", "roads-paths-dirt-skirt");
  await addPathSkirtMesh(skirtPathSoft, "soft", "roads-paths-soft-skirt");
  await addPathSkirtMesh(skirtPathCobble, "cobble", "roads-paths-cobble-skirt");
  console.info(
    `[roads] path quads: concrete=${paths.idx.length / 6} gravel=${pathGravel.idx.length / 6} ` +
      `dirt=${pathDirt.idx.length / 6} soft=${pathSoft.idx.length / 6} cobble=${pathCobble.idx.length / 6}`,
  );

  // Service roads: same marking logic as the other roads (default one lane =
  // unmarked), but drawn last with a stronger polygon offset so they sit on
  // top of the roads they branch from.
  for (const [marking, buf] of serviceBuckets) {
    if (!buf.idx.length) continue;
    await slice();
    const mat = new THREE.MeshStandardMaterial({
      map: makeRoadTexture(anisotropy, {
        centerLine: marking >= 2,
        lanes: marking,
      }),
      bumpMap: makeRoadBump(anisotropy),
      bumpScale: 0.9,
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -8,
    });
    addBucket(buf, mat, `roads-service-${marking}`, 3200, { renderOrder: 3 });
  }

  if (ballast.idx.length) {
    await slice();
    const ballastMaps = makeBallastMaps(anisotropy);
    const ballastMat = new THREE.MeshStandardMaterial({
      map: ballastMaps.map,
      bumpMap: ballastMaps.bumpMap,
      bumpScale: 1.35,
      color: 0xffffff,
      roughness: 1.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0xa9aeb5,
      roughness: 0.42,
      metalness: 0.55,
      side: THREE.DoubleSide,
    });
    addBucket(ballast, ballastMat, "rail-ballast", 3200);
    addBucket(steel, steelMat, "rail-steel", 1800, { receiveShadow: false });
  }

  if (concrete.idx.length) {
    await slice();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xc7c1b4,
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    addBucket(concrete, mat, "bridges", LOD.ground, { castShadow: true });
  }

  if (skirt.idx.length) {
    await slice();
    const skirtMat = new THREE.MeshStandardMaterial({
      vertexColors: skirt.col.length > 0,
      color: 0xffffff,
      roughness: 1.0,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    addBucket(skirt, skirtMat, "road-skirts", LOD.paved);
  }

  await slice();
  const tunnels = buildTunnels(city, terrain, classes, anisotropy);
  group.add(tunnels.group);
  const roadsUpdate = group.userData.update;
  group.userData.update = (camPos) => {
    roadsUpdate(camPos);
    tunnels.group.userData.update?.(camPos);
  };

  const surfaceAt = makeRoadSurfaceAt(deckSegs, groundSegs);
  return {
    group,
    roadMat,
    pathMat,
    bridgeAt: surfaceAt,
    roadAt: surfaceAt,
    // Level-separated queries: fence placement must know whether a
    // surface is the deck above or the road below, not just the max.
    deckSurfaceAt: makeRoadSurfaceAt(deckSegs, []),
    groundSurfaceAt: makeRoadSurfaceAt([], groundSegs),
    bridgeInterior,
    deckEdgeAt,
    offCarriageway,
    tunnelAt: tunnels.queryTunnelAt,
    tunnelExclusion: tunnels.isNearTunnel,
    tunnels,
    stats: {
      roadTriangles: [...roadBuckets.values()].reduce(
        (n, b) => n + b.idx.length / 3,
        0,
      ),
      pathTriangles: paths.idx.length / 3,
      bridgeWays: decks.size,
      bridgeTriangles: concrete.idx.length / 3,
      tunnelRecords: tunnels.records.length,
    },
  };
}
