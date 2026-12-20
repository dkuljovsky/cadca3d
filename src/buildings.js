// Extrudes OSM building footprints into two merged meshes:
//   - walls: textured facades (windows, mullions) with per-building vertex colour
//   - roofs: flat triangulated roofs
// Also returns a spatial hash of footprint polygons used for walking collision.

import * as THREE from "three";
import { makeFacadeSet, facadeStyleForBuilding, makeRoofMaps } from "./textures.js";
import { hash01 } from "./geo.js";

const BAY = 4;               // metres per window bay
const BAYS_PER_TILE = 4;     // facade texture holds 4 bays × 4 floors
const FLOORS_PER_TILE = 4;
const FLOOR = 3.1;           // metres per floor
const U_TILE = BAY * BAYS_PER_TILE;    // 16 m
const COLLISION_CELL = 32;
const DETAIL_CHUNK = 192;   // metres per spatial bucket of roof/facade detail
const METAL_ROOF_MATS = new Set(["metal", "metal_sheet", "sheet_metal", "tin", "zinc", "copper"]);

function principalAxis(p, n) {
  let best = 0, ax = 1, az = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const dx = p[i * 2] - p[j * 2], dz = p[i * 2 + 1] - p[j * 2 + 1];
    const l = dx * dx + dz * dz;
    if (l > best) { best = l; ax = dx; az = dz; }
  }
  const len = Math.hypot(ax, az) || 1;
  return [ax / len, az / len];
}

const C = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const FASCIA_COLS = [C(0xd8d2c4), C(0xc9c1b2), C(0xb7a892)];
const SOFFIT_COL = C(0x7c7468);
const CHIMNEY_COLS = [C(0x9c6b58), C(0xb8b0a2), C(0x8d7666), C(0xa89a8a)];
const CHIMNEY_CAP = C(0x6e6a64);
const PARAPET_CAP = C(0xb9b3a7);
const SKYLIGHT_FRAME = C(0x5c5e60);
const SKYLIGHT_GLASS = C(0x4f6474);
const ROOF_UNIT_COLS = [C(0xb8bcc0), C(0x9aa0a6), C(0xcfd0cc), C(0x8f9499)];
const BALCONY_COLS = [C(0xcac4b8), C(0xd2cdc3), C(0xb9c0c4), C(0xbfb8ab)];
const AWNING_COLS = [C(0x5d6f62), C(0x8a5a4f), C(0xb1a184), C(0x65717f), C(0x9a8c78), C(0x6f5c6b)];

function makeBuf() { return { pos: [], nor: [], uv: [], col: [], idx: [] }; }

function appendBuf(dst, src) {
  const off = dst.pos.length / 3;
  for (let i = 0; i < src.pos.length; i++) dst.pos.push(src.pos[i]);
  for (let i = 0; i < src.nor.length; i++) dst.nor.push(src.nor[i]);
  for (let i = 0; i < src.uv.length; i++) dst.uv.push(src.uv[i]);
  for (let i = 0; i < src.col.length; i++) dst.col.push(src.col[i]);
  for (let i = 0; i < src.idx.length; i++) dst.idx.push(src.idx[i] + off);
}

function dQuad(out, a, b, c, d, col) {
  let ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2];
  let vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
  let nx = uy*vz-uz*vy, ny = uz*vx-ux*vz, nz = ux*vy-uy*vx;
  const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
  const o = out.pos.length / 3;
  out.pos.push(...a, ...b, ...c, ...d);
  for (let i = 0; i < 4; i++) { out.nor.push(nx, ny, nz); out.col.push(col[0], col[1], col[2]); }
  out.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
  out.idx.push(o, o+1, o+2, o, o+2, o+3);
}

function dTri(out, a, b, c, col) {
  let ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2];
  let vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
  let nx = uy*vz-uz*vy, ny = uz*vx-ux*vz, nz = ux*vy-uy*vx;
  const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
  const o = out.pos.length / 3;
  out.pos.push(...a, ...b, ...c);
  for (let i = 0; i < 3; i++) { out.nor.push(nx, ny, nz); out.col.push(col[0], col[1], col[2]); }
  out.uv.push(0, 0, 1, 0, 0.5, 1);
  out.idx.push(o, o+1, o+2);
}

// Flat quad with an explicit desired normal (winding is fixed automatically).
function flatQuad(out, a, b, c, d, col, nx, ny, nz) {
  const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
  const ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2];
  const vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
  const cx = uy*vz-uz*vy, cy = uz*vx-ux*vz, cz = ux*vy-uy*vx;
  if (cx*nx + cy*ny + cz*nz < 0) { const t = b; b = d; d = t; }
  const o = out.pos.length / 3;
  out.pos.push(...a, ...b, ...c, ...d);
  for (let i = 0; i < 4; i++) { out.nor.push(nx, ny, nz); out.col.push(col[0], col[1], col[2]); }
  out.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
  out.idx.push(o, o+1, o+2, o, o+2, o+3);
}

function flatTri(out, a, b, c, col, nx, ny, nz) {
  const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
  const ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2];
  const vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
  const cx = uy*vz-uz*vy, cy = uz*vx-ux*vz, cz = ux*vy-uy*vx;
  if (cx*nx + cy*ny + cz*nz < 0) { const t = b; b = c; c = t; }
  const o = out.pos.length / 3;
  out.pos.push(...a, ...b, ...c);
  for (let i = 0; i < 3; i++) { out.nor.push(nx, ny, nz); out.col.push(col[0], col[1], col[2]); }
  out.uv.push(0, 0, 1, 0, 0.5, 1);
  out.idx.push(o, o+1, o+2);
}

// Orthonormal oriented box (ex / ez are unit horizontal axes), open bottom/top optional.
function pushDetailBox(out, cx, cz, y0, y1, exx, exz, ezx, ezz, hx, hz, col, { bottom = false, top = true } = {}) {
  const P = (sx, sz, y) => [
    cx + exx * sx * hx + ezx * sz * hz,
    y,
    cz + exz * sx * hx + ezz * sz * hz,
  ];
  const b00 = P(-1, -1, y0), b10 = P(1, -1, y0), b11 = P(1, 1, y0), b01 = P(-1, 1, y0);
  const t00 = P(-1, -1, y1), t10 = P(1, -1, y1), t11 = P(1, 1, y1), t01 = P(-1, 1, y1);
  flatQuad(out, b00, b10, t10, t00, col, -ezx, 0, -ezz);
  flatQuad(out, b10, b11, t11, t10, col, exx, 0, exz);
  flatQuad(out, b11, b01, t01, t11, col, ezx, 0, ezz);
  flatQuad(out, b01, b00, t00, t01, col, -exx, 0, -exz);
  if (top) flatQuad(out, t00, t10, t11, t01, col, 0, 1, 0);
  if (bottom) flatQuad(out, b00, b10, b11, b01, col, 0, -1, 0);
}

