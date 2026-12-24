// Ground detail maps: grass, pavement and paving, multiplied by the terrain
// vertex colours.

import { makeCanvas, canvasTex, speckle, mulberry, wrapBlotch } from "./core.js";
import { createTimeSlicer } from "../coop.js";

/**
 * Neutral grass ground texture, tiled every ~9 m and multiplied with the
 * terrain / park vertex colours: clumped tufts, fine blade grain, thatch,
 * dry patches and a little bare soil so meadows read as vegetation rather
 * than flat green paint. Kept light and low-saturation so the green comes
 * from the vertex colours.
 *
 * Async/cooperative: the drawing loops issue ~85k canvas strokes, which is a
 * visible main-thread hitch at startup. Yielding between batches keeps the
 * page responsive without changing the RNG sequence or the resulting pixels.
 */
export async function makeGrassTexture(anisotropy = 8) {
  const slice = createTimeSlicer();
  const S = 1024;
  const rnd = mulberry(7319);
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = "#dfe6c8";
  ctx.fillRect(0, 0, S, S);

  // Draw at (x, y), repeating across the tile edges so the texture stays
  // seamless when it wraps: only edge-near elements get extra copies.
  const wrapped = (x, y, margin, draw) => {
    const xs = [x],
      ys = [y];
    if (x < margin) xs.push(x + S);
    else if (x > S - margin) xs.push(x - S);
    if (y < margin) ys.push(y + S);
    else if (y > S - margin) ys.push(y - S);
    for (const xx of xs) for (const yy of ys) draw(xx, yy);
  };

  // soft tonal patches, drawn 3x3 so the tile wraps seamlessly
  const blotch = async (n, rMin, rMax, color, alpha) => {
    for (let i = 0; i < n; i++) {
      const px = rnd() * S, py = rnd() * S, r = rMin + rnd() * (rMax - rMin);
      for (let ty = -1; ty <= 1; ty++) {
        for (let tx = -1; tx <= 1; tx++) {
          const x = px + tx * S, y = py + ty * S;
          const g = ctx.createRadialGradient(x, y, 0, x, y, r);
          g.addColorStop(0, color.replace("ALPHA", String(alpha)));
          g.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = g;
          ctx.fillRect(x - r, y - r, r * 2, r * 2);
        }
      }
      if ((i & 15) === 15) await slice();
    }
  };
  await blotch(120, 24, 100, "rgba(78,102,58,ALPHA)", 0.10);   // dark green clumps
  await blotch(90, 18, 70, "rgba(176,192,128,ALPHA)", 0.10);   // sunlit yellow-green
  await blotch(50, 8, 28, "rgba(124,112,82,ALPHA)", 0.07);     // dry/bare soil spots
  await blotch(64, 10, 40, "rgba(106,136,82,ALPHA)", 0.08);    // mid green variation

  // ground shadow / thatch, mostly horizontal debris
  for (let i = 0; i < 10000; i++) {
    const x = rnd() * S, y = rnd() * S;
    const a = 0.02 + rnd() * 0.035;
    const lw = 0.8 + rnd() * 1.2;
    const dx = (rnd() - 0.5) * 6, dy = 2 + rnd() * 5;
    ctx.strokeStyle = `rgba(70,84,52,${a})`;
    ctx.lineWidth = lw;
    wrapped(x, y, 16, (xx, yy) => {
      ctx.beginPath();
      ctx.moveTo(xx, yy);
      ctx.lineTo(xx + dx, yy + dy);
      ctx.stroke();
    });
    if ((i & 255) === 255) await slice();
  }

  // clumped tufts: blades fan out from a shared root, which is what makes
  // the texture read as grass rather than noise up close
  for (let i = 0; i < 420; i++) {
    const cx = rnd() * S, cy = rnd() * S;
    const blades = 10 + (rnd() * 18) | 0;
    const spread = 5 + rnd() * 14;
    const base = 0.9 + rnd() * 0.5;
    wrapped(cx, cy, 34, (xx, yy) => {
      for (let k = 0; k < blades; k++) {
        const ang = -Math.PI / 2 + (rnd() - 0.5) * 1.7;
        const len = (5 + rnd() * 16) * base;
        const g = 120 + rnd() * 90;
        const dark = rnd() < 0.3;
        ctx.strokeStyle = `rgba(${(g - (dark ? 40 : 26)) | 0},${g | 0},${(g - (dark ? 64 : 52)) | 0},${0.12 + rnd() * 0.16})`;
        ctx.lineWidth = 0.9 + rnd() * 1.3;
        const mx = xx + Math.cos(ang) * len * 0.55 + (rnd() - 0.5) * spread * 0.4;
        const my = yy + Math.sin(ang) * len * 0.55;
        ctx.beginPath();
        ctx.moveTo(xx + (rnd() - 0.5) * spread * 0.3, yy);
        ctx.quadraticCurveTo(mx, my, xx + Math.cos(ang) * len, yy + Math.sin(ang) * len);
        ctx.stroke();
      }
    });
    if ((i & 7) === 7) await slice();
  }

  // coarser standalone blades so the pattern still reads a few metres away
  for (let i = 0; i < 9000; i++) {
    const x = rnd() * S, y = rnd() * S;
    const len = 4 + rnd() * 9;
    const lean = (rnd() - 0.5) * 6;
    const g = 118 + rnd() * 85;
    const a = 0.10 + rnd() * 0.16;
    const lw = 1.2 + rnd() * 1.6;
    ctx.strokeStyle = `rgba(${(g - 28 - rnd() * 10) | 0},${g | 0},${(g - 58 - rnd() * 10) | 0},${a})`;
    ctx.lineWidth = lw;
    wrapped(x, y, 20, (xx, yy) => {
      ctx.beginPath();
      ctx.moveTo(xx, yy);
      ctx.quadraticCurveTo(xx + lean * 0.4, yy - len * 0.6, xx + lean, yy - len);
      ctx.stroke();
    });
    if ((i & 127) === 127) await slice();
  }

  // fine grass blades
  for (let i = 0; i < 60000; i++) {
    const x = rnd() * S, y = rnd() * S;
    const len = 1.4 + rnd() * 4.6;
    const lean = (rnd() - 0.5) * 1.8;
    const g = 125 + rnd() * 95;
    const dark = rnd() < 0.25;
    const a = 0.12 + rnd() * 0.20;
    const lw = rnd() < 0.75 ? 1 : 1.5;
    const rr = (g - (dark ? 38 : 26)) | 0;
    const bb = (g - (dark ? 62 : 52)) | 0;
    const tipLight = rnd() < 0.33;
    wrapped(x, y, 10, (xx, yy) => {
      ctx.strokeStyle = `rgba(${rr},${g | 0},${bb},${a})`;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(xx, yy);
      ctx.lineTo(xx + lean, yy - len);
      ctx.stroke();
      // sunlit tip on a third of the blades
      if (tipLight) {
        ctx.strokeStyle = `rgba(${(g + 28) | 0},${(g + 32) | 0},${(g - 30) | 0},${a * 0.8})`;
        ctx.beginPath();
        ctx.moveTo(xx + lean * 0.7, yy - len * 0.7);
        ctx.lineTo(xx + lean, yy - len);
        ctx.stroke();
      }
    });
    if ((i & 255) === 255) await slice();
  }

  // tiny highlights / dry tips
  for (let i = 0; i < 5600; i++) {
    const x = rnd() * S, y = rnd() * S;
    ctx.fillStyle = `rgba(${170 + ((rnd() * 40) | 0)},${175 + ((rnd() * 45) | 0)},${90 + ((rnd() * 30) | 0)},${0.10 + rnd() * 0.12})`;
    ctx.fillRect(x, y, 1, 1 + rnd() * 2);
    if ((i & 255) === 255) await slice();
  }

  // occasional tiny flowers / dry stalks
  for (let i = 0; i < 1300; i++) {
    const x = rnd() * S, y = rnd() * S;
    ctx.fillStyle = rnd() < 0.55
      ? "rgba(244,238,180,0.55)"
      : "rgba(250,250,250,0.45)";
    ctx.fillRect(x, y, 1.6, 1.6);
    if ((i & 127) === 127) await slice();
  }

  await slice();
  speckle(ctx, S, S, 6);
  return canvasTex(c, { anisotropy });
}

