// Roof textures: clay tiles, metal sheeting and flat-bitumen maps, cached
// per anisotropy.

import { makeCanvas, canvasTex, speckle, wrapBlotch, mulberry } from "./core.js";

const roofMapCache = new Map();
function buildRoofTileMaps() {
  const S = 512, TILE = 64, ROWS = S / TILE;
  const rnd = mulberry(4021);
  const [c, ctx] = makeCanvas(S, S);
  const [bc, bctx] = makeCanvas(S, S);
  ctx.fillStyle = "#dedcd7";
  ctx.fillRect(0, 0, S, S);
  bctx.fillStyle = "#9a9a9a";
  bctx.fillRect(0, 0, S, S);

  for (let row = 0; row < ROWS; row++) {
    const y = row * TILE;
    const off = (row % 2) * (TILE / 2);
    for (let k = -1; k <= S / TILE; k++) {
      const x = k * TILE + off;
      const v = 0.84 + rnd() * 0.14;
      const warm = (rnd() - 0.5) * 0.035;
      const baseR = Math.min(255, 226 * v * (1 + warm));
      const baseG = Math.min(255, 223 * v);
      const baseB = Math.min(255, 221 * v * (1 - warm));
      // tile body
      const g = ctx.createLinearGradient(x, 0, x + TILE, 0);
      g.addColorStop(0, `rgb(${baseR * 0.80 | 0},${baseG * 0.80 | 0},${baseB * 0.80 | 0})`);
      g.addColorStop(0.22, `rgb(${baseR * 0.98 | 0},${baseG * 0.98 | 0},${baseB * 0.98 | 0})`);
      g.addColorStop(0.55, `rgb(${Math.min(255, baseR * 1.04) | 0},${Math.min(255, baseG * 1.04) | 0},${Math.min(255, baseB * 1.04) | 0})`);
      g.addColorStop(0.82, `rgb(${baseR * 0.94 | 0},${baseG * 0.94 | 0},${baseB * 0.94 | 0})`);
      g.addColorStop(1, `rgb(${baseR * 0.78 | 0},${baseG * 0.78 | 0},${baseB * 0.78 | 0})`);
      ctx.fillStyle = g;
      ctx.fillRect(x, y, TILE, TILE);
      // subtle vertical barrel shading inside each tile
      const hg = ctx.createLinearGradient(0, y, 0, y + TILE);
      hg.addColorStop(0, "rgba(30,28,26,0.20)");
      hg.addColorStop(0.14, "rgba(30,28,26,0.03)");
      hg.addColorStop(0.84, "rgba(255,255,255,0.13)");
      hg.addColorStop(1, "rgba(250,248,244,0.34)");
      ctx.fillStyle = hg;
      ctx.fillRect(x, y, TILE, TILE);
      // shadow under the overlapping row lip
      ctx.fillStyle = "rgba(28,26,24,0.42)";
      ctx.fillRect(x, y + TILE - 2.5, TILE, 2.5);
      ctx.fillStyle = "rgba(28,26,24,0.26)";
      ctx.fillRect(x, y, 1.5, TILE);
      // chipped / weathered corners on a few tiles
      if (rnd() < 0.18) {
        ctx.fillStyle = "rgba(40,36,32,0.18)";
        ctx.fillRect(x + rnd() * (TILE - 10), y + rnd() * (TILE - 8), 6 + rnd() * 7, 3 + rnd() * 4);
      }
      // bump: raised barrel center, groove at tile joints and under the lip
      const bg = bctx.createLinearGradient(x, 0, x + TILE, 0);
      bg.addColorStop(0, "#585858");
      bg.addColorStop(0.16, "#8e8e8e");
      bg.addColorStop(0.5, "#d4d4d4");
      bg.addColorStop(0.84, "#9a9a9a");
      bg.addColorStop(1, "#545454");
      bctx.fillStyle = bg;
      bctx.fillRect(x, y, TILE, TILE);
      const bv = bctx.createLinearGradient(0, y, 0, y + TILE);
      bv.addColorStop(0, "rgba(40,40,40,0.52)");
      bv.addColorStop(0.12, "rgba(80,80,80,0.10)");
      bv.addColorStop(0.86, "rgba(215,215,215,0.22)");
      bv.addColorStop(0.96, "rgba(240,240,240,0.34)");
      bv.addColorStop(1, "rgba(36,36,36,0.72)");
      bctx.fillStyle = bv;
      bctx.fillRect(x, y, TILE, TILE);
    }
  }
  // weather: lichen / moss and dark rain streaks (wrapped in x)
  const wrapBlotch = (target, n, rgb, rMin, rMax, alpha) => {
    for (let i = 0; i < n; i++) {
      const px = rnd() * S, py = rnd() * S, r = rMin + rnd() * (rMax - rMin);
      for (const [tx, ty] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
        const x = px + tx, y = py + ty;
        if (x + r < 0 || x - r > S || y + r < 0 || y - r > S) continue;
        const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
        rg.addColorStop(0, `rgba(${rgb},${alpha})`);
        rg.addColorStop(1, `rgba(${rgb},0)`);
        ctx.fillStyle = rg;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
      }
    }
  };
  wrapBlotch(ctx, 12, "86,88,70", 16, 58, 0.10);
  wrapBlotch(ctx, 10, "70,66,60", 14, 50, 0.08);
  wrapBlotch(ctx, 8, "250,246,238", 16, 48, 0.07);
  for (let i = 0; i < 10; i++) {
    const x = rnd() * S, w = 3 + rnd() * 10, y0 = rnd() * S * 0.7, h = 70 + rnd() * 170;
    for (const tx of [0, S, -S]) {
      const g = ctx.createLinearGradient(0, y0, 0, y0 + h);
      g.addColorStop(0, "rgba(64,60,54,0.09)");
      g.addColorStop(1, "rgba(64,60,54,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x + tx, y0, w, h);
    }
  }
  speckle(ctx, S, S, 7);
  speckle(bctx, S, S, 12);
  return { map: canvasTex(c), bumpMap: canvasTex(bc, { srgb: false }) };
}
function buildRoofMetalMaps() {
  const S = 512, SEAM = 64;
  const rnd = mulberry(9317);
  const [c, ctx] = makeCanvas(S, S);
  const [bc, bctx] = makeCanvas(S, S);
  ctx.fillStyle = "#dfdedb";
  ctx.fillRect(0, 0, S, S);
  bctx.fillStyle = "#8a8a8a";
  bctx.fillRect(0, 0, S, S);

  for (let k = 0; k < S / SEAM; k++) {
    const x = k * SEAM;
    const tone = 0.89 + rnd() * 0.09;
    const g = ctx.createLinearGradient(x, 0, x + SEAM, 0);
    const lo = (214 * tone) | 0, hi = (232 * tone) | 0;
    g.addColorStop(0, `rgb(${lo},${lo},${lo - 2})`);
    g.addColorStop(0.22, `rgb(${hi},${hi},${hi - 1})`);
    g.addColorStop(0.72, `rgb(${(hi - 5) | 0},${(hi - 5) | 0},${(hi - 6) | 0})`);
    g.addColorStop(1, `rgb(${(lo + 2) | 0},${(lo + 2) | 0},${lo})`);
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, SEAM, S);
    // raised standing seam: highlight ridge, shadow to its right
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.fillRect(x, 0, 2.5, S);
    ctx.fillStyle = "rgba(255,255,255,0.26)";
    ctx.fillRect(x + 2.5, 0, 2.5, S);
    ctx.fillStyle = "rgba(44,48,52,0.34)";
    ctx.fillRect(x + 5, 0, 2.5, S);
    ctx.fillStyle = "rgba(44,48,52,0.13)";
    ctx.fillRect(x + 7.5, 0, 4, S);
    bctx.fillStyle = "#d8d8d8";
    bctx.fillRect(x, 0, 3, S);
    bctx.fillStyle = "#b0b0b0";
    bctx.fillRect(x + 3, 0, 2, S);
    bctx.fillStyle = "#464646";
    bctx.fillRect(x + 5, 0, 3, S);
    // fastener heads
    for (let y = 32; y < S; y += 128) {
      ctx.fillStyle = "rgba(70,74,78,0.50)";
      ctx.beginPath();
      ctx.arc(x + 9, y, 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.35)";
      ctx.fillRect(x + 7.8, y - 1.2, 1.5, 1.5);
    }
  }
  // horizontal sheet laps + subtle cross-seams
  for (let y = 0; y < S; y += 256) {
    ctx.fillStyle = "rgba(40,44,48,0.20)";
    ctx.fillRect(0, y, S, 2);
    ctx.fillStyle = "rgba(255,255,255,0.32)";
    ctx.fillRect(0, y + 2, S, 2);
    ctx.fillStyle = "rgba(40,44,48,0.12)";
    ctx.fillRect(0, y + 4, S, 2);
    bctx.fillStyle = "#4e4e4e";
    bctx.fillRect(0, y, S, 2.5);
    bctx.fillStyle = "#cccccc";
    bctx.fillRect(0, y + 2.5, S, 2.5);
  }
  // rain streaks and grime
  for (let i = 0; i < 16; i++) {
    const x = rnd() * S, w = 2 + rnd() * 8, y0 = rnd() * S * 0.7, h = 60 + rnd() * 180;
    for (const tx of [0, S, -S]) {
      const g = ctx.createLinearGradient(0, y0, 0, y0 + h);
      g.addColorStop(0, "rgba(72,68,62,0.085)");
      g.addColorStop(1, "rgba(72,68,62,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x + tx, y0, w, h);
    }
  }
  for (let i = 0; i < 5; i++) {
    const px = rnd() * S, py = rnd() * S, r = 20 + rnd() * 50;
    for (const [tx, ty] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
      const rg = ctx.createRadialGradient(px + tx, py + ty, 0, px + tx, py + ty, r);
      rg.addColorStop(0, "rgba(168,142,112,0.07)");
      rg.addColorStop(1, "rgba(168,142,112,0)");
      ctx.fillStyle = rg;
      ctx.fillRect(px + tx - r, py + ty - r, r * 2, r * 2);
    }
  }
  speckle(ctx, S, S, 5);
  speckle(bctx, S, S, 8);
  return { map: canvasTex(c), bumpMap: canvasTex(bc, { srgb: false }) };
}
function buildRoofFlatMaps() {
  const S = 512;
  const rnd = mulberry(1883);
  const [c, ctx] = makeCanvas(S, S);
  const [bc, bctx] = makeCanvas(S, S);
  ctx.fillStyle = "#d6d4ce";
  ctx.fillRect(0, 0, S, S);
  bctx.fillStyle = "#8e8e8e";
  bctx.fillRect(0, 0, S, S);
  const cImg = ctx.getImageData(0, 0, S, S);
  const bImg = bctx.getImageData(0, 0, S, S);
  for (let k = 0; k < S * S; k++) {
    const n = (rnd() - 0.5) * 22;
    const fine = (rnd() - 0.5) * 14;
    cImg.data[k * 4] = Math.max(0, Math.min(255, cImg.data[k * 4] + n));
    cImg.data[k * 4 + 1] = Math.max(0, Math.min(255, cImg.data[k * 4 + 1] + n));
    cImg.data[k * 4 + 2] = Math.max(0, Math.min(255, cImg.data[k * 4 + 2] + n * 0.94));
    const bv = Math.max(0, Math.min(255, 142 + n * 0.55 + fine * 1.5));
    bImg.data[k * 4] = bImg.data[k * 4 + 1] = bImg.data[k * 4 + 2] = bv;
  }
  ctx.putImageData(cImg, 0, 0);
  bctx.putImageData(bImg, 0, 0);
  // gravel chips
  for (let i = 0; i < 5200; i++) {
    const x = Math.floor(rnd() * S), y = Math.floor(rnd() * S);
    const bright = rnd() < 0.48;
    const r = 1 + (rnd() < 0.35 ? 1 : 0);
    ctx.fillStyle = bright ? `rgba(246,244,238,${0.20 + rnd() * 0.25})` : `rgba(72,70,66,${0.14 + rnd() * 0.22})`;
    ctx.fillRect(x, y, r, r);
    bctx.fillStyle = bright ? "rgba(228,228,228,0.42)" : "rgba(62,62,62,0.42)";
    bctx.fillRect(x, y, r, r);
  }
  // bitumen felt strips (lap seams every ~1.5 m in the tile)
  for (let i = 0; i < 2; i++) {
    const x = i * 256;
    ctx.fillStyle = "rgba(54,52,48,0.26)";
    ctx.fillRect(x, 0, 3, S);
    ctx.fillStyle = "rgba(250,248,242,0.24)";
    ctx.fillRect(x + 3, 0, 2.5, S);
    bctx.fillStyle = "#565656";
    bctx.fillRect(x, 0, 3, S);
    bctx.fillStyle = "#c2c2c2";
    bctx.fillRect(x + 3, 0, 2.5, S);
  }
  for (let i = 0; i < 2; i++) {
    const y = i * 256 + 128;
    ctx.fillStyle = "rgba(54,52,48,0.22)";
    ctx.fillRect(0, y, S, 3);
    ctx.fillStyle = "rgba(250,248,242,0.20)";
    ctx.fillRect(0, y + 3, S, 2);
    bctx.fillStyle = "#5a5a5a";
    bctx.fillRect(0, y, S, 3);
    bctx.fillStyle = "#bebebe";
    bctx.fillRect(0, y + 3, S, 2);
  }
  // repair patches and stains
  for (let i = 0; i < 4; i++) {
    const w = 70 + rnd() * 130, h = 50 + rnd() * 90, x = rnd() * (S - w), y = rnd() * (S - h);
    const dark = rnd() < 0.5;
    ctx.fillStyle = dark ? "rgba(60,58,54,0.13)" : "rgba(238,235,226,0.15)";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = "rgba(48,46,42,0.20)";
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    bctx.strokeStyle = "#c8c8c8";
    bctx.lineWidth = 2;
    bctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  }
  const wrapBlotch = (n, rgb, rMin, rMax, alpha) => {
    for (let i = 0; i < n; i++) {
      const px = rnd() * S, py = rnd() * S, r = rMin + rnd() * (rMax - rMin);
      for (const [tx, ty] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
        const x = px + tx, y = py + ty;
        if (x + r < 0 || x - r > S || y + r < 0 || y - r > S) continue;
        const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
        rg.addColorStop(0, `rgba(${rgb},${alpha})`);
        rg.addColorStop(1, `rgba(${rgb},0)`);
        ctx.fillStyle = rg;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
      }
    }
  };
  wrapBlotch(16, "78,74,66", 18, 62, 0.09);
  wrapBlotch(10, "78,84,66", 14, 40, 0.10);
  wrapBlotch(10, "248,246,240", 18, 52, 0.06);
  // a few hairline cracks
  ctx.strokeStyle = "rgba(46,44,40,0.20)";
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 7; i++) {
    let x = rnd() * S, y = rnd() * S;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let k = 0; k < 5; k++) {
      x += (rnd() - 0.5) * 44;
      y += (rnd() - 0.5) * 44;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  return { map: canvasTex(c), bumpMap: canvasTex(bc, { srgb: false }) };
}

/** Returns `{ tile, metal, flat }`, each `{ map, bumpMap }`. */
export function makeRoofMaps(anisotropy = 8) {
  const key = String(anisotropy);
  let set = roofMapCache.get(key);
  if (!set) {
    const prep = (m) => {
      m.map.anisotropy = anisotropy;
      m.bumpMap.anisotropy = anisotropy;
      return m;
    };
    set = {
      tile: prep(buildRoofTileMaps()),
      metal: prep(buildRoofMetalMaps()),
      flat: prep(buildRoofFlatMaps()),
    };
    roofMapCache.set(key, set);
  }
  return set;
}

﻿// ---- railway ballast ------------------------------------------------------
// Crushed-stone bed with weathered sleepers and tie plates. The rail ribbon's
// UVs map u across the 2.8 m bed and v every 3 m, so the texture is drawn at a
// near-square world scale and tiles seamlessly in both directions.
