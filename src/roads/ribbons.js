// Ribbon meshes following polylines: width offsetting with mitred joins,
// terrain draping, smoothed vertical profiles, stairs and embankment skirts.

import * as THREE from "three";

export const PATH_CLASSES = new Set([
  "footway",
  "path",
  "cycleway",
  "steps",
  "pedestrian",
  "track",
]);
export const MAJOR_CLASSES = new Set([
  "motorway",
  "trunk",
  "primary",
  "motorway_link",
  "trunk_link",
  "primary_link",
]);

// ------------------------------------------------------------------ ribbons

/**
 * Inserts intermediate vertices along a flat [x,z,...] polyline so no segment
 * is longer than `maxLen`. Long straight OSM segments would otherwise bridge
 * across terrain hills in a straight line and sink into the ground.
 */
export function subdivideFlat(p, maxLen) {
  const n = p.length / 2;
  let need = false;
  for (let i = 0; i < n - 1; i++) {
    if (
      Math.hypot(p[i * 2 + 2] - p[i * 2], p[i * 2 + 3] - p[i * 2 + 1]) > maxLen
    ) {
      need = true;
      break;
    }
  }
  if (!need) return p;
  const out = [p[0], p[1]];
  for (let i = 0; i < n - 1; i++) {
    const ax = p[i * 2],
      az = p[i * 2 + 1],
      bx = p[i * 2 + 2],
      bz = p[i * 2 + 3];
    const segs = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / maxLen));
    for (let k = 1; k <= segs; k++) {
      out.push(ax + ((bx - ax) * k) / segs, az + ((bz - az) * k) / segs);
    }
  }
  return out;
}

function samplePolyline(p) {
  const n = p.length / 2;
  const s = new Float64Array(n);
  for (let i = 1; i < n; i++)
    s[i] =
      s[i - 1] +
      Math.hypot(p[i * 2] - p[(i - 1) * 2], p[i * 2 + 1] - p[(i - 1) * 2 + 1]);
  const total = s[n - 1];
  const at = (d) => {
    if (d <= 0) return { x: p[0], z: p[1], i: 0, t: 0 };
    if (d >= total)
      return { x: p[(n - 1) * 2], z: p[(n - 1) * 2 + 1], i: n - 2, t: 1 };
    let i = 0;
    while (i < n - 2 && s[i + 1] < d) i++;
    const seg = s[i + 1] - s[i] || 1;
    const t = (d - s[i]) / seg;
    return {
      x: p[i * 2] + (p[(i + 1) * 2] - p[i * 2]) * t,
      z: p[i * 2 + 1] + (p[(i + 1) * 2 + 1] - p[i * 2 + 1]) * t,
      i,
      t,
    };
  };
  return { n, s, total, at };
}