/**
 * Light poured-concrete ground map for built-up / residential areas, tiled
 * every ~18 m: large pale concrete panels with saw-cut control joints,
 * subtle tonal mottling, broom/aggregate grain, light wear and a few faint
 * hairline cracks. Multiplied by the light grey vertex colours painted
 * between buildings.
 */
export function makePavementTexture(anisotropy = 8) {
  const S = 512, N = 4, CELL = S / N;
  const rnd = mulberry(2287);
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = "#e2e0da";
  ctx.fillRect(0, 0, S, S);

  for (let r = 0; r < N; r++) {
    for (let k = 0; k < N; k++) {
      const x = k * CELL, y = r * CELL;
      const v = 0.972 + rnd() * 0.028;
      const warm = (rnd() - 0.5) * 0.018;
      const R = Math.min(255, 242 * v * (1 + warm)) | 0;
      const G = Math.min(255, 240 * v) | 0;
      const B = Math.min(255, 234 * v * (1 - warm)) | 0;
      ctx.fillStyle = `rgb(${R},${G},${B})`;
      ctx.fillRect(x, y, CELL, CELL);
      // soft bevel highlight + shade
      ctx.fillStyle = "rgba(255,255,255,0.20)";
      ctx.fillRect(x + 2, y + 2, CELL - 4, 1.5);
      ctx.fillRect(x + 2, y + 2, 1.5, CELL - 4);
      ctx.fillStyle = "rgba(90,86,78,0.08)";
      ctx.fillRect(x + 2, y + CELL - 3, CELL - 4, 1.5);
      ctx.fillRect(x + CELL - 3, y + 2, 1.5, CELL - 4);
    }
  }
  // saw-cut control joints: thin light-grey seams, not dark gaps
  ctx.fillStyle = "rgba(112,107,98,0.34)";
  for (let i = 0; i < N; i++) {
    const p = i * CELL;
    ctx.fillRect(p, 0, 2, S);
    ctx.fillRect(0, p, S, 2);
  }
  ctx.fillStyle = "rgba(255,255,255,0.22)";
  for (let i = 0; i < N; i++) {
    const p = i * CELL + 2;
    ctx.fillRect(p, 0, 1, S);
    ctx.fillRect(0, p, S, 1);
  }

  // fine broom / aggregate grain
  for (let i = 0; i < 6000; i++) {
    const x = rnd() * S, y = rnd() * S;
    const dark = rnd() < 0.5;
    const a = 0.025 + rnd() * 0.045;
    ctx.fillStyle = dark
      ? `rgba(92,88,80,${a})`
      : `rgba(255,255,252,${a})`;
    ctx.fillRect(x, y, 1 + rnd() * 2, 1);
  }

  // faint tonal mottling, wear and light dirt
  for (let i = 0; i < 18; i++) {
    const px = rnd() * S, py = rnd() * S, r = 22 + rnd() * 74;
    for (const [tx, ty] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
      const x = px + tx, y = py + ty;
      if (x + r < 0 || x - r > S || y + r < 0 || y - r > S) continue;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      const pick = rnd();
      g.addColorStop(
        0,
        pick < 0.55
          ? "rgba(118,112,102,0.055)"
          : pick < 0.82
            ? "rgba(255,253,247,0.06)"
            : "rgba(128,134,120,0.04)",
      );
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }

  // sparse faint hairline cracks
  ctx.strokeStyle = "rgba(98,92,84,0.18)";
  ctx.lineWidth = 1.1;
  for (let i = 0; i < 4; i++) {
    let x = rnd() * S, y = rnd() * S;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let k = 0; k < 4; k++) {
      x += (rnd() - 0.5) * 36;
      y += (rnd() - 0.5) * 36;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  speckle(ctx, S, S, 7);
  return canvasTex(c, { anisotropy });
}

/** Paved plaza / square: 2.4 m tile with 6 x 6 granite / concrete pavers. */
const pavingTexCache = new Map();
function buildPavingMaps() {
  const S = 384, N = 6, CELL = S / N;
  const rnd = mulberry(6619);
  const [c, ctx] = makeCanvas(S, S);
  const [bc, bctx] = makeCanvas(S, S);
  ctx.fillStyle = "#89857d";
  ctx.fillRect(0, 0, S, S);
  bctx.fillStyle = "#6a6a6a";
  bctx.fillRect(0, 0, S, S);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const px = x * CELL, py = y * CELL;
      const v = 0.90 + rnd() * 0.12;
      const warm = (rnd() - 0.5) * 0.055;
      const cool = rnd() < 0.22;
      const R = Math.min(255, 206 * v * (1 + warm)) | 0;
      const G = Math.min(255, 202 * v * (1 + (cool ? warm * 0.4 : 0))) | 0;
      const B = Math.min(255, 194 * v * (1 - warm + (cool ? 0.04 : 0))) | 0;
      ctx.fillStyle = `rgb(${R},${G},${B})`;
      ctx.fillRect(px, py, CELL, CELL);
      // granite speckle per paver
      for (let i = 0; i < 26; i++) {
        const sx = px + 4 + rnd() * (CELL - 8), sy = py + 4 + rnd() * (CELL - 8);
        ctx.fillStyle = rnd() < 0.5 ? "rgba(255,255,255,0.13)" : "rgba(40,38,34,0.12)";
        ctx.fillRect(sx, sy, 1 + rnd() * 2, 1 + rnd() * 2);
      }
      // bevel
      ctx.fillStyle = "rgba(255,255,255,0.22)";
      ctx.fillRect(px + 2.5, py + 2.5, CELL - 5, 2);
      ctx.fillRect(px + 2.5, py + 2.5, 2, CELL - 5);
      ctx.fillStyle = "rgba(34,32,28,0.25)";
      ctx.fillRect(px + 2.5, py + CELL - 4.5, CELL - 5, 2);
      ctx.fillRect(px + CELL - 4.5, py + 2.5, 2, CELL - 5);
      // bump
      bctx.fillStyle = "#bcbcbc";
      bctx.fillRect(px + 3, py + 3, CELL - 4, CELL - 4);
      bctx.fillStyle = "#e0e0e0";
      bctx.fillRect(px + 3, py + 3, CELL - 5, 2);
      bctx.fillStyle = "#787878";
      bctx.fillRect(px + 3, py + CELL - 4, CELL - 4, 2);
      // occasional chipped corner or crack
      if (rnd() < 0.12) {
        ctx.fillStyle = "rgba(58,54,48,0.26)";
        ctx.fillRect(px + 6 + rnd() * 22, py + 8 + rnd() * (CELL - 20), 6 + rnd() * 14, 2);
        bctx.fillStyle = "#707070";
        bctx.fillRect(px + 10, py + 18, 10, 2);
      }
    }
  }
  // dirt and moss in the joints
  for (let i = 0; i < 22; i++) {
    const px = rnd() * S, py = rnd() * S, r = 8 + rnd() * 26;
    for (const [tx, ty] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
      const x = px + tx, y = py + ty;
      if (x + r < 0 || x - r > S || y + r < 0 || y - r > S) continue;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rnd() < 0.5 ? "rgba(74,68,60,0.11)" : "rgba(86,100,70,0.11)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }
  speckle(ctx, S, S, 8);
  speckle(bctx, S, S, 10);
  return { map: c, bump: bc };
}
export function makePavingTexture(anisotropy = 8) {
  const key = String(anisotropy);
  let set = pavingTexCache.get(key);
  if (!set) {
    const built = buildPavingMaps();
    set = {
      map: canvasTex(built.map, { anisotropy }),
      bumpMap: canvasTex(built.bump, { srgb: false, anisotropy }),
    };
    pavingTexCache.set(key, set);
  }
  return set.map;
}
export function makePavingBump(anisotropy = 8) {
  makePavingTexture(anisotropy);
  return pavingTexCache.get(String(anisotropy)).bumpMap;
}

/**
 * Farmland field detail: ploughed furrows with crop stubble, dry clods and
 * weedy patches. Tiled every ~12 m and multiplied by the field vertex colour.
 */
export function makeFarmlandTexture(anisotropy = 8) {
  const S = 512;
  const rnd = mulberry(3371);
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = "#cfc9a6";
  ctx.fillRect(0, 0, S, S);

  // broad soil-tone variation
  wrapBlotch(ctx, S, rnd, 26, "rgba(96,80,52,A)", 20, 90, 0.1);
  wrapBlotch(ctx, S, rnd, 20, "rgba(190,180,140,A)", 18, 70, 0.1);

  // ploughed furrows: wavy grooves with a ridge highlight, wrapping in x
  const ROW = 32; // row spacing in px (~0.85 m at the 12 m tile)
  for (let x0 = 0; x0 < S; x0 += ROW) {
    const phase = rnd() * Math.PI * 2;
    for (const ox of [-S, 0, S]) {
      const row = (off, color, lw) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.beginPath();
        for (let y = 0; y <= S; y += 16) {
          const x = x0 + ox + off + Math.sin(y * 0.02 + phase) * 3;
          if (y === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      };
      row(0, "rgba(70,58,36,0.30)", 7); // groove
      row(ROW * 0.5, "rgba(236,230,196,0.22)", 3); // ridge
    }
  }

  // crop stubble standing in the rows
  for (let i = 0; i < 5000; i++) {
    const x = rnd() * S, y = rnd() * S;
    const g = 120 + rnd() * 90;
    ctx.strokeStyle = `rgba(${(g + 10) | 0},${g | 0},${(g - 50) | 0},${0.1 + rnd() * 0.18})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rnd() - 0.5) * 2, y - 2 - rnd() * 3);
    ctx.stroke();
  }

  // clods and small stones
  for (let i = 0; i < 900; i++) {
    const x = rnd() * S, y = rnd() * S, r = 0.7 + rnd() * 2;
    ctx.fillStyle = rnd() < 0.5 ? "rgba(92,78,54,0.5)" : "rgba(210,202,170,0.4)";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  speckle(ctx, S, S, 10);
  return canvasTex(c, { anisotropy });
}

/**
 * Forest floor: leaf litter over humus with moss patches, fallen branches
 * and twigs. Tiled every ~9 m and multiplied by the forest vertex colour
 * (which supplies the brown; this map supplies the structure).
 */
export function makeForestFloorTexture(anisotropy = 8) {
  const S = 512;
  const rnd = mulberry(6127);
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = "#c9bda2";
  ctx.fillRect(0, 0, S, S);

  // broad humus and moss variation
  wrapBlotch(ctx, S, rnd, 30, "rgba(88,72,48,A)", 16, 70, 0.16);
  wrapBlotch(ctx, S, rnd, 22, "rgba(96,116,64,A)", 10, 44, 0.2);
  wrapBlotch(ctx, S, rnd, 18, "rgba(210,200,170,A)", 12, 50, 0.1);

  // leaf litter: flattened ellipses in warm tones
  for (let i = 0; i < 2600; i++) {
    const x = rnd() * S, y = rnd() * S;
    const a = rnd() * Math.PI, rw = 2 + rnd() * 4, rh = 1 + rnd() * 2;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    ctx.fillStyle =
      rnd() < 0.5
        ? `rgba(${(120 + rnd() * 60) | 0},${(96 + rnd() * 45) | 0},${(58 + rnd() * 30) | 0},${0.18 + rnd() * 0.25})`
        : `rgba(${(96 + rnd() * 40) | 0},${(108 + rnd() * 40) | 0},${(50 + rnd() * 25) | 0},${0.12 + rnd() * 0.2})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, rw, rh, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // fallen branches: dark tapered strokes with a side twig, wrapped
  for (let i = 0; i < 26; i++) {
    const x = rnd() * S, y = rnd() * S;
    const len = 30 + rnd() * 90, ang = rnd() * Math.PI * 2;
    const ex = x + Math.cos(ang) * len, ey = y + Math.sin(ang) * len;
    const mx = (x + ex) / 2 + (rnd() - 0.5) * 14, my = (y + ey) / 2 + (rnd() - 0.5) * 14;
    const w = 1.5 + rnd() * 2.5;
    const shade = (60 + rnd() * 40) | 0;
    const twigA = ang + 1.1, twigL = 10 + rnd() * 18;
    for (const [ox, oy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
      ctx.strokeStyle = `rgba(${shade},${(shade * 0.82) | 0},${(shade * 0.62) | 0},0.75)`;
      ctx.lineCap = "round";
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(x + ox, y + oy);
      ctx.quadraticCurveTo(mx + ox, my + oy, ex + ox, ey + oy);
      ctx.stroke();
      ctx.lineWidth = Math.max(1, w * 0.5);
      ctx.beginPath();
      ctx.moveTo(mx + ox, my + oy);
      ctx.lineTo(mx + ox + Math.cos(twigA) * twigL, my + oy + Math.sin(twigA) * twigL);
      ctx.stroke();
    }
  }

  // fine twigs
  for (let i = 0; i < 500; i++) {
    const x = rnd() * S, y = rnd() * S;
    ctx.strokeStyle = `rgba(70,58,42,${0.15 + rnd() * 0.25})`;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rnd() - 0.5) * 18, y + (rnd() - 0.5) * 18);
    ctx.stroke();
  }

  speckle(ctx, S, S, 10);
  return canvasTex(c, { anisotropy });
}

/**
 * Rubble / debris field for landfill surfaces: angular chunks of mixed
 * material over crushed ground, dark scrap patches and bright bits.
 * Tiled every ~9 m and multiplied by the terrain vertex colour.
 */
export function makeRubbleTexture(anisotropy = 8) {
  const S = 512;
  const rnd = mulberry(4451);
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = "#8a8175"; // crushed base
  ctx.fillRect(0, 0, S, S);

  // broad soil / ash patches
  wrapBlotch(ctx, S, rnd, 24, "rgba(70,62,50,A)", 20, 80, 0.18);
  wrapBlotch(ctx, S, rnd, 16, "rgba(150,140,124,A)", 14, 60, 0.12);

  // angular debris chunks in varied tones
  const chunk = (x, y, r) => {
    const n = 4 + ((rnd() * 4) | 0);
    const v = 0.55 + rnd() * 0.6;
    const warm = (rnd() - 0.5) * 0.18;
    ctx.fillStyle = `rgba(${(150 * v * (1 + warm)) | 0},${(144 * v) | 0},${(132 * v * (1 - warm)) | 0},${0.5 + rnd() * 0.4})`;
    ctx.beginPath();
    for (let q = 0; q < n; q++) {
      const a = (q / n) * Math.PI * 2 + rnd() * 0.5;
      const rr = r * (0.5 + rnd() * 0.7);
      const px = x + Math.cos(a) * rr,
        py = y + Math.sin(a) * rr;
      if (q) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  };
  for (let i = 0; i < 1400; i++) {
    const x = rnd() * S,
      y = rnd() * S,
      r = 1 + rnd() * 5;
    for (const [ox, oy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
      const px = x + ox,
        py = y + oy;
      if (px + 6 < 0 || px - 6 > S || py + 6 < 0 || py - 6 > S) continue;
      chunk(px, py, r);
    }
  }

  // dark scrap patches and a few bright bits (glass, metal)
  wrapBlotch(ctx, S, rnd, 10, "rgba(34,32,30,A)", 6, 22, 0.35);
  for (let i = 0; i < 500; i++) {
    const x = rnd() * S,
      y = rnd() * S;
    ctx.fillStyle =
      rnd() < 0.5 ? "rgba(196,192,182,0.5)" : "rgba(120,84,60,0.5)";
    ctx.fillRect(x, y, 1 + rnd() * 3, 1 + rnd() * 2);
  }

  speckle(ctx, S, S, 12);
  return canvasTex(c, { anisotropy });
}

/**
 * Football pitch white line markings only (transparent background).
 * Drawn over the normal grass texture so the pitch keeps the same grass look.
 */
export function makePitchLinesTexture(anisotropy = 8) {
  const W = 1024, H = 1536;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);

  const marginX = W * 0.06;
  const marginY = H * 0.05;
  const iw = W - marginX * 2;
  const ih = H - marginY * 2;
  const line = Math.max(4, W * 0.005);
  ctx.strokeStyle = "rgba(255,255,255,0.92)";
  ctx.lineWidth = line;
  ctx.lineJoin = "miter";
  ctx.lineCap = "square";

  // outer boundary
  ctx.strokeRect(marginX, marginY, iw, ih);

  // halfway line
  ctx.beginPath();
  ctx.moveTo(marginX, marginY + ih / 2);
  ctx.lineTo(marginX + iw, marginY + ih / 2);
  ctx.stroke();

  // center circle
  const cx = W / 2, cy = H / 2;
  const r = iw * 0.18;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  // center spot
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.beginPath();
  ctx.arc(cx, cy, line * 0.9, 0, Math.PI * 2);
  ctx.fill();

  // penalty areas (top and bottom)
  const penW = iw * 0.62;
  const penH = ih * 0.16;
  const penX = (W - penW) / 2;
  ctx.strokeRect(penX, marginY, penW, penH);
  ctx.strokeRect(penX, marginY + ih - penH, penW, penH);

  // goal areas
  const goalW = iw * 0.32;
  const goalH = ih * 0.06;
  const goalX = (W - goalW) / 2;
  ctx.strokeRect(goalX, marginY, goalW, goalH);
  ctx.strokeRect(goalX, marginY + ih - goalH, goalW, goalH);

  // penalty spots
  ctx.beginPath(); ctx.arc(cx, marginY + ih * 0.11, line * 0.7, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(cx, marginY + ih - ih * 0.11, line * 0.7, 0, Math.PI * 2); ctx.fill();

  // penalty arcs
  ctx.beginPath();
  ctx.arc(cx, marginY + ih * 0.11, r * 0.75, Math.PI * 0.15, Math.PI * 0.85);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, marginY + ih - ih * 0.11, r * 0.75, -Math.PI * 0.85, -Math.PI * 0.15);
  ctx.stroke();

  // corner arcs
  const cr = iw * 0.04;
  ctx.beginPath(); ctx.arc(marginX, marginY, cr, 0, Math.PI / 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(marginX + iw, marginY, cr, Math.PI / 2, Math.PI); ctx.stroke();
  ctx.beginPath(); ctx.arc(marginX, marginY + ih, cr, -Math.PI / 2, 0); ctx.stroke();
  ctx.beginPath(); ctx.arc(marginX + iw, marginY + ih, cr, Math.PI, Math.PI * 1.5); ctx.stroke();

  const tex = canvasTex(c, { repeat: [1, 1], anisotropy });
  tex.wrapS = tex.wrapT = 1001; // ClampToEdgeWrapping
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generic sports court: solid surface with simple white markings.
 * Used for non-football pitches (tennis/basketball/multi-sport/small courts).
 */
export function makeCourtTexture(anisotropy = 8) {
  const W = 768, H = 1280;
  const rnd = mulberry(3141);
  const [c, ctx] = makeCanvas(W, H);

  // hardcourt-like green surface
  ctx.fillStyle = "#5f9a72";
  ctx.fillRect(0, 0, W, H);

  // subtle wear/noise
  for (let i = 0; i < 9000; i++) {
    const x = rnd() * W, y = rnd() * H;
    const v = 90 + rnd() * 80;
    ctx.fillStyle = `rgba(${(v - 10) | 0},${v | 0},${(v - 5) | 0},${0.04 + rnd() * 0.06})`;
    ctx.fillRect(x, y, 1 + rnd() * 2, 1 + rnd() * 2);
  }
  for (let i = 0; i < 18; i++) {
    const x = rnd() * W, y = rnd() * H, r = 40 + rnd() * 120;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, "rgba(255,255,255,0.05)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // white lines
  const marginX = W * 0.09;
  const marginY = H * 0.07;
  const iw = W - marginX * 2;
  const ih = H - marginY * 2;
  const line = Math.max(5, W * 0.014);
  ctx.strokeStyle = "rgba(255,255,255,0.9)";
  ctx.lineWidth = line;
  ctx.lineJoin = "miter";
  ctx.lineCap = "square";

  // outer boundary
  ctx.strokeRect(marginX, marginY, iw, ih);

  // center line
  ctx.beginPath();
  ctx.moveTo(marginX, marginY + ih / 2);
  ctx.lineTo(marginX + iw, marginY + ih / 2);
  ctx.stroke();

  // center circle (small)
  const cx = W / 2, cy = H / 2;
  ctx.beginPath();
  ctx.arc(cx, cy, iw * 0.16, 0, Math.PI * 2);
  ctx.stroke();

  // service / key lines (generic, works as tennis/basketball-ish hint without being soccer)
  const innerW = iw * 0.72;
  const innerH = ih * 0.28;
  const innerX = (W - innerW) / 2;
  ctx.strokeRect(innerX, marginY, innerW, innerH);
  ctx.strokeRect(innerX, marginY + ih - innerH, innerW, innerH);

  return canvasTex(c, { repeat: [1, 1], anisotropy });
}

/**
 * Court line markings only (transparent background), drawn over the solid
 * court colour. Texture V runs along the court's long axis.
 */
function makeCourtLinesTexture(kind, anisotropy = 8) {
  const W = 768, H = 1280;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);
  const mx = W * 0.07, my = H * 0.05;
  const iw = W - mx * 2, ih = H - my * 2;
  const line = Math.max(4, W * 0.007);
  ctx.strokeStyle = "rgba(255,255,255,0.92)";
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.lineWidth = line;
  ctx.lineJoin = "miter";
  ctx.lineCap = "square";
  const rect = (x, y, w, h) => ctx.strokeRect(x, y, w, h);
  const hline = (y, x0 = mx, x1 = mx + iw) => {
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
  };
  const vline = (x, y0 = my, y1 = my + ih) => {
    ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.stroke();
  };
  rect(mx, my, iw, ih); // boundary

  if (kind === "tennis") {
    // doubles sidelines are the boundary; singles lines inset
    vline(mx + iw * 0.14);
    vline(mx + iw * 0.86);
    // net line (centre) + service lines
    hline(my + ih / 2, mx - W * 0.02, mx + iw + W * 0.02);
    hline(my + ih * 0.29, mx + iw * 0.14, mx + iw * 0.86);
    hline(my + ih * 0.71, mx + iw * 0.14, mx + iw * 0.86);
    // centre service line + centre marks
    vline(W / 2, my + ih * 0.29, my + ih * 0.71);
    vline(W / 2, my, my + ih * 0.025);
    vline(W / 2, my + ih * 0.975, my + ih);
  } else if (kind === "basketball") {
    hline(my + ih / 2);
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, iw * 0.17, 0, Math.PI * 2);
    ctx.stroke();
    for (const top of [true, false]) {
      const y0 = top ? my : my + ih;
      const dir = top ? 1 : -1;
      // key / paint
      rect(W / 2 - iw * 0.17, top ? y0 : y0 - ih * 0.24, iw * 0.34, ih * 0.24);
      // free-throw circle
      ctx.beginPath();
      ctx.arc(W / 2, y0 + dir * ih * 0.24, iw * 0.17, 0, Math.PI * 2);
      ctx.stroke();
      // three-point arc + corner lines
      const hx = W / 2, hy = y0 + dir * ih * 0.075;
      ctx.beginPath();
      ctx.arc(hx, hy, iw * 0.42, top ? 0.12 : Math.PI + 0.12, top ? Math.PI - 0.12 : Math.PI * 2 - 0.12);
      ctx.stroke();
      vline(mx + iw * 0.06, top ? y0 : y0 - ih * 0.14, top ? y0 + ih * 0.14 : y0);
      vline(mx + iw * 0.94, top ? y0 : y0 - ih * 0.14, top ? y0 + ih * 0.14 : y0);
      // restricted arc
      ctx.beginPath();
      ctx.arc(hx, hy, iw * 0.11, top ? 0 : Math.PI, top ? Math.PI : Math.PI * 2);
      ctx.stroke();
    }
  } else if (kind === "volleyball") {
    hline(my + ih / 2); // centre (under net)
    hline(my + ih * 0.335); // attack lines
    hline(my + ih * 0.665);
  } else {
    // generic multi-sport court
    hline(my + ih / 2);
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, iw * 0.16, 0, Math.PI * 2);
    ctx.stroke();
    rect(W / 2 - iw * 0.24, my, iw * 0.48, ih * 0.2);
    rect(W / 2 - iw * 0.24, my + ih * 0.8, iw * 0.48, ih * 0.2);
  }
  const tex = canvasTex(c, { repeat: [1, 1], anisotropy });
  tex.wrapS = tex.wrapT = 1001; // ClampToEdgeWrapping
  tex.needsUpdate = true;
  return tex;
}

export function makeTennisLinesTexture(anisotropy = 8) {
  return makeCourtLinesTexture("tennis", anisotropy);
}
export function makeBasketballLinesTexture(anisotropy = 8) {
  return makeCourtLinesTexture("basketball", anisotropy);
}
export function makeVolleyballLinesTexture(anisotropy = 8) {
  return makeCourtLinesTexture("volleyball", anisotropy);
}
export function makeMultiCourtLinesTexture(anisotropy = 8) {
  return makeCourtLinesTexture("multi", anisotropy);
}

