// Web Worker host for the network-wide road design solver (designCore.js).
// Keeps the ~25 s numeric solve off the main thread so the loading screen and
// page interactions stay responsive while the road network is graded.

import { designRoadsCore } from "./designCore.js";

function makeTerrain(tmeta, heights) {
  const { nx, nz, x0, z0, stepX, stepZ } = tmeta;
  const invX = 1 / stepX;
  const invZ = 1 / stepZ;
  // Same coarse height sampler as terrain.js (no fine cells exist yet here).
  function heightAt(x, z) {
    let fx = (x - x0) * invX;
    let fz = (z - z0) * invZ;
    if (fx < 0) fx = 0;
    else if (fx > nx - 1.001) fx = nx - 1.001;
    if (fz < 0) fz = 0;
    else if (fz > nz - 1.001) fz = nz - 1.001;
    const ix = fx | 0;
    const iz = fz | 0;
    const tx = fx - ix;
    const tz = fz - iz;
    const i = iz * nx + ix;
    const a = heights[i];
    const b = heights[i + 1];
    const c = heights[i + nx];
    const d = heights[i + nx + 1];
    if (tx + tz <= 1) return a + (b - a) * tx + (c - a) * tz;
    return d + (c - d) * (1 - tx) + (b - d) * (1 - tz);
  }
  return { nx, nz, x0, z0, stepX, stepZ, heights, heightAt };
}

self.onmessage = (event) => {
  const msg = event.data;
  if (!msg || msg.type !== "design") return;
  const { id, terrain: tmeta, heights, roadClasses, roadWays, bridgeDecks, nRoad, parkings } = msg;
  try {
    const h = heights instanceof Float32Array ? heights : new Float32Array(heights);
    const terrain = makeTerrain(tmeta, h);
    const decks = new Map();
    for (let i = 0; i < bridgeDecks.length; i++) {
      const [idx, deck] = bridgeDecks[i];
      decks.set(idx, { deck: deck instanceof Float64Array ? deck : Float64Array.from(deck) });
    }
    const city = { meta: { roadClasses }, parkings: parkings || [] };
    const result = designRoadsCore(
      terrain,
      city,
      { roadWays, decks, nRoad },
      (f) => self.postMessage({ id, type: "progress", f }),
    );
    const transfer = [result.heights.buffer, result.y.buffer];
    if (result.fine) transfer.push(result.fine.H.buffer);
    if (result.fineRef) transfer.push(result.fineRef.buffer);
    for (const w of result.wayProfiles) transfer.push(w.arc.buffer);
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.stack || String(err) });
  }
};