export function addSteps(out, p, width, yOff, terrain, prof = null) {
  const { n, total, at } = samplePolyline(p);
  if (total < 0.4 || n < 2) {
    addRibbon(out, p, width, yOff, 4, terrain);
    return;
  }
  const treadDepth = 0.32;
  const count = Math.max(2, Math.round(total / treadDepth));
  const stepLen = total / count;
  const yStart = prof ? prof[0] : terrain.heightAt(p[0], p[1]) + yOff;
  const yEnd = prof
    ? prof[prof.length - 1]
    : terrain.heightAt(p[(n - 1) * 2], p[(n - 1) * 2 + 1]) + yOff;
  const rise = (yEnd - yStart) / count;
  const hw = width / 2;
  const minClear = 0.08;

  const pushQuad = (a, b, c, d, ua, ub, uc, ud, va, vb, vc, vd) => {
    const o = out.pos.length / 3;
    out.pos.push(
      a[0],
      a[1],
      a[2],
      b[0],
      b[1],
      b[2],
      c[0],
      c[1],
      c[2],
      d[0],
      d[1],
      d[2],
    );
    out.uv.push(ua, va, ub, vb, uc, vc, ud, vd);
    out.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  };

  // direction / normal at a point
  const frameAtD = (d) => {
    const d0 = Math.max(0, d - 0.2),
      d1 = Math.min(total, d + 0.2);
    const a = at(d0),
      b = at(d1);
    const dx = b.x - a.x,
      dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    return { nx: -dz / len, nz: dx / len, tx: dx / len, tz: dz / len };
  };

  for (let i = 0; i < count; i++) {
    const d0 = i * stepLen;
    const d1 = (i + 1) * stepLen;
    const p0 = at(d0);
    const p1 = at(d1);
    const f0 = frameAtD(d0);
    const f1 = frameAtD(d1);
    const topY = yStart + (i + 1) * rise;
    const botY = yStart + i * rise;
    const g0 = terrain.heightAt(p0.x, p0.z) + yOff;
    const g1 = terrain.heightAt(p1.x, p1.z) + yOff;
    const gm = terrain.heightAt((p0.x + p1.x) / 2, (p0.z + p1.z) / 2) + yOff;
    const liftLocal = Math.max(
      0.06,
      g0 - botY + 0.06,
      g1 - topY + 0.06,
      gm - (topY + botY) * 0.5 + 0.06,
    );
    const yTop = topY + liftLocal;
    const yBot = botY + liftLocal;

    // tread (top surface) - horizontal
    const l0 = [p0.x + f0.nx * hw, yTop, p0.z + f0.nz * hw];
    const r0 = [p0.x - f0.nx * hw, yTop, p0.z - f0.nz * hw];
    const r1 = [p1.x - f1.nx * hw, yTop, p1.z - f1.nz * hw];
    const l1 = [p1.x + f1.nx * hw, yTop, p1.z + f1.nz * hw];
    const v0 = d0 / 2,
      v1 = d1 / 2;
    pushQuad(l0, r0, r1, l1, 0, 1, 1, 0, v0, v0, v1, v1);

    // riser (front face) - vertical at d0 edge
    // only if there's a visible rise
    if (Math.abs(rise) > 0.01) {
      const rl0 = [p0.x + f0.nx * hw, yBot, p0.z + f0.nz * hw];
      const rr0 = [p0.x - f0.nx * hw, yBot, p0.z - f0.nz * hw];
      const rr0t = [p0.x - f0.nx * hw, yTop, p0.z - f0.nz * hw];
      const rl0t = [p0.x + f0.nx * hw, yTop, p0.z + f0.nz * hw];
      pushQuad(rl0, rr0, rr0t, rl0t, 0, 1, 1, 0, 0, 0, 1, 1);
    }

    // underside / side skirt to avoid floating look (thin sides)
    const sideH = Math.max(Math.abs(rise), 0.08);
    const bl = [p0.x + f0.nx * hw, yTop - sideH - 0.05, p0.z + f0.nz * hw];
    const br = [p0.x - f0.nx * hw, yTop - sideH - 0.05, p0.z - f0.nz * hw];
    const br1 = [p1.x - f1.nx * hw, yTop - sideH - 0.05, p1.z - f1.nz * hw];
    const bl1 = [p1.x + f1.nx * hw, yTop - sideH - 0.05, p1.z + f1.nz * hw];
    // left side
    pushQuad(l0, l1, bl1, bl, 0, 1, 1, 0, 0, 0, 1, 1);
    // right side
    pushQuad(r1, r0, br, br1, 0, 1, 1, 0, 0, 0, 1, 1);
  }
}

/** Left normal (unit) and mitre scale of polyline `p` at vertex i. */
export function frameAt(p, i, n) {
  const x = p[i * 2],
    z = p[i * 2 + 1];
  let nx,
    nz,
    scale = 1;
  if (i === 0) {
    const dx = p[2] - x,
      dz = p[3] - z;
    const l = Math.hypot(dx, dz) || 1;
    nx = -dz / l;
    nz = dx / l;
  } else if (i === n - 1) {
    const dx = x - p[(i - 1) * 2],
      dz = z - p[(i - 1) * 2 + 1];
    const l = Math.hypot(dx, dz) || 1;
    nx = -dz / l;
    nz = dx / l;
  } else {
    const ax = x - p[(i - 1) * 2],
      az = z - p[(i - 1) * 2 + 1];
    const bx = p[(i + 1) * 2] - x,
      bz = p[(i + 1) * 2 + 1] - z;
    const la = Math.hypot(ax, az) || 1,
      lb = Math.hypot(bx, bz) || 1;
    const n1x = -az / la,
      n1z = ax / la;
    const n2x = -bz / lb,
      n2z = bx / lb;
    const sx = n1x + n2x,
      sz = n1z + n2z;
    const sl = Math.hypot(sx, sz);
    if (sl < 1e-4) {
      nx = n1x;
      nz = n1z;
    } else {
      nx = sx / sl;
      nz = sz / sl;
      scale = 1 / Math.max(0.45, nx * n1x + nz * n1z);
    }
  }
  return { x, z, nx, nz, scale };
}

