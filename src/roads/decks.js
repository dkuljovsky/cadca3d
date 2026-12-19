// Walkable-surface queries for bridge decks and ground roads, backed by
// spatial hashes of deck segments.

// ------------------------------------------------------------------ walkable deck query

export function addDeckSegments(segs, p, deck, halfW) {
  for (let i = 0; i < p.length / 2 - 1; i++) {
    segs.push({
      ax: p[i * 2],
      az: p[i * 2 + 1],
      bx: p[(i + 1) * 2],
      bz: p[(i + 1) * 2 + 1],
      ya: deck[i],
      yb: deck[i + 1],
      hw: halfW,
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

function querySegmentIndex(index, x, z, y, maxBelow) {
  if (!index) return -Infinity;
  const arr = index.grid.get(
    Math.floor(x / index.CELL) + "," + Math.floor(z / index.CELL),
  );
  if (!arr) return -Infinity;
  let best = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i];
    const dx = s.bx - s.ax,
      dz = s.bz - s.az;
    const len2 = dx * dx + dz * dz || 1e-9;
    let t = ((x - s.ax) * dx + (z - s.az) * dz) / len2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const px = s.ax + dx * t,
      pz = s.az + dz * t;
    const ddx = x - px,
      ddz = z - pz;
    if (ddx * ddx + ddz * ddz > (s.hw + 0.3) * (s.hw + 0.3)) continue;
    const dy = s.ya + (s.yb - s.ya) * t;
    // only surfaces at (or just below) the walker's feet count, so you can
    // walk underneath a bridge without being snapped up onto its deck
    if (y >= dy - maxBelow && dy > best) best = dy;
  }
  return best;
}

export function makeRoadSurfaceAt(bridgeSegs, groundSegs) {
  const bridgeIdx = bridgeSegs.length ? makeSegmentIndex(bridgeSegs) : null;
  const groundIdx = groundSegs.length ? makeSegmentIndex(groundSegs) : null;
  return function roadSurfaceAt(x, z, y = Infinity) {
    // Bridges: strict threshold so you can walk under them.
    const by = querySegmentIndex(bridgeIdx, x, z, y, 0.75);
    // Ground roads: allow a modest step-up so smoothed roads are walkable.
    const gy = querySegmentIndex(groundIdx, x, z, y, 1.6);
    return by > gy ? by : gy;
  };
}
