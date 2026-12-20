// Smooth vertical profiles ("design grade") for ground roads and rails.
//
// Raw LiDAR heights along a road are bumpy (12 m grid, noise, and fill under bridges where
// the DTM interpolates across the gap). Grading the terrain to those raw heights makes every
// road copy the bumps. Instead each way gets a profile that is
//   1. raw terrain along the way, except where it passes UNDER a bridge deck: those samples are
//      dropped and bridged linearly (the DTM there is an interpolated fill, not the real road),
//   2. low-pass filtered along the way (triangular window, radius depends on road class),
//   3. pinned at both ends to a per-NODE target height, so all ways meeting at a junction agree
//      exactly and no steps appear between consecutive ways of one through road.
// Terrain is then graded to this profile (see gradeLine in fetch-city.mjs).

const DS = 3; // profile sample spacing along the way (m)
const CELL = 40;
const BRIDGE_END_MARGIN = 8; // within this of a bridge end it is an approach, not "under" the deck

export function createProfiler({ sampleOrig, bridges = [] }) {
  // ---------------------------------------------------------------- node targets
  const nodeCache = new Map();
  // Target height for a way end: a disc average of the terrain. A single canonical
  // radius is used for every road class so all ways meeting at a junction pin to the
  // same height (the key must not depend on road class / radius).
  const nodeTarget = (x, z, _radius = 20) => {
    const radius = 20;
    const key = Math.round(x * 10) + "," + Math.round(z * 10);
    let v = nodeCache.get(key);
    if (v === undefined) {
      let sum = 2 * sampleOrig(x, z),
        w = 2;
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        sum += sampleOrig(x + Math.cos(a) * radius, z + Math.sin(a) * radius);
        w += 1;
      }
      v = sum / w;
      nodeCache.set(key, v);
    }
    return v;
  };

  // ---------------------------------------------------------------- bridge footprints
  const grid = new Map();
  for (const b of bridges) {
    const p = b.p,
      n = p.length / 2;
    const R = (b.halfW || 4) + 4;
    const cum = [0];
    for (let i = 1; i < n; i++)
      cum.push(
        cum[i - 1] +
          Math.hypot(p[i * 2] - p[i * 2 - 2], p[i * 2 + 1] - p[i * 2 - 1]),
      );
    const L = cum[n - 1];
    if (L < 2 * BRIDGE_END_MARGIN + 4) continue; // tiny bridges can't have a meaningful "under"
    for (let i = 0; i < n - 1; i++) {
      const sg = {
        ax: p[i * 2],
        az: p[i * 2 + 1],
        bx: p[i * 2 + 2],
        bz: p[i * 2 + 3],
        s0: cum[i],
        len: cum[i + 1] - cum[i],
        L,
        R2: R * R,
      };
      const cx0 = Math.floor((Math.min(sg.ax, sg.bx) - R) / CELL),
        cx1 = Math.floor((Math.max(sg.ax, sg.bx) + R) / CELL);
      const cz0 = Math.floor((Math.min(sg.az, sg.bz) - R) / CELL),
        cz1 = Math.floor((Math.max(sg.az, sg.bz) + R) / CELL);
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const k = cx + "," + cz;
          let a = grid.get(k);
          if (!a) grid.set(k, (a = []));
          a.push(sg);
        }
      }
    }
  }
  const underBridge = (x, z) => {
    const a = grid.get(Math.floor(x / CELL) + "," + Math.floor(z / CELL));
    if (!a) return false;
    for (const s of a) {
      const dx = s.bx - s.ax,
        dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - s.ax) * dx + (z - s.az) * dz) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = s.ax + dx * t - x,
        ez = s.az + dz * t - z;
      if (ex * ex + ez * ez > s.R2) continue;
      const sp = s.s0 + s.len * t;
      if (sp >= BRIDGE_END_MARGIN && sp <= s.L - BRIDGE_END_MARGIN) return true;
    }
    return false;
  };

  // ---------------------------------------------------------------- helpers
  const boxPass = (a, r) => {
    const n = a.length,
      out = new Float64Array(n),
      pre = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + a[i];
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - r),
        hi = Math.min(n - 1, i + r);
      out[i] = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
    }
    return out;
  };

  /**
   * Returns profile(s) -> height at arc length s along polyline `p` (flat [x,z,...]),
   * low-passed with the given radius (m).
   */
  function profile(p, radius, targetRadius = 12) {
    const n = p.length / 2;
    const cum = new Float64Array(n);
    for (let i = 1; i < n; i++)
      cum[i] =
        cum[i - 1] +
        Math.hypot(p[i * 2] - p[i * 2 - 2], p[i * 2 + 1] - p[i * 2 - 1]);
    const L = cum[n - 1];
    const t0 = nodeTarget(p[0], p[1], targetRadius);
    const t1 = nodeTarget(p[(n - 1) * 2], p[(n - 1) * 2 + 1], targetRadius);
    if (L < 1) return () => t0;

    const m = Math.max(2, Math.ceil(L / DS) + 1);
    const ds = L / (m - 1);
    const raw = new Float64Array(m);
    const masked = new Uint8Array(m);
    let seg = 0;
    for (let i = 0; i < m; i++) {
      const s = i * ds;
      while (seg < n - 2 && cum[seg + 1] < s) seg++;
      const sl = cum[seg + 1] - cum[seg] || 1;
      const t = Math.min(1, Math.max(0, (s - cum[seg]) / sl));
      const x = p[seg * 2] + (p[seg * 2 + 2] - p[seg * 2]) * t;
      const z = p[seg * 2 + 1] + (p[seg * 2 + 3] - p[seg * 2 + 1]) * t;
      raw[i] = sampleOrig(x, z);
      masked[i] = underBridge(x, z) ? 1 : 0;
    }
    // bridge the masked runs (DTM fill under decks) linearly between the unmasked neighbours
    let first = -1,
      last = -1;
    for (let i = 0; i < m; i++)
      if (!masked[i]) {
        if (first < 0) first = i;
        last = i;
      }
    if (first >= 0) {
      for (let i = 0; i < first; i++) raw[i] = raw[first];
      for (let i = last + 1; i < m; i++) raw[i] = raw[last];
      let i = first;
      while (i <= last) {
        if (!masked[i]) {
          i++;
          continue;
        }
        const a = i - 1;
        let b = i;
        while (masked[b]) b++;
        for (let k = i; k < b; k++)
          raw[k] = raw[a] + ((raw[b] - raw[a]) * (k - a)) / (b - a);
        i = b;
      }
    }
    // low-pass (two box passes ≈ triangular window of the given radius)
    const r = Math.max(1, Math.round(radius / ds / 2));
    const lp = boxPass(boxPass(raw, r), r);
    // pin the ends to the shared node targets; the correction fades out along the way
    const cA = t0 - lp[0],
      cB = t1 - lp[m - 1];
    const Lc = Math.min(L, 60);
    const y = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      const s = i * ds;
      const wA = Math.max(0, 1 - s / Lc),
        wB = Math.max(0, 1 - (L - s) / Lc);
      y[i] = lp[i] + cA * wA + cB * wB;
    }
    return (s) => {
      const f = Math.min(m - 1, Math.max(0, s / ds));
      const i = Math.min(m - 2, Math.floor(f));
      return y[i] + (y[i + 1] - y[i]) * (f - i);
    };
  }

  return { profile, nodeTarget, underBridge };
}
