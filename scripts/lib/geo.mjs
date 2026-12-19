// 2D geometry helpers shared by the pipeline: simplification, area,
// point-in-polygon and rect clipping.

export function simplifyFlat(flat, tol) {
  const n = flat.length / 2;
  if (n < 3) return flat;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const tol2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const ax = flat[a * 2],
      az = flat[a * 2 + 1];
    const bx = flat[b * 2],
      bz = flat[b * 2 + 1];
    const dx = bx - ax,
      dz = bz - az;
    const len2 = dx * dx + dz * dz || 1e-9;
    let best = -1,
      bestD = tol2;
    for (let i = a + 1; i < b; i++) {
      const px = flat[i * 2],
        pz = flat[i * 2 + 1];
      let t = ((px - ax) * dx + (pz - az) * dz) / len2;
      t = Math.max(0, Math.min(1, t));
      const qx = ax + t * dx,
        qz = az + t * dz;
      const d = (px - qx) ** 2 + (pz - qz) ** 2;
      if (d > bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++)
    if (keep[i]) out.push(flat[i * 2], flat[i * 2 + 1]);
  return out;
}

export function ringArea(flat) {
  let a = 0;
  const n = flat.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    a += flat[j * 2] * flat[i * 2 + 1] - flat[i * 2] * flat[j * 2 + 1];
  }
  return a / 2;
}

export function pointInPolyFlat(x, y, flat) {
  let inside = false;
  const n = flat.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = flat[i * 2],
      yi = flat[i * 2 + 1];
    const xj = flat[j * 2],
      yj = flat[j * 2 + 1];
    if (
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi
    )
      inside = !inside;
  }
  return inside;
}

export function clipSegment(ax, az, bx, bz, minX, minZ, maxX, maxZ) {
  const dx = bx - ax,
    dz = bz - az;
  const p = [-dx, dx, -dz, dz];
  const q = [ax - minX, maxX - ax, az - minZ, maxZ - az];
  let t0 = 0,
    t1 = 1;
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return t1 - t0 > 1e-9 ? [t0, t1] : null;
}

// Clips a polyline (flat [x,z,...]) to a rectangle, returning one clipped
// polyline (the rect is convex) or null. Keeps roads/rails/streams from
// running off the edge of the terrain mesh.
export function clipFlat(flat, rect) {
  const out = [];
  const n = flat.length / 2;
  for (let i = 1; i < n; i++) {
    const ax = flat[(i - 1) * 2],
      az = flat[(i - 1) * 2 + 1];
    const bx = flat[i * 2],
      bz = flat[i * 2 + 1];
    const c = clipSegment(
      ax,
      az,
      bx,
      bz,
      rect.minX,
      rect.minZ,
      rect.maxX,
      rect.maxZ,
    );
    if (!c) continue;
    const [t0, t1] = c;
    const sx = ax + (bx - ax) * t0,
      sz = az + (bz - az) * t0;
    const ex = ax + (bx - ax) * t1,
      ez = az + (bz - az) * t1;
    if (
      !out.length ||
      Math.abs(out[out.length - 2] - sx) > 1e-6 ||
      Math.abs(out[out.length - 1] - sz) > 1e-6
    ) {
      out.push(sx, sz);
    }
    if (
      Math.abs(out[out.length - 2] - ex) > 1e-6 ||
      Math.abs(out[out.length - 1] - ez) > 1e-6
    ) {
      out.push(ex, ez);
    }
  }
  return out.length >= 4 ? out : null;
}

// Angle (radians) of the longest edge of a ring — used to align parking bays.
export function longestEdgeAngle(ring) {
  let best = -1,
    angle = 0;
  const n = ring.length / 2 - 1;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = ring[j * 2] - ring[i * 2],
      dz = ring[j * 2 + 1] - ring[i * 2 + 1];
    const l = dx * dx + dz * dz;
    if (l > best) {
      best = l;
      angle = Math.atan2(dz, dx);
    }
  }
  return Math.round(angle * 1000) / 1000;
}
