// Geometry buffer helpers and primitive emitters for buildings.

export function principalAxis(p, n) {
  let best = 0, ax = 1, az = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const dx = p[i * 2] - p[j * 2], dz = p[i * 2 + 1] - p[j * 2 + 1];
    const l = dx * dx + dz * dz;
    if (l > best) { best = l; ax = dx; az = dz; }
  }
  const len = Math.hypot(ax, az) || 1;
  return [ax / len, az / len];
}
export function makeBuf() { return { pos: [], nor: [], uv: [], col: [], idx: [] }; }
export function appendBuf(dst, src) {
  const off = dst.pos.length / 3;
  for (let i = 0; i < src.pos.length; i++) dst.pos.push(src.pos[i]);
  for (let i = 0; i < src.nor.length; i++) dst.nor.push(src.nor[i]);
  for (let i = 0; i < src.uv.length; i++) dst.uv.push(src.uv[i]);
  for (let i = 0; i < src.col.length; i++) dst.col.push(src.col[i]);
  for (let i = 0; i < src.idx.length; i++) dst.idx.push(src.idx[i] + off);
}
export function dQuad(out, a, b, c, d, col) {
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
export function dTri(out, a, b, c, col) {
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
export function flatQuad(out, a, b, c, d, col, nx, ny, nz) {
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
export function flatTri(out, a, b, c, col, nx, ny, nz) {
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
export function pushDetailBox(out, cx, cz, y0, y1, exx, exz, ezx, ezz, hx, hz, col, { bottom = false, top = true } = {}) {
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
export function dQuadDown(out, a, b, c, d, col) { flatQuad(out, a, b, c, d, col, 0, -1, 0); }

// Roof surface quad with supplied UVs, facing up.
export function rQuad(out, a, b, c, d, col, uv) {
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
export function rTri(out, a, b, c, col, uv) {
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
export function centroid(p, n) {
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
export function pushBox(out, cx, cy, cz, hw, hh, hd, col) {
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
export function pushPyramid(out, cx, y0, cz, hw, h, hd, col) {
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
export function pushCone(out, cx, y0, cz, radius, h, sides, col) {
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
