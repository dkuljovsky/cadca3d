// Walkable-surface queries for bridge decks and ground roads, backed by
// spatial hashes of deck segments.

// ------------------------------------------------------------------ walkable deck query

let deckGroupSeq = 0;

export function addDeckSegments(segs, p, deck, halfW, layer = 0) {
  const g = ++deckGroupSeq;
  for (let i = 0; i < p.length / 2 - 1; i++) {
    segs.push({
      ax: p[i * 2],
      az: p[i * 2 + 1],
      bx: p[(i + 1) * 2],
      bz: p[(i + 1) * 2 + 1],
      ya: deck[i],
      yb: deck[i + 1],
      hw: halfW,
      layer,
      g,
    });
  }
}

function makeSegmentIndex(segs) {
  const CELL = 36;
  const grid = new Map();
  for (const s of segs) {
    const pad = s.hw + 0.6;
    const cx0 = Math.floor((Math.min(s.ax, s.bx) - pad) / CELL),
      cx1 = Math.floor((Math.max(s.ax, s.bx) + pad) / CELL);
    const cz0 = Math.floor((Math.min(s.az, s.bz) - pad) / CELL),
      cz1 = Math.floor((Math.max(s.az, s.bz) + pad) / CELL);
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const k = cx + "," + cz;
        let arr = grid.get(k);
        if (!arr) grid.set(k, (arr = []));
        arr.push(s);
      }
    }
  }
  return { grid, CELL };
}

function querySegmentIndex(index, x, z, y, maxBelow, maxLayer = Infinity) {
  if (!index) return -Infinity;
  const arr = index.grid.get(
    Math.floor(x / index.CELL) + "," + Math.floor(z / index.CELL),
  );
  if (!arr) return -Infinity;
  let best = -Infinity;
  let groups = null;
  // Clamped endpoints keep bends covered, but a deck's endpoint must not reach
  // back along the road it joins: otherwise the higher end of the next deck
  // lifts the surface several metres before the shared node.
  let fallbackBest = -Infinity;
  let fallbackGroups = null;
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i];
    if ((s.layer || 0) > maxLayer) continue;
    const dx = s.bx - s.ax,
      dz = s.bz - s.az;
    const len2 = dx * dx + dz * dz || 1e-9;
    let t = ((x - s.ax) * dx + (z - s.az) * dz) / len2;
    const inRange = t >= 0 && t <= 1;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const px = s.ax + dx * t,
      pz = s.az + dz * t;
    const ddx = x - px,
      ddz = z - pz;
    const dist2 = ddx * ddx + ddz * ddz;
    if (dist2 > (s.hw + 0.3) * (s.hw + 0.3)) continue;
    const dy = s.ya + (s.yb - s.ya) * t;
    // only surfaces at (or just below) the walker's feet count, so you can
    // walk underneath a bridge without being snapped up onto its deck
    if (y < dy - maxBelow) continue;
    // A polyline's own consecutive segments share a group: pick only the
    // closest one, otherwise a neighbouring segment's clamped endpoint (higher
    // on an uphill deck) wins within the whole road half-width and the surface
    // rises in a step at every subdivision joint. Different decks still resolve
    // to the highest one below the walker.
    if (inRange) {
      if (s.g == null) {
        if (dy > best) best = dy;
      } else {
        if (!groups) groups = new Map();
        const prev = groups.get(s.g);
        if (!prev || dist2 < prev.dist2) groups.set(s.g, { dist2, dy });
      }
    } else if (s.g == null) {
      if (dy > fallbackBest) fallbackBest = dy;
    } else {
      if (!fallbackGroups) fallbackGroups = new Map();
      const prev = fallbackGroups.get(s.g);
      if (!prev || dist2 < prev.dist2)
        fallbackGroups.set(s.g, { dist2, dy });
    }
  }
  if (groups)
    for (const v of groups.values()) if (v.dy > best) best = v.dy;
  if (best > -Infinity) return best;
  if (fallbackGroups)
    for (const v of fallbackGroups.values())
      if (v.dy > fallbackBest) fallbackBest = v.dy;
  return fallbackBest;
}

// Ground roads overlap constantly (junctions, dual carriageways, parallel
// footpaths). Taking the highest nearby segment makes the walk height jump in
// steps as each segment's clamped end enters range, which feels like climbing
// stairs. Blend all qualifying segments with a compact kernel instead: the
// height stays continuous while the road directly under the walker dominates.
function queryGroundHeight(index, x, z, y, maxBelow) {
  if (!index) return -Infinity;
  const arr = index.grid.get(
    Math.floor(x / index.CELL) + "," + Math.floor(z / index.CELL),
  );
  if (!arr) return -Infinity;
  let sum = 0, wsum = 0;
  // Segments of one ribbon share a group. Pick only the closest segment of
  // each group: averaging a polyline's own consecutive sub-segments (their
  // clamped endpoint heights vs. the sloped segment under the point) biased
  // the queried height into a ripple every subdivision, which pitched the car
  // up and down at low speed. Different overlapping ways still blend.
  let groups = null;
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i];
    const dx = s.bx - s.ax, dz = s.bz - s.az;
    const len2 = dx * dx + dz * dz || 1e-9;
    let t = ((x - s.ax) * dx + (z - s.az) * dz) / len2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const ddx = x - (s.ax + dx * t), ddz = z - (s.az + dz * t);
    const reach = s.hw + 0.3;
    const dist2 = ddx * ddx + ddz * ddz;
    if (dist2 > reach * reach) continue;
    const dy = s.ya + (s.yb - s.ya) * t;
    if (y < dy - maxBelow) continue;
    const q = 1 - Math.sqrt(dist2) / reach;
    const w = q * q * (3 - 2 * q);
    if (w <= 0) continue;
    if (s.g == null) {
      sum += dy * w;
      wsum += w;
    } else {
      if (!groups) groups = new Map();
      const prev = groups.get(s.g);
      if (!prev || w > prev.w) groups.set(s.g, { w, dy });
    }
  }
  if (groups) {
    for (const v of groups.values()) {
      sum += v.dy * v.w;
      wsum += v.w;
    }
  }
  return wsum > 0 ? sum / wsum : -Infinity;
}

export function makeRoadSurfaceAt(bridgeSegs, groundSegs) {
  const bridgeIdx = bridgeSegs.length ? makeSegmentIndex(bridgeSegs) : null;
  const groundIdx = groundSegs.length ? makeSegmentIndex(groundSegs) : null;
  const roadSurfaceAt = function (x, z, y = Infinity, maxLayer = Infinity) {
    // Bridges: strict threshold so you can walk under them.
    const by = querySegmentIndex(bridgeIdx, x, z, y, 0.75, maxLayer);
    // Ground roads: allow a modest step-up so smoothed roads are walkable.
    const gy = queryGroundHeight(groundIdx, x, z, y, 1.6);
    return by > gy ? by : gy;
  };
  return roadSurfaceAt;
}
