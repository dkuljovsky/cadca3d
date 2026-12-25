// Network-wide road design: one vertical profile for every ground road, solved together so that
//   * grades stay within what a car can drive (per road class),
//   * junctions share one height (roads that meet are tied together),
//   * bridge heads are met exactly (the approach climbs to the deck at a legal grade, building an
//     embankment where needed) and roads passing under a bridge keep their clearance,
//   * the profile is smooth (no LiDAR bumps, no dips at culverts) and stays close to the real
//     terrain wherever that is allowed.
// The terrain is then graded to this profile (cuts and fills), so the ribbons draped on it, and
// later vehicles driving on it, all see the same surface.
//
// designRoads(terrain, city, { roadWays, decks, nRoad }) runs after smoothRoadBeds() and the
// bridge deck solve, before paintTerrain()/buildTerrainMesh(). The heavy numeric solve lives in
// designCore.js and runs in a Web Worker, so it never blocks the main thread.
// @ts-check
import { designRoadsCore } from "./designCore.js";

/** @typedef {import("../types.js").TerrainLike} TerrainLike */
/** @typedef {import("../types.js").City} City */
/** @typedef {import("../types.js").RoadPre} RoadPre */
/** @typedef {import("../types.js").RoadProfile} RoadProfile */

/**
 * Apply a raw solver result to the terrain and wrap the per-way profiles into lookup closures.
 * @param {any} core result of designRoadsCore (or of the Worker)
 * @param {TerrainLike} terrain
 * @param {import("../types.js").BridgeDecks} decks bridge decks; ramps of the old bridge solver are dropped here
 * @param {number} nRoad
 */
function buildResult(core, terrain, decks, nRoad) {
  const { heights, fine, fineRef, y, wayProfiles, ...stats } = core;
  if (heights && terrain.heights !== heights) terrain.heights.set(heights);
  if (fine) terrain.setFine(fine, fineRef);

  // road ramps of the bridge solver are superseded by the designed approach
  let rampsRemoved = 0;
  for (const key of [...decks.ramps.keys()])
    if (key < nRoad) {
      decks.ramps.delete(key);
      rampsRemoved++;
    }

  const profiles = new Map();
  for (const w of wayProfiles) {
    const { idx, v0, n, arc, L } = w;
    profiles.set(idx, (arcv) => {
      const k = Math.min(n - 2, Math.max(0, Math.floor((arcv / L) * (n - 1))));
      const t = Math.min(1, Math.max(0, (arcv - arc[k]) / ((arc[k + 1] - arc[k]) || 1)));
      return y[v0 + k] * (1 - t) + y[v0 + k + 1] * t;
    });
  }
  return {
    ...stats,
    rampsRemoved,
    profile: (wayIdx) => profiles.get(wayIdx) || null,
  };
}

/**
 * Synchronous fallback (no Worker available, e.g. Node tooling).
 * @param {TerrainLike} terrain
 * @param {City} city
 * @param {RoadPre} pre
 */
export function designRoadsSync(terrain, city, pre) {
  return buildResult(designRoadsCore(terrain, city, pre), terrain, pre.decks, pre.nRoad);
}

let worker = null;
let nextId = 1;
const pending = new Map();

function getDesignWorker() {
  if (worker) return worker;
  const w = new Worker(new URL("./design.worker.js", import.meta.url), { type: "module" });
  w.onmessage = (event) => {
    const msg = event.data;
    if (!msg) return;
    const p = pending.get(msg.id);
    if (!p) return;
    if (msg.type === "progress") {
      p.onProgress?.(msg.f);
      return;
    }
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error || "road design worker failed"));
  };
  w.onerror = (event) => {
    const err = new Error(event.message || "road design worker error");
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    worker = null;
    try {
      w.terminate();
    } catch {
      /* already gone */
    }
  };
  worker = w;
  return w;
}

/**
 * Design all ground roads in a Web Worker (falls back to the main thread). Grades `terrain` in place.
 * @param {TerrainLike} terrain
 * @param {City} city
 * @param {RoadPre} pre
 * @param {{ onProgress?: (fraction: number) => void }} [opts]
 * @returns {Promise<{ profile: (wayIdx: number) => RoadProfile | null, [stat: string]: any }>}
 */
export async function designRoads(terrain, city, pre, opts = {}) {
  if (typeof Worker === "undefined") return designRoadsSync(terrain, city, pre);
  const { roadWays, decks, nRoad } = pre;
  const heights = new Float32Array(terrain.heights);
  const bridgeDecks = [];
  for (const [idx, bd] of decks) if (bd && bd.deck) bridgeDecks.push([idx, bd.deck]);
  const payload = {
    type: "design",
    terrain: {
      nx: terrain.nx,
      nz: terrain.nz,
      x0: terrain.x0,
      z0: terrain.z0,
      stepX: terrain.stepX,
      stepZ: terrain.stepZ,
    },
    heights,
    roadClasses: city.meta.roadClasses,
    roadWays: roadWays.map((r) => ({ k: r.k, w: r.w, b: r.b, tu: r.tu, ow: r.ow, tw: r.tw, ln: r.ln, p: r.p })),
    bridgeDecks,
    nRoad,
    parkings: (city.parkings || []).map((l) => ({ p: l.p })),
  };
  const id = nextId++;
  let core;
  try {
    const w = getDesignWorker();
    core = await new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, onProgress: opts.onProgress });
      w.postMessage({ ...payload, id }, [heights.buffer]);
    });
  } catch (err) {
    pending.delete(id);
    console.warn("[roads] road design worker failed, running on main thread:", err);
    return designRoadsSync(terrain, city, pre);
  }
  return buildResult(core, terrain, decks, nRoad);
}
