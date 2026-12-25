// Roof surfaces, trim and rooftop clutter: shape metrics, gable/hip/pyramid
// surfaces, chimneys, skylights, parapets and HVAC clutter.

import { pointInPoly } from "../geo.js";
import * as THREE from "three";
import { hash01 } from "../geo.js";
import {
  flatQuad, flatTri, dQuad, dQuadDown, dTri, rQuad, rTri, pushDetailBox, centroid, principalAxis,
} from "./geometry.js";
import {
  SOFFIT_COL, CHIMNEY_COLS, CHIMNEY_CAP, PARAPET_CAP, SKYLIGHT_FRAME, SKYLIGHT_GLASS, ROOF_UNIT_COLS,
} from "./shared.js";

export function addFlatRoof(out, contourPts, topY, col, holePtsList = null) {
  const o = out.pos.length / 3;
  const pts = contourPts;
  const holes = holePtsList && holePtsList.length ? holePtsList : null;
  for (let i = 0; i < pts.length; i++) {
    out.pos.push(pts[i].x, topY, pts[i].y);
    out.nor.push(0, 1, 0);
    out.uv.push(pts[i].x / 6, pts[i].y / 6);
    out.col.push(col[0], col[1], col[2]);
  }
  if (holes) {
    for (const h of holes) {
      for (let i = 0; i < h.length; i++) {
        out.pos.push(h[i].x, topY, h[i].y);
        out.nor.push(0, 1, 0);
        out.uv.push(h[i].x / 6, h[i].y / 6);
        out.col.push(col[0], col[1], col[2]);
      }
    }
  }
  let faces;
  try { faces = THREE.ShapeUtils.triangulateShape(pts, holes || []); } catch { faces = null; }
  if (faces) for (const f of faces) out.idx.push(o + f[0], o + f[2], o + f[1]);
}
export function roofMetrics(p, n) {
  const [cx, cz] = centroid(p, n);
  const [ax, az] = principalAxis(p, n);
  const px = -az, pz = ax;
  let minA = Infinity, maxA = -Infinity, minP = Infinity, maxP = -Infinity;
  let area2 = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const dx = p[i * 2] - cx, dz = p[i * 2 + 1] - cz;
    const da = dx * ax + dz * az;
    const dp = dx * px + dz * pz;
    if (da < minA) minA = da; if (da > maxA) maxA = da;
    if (dp < minP) minP = dp; if (dp > maxP) maxP = dp;
    const x0 = p[j * 2], z0 = p[j * 2 + 1], x1 = p[i * 2], z1 = p[i * 2 + 1];
    area2 += x0 * z1 - x1 * z0;
  }
  const halfL = Math.max(1.5, (maxA - minA) / 2);
  const halfW = Math.max(1.5, (maxP - minP) / 2);
  const footprintArea = Math.abs(area2) / 2;
  const bboxArea = (maxA - minA) * (maxP - minP);
  const rectangularity = bboxArea > 0 ? footprintArea / bboxArea : 0;
  return { cx, cz, ax, az, px, pz, minA, maxA, minP, maxP, halfL, halfW, rectangularity, footprintArea };
}

