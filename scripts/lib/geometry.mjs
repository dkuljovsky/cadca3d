// Way geometry: closed rings and polyline runs projected to local metres.

import { project } from "./config.mjs";

// Returns a flat closed ring [x,z,x,z,...] (first point repeated at the end) or null.
export function ringFromCoords(g) {
  if (!g || g.length < 3) return null;
  const flat = [];
  for (let i = 0; i < g.length; i++) {
    const p = g[i];
    if (!p) return null;
    if (
      i === g.length - 1 &&
      flat.length &&
      Math.abs(p.lat - g[0].lat) < 1e-9 &&
      Math.abs(p.lon - g[0].lon) < 1e-9
    )
      break;
    const [x, z] = project(p.lat, p.lon);
    flat.push(x, z);
  }
  if (flat.length < 6) return null;
  flat.push(flat[0], flat[1]);
  return flat;
}

export function ringFromWay(el) {
  return ringFromCoords(el.geometry);
}

// Splits a way into runs of consecutive known points (null geometry entries break a run).
export function polylinesFromWay(el) {
  const runs = [];
  let cur = [];
  for (const p of el.geometry) {
    if (!p) {
      if (cur.length >= 2) runs.push(cur);
      cur = [];
    } else {
      cur.push(p);
    }
  }
  if (cur.length >= 2) runs.push(cur);
  return runs;
}