// Down-facing quad helper for soffits (explicit -Y normal).
function dQuadDown(out, a, b, c, d, col) { flatQuad(out, a, b, c, d, col, 0, -1, 0); }

// Roof surface quad with supplied UVs, facing up.
function rQuad(out, a, b, c, d, col, uv) {
  let ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2];
  let vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
  let nx = uy*vz-uz*vy, ny = uz*vx-ux*vz, nz = ux*vy-uy*vx;
  if (ny < 0) {
    const tb = b; b = d; d = tb;
    const t0 = uv[0], t1 = uv[1], t2 = uv[2], t3 = uv[3];
    uv = [t0, t1, uv[6], uv[7], uv[4], uv[5], uv[2], uv[3]];
    nx = -nx; ny = -ny; nz = -nz;
  }
  const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
  const o = out.pos.length / 3;
  out.pos.push(...a, ...b, ...c, ...d);
  for (let i = 0; i < 4; i++) { out.nor.push(nx, ny, nz); out.col.push(col[0], col[1], col[2]); }
  out.uv.push(...uv);
  out.idx.push(o, o+1, o+2, o, o+2, o+3);
}

function rTri(out, a, b, c, col, uv) {
  let ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2];
  let vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
  let nx = uy*vz-uz*vy, ny = uz*vx-ux*vz, nz = ux*vy-uy*vx;
  if (ny < 0) {
    const tb = b; b = c; c = tb;
    uv = [uv[0], uv[1], uv[4], uv[5], uv[2], uv[3]];
    nx = -nx; ny = -ny; nz = -nz;
  }
  const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
  const o = out.pos.length / 3;
  out.pos.push(...a, ...b, ...c);
  for (let i = 0; i < 3; i++) { out.nor.push(nx, ny, nz); out.col.push(col[0], col[1], col[2]); }
  out.uv.push(...uv);
  out.idx.push(o, o+1, o+2);
}

function centroid(p, n) {
  // area-weighted centroid of a simple polygon ring (flat [x,z,...])
  let a2 = 0, cx = 0, cz = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const x0 = p[j * 2], z0 = p[j * 2 + 1], x1 = p[i * 2], z1 = p[i * 2 + 1];
    const f = x0 * z1 - x1 * z0;
    a2 += f; cx += (x0 + x1) * f; cz += (z0 + z1) * f;
  }
  if (Math.abs(a2) < 1e-6) {
    let sx = 0, sz = 0;
    for (let i = 0; i < n; i++) { sx += p[i * 2]; sz += p[i * 2 + 1]; }
    return [sx / n, sz / n];
  }
  return [cx / (3 * a2), cz / (3 * a2)];
}

function pushBox(out, cx, cy, cz, hw, hh, hd, col) {
  // axis-aligned box; col is [r,g,b]
  const [r, g, b] = col;
  const x0 = cx - hw, x1 = cx + hw, y0 = cy - hh, y1 = cy + hh, z0 = cz - hd, z1 = cz + hd;
  // faces: +x,-x,+y,-y,+z,-z
  const faces = [
    [[x1,y0,z0],[x1,y0,z1],[x1,y1,z1],[x1,y1,z0],[1,0,0]],
    [[x0,y0,z1],[x0,y0,z0],[x0,y1,z0],[x0,y1,z1],[-1,0,0]],
    [[x0,y1,z0],[x1,y1,z0],[x1,y1,z1],[x0,y1,z1],[0,1,0]],
    [[x0,y0,z1],[x1,y0,z1],[x1,y0,z0],[x0,y0,z0],[0,-1,0]],
    [[x0,y0,z1],[x0,y1,z1],[x1,y1,z1],[x1,y0,z1],[0,0,1]],
    [[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],[x0,y0,z0],[0,0,-1]],
  ];
  for (const [a,bb,c2,d,nv] of faces) {
    const o = out.pos.length / 3;
    out.pos.push(...a, ...bb, ...c2, ...d);
    for (let i = 0; i < 4; i++) { out.nor.push(...nv); out.col.push(r,g,b); }
    out.uv.push(0,0,1,0,1,1,0,1);
    out.idx.push(o, o+2, o+1, o, o+3, o+2);
  }
}

function pushPyramid(out, cx, y0, cz, hw, h, hd, col) {
  // 4-sided pyramid (apex up), base at y0, top at y0+h
  const [r, g, b] = col;
  const apex = [cx, y0 + h, cz];
  const corners = [
    [cx - hw, y0, cz - hd],
    [cx + hw, y0, cz - hd],
    [cx + hw, y0, cz + hd],
    [cx - hw, y0, cz + hd],
  ];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const a = corners[i], bb = corners[j];
    // outward normal
    const ux = bb[0]-a[0], uz = bb[2]-a[2];
    const vx = apex[0]-a[0], vy = apex[1]-a[1], vz = apex[2]-a[2];
    let nx = uz * vy, ny = ux * vz - uz * vx, nz = -ux * vy;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx/=len; ny/=len; nz/=len;
    const o = out.pos.length / 3;
    out.pos.push(...a, ...bb, ...apex);
    out.nor.push(nx,ny,nz, nx,ny,nz, nx,ny,nz);
    out.col.push(r,g,b, r,g,b, r,g,b);
    out.uv.push(0,0,1,0,0.5,1);
    out.idx.push(o, o+2, o+1);
  }
  // base (facing down) - not strictly needed but harmless
  const o = out.pos.length / 3;
  out.pos.push(...corners[0], ...corners[3], ...corners[2], ...corners[1]);
  for (let i = 0; i < 4; i++) { out.nor.push(0,-1,0); out.col.push(r,g,b); }
  out.uv.push(0,0,1,0,1,1,0,1);
  out.idx.push(o, o+2, o+1, o, o+3, o+2);
}

function pushCylinder(out, cx, y0, cz, radius, h, sides, col) {
  const [r,g,b] = col;
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2;
    const a1 = ((i + 1) / sides) * Math.PI * 2;
    const x0 = cx + Math.cos(a0) * radius, z0 = cz + Math.sin(a0) * radius;
    const x1 = cx + Math.cos(a1) * radius, z1 = cz + Math.sin(a1) * radius;
    const nx = Math.cos((a0+a1)/2), nz = Math.sin((a0+a1)/2);
    const o = out.pos.length / 3;
    out.pos.push(x0,y0,z0, x1,y0,z1, x1,y0+h,z1, x0,y0+h,z0);
    for (let k=0;k<4;k++){ out.nor.push(nx,0,nz); out.col.push(r,g,b); }
    out.uv.push(0,0,1,0,1,1,0,1);
    out.idx.push(o,o+2,o+1, o,o+3,o+2);
  }
  // cap
  const o = out.pos.length / 3;
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    out.pos.push(cx + Math.cos(a)*radius, y0+h, cz + Math.sin(a)*radius);
    out.nor.push(0,1,0); out.col.push(r,g,b); out.uv.push(0,0);
  }
  for (let i = 1; i < sides - 1; i++) out.idx.push(o, o+i+1, o+i);
}