// Emits the roof surface into roofOut and the trim (fascia, barge boards, ridge
// cap, soffit, gable walls) into detail. Returns the local roof frame used for
// chimney / skylight placement.
export function emitRoofSurfaces(roofOut, detail, p, n, shape, eaveY, roofH, roofCol, wallCol, fasciaCol, overhang, dir, uvScale, gableOut = detail) {
  const m = roofMetrics(p, n);
  const hl = m.halfL + overhang;
  const hw = m.halfW + overhang;
  const ca = (m.minA + m.maxA) / 2, cp = (m.minP + m.maxP) / 2;
  const ox = m.cx + m.ax * ca + m.px * cp;
  const oz = m.cz + m.az * ca + m.pz * cp;
  const P = (da, dp, y) => [ox + m.ax * da + m.px * dp, y, oz + m.az * da + m.pz * dp];
  const ridgeY = eaveY + roofH;
  const soffitCol = [SOFFIT_COL[0] * (0.85 + 0.1 * fasciaCol[0]), SOFFIT_COL[1] * (0.85 + 0.1 * fasciaCol[1]), SOFFIT_COL[2] * (0.85 + 0.1 * fasciaCol[2])];

  const strip = (a, b, drop) => {
    dQuad(detail, a, b, [b[0], b[1] - drop, b[2]], [a[0], a[1] - drop, a[2]], fasciaCol);
  };
  const eaveLine = (off = 0.015) => {
    const A = P(-hl, -hw, eaveY - off), B = P(hl, -hw, eaveY - off);
    const C = P(hl, hw, eaveY - off), D = P(-hl, hw, eaveY - off);
    dQuadDown(detail, A, B, C, D, soffitCol);
  };

  let inset = 0;
  if (shape === "gabled" || shape === "hipped") {
    inset = shape === "hipped" ? Math.min(hl * 0.985, hw) : 0;
    const slopeLen = Math.hypot(hw, roofH);
    const hipLen = Math.hypot(inset, roofH);
    const A = P(-hl, -hw, eaveY), B = P(hl, -hw, eaveY), C = P(hl, hw, eaveY), D = P(-hl, hw, eaveY);
    const R0 = P(-hl + inset, 0, ridgeY), R1 = P(hl - inset, 0, ridgeY);
    const uA = -hl / uvScale, uB = hl / uvScale;
    const uR0 = (-hl + inset) / uvScale, uR1 = (hl - inset) / uvScale;
    const vR = slopeLen / uvScale;
    rQuad(roofOut, A, B, R1, R0, roofCol, [uA, 0, uB, 0, uR1, vR, uR0, vR]);
    rQuad(roofOut, C, D, R0, R1, roofCol, [uB, 0, uA, 0, uR0, vR, uR1, vR]);
    if (shape === "gabled") {
      dTri(gableOut, B, C, R1, wallCol);
      dTri(gableOut, D, A, R0, wallCol);
    } else {
      const vh = hipLen / uvScale;
      const uh = hw / uvScale;
      rTri(roofOut, B, C, R1, roofCol, [-uh, 0, uh, 0, 0, vh]);
      rTri(roofOut, D, A, R0, roofCol, [uh, 0, -uh, 0, 0, vh]);
    }
    // ridge cap
    if (hl - inset > 0.18) {
      const half = 0.17, lift = 0.075;
      const l0 = P(-hl + inset, -half, ridgeY - 0.02), r0 = P(-hl + inset, half, ridgeY - 0.02), t0 = P(-hl + inset, 0, ridgeY + lift);
      const l1 = P(hl - inset, -half, ridgeY - 0.02), r1 = P(hl - inset, half, ridgeY - 0.02), t1 = P(hl - inset, 0, ridgeY + lift);
      const capCol = [roofCol[0] * 0.78, roofCol[1] * 0.78, roofCol[2] * 0.78];
      flatQuad(detail, l0, l1, t1, t0, capCol, -m.px, 0.55, -m.pz);
      flatQuad(detail, r0, r1, t1, t0, capCol, m.px, 0.55, m.pz);
      flatTri(detail, l0, r0, t0, capCol, -m.ax, 0, -m.az);
      flatTri(detail, l1, r1, t1, capCol, m.ax, 0, m.az);
    }
    strip(A, B, 0.17);
    strip(B, C, 0.17);
    strip(C, D, 0.17);
    strip(D, A, 0.17);
    if (shape === "gabled") {
      const off = 0.025;
      const Bx = P(hl + off, -hw, eaveY), Cx = P(hl + off, hw, eaveY), R1x = P(hl + off, 0, ridgeY);
      strip(Bx, R1x, 0.15);
      strip(Cx, R1x, 0.15);
      const Ax = P(-hl - off, -hw, eaveY), Dx = P(-hl - off, hw, eaveY), R0x = P(-hl - off, 0, ridgeY);
      strip(Ax, R0x, 0.15);
      strip(Dx, R0x, 0.15);
    }
    eaveLine();
  } else if (shape === "pyramidal") {
    const apex = P(0, 0, ridgeY);
    const A = P(-hl, -hw, eaveY), B = P(hl, -hw, eaveY), C = P(hl, hw, eaveY), D = P(-hl, hw, eaveY);
    const vw = Math.hypot(hw, roofH) / uvScale;
    const vl = Math.hypot(hl, roofH) / uvScale;
    const ul = hl / uvScale, uw = hw / uvScale;
    rTri(roofOut, A, B, apex, roofCol, [-ul, 0, ul, 0, 0, vw]);
    rTri(roofOut, B, C, apex, roofCol, [-uw, 0, uw, 0, 0, vl]);
    rTri(roofOut, C, D, apex, roofCol, [ul, 0, -ul, 0, 0, vw]);
    rTri(roofOut, D, A, apex, roofCol, [uw, 0, -uw, 0, 0, vl]);
    strip(A, B, 0.17);
    strip(B, C, 0.17);
    strip(C, D, 0.17);
    strip(D, A, 0.17);
    eaveLine();
  } else {
    // skillion: single slope rising toward +perp * dir
    const A = P(-hl, -hw * dir, eaveY), B = P(hl, -hw * dir, eaveY);
    const C = P(hl, hw * dir, ridgeY), D = P(-hl, hw * dir, ridgeY);
    const C0 = P(hl, hw * dir, eaveY), D0 = P(-hl, hw * dir, eaveY);
    const slopeLen = Math.hypot(2 * hw, roofH) / uvScale;
    const ul = hl / uvScale;
    rQuad(roofOut, A, B, C, D, roofCol, [-ul, 0, ul, 0, ul, slopeLen, -ul, slopeLen]);
    dTri(gableOut, B, C0, C, wallCol);
    dTri(gableOut, A, D, D0, wallCol);
    dQuad(gableOut, D0, C0, C, D, wallCol);
    strip(A, B, 0.17);
    strip(B, C, 0.17);
    strip(C, D, 0.17);
    strip(D, A, 0.17);
    eaveLine();
  }
  return { m, ox, oz, hl, hw, ridgeY, inset, P };
}
export function addChimney(detail, fr, bi, roofH, shade) {
  const { m, hl, hw, ridgeY, inset, P } = fr;
  const h1 = hash01(bi * 3.17 + 7.1), h2 = hash01(bi * 7.31 + 1.7), h3 = hash01(bi * 5.19 + 4.3);
  const side = h1 < 0.5 ? -1 : 1;
  const spanDa = Math.max(0.2, hl - inset);
  const da = (h2 * 2 - 1) * spanDa * 0.55;
  const dp = side * hw * (0.30 + h3 * 0.22);
  const surfY = ridgeY - (Math.abs(dp) / hw) * roofH;
  const top = ridgeY + 0.42 + h3 * 0.38;
  const bottom = Math.min(surfY - 0.35, top - 0.9);
  const [cx, , cz] = P(da, dp, 0);
  const bodyCol = CHIMNEY_COLS[Math.floor(h1 * 4.99) % CHIMNEY_COLS.length];
  const bc = [bodyCol[0] * shade, bodyCol[1] * shade, bodyCol[2] * shade];
  pushDetailBox(detail, cx, cz, bottom, top, m.ax, m.az, m.px, m.pz, 0.30, 0.24, bc, { top: true });
  pushDetailBox(detail, cx, cz, top, top + 0.15, m.ax, m.az, m.px, m.pz, 0.37, 0.31, CHIMNEY_CAP, { bottom: true, top: true });
}
export function addSkylight(detail, fr, roofH, eaveY, bi) {
  const { m, hl, hw, ridgeY, inset, P } = fr;
  const side = hash01(bi * 4.7 + 2.1) < 0.5 ? -1 : 1;
  const spanDa = Math.max(0.2, hl - inset);
  const da0 = (hash01(bi * 6.3 + 9.2) * 2 - 1) * spanDa * 0.45;
  const slopeLen = Math.hypot(hw, roofH);
  const tMid = 0.36 + hash01(bi * 8.9 + 3.4) * 0.16;
  const frame = (halfDa, halfSlope, lift, col) => {
    const dt = halfSlope / slopeLen;
    const t0 = tMid - dt, t1 = tMid + dt;
    const yAt = (t) => ridgeY - t * roofH + lift;
    const p1 = P(da0 - halfDa, side * t0 * hw, yAt(t0));
    const p2 = P(da0 + halfDa, side * t0 * hw, yAt(t0));
    const p3 = P(da0 + halfDa, side * t1 * hw, yAt(t1));
    const p4 = P(da0 - halfDa, side * t1 * hw, yAt(t1));
    const nx = m.px * side * roofH / hw, nz = m.pz * side * roofH / hw;
    flatQuad(detail, p1, p2, p3, p4, col, nx, 1, nz);
  };
  frame(0.56, 0.48, 0.025, SKYLIGHT_FRAME);
  frame(0.47, 0.39, 0.045, SKYLIGHT_GLASS);
}
export function addParapet(detail, contour, yWallTop, yRoof, wallCol, height = 0.42, thickness = 0.22) {
  const N = contour.length;
  const edges = [];
  for (let i = 0; i < N; i++) {
    const a = contour[i], b = contour[(i + 1) % N];
    const dx = b.x - a.x, dz = b.y - a.y, len = Math.hypot(dx, dz);
    if (len < 0.4) { edges.push(null); continue; }
    edges.push({ a, b, len, nx: dz / len, nz: -dx / len });
  }
  const inner = new Array(N).fill(null);
  for (let i = 0; i < N; i++) {
    const e0 = edges[(i + N - 1) % N], e1 = edges[i];
    const n0x = e0 ? -e0.nx : 0, n0z = e0 ? -e0.nz : 0;
    const n1x = e1 ? -e1.nx : 0, n1z = e1 ? -e1.nz : 0;
    const sx = n0x + n1x, sz = n0z + n1z;
    const sl = Math.hypot(sx, sz);
    if (sl < 1e-4) { inner[i] = { x: contour[i].x, z: contour[i].y }; continue; }
    const mx = sx / sl, mz = sz / sl;
    const denom = Math.max(0.35, Math.abs(mx * n1x + mz * n1z));
    const d = Math.min(thickness * 2.3, thickness / denom);
    inner[i] = { x: contour[i].x + mx * d, z: contour[i].y + mz * d };
  }
  const yP = yRoof + height;
  const wallShade = [wallCol[0] * 0.92, wallCol[1] * 0.92, wallCol[2] * 0.92];
  for (let i = 0; i < N; i++) {
    const e = edges[i];
    if (!e) continue;
    const ia = inner[i], ib = inner[(i + 1) % N];
    const ax = e.a.x, az = e.a.y, bx = e.b.x, bz = e.b.y;
    flatQuad(detail, [ax, yWallTop, az], [bx, yWallTop, bz], [bx, yP, bz], [ax, yP, az], wallShade, e.nx, 0, e.nz);
    flatQuad(detail, [ax, yP, az], [bx, yP, bz], [ib.x, yP, ib.z], [ia.x, yP, ia.z], PARAPET_CAP, 0, 1, 0);
    flatQuad(detail, [ia.x, yP, ia.z], [ib.x, yP, ib.z], [ib.x, yRoof, ib.z], [ia.x, yRoof, ia.z], wallShade, -e.nx, 0, -e.nz);
  }
}
export function addRooftopClutter(detail, fr, bi, area, wallCol, baseY, footprint = null) {
  const { m, ox, oz, hl, hw, P } = fr;
  if (hl < 2.2 || hw < 2.2) return;
  let count = 0;
  if (area >= 80) count = 1;
  if (area >= 240) count = 2;
  if (area >= 420) count = 3;
  if (area >= 900) count = 4;
  const innerL = Math.max(0.5, hl - 1.3), innerW = Math.max(0.5, hw - 1.3);
  for (let k = 0; k < count; k++) {
    const hA = hash01(bi * 11.3 + k * 5.71 + 0.4);
    const hB = hash01(bi * 13.7 + k * 3.13 + 1.9);
    const hC = hash01(bi * 17.1 + k * 7.33 + 2.6);
    const hD = hash01(bi * 19.9 + k * 2.17 + 5.8);
    const da = (hA * 2 - 1) * innerL * 0.8;
    const dp = (hB * 2 - 1) * innerW * 0.8;
    const [cx, , cz] = P(da, dp, 0);
    // Bbox frame placement can land outside an L-shaped footprint:
    // that is the floating AC/chimney beside the building.
    if (footprint && !pointInPoly(cx, cz, footprint)) continue;
    if (k === 2 && area >= 620) {
      // stair bulkhead / penthouse
      const hx = 1.1 + hC * 0.6, hz = 1.2 + hD * 0.7, hh = 2.0 + hC * 0.6;
      const wc = [wallCol[0] * 0.90, wallCol[1] * 0.90, wallCol[2] * 0.90];
      pushDetailBox(detail, cx, cz, baseY, baseY + hh, m.ax, m.az, m.px, m.pz, hx, hz, wc, { top: true });
      const roofC = [PARAPET_CAP[0] * 0.92, PARAPET_CAP[1] * 0.92, PARAPET_CAP[2] * 0.92];
      pushDetailBox(detail, cx, cz, baseY + hh, baseY + hh + 0.12, m.ax, m.az, m.px, m.pz, hx + 0.12, hz + 0.12, roofC, { bottom: true, top: true });
    } else if (k === 1 && hC < 0.55) {
      // vent / flue stack
      const col = ROOF_UNIT_COLS[1];
      pushDetailBox(detail, cx, cz, baseY, baseY + 0.55 + hD * 0.35, m.ax, m.az, m.px, m.pz, 0.34, 0.30, col, { top: true });
    } else {
      // HVAC unit with a slightly raised fan housing
      const hx = 0.75 + hC * 0.65, hz = 0.6 + hD * 0.45, hh = 0.65 + hA * 0.4;
      const col = ROOF_UNIT_COLS[Math.floor(hC * 3.99) % 3];
      pushDetailBox(detail, cx, cz, baseY, baseY + hh, m.ax, m.az, m.px, m.pz, hx, hz, col, { top: true });
      const topY = baseY + hh;
      pushDetailBox(detail, cx, cz, topY, topY + 0.16, m.ax, m.az, m.px, m.pz, hx * 0.45, hz * 0.45, ROOF_UNIT_COLS[3], { top: true });
    }
  }
}
export function pickRoofShape(b, rectangularity, area) {
  const r = b.roof?.s;
  if (r) return r;
  if (b.lm) return "flat"; // landmarks use deco; keep flat base
  const k = b.k || "default";
  if (k === "mall") return "flat";
  if (k === "apartments" || k === "industrial" || k === "retail" || k === "commercial" || k === "office" || k === "civic" || k === "hospital" || k === "school" || k === "warehouse") {
    return area < 120 ? "gabled" : "flat";
  }
  if (k === "garage") return area < 60 ? "gabled" : "flat";
  if (k === "house" || k === "residential" || k === "detached" || k === "hut" || k === "cabin" || k === "farm") {
    if (rectangularity > 0.72 && area < 220) return "gabled";
    if (rectangularity > 0.72) return "hipped";
    return "gabled";
  }
  if (k === "church") return "gabled";
  if (k === "chapel") return "gabled";
  // default
  if (area < 90) return "gabled";
  if (area < 220 && rectangularity > 0.7) return "hipped";
  return "flat";
}
export function roofHeightFor(shape, b, halfW) {
  const explicit = b.roof?.h;
  if (explicit && explicit > 0.2) return Math.min(explicit, 20);
  switch (shape) {
    case "flat": return 0;
    case "pyramidal": return Math.max(1.2, Math.min(halfW * 0.9, b.h * 0.45));
    case "skillion": return Math.max(1.0, Math.min(halfW * 0.5, b.h * 0.35));
    case "hipped":
    case "gabled":
    default: return Math.max(1.4, Math.min(halfW * 0.75, b.h * 0.5));
  }
}
