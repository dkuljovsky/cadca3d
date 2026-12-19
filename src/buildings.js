// Extrudes OSM building footprints into two merged meshes:
//   - walls: textured facades (windows, mullions) with per-building vertex colour
//   - roofs: flat triangulated roofs
// Also returns a spatial hash of footprint polygons used for walking collision.

import * as THREE from "three";
import { makeFacadeSet, facadeStyleForBuilding, makeRoofTexture } from "./textures.js";
import { hash01 } from "./geo.js";

const BAY = 4;               // metres per window bay
const BAYS_PER_TILE = 4;     // facade texture holds 4 bays × 4 floors
const FLOORS_PER_TILE = 4;
const FLOOR = 3.1;           // metres per floor
const U_TILE = BAY * BAYS_PER_TILE;    // 16 m
const COLLISION_CELL = 32;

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

function pushGableRoof(out, cx, cz, ax, az, halfL, halfW, baseY, roofH, col, overhang = 0.6) {
  // Gable roof oriented along axis (ax,az). Perpendicular (px,pz).
  const px = -az, pz = ax;
  const hl = halfL + overhang;
  const hw = halfW + overhang;
  const eaveY = baseY;
  const ridgeY = baseY + roofH;
  // corners: A= -axis -perp, B= +axis -perp, C= +axis +perp, D= -axis +perp
  const P = (da, dp, y) => [cx + ax * da + px * dp, y, cz + az * da + pz * dp];
  const A = P(-hl, -hw, eaveY), B = P(hl, -hw, eaveY), C = P(hl, hw, eaveY), D = P(-hl, hw, eaveY);
  const R0 = P(-hl, 0, ridgeY), R1 = P(hl, 0, ridgeY);

  const quad = (a, b, c, d) => {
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
  const tri = (a,b,c) => {
    const ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2];
    const vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
    let nx = uy*vz-uz*vy, ny = uz*vx-ux*vz, nz = ux*vy-uy*vx;
    const nl = Math.hypot(nx,ny,nz)||1; nx/=nl; ny/=nl; nz/=nl;
    const o = out.pos.length/3;
    out.pos.push(...a,...b,...c);
    for(let i=0;i<3;i++){ out.nor.push(nx,ny,nz); out.col.push(col[0],col[1],col[2]); }
    out.uv.push(0,0,1,0,0.5,1);
    out.idx.push(o,o+1,o+2);
  };
  // two slopes
  quad(A, B, R1, R0); // side -perp
  quad(C, D, R0, R1); // side +perp
  // gable ends
  tri(B, C, R1);
  tri(D, A, R0);
  // soffit / underside (optional, keeps it from looking hollow from above angles)
  quad(A, D, C, B);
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

function addFlatRoof(out, contourPts, topY, col, overhang = 0, holePtsList = null) {
  const o = out.pos.length / 3;
  let pts = contourPts;
  let holes = holePtsList && holePtsList.length ? holePtsList : null;
  // Overhang is ambiguous with holes; skip it for holed footprints.
  if (overhang > 0.01 && !holes) {
    let cx = 0, cz = 0;
    for (const p of contourPts) { cx += p.x; cz += p.y; }
    cx /= contourPts.length; cz /= contourPts.length;
    pts = contourPts.map((p) => {
      const dx = p.x - cx, dz = p.y - cz;
      const len = Math.hypot(dx, dz) || 1;
      return new THREE.Vector2(p.x + (dx / len) * overhang, p.y + (dz / len) * overhang);
    });
  }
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

function emitGable(out, p, n, baseY, roofH, col, overhang = 0.35, hipFrac = 0) {
  const m = roofMetrics(p, n);
  const hl = m.halfL + overhang;
  const hw = m.halfW + overhang;
  const ridgeY = baseY + roofH;
  const ridgeInset = Math.min(hl * 0.95, Math.max(0, hw * hipFrac));
  const P = (da, dp, y) => [m.cx + m.ax * da + m.px * dp, y, m.cz + m.az * da + m.pz * dp];
  const A = P(-hl, -hw, baseY), B = P(hl, -hw, baseY), C = P(hl, hw, baseY), D = P(-hl, hw, baseY);
  const R0 = P(-hl + ridgeInset, 0, ridgeY), R1 = P(hl - ridgeInset, 0, ridgeY);
  const quad = (a, b, c, d, wantDown = false) => {
    let ux=b[0]-a[0], uy=b[1]-a[1], uz=b[2]-a[2];
    let vx=c[0]-a[0], vy=c[1]-a[1], vz=c[2]-a[2];
    let nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
    const nl=Math.hypot(nx,ny,nz)||1; nx/=nl; ny/=nl; nz/=nl;
    // ensure outward orientation (slopes up, soffit down)
    let aa=a, bb=b, cc=c, dd=d;
    if ((!wantDown && ny < -0.01) || (wantDown && ny > 0.01)) {
      nx=-nx; ny=-ny; nz=-nz; aa=a; bb=d; cc=c; dd=b;
    }
    const o=out.pos.length/3;
    out.pos.push(...aa,...bb,...cc,...dd);
    for(let i=0;i<4;i++){ out.nor.push(nx,ny,nz); out.col.push(col[0],col[1],col[2]); }
    out.uv.push(0,0,1,0,1,1,0,1);
    out.idx.push(o,o+1,o+2,o,o+2,o+3);
  };
  const tri = (a,b,c) => {
    let ux=b[0]-a[0], uy=b[1]-a[1], uz=b[2]-a[2];
    let vx=c[0]-a[0], vy=c[1]-a[1], vz=c[2]-a[2];
    let nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
    const nl=Math.hypot(nx,ny,nz)||1; nx/=nl; ny/=nl; nz/=nl;
    let aa=a, bb=b, cc=c;
    if (ny < -0.01) { nx=-nx; ny=-ny; nz=-nz; aa=a; bb=c; cc=b; }
    const o=out.pos.length/3;
    out.pos.push(...aa,...bb,...cc);
    for(let i=0;i<3;i++){ out.nor.push(nx,ny,nz); out.col.push(col[0],col[1],col[2]); }
    out.uv.push(0,0,1,0,0.5,1);
    out.idx.push(o,o+1,o+2);
  };
  // side slopes
  quad(A, B, R1, R0);
  quad(C, D, R0, R1);
  // gable/hip ends
  tri(B, C, R1);
  tri(D, A, R0);
  // soffit (facing down)
  quad(A, D, C, B, true);
}

function emitPyramidalRoof(out, p, n, baseY, roofH, col, overhang = 0.3) {
  const m = roofMetrics(p, n);
  const hl = m.halfL + overhang;
  const hw = m.halfW + overhang;
  const apex = [m.cx, baseY + roofH, m.cz];
  const P = (da, dp, y) => [m.cx + m.ax * da + m.px * dp, y, m.cz + m.az * da + m.pz * dp];
  const A = P(-hl, -hw, baseY), B = P(hl, -hw, baseY), C = P(hl, hw, baseY), D = P(-hl, hw, baseY);
  const tri = (a,b,c) => {
    let ux=b[0]-a[0], uy=b[1]-a[1], uz=b[2]-a[2];
    let vx=c[0]-a[0], vy=c[1]-a[1], vz=c[2]-a[2];
    let nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
    const nl=Math.hypot(nx,ny,nz)||1; nx/=nl; ny/=nl; nz/=nl;
    let aa=a, bb=b, cc=c;
    if (ny < -0.01) { nx=-nx; ny=-ny; nz=-nz; aa=a; bb=c; cc=b; }
    const o=out.pos.length/3;
    out.pos.push(...aa,...bb,...cc);
    for(let i=0;i<3;i++){ out.nor.push(nx,ny,nz); out.col.push(col[0],col[1],col[2]); }
    out.uv.push(0,0,1,0,0.5,1);
    out.idx.push(o,o+1,o+2);
  };
  tri(A,B,apex); tri(B,C,apex); tri(C,D,apex); tri(D,A,apex);
  // soffit
  const quad = (a,b,c,d) => {
    let ux=b[0]-a[0], uy=b[1]-a[1], uz=b[2]-a[2];
    let vx=c[0]-a[0], vy=c[1]-a[1], vz=c[2]-a[2];
    let nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
    const nl=Math.hypot(nx,ny,nz)||1; nx/=nl; ny/=nl; nz/=nl;
    let aa=a, bb=b, cc=c, dd=d;
    if (ny > 0.01) { nx=-nx; ny=-ny; nz=-nz; aa=a; bb=d; cc=c; dd=b; }
    const o=out.pos.length/3;
    out.pos.push(...aa,...bb,...cc,...dd);
    for(let i=0;i<4;i++){ out.nor.push(nx,ny,nz); out.col.push(col[0],col[1],col[2]); }
    out.uv.push(0,0,1,0,1,1,0,1);
    out.idx.push(o,o+1,o+2,o,o+2,o+3);
  };
  quad(A,D,C,B);
}

function emitSkillionRoof(out, p, n, baseY, roofH, col, overhang = 0.35, dir = 1) {
  const m = roofMetrics(p, n);
  const hl = m.halfL + overhang;
  const hw = m.halfW + overhang;
  const P = (da, dp, y) => [m.cx + m.ax * da + m.px * dp, y, m.cz + m.az * da + m.pz * dp];
  const lowY = baseY, highY = baseY + roofH;
  const A = P(-hl, -hw * dir, lowY), B = P(hl, -hw * dir, lowY), C = P(hl, hw * dir, highY), D = P(-hl, hw * dir, highY);
  const C0 = P(hl, hw * dir, lowY), D0 = P(-hl, hw * dir, lowY);
  const quad = (a,b,c,d, wantDown=false) => {
    let ux=b[0]-a[0], uy=b[1]-a[1], uz=b[2]-a[2];
    let vx=c[0]-a[0], vy=c[1]-a[1], vz=c[2]-a[2];
    let nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
    const nl=Math.hypot(nx,ny,nz)||1; nx/=nl; ny/=nl; nz/=nl;
    let aa=a,bb=b,cc=c,dd=d;
    if ((!wantDown && ny < -0.01) || (wantDown && ny > 0.01)) { nx=-nx; ny=-ny; nz=-nz; aa=a; bb=d; cc=c; dd=b; }
    const o=out.pos.length/3;
    out.pos.push(...aa,...bb,...cc,...dd);
    for(let i=0;i<4;i++){ out.nor.push(nx,ny,nz); out.col.push(col[0],col[1],col[2]); }
    out.uv.push(0,0,1,0,1,1,0,1);
    out.idx.push(o,o+1,o+2,o,o+2,o+3);
  };
  const tri = (a,b,c, wantDown=false) => {
    let ux=b[0]-a[0], uy=b[1]-a[1], uz=b[2]-a[2];
    let vx=c[0]-a[0], vy=c[1]-a[1], vz=c[2]-a[2];
    let nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
    const nl=Math.hypot(nx,ny,nz)||1; nx/=nl; ny/=nl; nz/=nl;
    let aa=a,bb=b,cc=c;
    if ((!wantDown && ny < -0.01) || (wantDown && ny > 0.01)) { nx=-nx; ny=-ny; nz=-nz; aa=a; bb=c; cc=b; }
    const o=out.pos.length/3;
    out.pos.push(...aa,...bb,...cc);
    for(let i=0;i<3;i++){ out.nor.push(nx,ny,nz); out.col.push(col[0],col[1],col[2]); }
    out.uv.push(0,0,1,0,0.5,1);
    out.idx.push(o,o+1,o+2);
  };
  quad(A, B, C, D);   // sloped top
  tri(B, C0, C);      // side wall (+axis end)
  tri(A, D, D0);      // side wall (-axis end)
  quad(D0, C0, C, D);  // high back wall
  quad(A, D0, C0, B, true);  // soffit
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
  const WALL_STYLES = ["default", "residential", "apartment", "commercial", "industrial", "historic", "retail", "garage", "mall"];
  const walls = {};
  for (const st of WALL_STYLES) walls[st] = { pos: [], nor: [], uv: [], col: [], idx: [] };
  const roofPos = [], roofNor = [], roofUv = [], roofCol = [], roofIdx = [];
  const deco = { pos: [], nor: [], uv: [], col: [], idx: [] };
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

    const floors = Math.max(1, Math.round(wallH / FLOOR));
    const vTop = floors / FLOORS_PER_TILE;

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

      const o = W.pos.length / 3;
      W.pos.push(ax, baseY, az, bx, baseY, bz, bx, topY, bz, ax, topY, az);
      W.nor.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
      W.uv.push(u0, 0, u1, 0, u1, vTop, u0, vTop);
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
          W.uv.push(u0, 0, u1, 0, u1, vTop, u0, vTop);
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
    const roofNamed = { red:0xb85a4a,brown:0x8b6a55,green:0x6e8a63,grey:0x8f8d88,gray:0x8f8d88,blue:0x6f86a3,black:0x555555,white:0xd8d8d2,orange:0xc47a4a,darkgrey:0x666664,darkgray:0x666664,lightgrey:0xb8b8b2,lightgray:0xb8b8b2,maroon:0x7a3e34,silver:0xbfc3c7,teal:0x6f8f8a,olive:0x7d8260,navy:0x44556f};
    const roofMatColor = { roof_tiles:0xb45f4a, tile:0xb45f4a, tiles:0xb45f4a, slate:0x5f646a, metal:0x8a8f96, metal_sheet:0x8a8f96, sheet_metal:0x8a8f96, copper:0x7d9a87, tin:0x9aa0a6, zinc:0x9aa0a6, wood:0x8a6a4f, thatch:0x9b8a5a, concrete:0x9a9994, eternit:0x8d8f8a, asbestos:0x8d8f8a, glass:0x9fb6c8, tar_paper:0x5f5f5d, asphalt_shingle:0x6a6a68, gravel:0x8a8a86, plastic:0x9aa3a8, grass:0x7a8e5d };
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
      let base = 0x8f8b84; // neutral flat
      if (shape === "gabled" || shape === "hipped" || shape === "pyramidal") {
        const pick = [0xb45f4a, 0xa95a4a, 0x9e5a48, 0x8c6a58, 0x7f6f66, 0xb06a52][(Math.abs(((b.p?.[0]||0)*10)|0) + ((b.h*10)|0)) % 6];
        base = pick;
        if (k === "industrial" || k === "warehouse") base = 0x8f9498;
      } else if (shape === "skillion") {
        base = (k === "industrial" || k === "warehouse") ? 0x8b9096 : 0xa06a56;
      } else {
        // flat
        if (k === "apartments" || k === "commercial" || k === "office" || k === "civic" || k === "hospital" || k === "school" || k === "retail" || k === "mall") base = 0x8d8e8c;
        else if (k === "industrial" || k === "warehouse" || k === "garage") base = 0x7f8488;
        else if (k === "shelter") base = 0x9a978d;
        else base = 0x9a8f86;
      }
      if (b.lm && (b.lm.t === "church" || b.lm.t === "chapel")) base = 0xa25745;
      if (b.lm && b.lm.t === "cultural") base = 0x8a8b8d;
      setRoofHex(base);
    }
    const rsShade = 0.90 + hash01(bi * 2.11) * 0.20;
    roofColArr[0] *= rsShade; roofColArr[1] *= rsShade; roofColArr[2] *= rsShade;

    const roofH = roofHeightFor(shape, b, m.halfW);
    const roofOut = { pos: roofPos, nor: roofNor, uv: roofUv, col: roofCol, idx: roofIdx };

    const roofLift = 0.12;
    const roofOverhang = 0.35;
    if (shape === "gabled" && roofH > 0.3) {
      emitGable(roofOut, p, n, topY + roofLift, roofH, roofColArr, roofOverhang, 0);
    } else if (shape === "hipped" && roofH > 0.3) {
      // hipped: gable with ridge inset (approximation)
      const hip = Math.min(0.95, Math.max(0.35, m.halfW / Math.max(0.1, m.halfL)));
      emitGable(roofOut, p, n, topY + roofLift, roofH, roofColArr, roofOverhang, Math.min(0.85, hip));
    } else if (shape === "pyramidal" && roofH > 0.3) {
      emitPyramidalRoof(roofOut, p, n, topY + roofLift, roofH, roofColArr, roofOverhang);
    } else if (shape === "skillion" && roofH > 0.3) {
      const dir = (hash01(bi * 9.7) < 0.5) ? 1 : -1;
      emitSkillionRoof(roofOut, p, n, topY + roofLift, roofH, roofColArr, roofOverhang, dir);
    } else {
      addFlatRoof(roofOut, contour, topY + roofLift, roofColArr, holeContours.length ? 0 : roofOverhang, holeContours.length ? holeContours : null);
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
    const shapeRec = { p: fp, minX, maxX, minZ, maxZ };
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
      emissiveMap: tex.emissiveMap,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0,
      vertexColors: true,
      roughness: st === "mall" ? 0.18 : st === "industrial" ? 0.96 : st === "historic" ? 0.94 : 0.9,
      metalness: st === "mall" ? 0.28 : st === "commercial" ? 0.04 : 0.0,
      side: THREE.DoubleSide,
    });
    wallMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vBldWorldPos;")
        .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvBldWorldPos = worldPosition.xyz;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vBldWorldPos;")
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
           float litHash = fract(sin(dot(floor(vBldWorldPos.xz / 10.0), vec2(12.9898, 78.233))) * 43758.5453);
           totalEmissiveRadiance *= step(0.38, litHash);`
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

  let roofMesh = null;
  if (roofIdx.length) {
    const roofGeo = new THREE.BufferGeometry();
    roofGeo.setAttribute("position", new THREE.Float32BufferAttribute(roofPos, 3));
    roofGeo.setAttribute("normal", new THREE.Float32BufferAttribute(roofNor, 3));
    roofGeo.setAttribute("uv", new THREE.Float32BufferAttribute(roofUv, 2));
    roofGeo.setAttribute("color", new THREE.Float32BufferAttribute(roofCol, 3));
    roofGeo.setIndex(roofIdx);
    roofGeo.computeBoundingSphere();
    const roofMat = new THREE.MeshStandardMaterial({
      map: makeRoofTexture(anisotropy),
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    roofMesh = new THREE.Mesh(roofGeo, roofMat);
    roofMesh.castShadow = true;
    roofMesh.receiveShadow = true;
    roofMesh.name = "building-roofs";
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
    landmarkMesh,
    collision: { shapes, grid, cell: COLLISION_CELL },
    stats: { buildings: shapes.length, wallVertices: totalWallVerts, wallTriangles: totalWallTris, landmarks: deco.idx.length / 3 },
  };
}