function pushCone(out, cx, y0, cz, radius, h, sides, col) {
  const [r,g,b] = col;
  const apex = [cx, y0+h, cz];
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2;
    const a1 = ((i + 1) / sides) * Math.PI * 2;
    const x0 = cx + Math.cos(a0) * radius, z0 = cz + Math.sin(a0) * radius;
    const x1 = cx + Math.cos(a1) * radius, z1 = cz + Math.sin(a1) * radius;
    const nx = Math.cos((a0+a1)/2), nz = Math.sin((a0+a1)/2), ny = radius / (h || 1);
    const nl = Math.hypot(nx,ny,nz) || 1;
    const o = out.pos.length / 3;
    out.pos.push(x0,y0,z0, x1,y0,z1, ...apex);
    for (let k=0;k<3;k++){ out.nor.push(nx/nl,ny/nl,nz/nl); out.col.push(r,g,b); }
    out.uv.push(0,0,1,0,0.5,1);
    out.idx.push(o,o+2,o+1);
  }
}

function addFlatRoof(out, contourPts, topY, col, holePtsList = null) {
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

function roofMetrics(p, n) {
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
function emitRoofSurfaces(roofOut, detail, p, n, shape, eaveY, roofH, roofCol, wallCol, fasciaCol, overhang, dir, uvScale, gableOut = detail) {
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

function addChimney(detail, fr, bi, roofH, shade) {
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

function addSkylight(detail, fr, roofH, eaveY, bi) {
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

function addParapet(detail, contour, yWallTop, yRoof, wallCol, height = 0.42, thickness = 0.22) {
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

function addRooftopClutter(detail, fr, bi, area, wallCol, baseY) {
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

function addBalconies(detail, edge, floorsShown, floorH, groundY, wallCol, shade, bi) {
  const { ax, az, bx, bz, len, nx, nz } = edge;
  const ex = (bx - ax) / len, ez = (bz - az) / len;
  const nBay = Math.max(1, Math.min(5, Math.floor(len / BAY)));
  const floorList = [];
  for (let k = 1; k < floorsShown; k++) {
    const y = groundY + k * floorH;
    if (y > groundY + 0.5) floorList.push(y);
  }
  if (!floorList.length) return;
  const slabCol = BALCONY_COLS[(bi + 1) % BALCONY_COLS.length];
  const panelCol = BALCONY_COLS[Math.floor(hash01(bi * 3.9 + 1.1) * 3.99) % BALCONY_COLS.length];
  const depth = 1.05, halfW = 1.24;
  for (let q = 0; q < nBay; q++) {
    const pick = hash01(bi * 5.3 + q * 2.7 + 0.9);
    if (nBay > 1 && pick > 0.72) continue;
    if (pick < 0.12) continue;
    const t = (q + 0.5) * (len / nBay);
    const wx = ax + ex * t, wz = az + ez * t;
    for (const fy of floorList) {
      const y0 = fy - 0.14, y1 = fy + 0.02;
      const cx = wx + nx * (depth / 2), cz = wz + nz * (depth / 2);
      pushDetailBox(detail, cx, cz, y0, y1, ex, ez, nx, nz, halfW, depth / 2, slabCol, { bottom: true, top: true });
      const yTop = fy + 0.95, yBot = fy + 0.02;
      const ox0 = wx + nx * depth, oz0 = wz + nz * depth;
      // front panel
      flatQuad(detail,
        [ox0 - ex * halfW, yBot, oz0 - ez * halfW], [ox0 + ex * halfW, yBot, oz0 + ez * halfW],
        [ox0 + ex * halfW, yTop, oz0 + ez * halfW], [ox0 - ex * halfW, yTop, oz0 - ez * halfW],
        panelCol, nx, 0, nz);
      // side panels
      for (const s of [-1, 1]) {
        const px = wx + ex * halfW * s, pz = wz + ez * halfW * s;
        flatQuad(detail,
          [px, yBot, pz], [px + nx * depth, yBot, pz + nz * depth],
          [px + nx * depth, yTop, pz + nz * depth], [px, yTop, pz],
          panelCol, ex * s, 0, ez * s);
      }
    }
  }
}

function addAwnings(detail, edge, floorH, groundY, style, bi) {
  const { ax, az, bx, bz, len, nx, nz } = edge;
  const ex = (bx - ax) / len, ez = (bz - az) / len;
  const nBay = Math.max(1, Math.min(5, Math.floor(len / BAY)));
  const yMount = groundY + floorH * 0.80;
  const proj = 0.95, drop = 0.36, valance = 0.20, halfW = 1.42;
  for (let q = 0; q < nBay; q++) {
    const h = hash01(bi * 6.1 + q * 3.7 + 2.2);
    if (style === "commercial" && h < 0.28) continue;
    const t = (q + 0.5) * (len / nBay);
    const wx = ax + ex * t, wz = az + ez * t;
    const col = AWNING_COLS[Math.floor(hash01(bi * 4.3 + q * 1.9) * 5.99) % AWNING_COLS.length];
    const pL0 = [wx - ex * halfW, yMount, wz - ez * halfW];
    const pR0 = [wx + ex * halfW, yMount, wz + ez * halfW];
    const pL1 = [wx - ex * halfW + nx * proj, yMount - drop, wz - ez * halfW + nz * proj];
    const pR1 = [wx + ex * halfW + nx * proj, yMount - drop, wz + ez * halfW + nz * proj];
    const nUpX = nx * drop, nUpZ = nz * drop;
    // sloped canvas (two-sided material)
    flatQuad(detail, pL0, pR0, pR1, pL1, col, nUpX, proj, nUpZ);
    // front valance
    flatQuad(detail, pL1, pR1, [pR1[0], pR1[1] - valance, pR1[2]], [pL1[0], pL1[1] - valance, pL1[2]], col, nx, 0, nz);
  }
}

function pickRoofShape(b, rectangularity, area) {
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
  // default
  if (area < 90) return "gabled";
  if (area < 220 && rectangularity > 0.7) return "hipped";
  return "flat";
}

function roofHeightFor(shape, b, halfW) {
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

function addLandmarkDeco(out, lm, p, n, baseY, topY, minX, maxX, minZ, maxZ) {
  const [cx, cz] = centroid(p, n);
  const span = Math.max(4, Math.min(maxX - minX, maxZ - minZ));
  const stone = [0.78, 0.74, 0.68];
  const dark = [0.38, 0.34, 0.32];
  const roofRed = [0.58, 0.30, 0.24];
  const metal = [0.55, 0.58, 0.62];
  const gold = [0.82, 0.72, 0.38];

  if (lm.t === "church" || lm.t === "chapel") {
    const chapel = lm.t === "chapel";
    const tw = Math.min(span * 0.28, chapel ? 2.2 : 3.6);
    const hw = Math.max(1.2, tw);
    const towerH = Math.max(chapel ? 6 : 10, (topY - baseY) * (chapel ? 0.55 : 0.75));
    const towerBase = topY - 0.2;
    const towerTop = towerBase + towerH;
    // tower body
    pushBox(out, cx, towerBase + towerH / 2, cz, hw, towerH / 2, hw, stone);
    // belfry band
    pushBox(out, cx, towerTop - hw * 0.35, cz, hw * 1.05, hw * 0.35, hw * 1.05, dark);
    // pyramidal spire
    const spireH = hw * (chapel ? 1.8 : 2.4);
    pushPyramid(out, cx, towerTop, cz, hw * 1.05, spireH, hw * 1.05, roofRed);
    // cross
    const crossBase = towerTop + spireH;
    const crossH = chapel ? 1.2 : 2.0;
    const crossW = crossH * 0.45;
    pushBox(out, cx, crossBase + crossH * 0.5, cz, 0.12, crossH * 0.5, 0.12, gold);
    pushBox(out, cx, crossBase + crossH * 0.68, cz, crossW * 0.5, 0.1, 0.12, gold);
  } else if (lm.t === "townhall") {
    // small cupola / lantern
    const hw = Math.min(span * 0.18, 2.2);
    const base = topY - 0.1;
    const h = Math.max(2.2, hw * 1.6);
    pushBox(out, cx, base + h / 2, cz, hw, h / 2, hw, stone);
    pushPyramid(out, cx, base + h, cz, hw * 1.15, hw * 1.4, hw * 1.15, roofRed);
    // flagpole
    pushBox(out, cx, base + h + hw * 1.4 + 1.2, cz, 0.06, 1.2, 0.06, metal);
  } else if (lm.t === "tower") {
    // slender top cap
    const r = Math.max(1.0, Math.min(span * 0.28, 2.8));
    const capH = Math.max(2.5, r * 1.8);
    pushCone(out, cx, topY - 0.1, cz, r * 1.05, capH, 10, roofRed);
    pushBox(out, cx, topY + capH + 0.8, cz, 0.08, 0.8, 0.08, metal);
  } else if (lm.t === "historic") {
    // small ornamental roof marker
    const hw = Math.min(span * 0.12, 1.2);
    const h = Math.max(1.5, hw * 1.8);
    pushPyramid(out, cx, topY - 0.1, cz, hw, h, hw, roofRed);
  } else if (lm.t === "hospital") {
    // red cross marker on roof
    const red = [0.82, 0.18, 0.16];
    const white = [0.96, 0.95, 0.93];
    const s = Math.min(2.2, Math.max(1.2, span * 0.06));
    const base = topY - 0.05;
    const arm = s * 0.32;
    // white backing slab
    pushBox(out, cx, base + s * 0.5, cz, s * 0.65, s * 0.5, s * 0.65, white);
    // cross vertical
    pushBox(out, cx, base + s * 0.55, cz, arm, s * 0.55, arm * 0.55, red);
    // cross horizontal
    pushBox(out, cx, base + s * 0.7, cz, s * 0.55, arm * 0.55, arm * 0.55, red);
  } else if (lm.t === "cultural") {
    // Signature cultural house / "Kysucká hviezda": modernist civic mass with a
    // raised central volume, bold entrance canopy and a vertical accent mast.
    const [ax, az] = principalAxis(p, n);
    const pxn = -az, pzn = ax;
    let minA = Infinity, maxA = -Infinity, minP = Infinity, maxP = -Infinity;
    for (let i = 0; i < n; i++) {
      const dx = p[i * 2] - cx, dz = p[i * 2 + 1] - cz;
      const da = dx * ax + dz * az;
      const dp = dx * pxn + dz * pzn;
      if (da < minA) minA = da; if (da > maxA) maxA = da;
      if (dp < minP) minP = dp; if (dp > maxP) maxP = dp;
    }
    const halfL = Math.max(6, (maxA - minA) / 2);
    const halfW = Math.max(5, (maxP - minP) / 2);
    const midA = (minA + maxA) / 2, midP = (minP + maxP) / 2;
    const rcx = cx + ax * midA + pxn * midP;
    const rcz = cz + az * midA + pzn * midP;
    const P = (da, dp, y) => [rcx + ax * da + pxn * dp, y, rcz + az * da + pzn * dp];
    const quad = (a, b, c, d, col) => {
      const ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2];
      const vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
      let nx = uy*vz-uz*vy, ny = uz*vx-ux*vz, nz = ux*vy-uy*vx;
      const nl = Math.hypot(nx,ny,nz)||1; nx/=nl; ny/=nl; nz/=nl;
      const o = out.pos.length/3;
      out.pos.push(...a,...b,...c,...d);
      for(let i=0;i<4;i++){ out.nor.push(nx,ny,nz); out.col.push(col[0],col[1],col[2]); }
      out.uv.push(0,0,1,0,1,1,0,1);
      out.idx.push(o,o+1,o+2,o,o+2,o+3);
    };

    const plaster = [0.90, 0.88, 0.83];
    const plasterDark = [0.74, 0.73, 0.70];
    const glass = [0.30, 0.46, 0.60];
    const accent = [0.72, 0.25, 0.22]; // subtle red accent band
    const metal = [0.45, 0.47, 0.50];

    // raised central hall / stage-house volume
    const cL = Math.min(halfL * 0.55, 9);
    const cW = Math.min(halfW * 0.55, 7);
    const cBase = topY - 0.05;
    const cH = Math.max(4.2, Math.min(7.0, halfW * 0.45));
    const cTop = cBase + cH;
    const cA = P(-cL, -cW, cBase), cB = P(cL, -cW, cBase), cC = P(cL, cW, cBase), cD = P(-cL, cW, cBase);
    const tA = P(-cL, -cW, cTop), tB = P(cL, -cW, cTop), tC = P(cL, cW, cTop), tD = P(-cL, cW, cTop);
    quad(cA,cB,tB,tA, plaster);
    quad(cB,cC,tC,tB, plasterDark);
    quad(cC,cD,tD,tC, plaster);
    quad(cD,cA,tA,tD, plasterDark);
    quad(tA,tB,tC,tD, [0.68,0.67,0.66]); // roof
    // accent band
    const bandY = cBase + cH * 0.72;
    quad(P(-cL-0.05,-cW-0.05,bandY), P(cL+0.05,-cW-0.05,bandY), P(cL+0.05,-cW-0.05,bandY+0.45), P(-cL-0.05,-cW-0.05,bandY+0.45), accent);

    // front glass foyer strip
    const fz = -halfW - 0.25;
    quad(P(-cL*0.7, fz, baseY), P(cL*0.7, fz, baseY), P(cL*0.7, fz, baseY + Math.min(4.0, cH*0.75)), P(-cL*0.7, fz, baseY + Math.min(4.0, cH*0.75)), glass);

    // entrance canopy
    const canY = baseY + 3.4;
    const canD = 3.2;
    const canL = Math.min(halfL * 0.75, 10);
    quad(P(-canL, fz-canD, canY), P(canL, fz-canD, canY), P(canL, fz+0.2, canY), P(-canL, fz+0.2, canY), [0.62,0.62,0.63]);
    quad(P(-canL, fz+0.2, canY-0.16), P(canL, fz+0.2, canY-0.16), P(canL, fz-canD, canY-0.16), P(-canL, fz-canD, canY-0.16), [0.52,0.52,0.53]);
    for (const da of [-canL+0.8, -canL*0.33, canL*0.33, canL-0.8]) {
      const sx = rcx + ax * da + pxn * (fz - canD + 0.25);
      const sz = rcz + az * da + pzn * (fz - canD + 0.25);
      pushBox(out, sx, baseY + (canY-baseY)/2, sz, 0.12, (canY-baseY)/2, 0.12, metal);
    }

    // vertical signature mast / "Hviezda" accent
    const mastX = rcx + ax * (cL + 1.8) + pxn * (-cW * 0.2);
    const mastZ = rcz + az * (cL + 1.8) + pzn * (-cW * 0.2);
    pushBox(out, mastX, cBase + cH + 3.2, mastZ, 0.16, 3.2, 0.16, metal);
    pushBox(out, mastX, cBase + cH + 6.1, mastZ, 1.2, 0.12, 0.12, metal);
    pushBox(out, mastX, cBase + cH + 5.2, mastZ, 0.9, 0.12, 0.12, metal);
  }
}

export function buildBuildings(city, terrain, anisotropy = 8) {
  const WALL_STYLES = ["default", "residential", "apartment", "commercial", "industrial", "historic", "retail", "garage", "mall", "government"];
  const walls = {};
  for (const st of WALL_STYLES) walls[st] = { pos: [], nor: [], uv: [], col: [], idx: [] };
  const roofs = { tile: makeBuf(), metal: makeBuf(), flat: makeBuf() };
  const deco = { pos: [], nor: [], uv: [], col: [], idx: [] };
  const detail = makeBuf();       // structural pieces, always drawn
  const detailChunks = new Map(); // ornamental pieces, bucketed by location for distance culling
  const shapes = [];
  const grid = new Map();
  const col = new THREE.Color();
  const v2 = new THREE.Vector2();

  for (let bi = 0; bi < city.buildings.length; bi++) {
    const b = city.buildings[bi];
    const p = b.p;
    const n = p.length / 2 - 1; // last point repeats the first
    if (n < 3) continue;

    // signed area: > 0 means counter-clockwise in (x, z)
    let area2 = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      area2 += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1];
    }
    if (Math.abs(area2) < 2) continue;
    const ccw = area2 > 0;
    const vx = (i) => p[(ccw ? i : n - 1 - i) * 2];
    const vz = (i) => p[(ccw ? i : n - 1 - i) * 2 + 1];

    // ground-following base, flat roof above the highest corner
    let minH = Infinity, maxH = -Infinity;
    for (let i = 0; i < n; i++) {
      const hh = terrain.heightAt(p[i * 2], p[i * 2 + 1]);
      if (hh < minH) minH = hh;
      if (hh > maxH) maxH = hh;
    }
    const baseY = minH - 2.5;
    const topY = maxH + b.h;
    const wallH = topY - baseY;
    if (wallH < 0.5) continue;

    // Facade rows are anchored to the real ground level (not the buried wall
    // base) so doors, shopfronts and plinths sit at street level.
    const groundY = (minH + maxH) * 0.5 + 0.03;
    const shownFloors = Math.max(1, Math.min(FLOORS_PER_TILE, Math.round((topY - groundY) / FLOOR)));
    const floorH = Math.max(2.0, (topY - groundY) / shownFloors);
    const tileH = floorH * FLOORS_PER_TILE;
    const vBase = (baseY - groundY) / tileH;
    const vTop = shownFloors / FLOORS_PER_TILE;

    col.setHex(b.c);
    if (b.lm && (b.lm.t === "church" || b.lm.t === "chapel" || b.lm.t === "historic" || b.lm.t === "townhall")) {
      // stone / plaster look for notable masonry landmarks
      col.lerp(new THREE.Color(0xd8d2c6), b.lm.t === "townhall" ? 0.25 : 0.45);
    } else if (b.lm && b.lm.t === "cultural") {
      // signature civic/cultural building: clean light plaster with slight warmth
      col.lerp(new THREE.Color(0xf0ebe2), 0.55);
    }
    const shade = 0.9 + hash01(bi * 1.37 + 3) * 0.18;
    let cr = col.r * shade, cg = col.g * shade, cb = col.b * shade;
    const facadeStyle = facadeStyleForBuilding(b);
    // Retail texture: white/metallic base with a few light lower-half shades.
    if (facadeStyle === "retail") {
      const retailTints = [
        [1.00, 1.00, 1.00], // white
        [0.96, 0.96, 0.94], // off-white
        [0.93, 0.94, 0.96], // cool light gray
        [0.98, 0.96, 0.92], // warm cream
        [0.90, 0.92, 0.93], // light steel
      ];
      const t = retailTints[Math.abs((((b.p?.[0] || 0) * 10) | 0) + (((b.p?.[1] || 0) * 10) | 0) * 7) % retailTints.length];
      cr = t[0]; cg = t[1]; cb = t[2];
    } else if (facadeStyle === "mall") {
      // Keep glass texture's blue-gray tone.
      cr = 1; cg = 1; cb = 1;
    } else if (facadeStyle === "garage") {
      const garageTints = [
        [0.92, 0.93, 0.94], // light metallic
        [0.86, 0.87, 0.88], // steel
        [0.95, 0.94, 0.90], // light cream
        [0.82, 0.83, 0.84], // darker metal
        [0.88, 0.90, 0.86], // pale green-gray
      ];
      const t = garageTints[Math.abs((((b.p?.[0] || 0) * 10) | 0) + (((b.p?.[1] || 0) * 10) | 0) * 5) % garageTints.length];
      cr = t[0]; cg = t[1]; cb = t[2];
    }
    const W = walls[facadeStyle] || walls.default;

    // ---- walls
    const wallEdges = [];
    let cum = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = vx(i), az = vz(i), bx = vx(j), bz = vz(j);
      const dx = bx - ax, dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const nx = dz / len, nz = -dx / len; // outward normal for CCW ring
      const u0 = cum / U_TILE, u1 = (cum + len) / U_TILE;
      cum += len;
      if (facadeStyle === "apartment" || facadeStyle === "retail" || facadeStyle === "commercial") {
        wallEdges.push({ ax, az, bx, bz, len, nx, nz });
      }

      const o = W.pos.length / 3;
      W.pos.push(ax, baseY, az, bx, baseY, bz, bx, topY, bz, ax, topY, az);
      W.nor.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
      W.uv.push(u0, vBase, u1, vBase, u1, vTop, u0, vTop);
      W.col.push(cr, cg, cb, cr, cg, cb, cr, cg, cb, cr, cg, cb);
      // counter-clockwise seen from outside so the geometric normal matches (nx, nz)
      W.idx.push(o, o + 2, o + 1, o, o + 3, o + 2);
    }

    // inner courtyard walls (holes)
    const holeContours = [];
    if (b.holes && b.holes.length) {
      for (const hp of b.holes) {
        const hn = hp.length / 2 - 1;
        if (hn < 3) continue;
        // ensure CW winding for hole (opposite of outer) so normals face into courtyard
        let ha2 = 0;
        for (let i = 0; i < hn; i++) {
          const j = (i + 1) % hn;
          ha2 += hp[i * 2] * hp[j * 2 + 1] - hp[j * 2] * hp[i * 2 + 1];
        }
        if (Math.abs(ha2) < 1) continue;
        const hCw = ha2 < 0; // CW in (x,z)
        const hvx = (i) => hp[(hCw ? i : hn - 1 - i) * 2];
        const hvz = (i) => hp[(hCw ? i : hn - 1 - i) * 2 + 1];
        const hContour = [];
        for (let i = 0; i < hn; i++) hContour.push(new THREE.Vector2(hvx(i), hvz(i)));
        holeContours.push(hContour);

        let hcum = 0;
        for (let i = 0; i < hn; i++) {
          const j = (i + 1) % hn;
          const ax = hvx(i), az = hvz(i), bx = hvx(j), bz = hvz(j);
          const dx = bx - ax, dz = bz - az;
          const len = Math.hypot(dx, dz);
          if (len < 0.05) continue;
          const nx = dz / len, nz = -dx / len; // outward from building mass = into courtyard for CW hole
          const u0 = hcum / U_TILE, u1 = (hcum + len) / U_TILE;
          hcum += len;

          const o = W.pos.length / 3;
          W.pos.push(ax, baseY, az, bx, baseY, bz, bx, topY, bz, ax, topY, az);
          W.nor.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
          W.uv.push(u0, vBase, u1, vBase, u1, vTop, u0, vTop);
          W.col.push(cr, cg, cb, cr, cg, cb, cr, cg, cb, cr, cg, cb);
          W.idx.push(o, o + 2, o + 1, o, o + 3, o + 2);
        }
      }
    }

    // ---- roof
    const contour = [];
    for (let i = 0; i < n; i++) contour.push(v2.clone().set(vx(i), vz(i)));
    // Determine roof shape. Landmarks keep a flat base (their deco sits on top).
    const fpArea = Math.abs(area2) / 2;
    const m = roofMetrics(p, n);
    let shape = pickRoofShape(b, m.rectangularity, fpArea);
    if (b.lm) shape = "flat";
    if (b.k === "shelter") shape = "flat";
    // complex/non-rectangular footprints: pitched bbox roof would bleed past walls
    if (shape !== "flat" && (n > 8 || m.rectangularity < 0.82)) shape = "flat";
    // very small or very large buildings: keep flat (avoids odd blobs)
    if (shape !== "flat" && (fpArea < 35 || fpArea > 450)) shape = "flat";
    // holed footprints need a proper flat cap with holes
    if (holeContours.length) shape = "flat";

    // Roof color: explicit OSM roof:colour > roof:material > heuristic.
    const roofColArr = [cr * 0.92, cg * 0.92, cb * 0.92];
    // Soft, dusty roof colours (muted terracotta/slate) instead of saturated primaries.
    const roofNamed = { red:0xc27a6a,brown:0x9c8371,green:0x8a9d83,grey:0xa5a39e,gray:0xa5a39e,blue:0x8b9cb3,black:0x70706e,white:0xe2e0da,orange:0xcb9370,darkgrey:0x80807d,darkgray:0x80807d,lightgrey:0xc4c3bd,lightgray:0xc4c3bd,maroon:0x93695f,silver:0xc9ccd0,teal:0x88a3a0,olive:0x94987b,navy:0x66758d};
    const roofMatColor = { roof_tiles:0xc27d6a, tile:0xc27d6a, tiles:0xc27d6a, slate:0x7b8087, metal:0x9ea3aa, metal_sheet:0x9ea3aa, sheet_metal:0x9ea3aa, copper:0x90a99a, tin:0xacb1b7, zinc:0xacb1b7, wood:0x9f8772, thatch:0xaa9c76, concrete:0xacaba6, eternit:0xa0a29d, asbestos:0xa0a29d, glass:0xafc2d2, tar_paper:0x787876, asphalt_shingle:0x80807d, gravel:0x9d9d98, plastic:0xadb5b9, grass:0x91a47b };
    const setRoofHex = (hex) => { const rc = new THREE.Color(hex); roofColArr[0]=rc.r; roofColArr[1]=rc.g; roofColArr[2]=rc.b; };
    let roofColorSet = false;
    if (b.roof && b.roof.c) {
      const hex = String(b.roof.c).toLowerCase().trim();
      const mhex = hex.match(/^#([0-9a-f]{6})$/i);
      if (roofNamed[hex] !== undefined) { setRoofHex(roofNamed[hex]); roofColorSet = true; }
      else if (mhex) { setRoofHex(parseInt(mhex[1], 16)); roofColorSet = true; }
    }
    if (!roofColorSet && b.roof && b.roof.m) {
      const mat = String(b.roof.m).toLowerCase().trim();
      if (roofMatColor[mat] !== undefined) { setRoofHex(roofMatColor[mat]); roofColorSet = true; }
    }
    if (!roofColorSet) {
      // Heuristic by kind/shape for the common untagged case.
      const k = b.k || "default";
      let base = 0x9fa09d; // neutral flat
      if (shape === "gabled" || shape === "hipped" || shape === "pyramidal") {
        const pick = [0xc47f6d, 0xbd7a6b, 0xb47b6b, 0xa18877, 0x998c82, 0xc28a73][(Math.abs(((b.p?.[0]||0)*10)|0) + ((b.h*10)|0)) % 6];
        base = pick;
        if (k === "industrial" || k === "warehouse") base = 0xa3a8ab;
      } else if (shape === "skillion") {
        base = (k === "industrial" || k === "warehouse") ? 0x9fa4a9 : 0xb48c7b;
      } else {
        // flat
        if (k === "apartments" || k === "commercial" || k === "office" || k === "civic" || k === "hospital" || k === "school" || k === "retail" || k === "mall") base = 0xa7a9a8;
        else if (k === "industrial" || k === "warehouse" || k === "garage") base = 0x999ea1;
        else if (k === "shelter") base = 0xb0ada3;
        else base = 0xb0a59b;
      }
      if (b.lm && (b.lm.t === "church" || b.lm.t === "chapel")) base = 0xb77b68;
      if (b.lm && b.lm.t === "cultural") base = 0xa3a4a5;
      setRoofHex(base);
    }
    const rsShade = 0.94 + hash01(bi * 2.11) * 0.14;
    roofColArr[0] *= rsShade; roofColArr[1] *= rsShade; roofColArr[2] *= rsShade;

    const roofH = roofHeightFor(shape, b, m.halfW);
    const roofLift = 0.12;
    const bDetail = makeBuf();
    const roofOverhang = 0.35;
    const wallColArr = [cr, cg, cb];
    const fasciaBase = FASCIA_COLS[Math.floor(hash01(bi * 7.7 + 1.3) * 2.99) % FASCIA_COLS.length];
    const fasciaCol = [fasciaBase[0] * shade, fasciaBase[1] * shade, fasciaBase[2] * shade];
    const roofMatName = b.roof && b.roof.m ? String(b.roof.m).toLowerCase().trim() : "";
    const roofKind = shape === "flat"
      ? "flat"
      : (METAL_ROOF_MATS.has(roofMatName) || ["industrial", "warehouse", "garage"].includes(b.k || ""))
        ? "metal" : "tile";
    const roofOut = roofs[roofKind];
    const flatTopY = topY + roofLift;
    const kind = b.k || "default";
    let fr = null;
    if (shape !== "flat" && roofH > 0.3) {
      const dir = (hash01(bi * 9.7) < 0.5) ? 1 : -1;
      const effShape = ["gabled", "hipped", "pyramidal", "skillion"].includes(shape) ? shape : "gabled";
      const uvScale = roofKind === "metal" ? 4.0 : 2.6;
      fr = emitRoofSurfaces(roofOut, bDetail, p, n, effShape, topY + roofLift, roofH, roofColArr, wallColArr, fasciaCol, roofOverhang, dir, uvScale, detail);
      const pitched = fpArea >= 40 && fr.hw >= 1.9 && fr.hl >= 1.9;
      if (pitched && effShape !== "skillion" && kind !== "garage" && kind !== "shelter" &&
          kind !== "industrial" && kind !== "warehouse" && kind !== "retail" && kind !== "mall" &&
          hash01(bi * 2.37 + 0.5) < 0.62) {
        addChimney(bDetail, fr, bi, roofH, 0.9 + hash01(bi * 3.3) * 0.16);
      }
      if (pitched && effShape !== "skillion" && roofH >= 0.9 && !b.lm &&
          (facadeStyle === "residential" || facadeStyle === "apartment" || facadeStyle === "default") &&
          hash01(bi * 4.91 + 2.37) < 0.34) {
        addSkylight(bDetail, fr, roofH, topY + roofLift, bi);
        if (fr.hl - fr.inset > 4.5 && hash01(bi * 9.13 + 1.2) < 0.5) addSkylight(bDetail, fr, roofH, topY + roofLift, bi + 17.3);
      }
    } else {
      addFlatRoof(roofOut, contour, flatTopY, roofColArr, holeContours.length ? holeContours : null);
      const wantParapet = fpArea >= 60 && !b.lm && kind !== "shelter" && kind !== "church" &&
        kind !== "chapel" && !(kind === "garage" && fpArea < 120);
      if (wantParapet) addParapet(bDetail, contour, topY, flatTopY, wallColArr);
      const clutterKinds = ["apartments", "commercial", "office", "civic", "hospital", "school", "retail", "mall", "industrial", "warehouse"];
      if (!holeContours.length && fpArea >= 80 && !b.lm &&
          (clutterKinds.includes(kind) || (kind === "default" && fpArea >= 200))) {
        const ca = (m.minA + m.maxA) / 2, cp = (m.minP + m.maxP) / 2;
        const fox = m.cx + m.ax * ca + m.px * cp, foz = m.cz + m.az * ca + m.pz * cp;
        const flatFr = {
          m, ox: fox, oz: foz, hl: m.halfL, hw: m.halfW, ridgeY: flatTopY, inset: 0,
          P: (da, dp, y) => [fox + m.ax * da + m.px * dp, y, foz + m.az * da + m.pz * dp],
        };
        addRooftopClutter(bDetail, flatFr, bi, fpArea, wallColArr, flatTopY);
      }
    }

    // ---- facade extras: apartment balconies / shop awnings on the longest street-facing wall
    if (wallEdges.length && (facadeStyle === "apartment" || facadeStyle === "retail" || facadeStyle === "commercial")) {
      let best = wallEdges[0];
      for (const e of wallEdges) if (e.len > best.len) best = e;
      if (best.len >= 5.5) {
        if (facadeStyle === "apartment") addBalconies(bDetail, best, shownFloors, floorH, groundY, wallColArr, shade, bi);
        else addAwnings(bDetail, best, floorH, groundY, facadeStyle, bi);
      }
    }

    // Bucket this building's ornamental detail by location so it can be
    // hidden as a whole once the camera is far away.
    if (bDetail.idx.length) {
      const key = Math.floor(m.cx / DETAIL_CHUNK) + "," + Math.floor(m.cz / DETAIL_CHUNK);
      let buf = detailChunks.get(key);
      if (!buf) detailChunks.set(key, (buf = makeBuf()));
      appendBuf(buf, bDetail);
    }

    // ---- collision footprint
    const fp = new Float32Array(n * 2);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = p[i * 2], z = p[i * 2 + 1];
      fp[i * 2] = x;
      fp[i * 2 + 1] = z;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const si = shapes.length;
    const shapeRec = { p: fp, minX, maxX, minZ, maxZ, topY: maxH + b.h, baseY: maxH };
    if (b.holes && b.holes.length) {
      shapeRec.holes = b.holes.map((hp) => {
        const a = new Float32Array(hp.length - 2); // drop duplicate closing point
        for (let i = 0; i < a.length; i++) a[i] = hp[i];
        return a;
      });
    }
    shapes.push(shapeRec);
    if (b.h > 1.4) { // low kerbs/garages still block, everything collides
      const cx0 = Math.floor(minX / COLLISION_CELL), cx1 = Math.floor(maxX / COLLISION_CELL);
      const cz0 = Math.floor(minZ / COLLISION_CELL), cz1 = Math.floor(maxZ / COLLISION_CELL);
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cx + "," + cz;
          let arr = grid.get(key);
          if (!arr) grid.set(key, (arr = []));
          arr.push(si);
        }
      }
    }

    // landmark silhouette extras (spire/tower/cupola)
    if (b.lm) addLandmarkDeco(deco, b.lm, p, n, baseY, topY, minX, maxX, minZ, maxZ);
  }

  const facadeSet = makeFacadeSet(anisotropy);
  const wallMeshes = [];
  const wallMats = [];
  let totalWallVerts = 0;
  let totalWallTris = 0;
  for (const st of WALL_STYLES) {
    const W = walls[st];
    if (!W.idx.length) continue;
    const wallGeo = new THREE.BufferGeometry();
    wallGeo.setAttribute("position", new THREE.Float32BufferAttribute(W.pos, 3));
    wallGeo.setAttribute("normal", new THREE.Float32BufferAttribute(W.nor, 3));
    wallGeo.setAttribute("uv", new THREE.Float32BufferAttribute(W.uv, 2));
    wallGeo.setAttribute("color", new THREE.Float32BufferAttribute(W.col, 3));
    wallGeo.setIndex(W.idx);
    wallGeo.computeBoundingSphere();
    const tex = facadeSet[st] || facadeSet.default;
    const wallMat = new THREE.MeshStandardMaterial({
      map: tex.map,
      bumpMap: tex.bumpMap,
      bumpScale: st === "historic" ? 1.05 : st === "garage" ? 0.9 : 0.8,
      emissiveMap: tex.emissiveMap,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0,
      vertexColors: true,
      roughness: st === "mall" ? 0.18 : st === "industrial" ? 0.96 : st === "historic" ? 0.94 : 0.9,
      metalness: st === "mall" ? 0.28 : st === "commercial" ? 0.04 : 0.0,
      side: THREE.DoubleSide,
    });
    wallMat.onBeforeCompile = (shader) => {
      shader.uniforms.glassMap = { value: tex.glassMap };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vBldWorldPos;")
        .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvBldWorldPos = worldPosition.xyz;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vBldWorldPos;\nuniform sampler2D glassMap;")
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
           float litHash = fract(sin(dot(floor(vBldWorldPos.xz / 10.0), vec2(12.9898, 78.233))) * 43758.5453);
           totalEmissiveRadiance *= step(0.38, litHash);
           // Glossy window glass up close: cheap sky reflection with fresnel,
           // faded out past ~30 m so it costs nothing at city scale.
           float camDist = distance(cameraPosition, vBldWorldPos);
           float nearFade = 1.0 - smoothstep(20.0, 30.0, camDist);
           if (nearFade > 0.0) {
             float glassMask = texture2D(glassMap, vMapUv).r;
             if (glassMask > 0.05) {
               vec3 Vw = normalize(cameraPosition - vBldWorldPos);
               vec3 Nw = normalize((vec4(normalize(vNormal), 0.0) * viewMatrix).xyz);
               if (dot(Nw, Vw) < 0.0) Nw = -Nw;
               float fres = pow(1.0 - clamp(dot(Nw, Vw), 0.0, 1.0), 3.0);
               vec3 R = reflect(-Vw, Nw);
               vec3 sky = mix(vec3(0.28, 0.34, 0.42), vec3(0.72, 0.82, 0.95), clamp(R.y * 1.6 + 0.25, 0.0, 1.0));
               vec3 gloss = sky * (0.45 + 0.55 * fres);
               gloss += vec3(0.95, 0.88, 0.72) * pow(max(R.y, 0.0), 16.0) * 0.25;
               diffuseColor.rgb = mix(diffuseColor.rgb, gloss, glassMask * nearFade * 0.75);
             }
           }`
        );
    };
    wallMat.customProgramCacheKey = () => "bld-night-lit";
    const wallMesh = new THREE.Mesh(wallGeo, wallMat);
    wallMesh.castShadow = true;
    wallMesh.receiveShadow = true;
    wallMesh.name = "building-walls-" + st;
    wallMeshes.push(wallMesh);
    wallMats.push(wallMat);
    totalWallVerts += W.pos.length / 3;
    totalWallTris += W.idx.length / 3;
  }
  const wallMesh = wallMeshes[0] || null;
  const wallMat = wallMats[0] || null;

  const roofSet = makeRoofMaps(anisotropy);
  const roofMeshes = [];
  let roofMesh = null;
  let roofTriangles = 0;
  for (const kind of ["tile", "metal", "flat"]) {
    const R = roofs[kind];
    if (!R.idx.length) continue;
    const roofGeo = new THREE.BufferGeometry();
    roofGeo.setAttribute("position", new THREE.Float32BufferAttribute(R.pos, 3));
    roofGeo.setAttribute("normal", new THREE.Float32BufferAttribute(R.nor, 3));
    roofGeo.setAttribute("uv", new THREE.Float32BufferAttribute(R.uv, 2));
    roofGeo.setAttribute("color", new THREE.Float32BufferAttribute(R.col, 3));
    roofGeo.setIndex(R.idx);
    roofGeo.computeBoundingSphere();
    const tex = roofSet[kind] || roofSet.tile;
    const roofMat = new THREE.MeshStandardMaterial({
      map: tex.map,
      bumpMap: tex.bumpMap,
      bumpScale: kind === "tile" ? 1.15 : kind === "metal" ? 0.95 : 1.0,
      vertexColors: true,
      roughness: kind === "metal" ? 0.55 : kind === "flat" ? 0.97 : 0.93,
      metalness: kind === "metal" ? 0.22 : 0.0,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(roofGeo, roofMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = "building-roofs-" + kind;
    roofMeshes.push(mesh);
    if (!roofMesh) roofMesh = mesh;
    roofTriangles += R.idx.length / 3;
  }

  let detailMesh = null;
  const detailChunkMeshes = [];
  let detailTriangles = detail.idx.length / 3;
  if (detail.idx.length || detailChunks.size) {
    const dMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    const makeDetailGeo = (buf) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(buf.pos, 3));
      g.setAttribute("normal", new THREE.Float32BufferAttribute(buf.nor, 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(buf.uv, 2));
      g.setAttribute("color", new THREE.Float32BufferAttribute(buf.col, 3));
      g.setIndex(buf.idx);
      g.computeBoundingSphere();
      return g;
    };
    if (detail.idx.length) {
      detailMesh = new THREE.Mesh(makeDetailGeo(detail), dMat);
      detailMesh.castShadow = true;
      detailMesh.receiveShadow = true;
      detailMesh.name = "building-details-structural";
    }
    for (const [key, buf] of detailChunks) {
      const g = makeDetailGeo(buf);
      const mesh = new THREE.Mesh(g, dMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = "building-details-" + key;
      mesh.userData.center = g.boundingSphere.center.clone();
      mesh.userData.radius = g.boundingSphere.radius;
      // Static world-space geometry: skip the per-frame matrix compose.
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      detailChunkMeshes.push(mesh);
      detailTriangles += buf.idx.length / 3;
    }
  }

  let landmarkMesh = null;
  if (deco.idx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(deco.pos, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(deco.nor, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(deco.uv, 2));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(deco.col, 3));
    geo.setIndex(deco.idx);
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.08,
    });
    landmarkMesh = new THREE.Mesh(geo, mat);
    landmarkMesh.castShadow = true;
    landmarkMesh.receiveShadow = true;
    landmarkMesh.name = "landmarks";
  }

  return {
    wallMesh,
    wallMeshes,
    wallMat,
    wallMats,
    roofMesh,
    roofMeshes,
    detailMesh,
    detailChunkMeshes,
    landmarkMesh,
    collision: { shapes, grid, cell: COLLISION_CELL },
    stats: {
      buildings: shapes.length,
      wallVertices: totalWallVerts,
      wallTriangles: totalWallTris,
      roofTriangles,
      detailTriangles,
      landmarks: deco.idx.length / 3,
    },
  };
}
