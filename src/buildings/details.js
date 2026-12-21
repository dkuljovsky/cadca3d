// Facade extras: balconies and shop awnings on street-facing walls.

import { hash01 } from "../geo.js";
import { flatQuad, pushDetailBox } from "./geometry.js";
import { BAY, BALCONY_COLS, AWNING_COLS } from "./shared.js";

export function addBalconies(detail, edge, floorsShown, floorH, groundY, wallCol, shade, bi) {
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
export function addAwnings(detail, edge, floorH, groundY, style, bi) {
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