// Identifies consecutive segments belonging to the same ribbon, so the road
// surface query can blend between overlapping ways without averaging a way's
// own sub-segments (which made the queried height ripple every subdivision).
let groundGroupSeq = 0;

/**
 * Appends a ribbon following polyline `p` (flat [x,z,...]) to `out` = { pos, uv, idx }.
 * Left/right edges are offset by ±width/2 (+ lateral `shift`), mitred at bends.
 * With `yFn`, yFn(i) gives the absolute deck height of vertex i (bridges); otherwise
 * the edges are draped on the terrain plus `yOff`.
 */
export function addRibbon(
  out,
  p,
  width,
  yOff,
  texLen,
  terrain,
  shift = 0,
  yFn = null,
  smoothPasses = 0,
  elevated = false,
  walkSegs = null,
  walkHalfW = 0,
  skirtOut = null,
  levelY = null,
  lightSkirt = false,
) {
  const n = p.length / 2;
  if (n < 2) return;
  const base = out.pos.length / 3;
  let cum = 0;
  const centerY = walkSegs ? new Float64Array(n) : null;
  const skirtL = skirtOut ? new Array(n) : null;
  const skirtR = skirtOut ? new Array(n) : null;

  // Precompute smoothed centerline heights so roads follow the overall grade
  // instead of every terrain-grid bump.
  let smoothY = null;
  if (!yFn && smoothPasses > 0) {
    smoothY = new Float64Array(n);
    const baseY = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const f = frameAt(p, i, n);
      // Centerline base keeps road ends compatible with bridge deck ends.
      baseY[i] = terrain.heightAt(f.x, f.z) + yOff;
      smoothY[i] = baseY[i];
    }
    if (elevated) {
      // Motorways: build a smooth, gently graded alignment above the ground
      // instead of draping the deck over every terrain bump.
      const clear = 0.45;
      // Ground reference: the highest of the centre and both edges, so the
      // level deck clears the uphill side of a cross-slope too.
      const ground = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const f = frameAt(p, i, n);
        const hw = (width / 2) * f.scale;
        ground[i] =
          Math.max(
            terrain.heightAt(f.x, f.z),
            terrain.heightAt(f.x + f.nx * hw, f.z + f.nz * hw),
            terrain.heightAt(f.x - f.nx * hw, f.z - f.nz * hw),
          ) + yOff;
        smoothY[i] = ground[i];
      }
      if (levelY) {
        // A corridor level shared with neighbouring ways (computed by the
        // caller): overlapping ribbons agree exactly instead of crossing.
        for (let i = 0; i < n; i++) smoothY[i] = levelY[i];
      } else {
        // 1. low-pass the ground profile hard (way ends stay at the junction).
        let spacing = 0;
        for (let i = 1; i < n; i++)
          spacing += Math.hypot(
            p[i * 2] - p[(i - 1) * 2],
            p[i * 2 + 1] - p[(i - 1) * 2 + 1],
          );
        spacing = spacing / Math.max(1, n - 1) || 5;
        for (let pass = 0; pass < Math.max(160, smoothPasses * 24); pass++) {
          const prev = Float64Array.from(smoothY);
          for (let i = 1; i < n - 1; i++)
            smoothY[i] =
              prev[i - 1] * 0.25 + prev[i] * 0.5 + prev[i + 1] * 0.25;
        }
        // 2. envelope of the highest ground nearby: max over a short window
        //    (±15 m; the final clamp handles isolated peaks), then a min filter
        //    (closing keeps peaks), a light smooth and a final clamp.
        const env = new Float64Array(n);
        const R = Math.max(2, Math.round(15 / spacing));
        for (let i = 0; i < n; i++) {
          let mx = -Infinity;
          for (let q = Math.max(0, i - R); q <= Math.min(n - 1, i + R); q++)
            if (ground[q] > mx) mx = ground[q];
          env[i] = mx;
        }
        {
          const dil = Float64Array.from(env);
          for (let i = 0; i < n; i++) {
            let mn = Infinity;
            for (let q = Math.max(0, i - R); q <= Math.min(n - 1, i + R); q++)
              if (dil[q] < mn) mn = dil[q];
            env[i] = mn;
          }
        }
        for (let pass = 0; pass < 40; pass++) {
          const prev = Float64Array.from(env);
          for (let i = 1; i < n - 1; i++)
            env[i] = prev[i - 1] * 0.25 + prev[i] * 0.5 + prev[i + 1] * 0.25;
        }
        for (let i = 0; i < n; i++) if (env[i] < ground[i]) env[i] = ground[i];
        // 3. ride the smooth profile, lifted clear of the envelope.
        for (let i = 0; i < n; i++)
          smoothY[i] = Math.max(smoothY[i] + clear, env[i] + 0.2);
      }
      // 4. ease the ends back to the junction over a fade instead of pinning
      //    them abruptly (adjacent ways meet the same ground height there, and
      //    the ramp to a bridge deck blends in gradually).
      const arcs = new Float64Array(n);
      for (let i = 1; i < n; i++)
        arcs[i] =
          arcs[i - 1] +
          Math.hypot(
            p[i * 2] - p[(i - 1) * 2],
            p[i * 2 + 1] - p[(i - 1) * 2 + 1],
          );
      const total = arcs[n - 1];
      const fade = Math.min(120, total * 0.5);
      const cA = ground[0] - smoothY[0],
        cB = ground[n - 1] - smoothY[n - 1];
      for (let i = 0; i < n; i++) {
        const wA = fade > 0 ? Math.max(0, 1 - arcs[i] / fade) : 0;
        const wB = fade > 0 ? Math.max(0, 1 - (total - arcs[i]) / fade) : 0;
        smoothY[i] += cA * wA + cB * wB;
      }
      // the fade may dip under a hillside rising near the junction; keep the
      // deck above it and relax the resulting creases
      for (let pass = 0; pass < 4; pass++) {
        const prev = Float64Array.from(smoothY);
        for (let i = 1; i < n - 1; i++)
          smoothY[i] = Math.max(
            ground[i] + 0.1,
            prev[i - 1] * 0.25 + prev[i] * 0.5 + prev[i + 1] * 0.25,
          );
      }
      smoothY[0] = ground[0];
      smoothY[n - 1] = ground[n - 1];
    } else {
      // Ground reference F (centre and both edges). Instead of riding up every terrain
      // bump (sharp kinks), build an eased envelope: dilate F, blur it wide, keep >= F.
      const F = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const f = frameAt(p, i, n);
        const hw = (width / 2) * f.scale;
        F[i] = lightSkirt
          ? terrain.heightAt(f.x, f.z) + yOff // paths are tilted to the ground across their width, not raised onto it
          : Math.max(
              terrain.heightAt(f.x, f.z),
              terrain.heightAt(f.x + f.nx * hw, f.z + f.nz * hw),
              terrain.heightAt(f.x - f.nx * hw, f.z - f.nz * hw),
            ) + yOff;
      }
      let sp = 0;
      for (let i = 1; i < n; i++)
        sp += Math.hypot(p[i * 2] - p[i * 2 - 2], p[i * 2 + 1] - p[i * 2 - 1]);
      sp = sp / Math.max(1, n - 1) || 5;
      const big = smoothPasses >= 5; // roads (paths use a tighter easing)
      // paths hug the ground: a short dilation/blur only (a wide envelope lifts them off the slope)
      const Rd = lightSkirt ? 1 : Math.max(1, Math.round((big ? 14 : 6) / sp));
      const Rb = lightSkirt ? 2 : Math.max(1, Math.round((big ? 16 : 7) / sp));
      let E = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        let mx = -Infinity;
        for (let q = Math.max(0, i - Rd); q <= Math.min(n - 1, i + Rd); q++)
          if (F[q] > mx) mx = F[q];
        E[i] = mx;
      }
      for (let k = 0; k < 3; k++) {
        const prev = Float64Array.from(E);
        for (let i = 0; i < n; i++) {
          let sum = 0,
            c = 0;
          for (let q = Math.max(0, i - Rb); q <= Math.min(n - 1, i + Rb); q++) {
            sum += prev[q];
            c++;
          }
          E[i] = sum / c;
        }
      }
      for (let i = 0; i < n; i++) E[i] = Math.max(E[i], F[i]);
      // ease back to the terrain at the way ends (junctions / bridge heads)
      const fadeN = Math.max(2, Math.round(25 / sp));
      for (let i = 0; i < n; i++) {
        const d = Math.min(i, n - 1 - i);
        if (d < fadeN) {
          const w = d / fadeN,
            e = w * w * (3 - 2 * w);
          E[i] = Math.max(F[i], baseY[i] + (E[i] - baseY[i]) * e);
        }
      }
      for (let it = 0; it < 6; it++) {
        const prev = Float64Array.from(E);
        for (let i = 1; i < n - 1; i++)
          E[i] = Math.max(
            F[i],
            prev[i - 1] * 0.25 + prev[i] * 0.5 + prev[i + 1] * 0.25,
          );
      }
      for (let i = 0; i < n; i++) smoothY[i] = E[i];
      smoothY[0] = baseY[0];
      smoothY[n - 1] = baseY[n - 1];
      // Gentle ramp at ends so road/bridge connections don't dip then jump.
      if (n > 3) {
        smoothY[1] = Math.max(baseY[1], smoothY[0] * 0.65 + smoothY[1] * 0.35);
        smoothY[n - 2] = Math.max(
          baseY[n - 2],
          smoothY[n - 1] * 0.65 + smoothY[n - 2] * 0.35,
        );
      }
      if (n > 4) {
        smoothY[2] = Math.max(baseY[2], smoothY[1] * 0.35 + smoothY[2] * 0.65);
        smoothY[n - 3] = Math.max(
          baseY[n - 3],
          smoothY[n - 2] * 0.35 + smoothY[n - 3] * 0.65,
        );
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const f = frameAt(p, i, n);
    const hw = (width / 2) * f.scale;
    const lx = f.x + f.nx * (shift + hw),
      lz = f.z + f.nz * (shift + hw);
    const rx = f.x + f.nx * (shift - hw),
      rz = f.z + f.nz * (shift - hw);
    let ly, ry, cy;
    if (yFn) {
      const y = yFn(i);
      ly = y;
      ry = y;
      cy = y;
    } else if (smoothY) {
      let y;
      if (elevated) {
        // The envelope already keeps the deck above the ground; clamping to the
        // uphill edge here would re-introduce every terrain bump.
        y = smoothY[i];
      } else {
        // Smoothed profile, but never below terrain at center or either edge.
        const edgeClamp = i > 0 && i < n - 1;
        const tc = terrain.heightAt(f.x, f.z);
        const floor = lightSkirt ? tc + yOff : Math.max(
          terrain.heightAt(f.x, f.z) + yOff,
          terrain.heightAt(lx, lz) + yOff,
          terrain.heightAt(rx, rz) + yOff,
        );
        y = edgeClamp
          ? Math.max(smoothY[i], floor)
          : Math.max(smoothY[i], terrain.heightAt(f.x, f.z) + yOff);
      }
      ly = y;
      ry = y;
      cy = y;
      if (lightSkirt && !elevated) {
        // follow the cross-slope: each edge keeps the ground's height difference to the centre
        const tc = terrain.heightAt(f.x, f.z);
        const cl = (v) => (v < -0.8 ? -0.8 : v > 0.8 ? 0.8 : v);
        ly = y + cl(terrain.heightAt(lx, lz) - tc);
        ry = y + cl(terrain.heightAt(rx, rz) - tc);
      }
    } else {
      ly = terrain.heightAt(lx, lz) + yOff;
      ry = terrain.heightAt(rx, rz) + yOff;
      cy = terrain.heightAt(f.x, f.z) + yOff;
    }
    if (centerY) centerY[i] = cy;
    if (skirtL) {
      skirtL[i] = [lx, ly, lz];
      skirtR[i] = [rx, ry, rz];
    }

    out.pos.push(lx, ly, lz, rx, ry, rz);
    out.uv.push(0, cum / texLen, 1, cum / texLen);

    if (i > 0) {
      const a = base + (i - 1) * 2,
        b = a + 1,
        c = a + 2,
        d = a + 3;
      out.idx.push(a, b, c, b, d, c);
    }
    if (i < n - 1)
      cum += Math.hypot(p[(i + 1) * 2] - f.x, p[(i + 1) * 2 + 1] - f.z);
  }

  if (walkSegs && centerY) {
    const hw = walkHalfW > 0 ? walkHalfW : width / 2;
    const group = ++groundGroupSeq;
    for (let i = 0; i < n - 1; i++) {
      walkSegs.push({
        ax: p[i * 2],
        az: p[i * 2 + 1],
        bx: p[(i + 1) * 2],
        bz: p[(i + 1) * 2 + 1],
        ya: centerY[i],
        yb: centerY[i + 1],
        hw,
        g: group,
      });
    }
  }

  if (skirtOut && skirtL) {
    // Embankment sides: the wall under the road edge leans outward (batter ~1:1.4) so a raised road
    // reads as an earth embankment, not a vertical concrete cliff.
    // Paths/tracks use a lighter profile (steeper, shorter, higher trigger) so they
    // don't grow heavy skirts just to cover mild terrain undulation.
    const BATTER = lightSkirt ? 1.05 : 1.4;
    const maxRun = elevated ? 26 : lightSkirt ? 4.5 : 9;
    const heightTrig = lightSkirt ? 0.7 : 0.45;
    const sampleColor = (x, z) => {
      const c = terrain?.colors;
      const nxg = terrain?.nx,
        nzg = terrain?.nz,
        x0g = terrain?.x0,
        z0g = terrain?.z0,
        sx = terrain?.stepX,
        sz = terrain?.stepZ;
      if (!c || !nxg) return [0.45, 0.42, 0.34];
      const fx = (x - x0g) / sx,
        fz = (z - z0g) / sz;
      if (fx < 0 || fz < 0 || fx >= nxg - 1 || fz >= nzg - 1)
        return [0.45, 0.42, 0.34];
      const ix = fx | 0,
        iz = fz | 0,
        tx = fx - ix,
        tz = fz - iz;
      const k = iz * nxg + ix;
      const w0 = (1 - tx) * (1 - tz),
        w1 = tx * (1 - tz),
        w2 = (1 - tx) * tz,
        w3 = tx * tz;
      return [
        c[k * 3] * w0 +
          c[(k + 1) * 3] * w1 +
          c[(k + nxg) * 3] * w2 +
          c[(k + nxg + 1) * 3] * w3,
        c[k * 3 + 1] * w0 +
          c[(k + 1) * 3 + 1] * w1 +
          c[(k + nxg) * 3 + 1] * w2 +
          c[(k + nxg + 1) * 3 + 1] * w3,
        c[k * 3 + 2] * w0 +
          c[(k + 1) * 3 + 2] * w1 +
          c[(k + nxg) * 3 + 2] * w2 +
          c[(k + nxg + 1) * 3 + 2] * w3,
      ];
    };
    const pushSkirtQuad = (a, b, fb, fa, v0, v1) => {
      const o = skirtOut.pos.length / 3;
      skirtOut.pos.push(
        a[0],
        a[1],
        a[2],
        b[0],
        b[1],
        b[2],
        fb[0],
        fb[1],
        fb[2],
        fa[0],
        fa[1],
        fa[2],
      );
      const ha =
        Math.hypot(a[0] - fa[0], a[1] - fa[1], a[2] - fa[2]) / (texLen || 3);
      const hb =
        Math.hypot(b[0] - fb[0], b[1] - fb[1], b[2] - fb[2]) / (texLen || 3);
      skirtOut.uv.push(v0, 0, v1, 0, v1, hb, v0, ha);
      if (skirtOut.col) {
        // top edge slightly darker/earthy, bottom matches underlying terrain
        const ca = sampleColor(a[0], a[2]);
        const cb = sampleColor(b[0], b[2]);
        const cfa = sampleColor(fa[0], fa[2]);
        const cfb = sampleColor(fb[0], fb[2]);
        const topK = 0.72;
        skirtOut.col.push(
          ca[0] * topK,
          ca[1] * topK,
          ca[2] * topK,
          cb[0] * topK,
          cb[1] * topK,
          cb[2] * topK,
          cfb[0],
          cfb[1],
          cfb[2],
          cfa[0],
          cfa[1],
          cfa[2],
        );
      }
      skirtOut.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
    };
    const foot = (top, other) => {
      let ox = top[0] - other[0],
        oz = top[2] - other[2];
      const l = Math.hypot(ox, oz) || 1;
      ox /= l;
      oz /= l;
      // Walk outward only while the ground stays below the deck: if the hill
      // rises above the road, stop (the wall gets shorter or vanishes) instead
      // of turning into a flat sheet at road level that hides the road behind.
      const g0 = terrain.heightAt(top[0], top[2]) - 0.2;
      const want = Math.min(maxRun, Math.max(0, top[1] - g0) * BATTER);
      let run = 0,
        gy = g0;
      for (let step = 1; step <= 10; step++) {
        const rr = (want * step) / 10;
        const gg = terrain.heightAt(top[0] + ox * rr, top[2] + oz * rr) - 0.2;
        if (gg >= top[1] - 0.15) break;
        if (skirtOut.block && skirtOut.block(top[0] + ox * rr, top[2] + oz * rr, top[0], top[2])) break;
        run = rr;
        gy = gg;
      }
      return [
        top[0] + ox * run,
        Math.min(gy, top[1] - 0.05),
        top[2] + oz * run,
      ];
    };
    let cumS = 0;
    for (let i = 0; i < n - 1; i++) {
      const segLen = Math.hypot(
        p[(i + 1) * 2] - p[i * 2],
        p[(i + 1) * 2 + 1] - p[i * 2 + 1],
      );
      const v0 = cumS / (texLen || 3);
      const v1 = (cumS + segLen) / (texLen || 3);
      // Avoid skirts right at road ends where junction connections happen.
      if (i < 1 || i > n - 3) {
        cumS += segLen;
        continue;
      }
      const a = skirtL[i],
        b = skirtL[i + 1];
      const ga = terrain.heightAt(a[0], a[2]) - 0.2;
      const gb = terrain.heightAt(b[0], b[2]) - 0.2;
      if (a[1] - ga > heightTrig || b[1] - gb > heightTrig) {
        const fa = foot(a, skirtR[i]),
          fb = foot(b, skirtR[i + 1]);
        pushSkirtQuad(a, b, fb, fa, v0, v1);
      }
      const c = skirtR[i],
        d = skirtR[i + 1];
      const gc = terrain.heightAt(c[0], c[2]) - 0.2;
      const gd = terrain.heightAt(d[0], d[2]) - 0.2;
      if (c[1] - gc > heightTrig || d[1] - gd > heightTrig) {
        const fc = foot(c, skirtL[i]),
          fd = foot(d, skirtL[i + 1]);
        pushSkirtQuad(d, c, fc, fd, v0, v1);
      }
      cumS += segLen;
    }
  }
}

export function ribbonGeometry(out) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(out.pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(out.uv, 2));
  if (out.col && out.col.length)
    geo.setAttribute("color", new THREE.Float32BufferAttribute(out.col, 3));
  geo.setIndex(out.idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}
