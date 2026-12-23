// Road, path, rail-ballast and parking surfaces, tiled along their ribbons.

import * as THREE from "three";
import { makeCanvas, canvasTex, speckle, mulberry, wrapBlotch } from "./core.js";

const ballastTexCache = new Map();
function buildBallastMaps() {
  const S = 512;
  const rnd = mulberry(9182);
  const [c, ctx] = makeCanvas(S, S);
  const [bc, bctx] = makeCanvas(S, S);
  ctx.fillStyle = "#403c36";
  ctx.fillRect(0, 0, S, S);
  bctx.fillStyle = "#303030";
  bctx.fillRect(0, 0, S, S);

  const TONES = [
    [138, 133, 124], [119, 114, 106], [107, 102, 95], [147, 140, 129],
    [130, 122, 109], [111, 106, 96], [154, 147, 136], [95, 91, 85],
    [125, 115, 101], [142, 130, 112],
  ];
  const rgb = (t, f = 1) =>
    `rgb(${Math.min(255, t[0] * f) | 0},${Math.min(255, t[1] * f) | 0},${Math.min(255, t[2] * f) | 0})`;

  // fine gravel / sand between the larger stones
  for (let i = 0; i < 3200; i++) {
    const x = rnd() * S, y = rnd() * S, r = 0.6 + rnd() * 1.7;
    const t = TONES[(rnd() * TONES.length) | 0];
    ctx.fillStyle = rgb(t, 0.62 + rnd() * 0.5);
    ctx.fillRect(x, y, r, r);
    const bv = 90 + rnd() * 90;
    bctx.fillStyle = `rgb(${bv | 0},${bv | 0},${bv | 0})`;
    bctx.fillRect(x, y, r, r);
  }

  // larger crushed stones, drawn wrapped in x and y so the tile is seamless
  const STONES = 760;
  for (let i = 0; i < STONES; i++) {
    const x = rnd() * S, y = rnd() * S;
    const rx = 3 + rnd() * 8.5, ry = 2.5 + rnd() * 6.5;
    const rot = rnd() * Math.PI;
    const t = TONES[(rnd() * TONES.length) | 0];
    const verts = [];
    const vn = 6 + ((rnd() * 3) | 0);
    for (let k = 0; k < vn; k++) {
      const a = (k / vn) * Math.PI * 2 + (rnd() - 0.5) * 0.25;
      const rr = 0.74 + rnd() * 0.28;
      verts.push([Math.cos(a) * rx * rr, Math.sin(a) * ry * rr]);
    }
    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        const px = x + ox, py = y + oy;
        if (px + rx < 0 || px - rx > S || py + ry < 0 || py - ry > S) continue;
        // colour
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(rot);
        const g = ctx.createRadialGradient(-rx * 0.35, -ry * 0.4, 0.5, 0, 0, Math.max(rx, ry) * 1.15);
        g.addColorStop(0, rgb(t, 1.18));
        g.addColorStop(0.55, rgb(t, 1.0));
        g.addColorStop(1, rgb(t, 0.66));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(verts[0][0], verts[0][1]);
        for (let k = 1; k < verts.length; k++) ctx.lineTo(verts[k][0], verts[k][1]);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "rgba(24,22,20,0.35)";
        ctx.lineWidth = 0.8;
        ctx.stroke();
        ctx.restore();
        // bump
        bctx.save();
        bctx.translate(px, py);
        bctx.rotate(rot);
        const bg = bctx.createRadialGradient(-rx * 0.3, -ry * 0.35, 0.5, 0, 0, Math.max(rx, ry) * 1.15);
        bg.addColorStop(0, "#f2f2f2");
        bg.addColorStop(0.6, "#bcbcbc");
        bg.addColorStop(1, "#5a5a5a");
        bctx.fillStyle = bg;
        bctx.beginPath();
        bctx.moveTo(verts[0][0], verts[0][1]);
        for (let k = 1; k < verts.length; k++) bctx.lineTo(verts[k][0], verts[k][1]);
        bctx.closePath();
        bctx.fill();
        bctx.restore();
      }
    }
  }

  // sleepers: 5 per 3 m tile (0.6 m spacing), spanning the bed
  const TIES = 5;
  for (let k = 0; k < TIES; k++) {
    const y = (k * S) / TIES;
    for (const oy of [-S, 0, S]) {
      const yy = y + oy;
      if (yy + 20 < 0 || yy - 20 > S) continue;
      // contact shadow
      ctx.fillStyle = "rgba(16,14,12,0.55)";
      ctx.fillRect(0, yy + 15, S, 9);
      // weathered timber body
      const g = ctx.createLinearGradient(0, yy - 17, 0, yy + 17);
      g.addColorStop(0, "#70614e");
      g.addColorStop(0.28, "#5c4e3e");
      g.addColorStop(0.75, "#493d31");
      g.addColorStop(1, "#3a3028");
      ctx.fillStyle = g;
      ctx.fillRect(0, yy - 17, S, 34);
      // grain and cracks
      for (let i = 0; i < 9; i++) {
        const gy = yy - 14 + rnd() * 28;
        ctx.fillStyle = rnd() < 0.5 ? "rgba(28,22,17,0.28)" : "rgba(255,240,214,0.07)";
        ctx.fillRect(0, gy, S, 0.8 + rnd() * 1.4);
      }
      for (let i = 0; i < 5; i++) {
        const gx = rnd() * S;
        ctx.fillStyle = "rgba(24,19,15,0.34)";
        ctx.fillRect(gx, yy - 13 + rnd() * 8, 10 + rnd() * 26, 1.2);
      }
      // top highlight, bottom edge
      ctx.fillStyle = "rgba(255,244,222,0.10)";
      ctx.fillRect(0, yy - 17, S, 2);
      ctx.fillStyle = "rgba(18,15,12,0.34)";
      ctx.fillRect(0, yy + 15, S, 2);
      // bump for the tie
      bctx.fillStyle = "#d0d0d0";
      bctx.fillRect(0, yy - 17, S, 34);
      bctx.fillStyle = "#8a8a8a";
      bctx.fillRect(0, yy + 12, S, 5);
      // tie plates under each rail
      for (const ux of [0.257, 0.743]) {
        const px = ux * S;
        ctx.fillStyle = "rgba(20,18,16,0.45)";
        ctx.fillRect(px - 13, yy - 7, 26, 12);
        ctx.fillStyle = "#6f6d68";
        ctx.fillRect(px - 12, yy - 8, 24, 10);
        ctx.fillStyle = "rgba(230,226,214,0.25)";
        ctx.fillRect(px - 12, yy - 8, 24, 1.5);
        for (const bx of [px - 8, px + 8]) {
          ctx.fillStyle = "#4b4842";
          ctx.beginPath(); ctx.arc(bx, yy - 3, 2.2, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = "rgba(230,226,214,0.35)";
          ctx.beginPath(); ctx.arc(bx - 0.6, yy - 3.6, 0.8, 0, Math.PI * 2); ctx.fill();
        }
        bctx.fillStyle = "#e8e8e8";
        bctx.fillRect(px - 12, yy - 8, 24, 10);
      }
    }
  }

  // rust / oil staining under the rails
  for (const ux of [0.257, 0.743]) {
    const px = ux * S;
    const g = ctx.createLinearGradient(px - 26, 0, px + 26, 0);
    g.addColorStop(0, "rgba(96,70,44,0)");
    g.addColorStop(0.5, "rgba(96,70,44,0.16)");
    g.addColorStop(1, "rgba(96,70,44,0)");
    ctx.fillStyle = g;
    ctx.fillRect(px - 26, 0, 52, S);
  }

  speckle(ctx, S, S, 9);
  speckle(bctx, S, S, 8);
  return { map: canvasTex(c), bumpMap: canvasTex(bc, { srgb: false }) };
}
export function makeBallastMaps(anisotropy = 8) {
  const key = String(anisotropy);
  let set = ballastTexCache.get(key);
  if (!set) {
    const built = buildBallastMaps();
    built.map.anisotropy = anisotropy;
    built.bumpMap.anisotropy = anisotropy;
    set = built;
    ballastTexCache.set(key, set);
  }
  return set;
}
const ROAD_W = 512, ROAD_H = 1024;
let roadLayers = null;
function buildRoadLayers() {
  if (roadLayers) return roadLayers;
  const rnd = mulberry(1337);
  const W = ROAD_W, H = ROAD_H;
  // --- height / grain field (grey), tiles vertically
  const [hc, hx] = makeCanvas(W, H);
  const hImg = hx.createImageData(W, H);
  // value noise at a few scales
  const grid = (cells) => {
    const g = new Float32Array(cells * cells);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    return g;
  };
  const g8 = grid(8), g32 = grid(32);
  const vn = (g, n, u, v) => {
    const x = u * n, y = v * n, ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = g[(iy % n) * n + (ix % n)], b = g[(iy % n) * n + ((ix + 1) % n)];
    const c = g[(((iy + 1) % n)) * n + (ix % n)], d = g[(((iy + 1) % n)) * n + ((ix + 1) % n)];
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };
  const grain = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / W, v = y / H;
      // fine aggregate (per pixel) + mid mottling + large patches
      const fine = rnd();
      const mid = vn(g32, 32, u, v);
      const big = vn(g8, 8, u, v);
      grain[y * W + x] = fine * 0.55 + mid * 0.3 + big * 0.15;
    }
  }
  // stones: small bright / dark chips
  const stones = (n, bright) => {
    for (let i = 0; i < n; i++) {
      const x = Math.floor(rnd() * W), y = Math.floor(rnd() * H), r = rnd() < 0.2 ? 2 : 1;
      for (let dy = 0; dy < r; dy++)
        for (let dx = 0; dx < r; dx++) {
          const k = ((y + dy) % H) * W + ((x + dx) % W);
          grain[k] = Math.min(1, Math.max(0, grain[k] + (bright ? 0.35 : -0.3)));
        }
    }
  };
  stones(9000, true);
  stones(7000, false);

  // --- colour canvas
  const [cc, cx] = makeCanvas(W, H);
  cx.fillStyle = "#4b4d52";
  cx.fillRect(0, 0, W, H);
  const cImg = cx.getImageData(0, 0, W, H);
  // Plain asphalt variant (same grain, stones, patches and cracks) without the
  // lane geometry, shared by other asphalt surfaces such as parking lots.
  const [pc, pcx] = makeCanvas(W, H);
  const pImg = pcx.getImageData(0, 0, W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const k = y * W + x, g = grain[k];
      const u = x / W;
      // lane geometry: polished wheel tracks (lighter), oily centre of each lane (darker), grittier edges
      const tr = Math.exp(-Math.pow((u - 0.28) / 0.05, 2)) + Math.exp(-Math.pow((u - 0.72) / 0.05, 2));
      const oil = Math.exp(-Math.pow((u - 0.5) / 0.045, 2)) * 0.6;
      const edge = Math.max(0, Math.abs(u - 0.5) - 0.42) / 0.08;
      // soft warm mid-grey asphalt (the old value was near-black and harsh)
      let v = 98 + (g - 0.5) * 42 + tr * 4 - oil * 6 + edge * 6;
      const o = k * 4;
      cImg.data[o] = v * 1.025;
      cImg.data[o + 1] = v * 1.0;
      cImg.data[o + 2] = v * 0.975; // faint warm tint
      cImg.data[o + 3] = 255;
      const vp = 98 + (g - 0.5) * 42;
      pImg.data[o] = vp * 1.025;
      pImg.data[o + 1] = vp;
      pImg.data[o + 2] = vp * 0.975;
      pImg.data[o + 3] = 255;
    }
  }
  cx.putImageData(cImg, 0, 0);
  pcx.putImageData(pImg, 0, 0);

  // large soft patches (old repairs / uneven wear), wrap vertically
  const patch = (x, y, w, h, a, dark) => {
    for (const oy of [-H, 0, H]) {
      for (const ctx of [cx, pcx]) {
        ctx.fillStyle = dark ? `rgba(48,45,42,${a * 0.7})` : `rgba(196,192,184,${a})`;
        ctx.fillRect(x, y + oy, w, h);
      }
    }
  };
  for (let i = 0; i < 6; i++) patch(rnd() * W * 0.7, rnd() * H, 60 + rnd() * 200, 40 + rnd() * 160, 0.05 + rnd() * 0.05, rnd() < 0.7);

  // --- cracks (drawn on both canvases)
  const [bc, bx] = makeCanvas(W, H);
  const crackPaths = [];
  for (let i = 0; i < 4; i++) {
    const pts = [];
    let x = rnd() * W, y = rnd() * H;
    let a = rnd() < 0.7 ? Math.PI / 2 + (rnd() - 0.5) * 0.8 : rnd() * Math.PI * 2;
    const len = 20 + Math.floor(rnd() * 40);
    for (let s = 0; s < len; s++) {
      pts.push([x, y]);
      a += (rnd() - 0.5) * 0.7;
      x += Math.cos(a) * 6;
      y += Math.sin(a) * 6;
    }
    crackPaths.push(pts);
  }
  const strokeCracks = (ctx, color, wd) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = wd;
    ctx.lineCap = "round";
    for (const pts of crackPaths)
      for (const oy of [-H, 0, H]) {
        ctx.beginPath();
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y + oy) : ctx.moveTo(x, y + oy)));
        ctx.stroke();
      }
  };
  strokeCracks(cx, "rgba(30,28,26,0.30)", 1.4);
  strokeCracks(pcx, "rgba(30,28,26,0.30)", 1.4);

  // --- bump canvas: grain + cracks cut in
  const bImg = bx.createImageData(W, H);
  for (let k = 0; k < W * H; k++) {
    const v = Math.round(grain[k] * 255);
    bImg.data[k * 4] = bImg.data[k * 4 + 1] = bImg.data[k * 4 + 2] = v;
    bImg.data[k * 4 + 3] = 255;
  }
  bx.putImageData(bImg, 0, 0);
  strokeCracks(bx, "rgba(0,0,0,0.9)", 2.2);

  roadLayers = { color: cc, plain: pc, bump: bc };
  return roadLayers;
}

/**
 * Road surface: u spans the full road width, v repeats every 12 m.
 * Contains the asphalt grain and painted markings: a dashed centre line and,
 * on roads with 4+ lanes, dashed lane dividers at quarter width.
 */
const roadTexCache = new Map();
export function makeRoadTexture(anisotropy = 8, { centerLine = true, lanes = 2 } = {}) {
  const key = (centerLine ? "l" : "n") + Math.min(lanes, 4) + anisotropy;
  if (roadTexCache.has(key)) return roadTexCache.get(key);
  const { color } = buildRoadLayers();
  const W = ROAD_W, H = ROAD_H;
  const [c, ctx] = makeCanvas(W, H);
  ctx.drawImage(color, 0, 0);
  if (centerLine) {
    // paint a line at u with worn dashes: 3 m painted, 3 m gap per 12 m tile
    const paintLine = (u, lw, dash) => {
      const rnd = mulberry(99 + Math.round(u * 100));
      const [dc, dctx] = makeCanvas(W, H);
      const x = u * W - lw / 2;
      const paint = (y0) => {
        dctx.fillStyle = "rgba(240,233,213,0.84)";
        dctx.fillRect(x, y0, lw, dash);
        dctx.globalCompositeOperation = "destination-out";
        for (let i = 0; i < 260; i++) {
          dctx.fillStyle = `rgba(0,0,0,${0.15 + rnd() * 0.45})`;
          dctx.fillRect(x + rnd() * lw, y0 + rnd() * dash, 1 + rnd() * 3, 1 + rnd() * 3);
        }
        dctx.globalCompositeOperation = "source-over";
      };
      paint(0);
      paint(H / 2);
      ctx.drawImage(dc, 0, 0);
    };
    paintLine(0.5, 16, 296);
    if (lanes >= 4) {
      paintLine(0.25, 9, 200);
      paintLine(0.75, 9, 200);
    }
  }
  const t = canvasTex(c, { anisotropy });
  t.wrapS = THREE.ClampToEdgeWrapping;
  roadTexCache.set(key, t);
  return t;
}

/** Plain asphalt (grain, stones, patches, cracks - no lane geometry), tiling
 *  in both directions: used for plaza-scale surfaces like bus stations. */
export function makeAsphaltTexture(anisotropy = 8) {
  const { plain } = buildRoadLayers();
  const t = canvasTex(plain, { anisotropy });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Bump map matching makeRoadTexture (grain + cracks). */
let roadBumpTex = null;
export function makeRoadBump(anisotropy = 8) {
  if (roadBumpTex) return roadBumpTex;
  const { bump } = buildRoadLayers();
  const t = canvasTex(bump, { srgb: false, anisotropy });
  t.wrapS = THREE.ClampToEdgeWrapping;
  roadBumpTex = t;
  return t;
}

// Radial stain that wraps correctly on a W x H tile (wrapBlotch assumes square).
function wrapStain(ctx, W, H, rnd, n, color, rMin, rMax, alpha) {
  for (let i = 0; i < n; i++) {
    const px = rnd() * W, py = rnd() * H, r = rMin + rnd() * (rMax - rMin);
    for (const oy of [-H, 0, H]) {
      for (const ox of [-W, 0, W]) {
        const x = px + ox, y = py + oy;
        if (x + r < 0 || x - r > W || y + r < 0 || y - r > H) continue;
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, color.replace("A", alpha.toFixed(3)));
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
      }
    }
  }
}

/** Cobblestone / sett road surface for old-town streets: stone rows with
 *  mortar gaps, polished wheel tracks and a matching bump map. */
const cobbleCache = new Map();
function buildCobbleMaps() {
  const W = ROAD_W, H = ROAD_H;
  const rnd = mulberry(5501);
  const [c, ctx] = makeCanvas(W, H);
  const [bc, bctx] = makeCanvas(W, H);
  ctx.fillStyle = "#55514a"; // mortar
  ctx.fillRect(0, 0, W, H);
  bctx.fillStyle = "#3a3a3a";
  bctx.fillRect(0, 0, W, H);
  const SW = 16, SH = 16; // divides W and H exactly, so the pattern tiles
  const stone = (x, y, w, h) => {
    const v = 0.72 + rnd() * 0.4;
    const warm = (rnd() - 0.5) * 0.12;
    ctx.fillStyle = `rgb(${Math.min(255, (126 * v * (1 + warm)) | 0)},${(120 * v) | 0},${Math.min(255, (108 * v * (1 - warm)) | 0)})`;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 3.5);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.10)"; // worn top edge
    ctx.fillRect(x + 2, y + 1.5, Math.max(2, w - 4), 1.5);
    const bv = (170 + rnd() * 60) | 0;
    bctx.fillStyle = `rgb(${bv},${bv},${bv})`;
    bctx.beginPath();
    bctx.roundRect(x, y, w, h, 3.5);
    bctx.fill();
  };
  for (let row = 0; row < H / SH; row++) {
    const off = (row % 2) * SW * 0.5;
    for (let k = -1; k < W / SW + 1; k++) {
      let x = (k * SW + off + (rnd() - 0.5) * 1.8) % W;
      if (x < 0) x += W;
      let y = row * SH + (rnd() - 0.5) * 1.8;
      if (y < 0) y += H;
      const w = SW - 2.5 - rnd() * 1.5;
      const h = SH - 2.5 - rnd() * 1.5;
      stone(x, y, w, h);
      // repeat across the tile edges so the wrap is exact
      if (x + w > W) stone(x - W, y, w, h);
      if (y + h > H) stone(x, y - H, w, h);
      if (x + w > W && y + h > H) stone(x - W, y - H, w, h);
    }
  }
  // polished wheel tracks
  const wear = (cx, w) => {
    const g = ctx.createLinearGradient(cx - w, 0, cx + w, 0);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(0.5, "rgba(214,209,200,0.10)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(cx - w, 0, w * 2, H);
  };
  wear(W * 0.28, W * 0.07);
  wear(W * 0.72, W * 0.07);
  wrapStain(ctx, W, H, rnd, 30, "rgba(44,40,34,A)", 20, 70, 0.08);
  speckle(ctx, W, H, 8);
  speckle(bctx, W, H, 12);
  return { map: c, bumpMap: bc };
}
export function makeCobbleMaps(anisotropy = 8) {
  const key = String(anisotropy);
  let set = cobbleCache.get(key);
  if (!set) {
    const built = buildCobbleMaps();
    set = {
      map: canvasTex(built.map, { anisotropy }),
      bumpMap: canvasTex(built.bumpMap, { srgb: false, anisotropy }),
    };
    cobbleCache.set(key, set);
  }
  return set;
}

/** Unpaved road surface (gravel / dirt): loose stones, compacted wheel ruts,
 *  a grassy centre strip and verges, with a matching bump map. */
const unpavedRoadCache = new Map();
function buildUnpavedRoadMaps() {
  const W = ROAD_W, H = ROAD_H;
  const rnd = mulberry(8821);
  const [c, ctx] = makeCanvas(W, H);
  const [bc, bctx] = makeCanvas(W, H);
  ctx.fillStyle = "#8a7c66";
  ctx.fillRect(0, 0, W, H);
  bctx.fillStyle = "#6e6e6e";
  bctx.fillRect(0, 0, W, H);
  const disc = (g, x, y, r, fill) => {
    for (const oy of [-H, 0, H]) {
      for (const ox of [-W, 0, W]) {
        const px = x + ox, py = y + oy;
        if (px + r < 0 || px - r > W || py + r < 0 || py - r > H) continue;
        g.fillStyle = fill;
        g.beginPath();
        g.arc(px, py, r, 0, Math.PI * 2);
        g.fill();
      }
    }
  };
  // loose stones
  for (let i = 0; i < 6000; i++) {
    const x = rnd() * W, y = rnd() * H, r = 0.9 + rnd() * 2.6;
    const v = 0.7 + rnd() * 0.5;
    disc(ctx, x, y, r, `rgba(${(160 * v) | 0},${(150 * v) | 0},${(132 * v) | 0},0.8)`);
    disc(ctx, x - r * 0.3, y - r * 0.3, r * 0.45, "rgba(224,218,204,0.3)");
    disc(bctx, x, y, r, "rgba(185,185,185,0.75)");
  }
  // compacted wheel ruts, grassy centre ridge and verges
  const band = (cx, w, color, a) => {
    const g = ctx.createLinearGradient(cx - w, 0, cx + w, 0);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(0.5, color.replace("A", String(a)));
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(cx - w, 0, w * 2, H);
  };
  band(W * 0.25, W * 0.09, "rgba(56,46,34,A)", 0.3);
  band(W * 0.75, W * 0.09, "rgba(56,46,34,A)", 0.3);
  band(W * 0.5, W * 0.05, "rgba(132,142,86,A)", 0.22);
  band(W * 0.02, W * 0.04, "rgba(110,124,70,A)", 0.3);
  band(W * 0.98, W * 0.04, "rgba(110,124,70,A)", 0.3);
  speckle(ctx, W, H, 14);
  speckle(bctx, W, H, 10);
  return { map: c, bumpMap: bc };
}
export function makeUnpavedRoadMaps(anisotropy = 8) {
  const key = String(anisotropy);
  let set = unpavedRoadCache.get(key);
  if (!set) {
    const built = buildUnpavedRoadMaps();
    set = {
      map: canvasTex(built.map, { anisotropy }),
      bumpMap: canvasTex(built.bumpMap, { srgb: false, anisotropy }),
    };
    unpavedRoadCache.set(key, set);
  }
  return set;
}

/** Path surfaces by material: "default" = concrete slabs (footways and
 *  track grade1), "gravel" = track grade2, "dirt" = track grade3/4.
 *  u spans the path width, v tiles every 3 m. */
const pathTexCache = new Map();
function buildPathMaps(variant = "default") {
  const S = 192;
  if (variant === "cobble") {
    // square sett paving for pedestrian ways: a 12 x 12 grid of stones with
    // mortar joints, bevelled edges and a matching bump map (tiles exactly)
    const rnd = mulberry(3377);
    const [c, ctx] = makeCanvas(S, S);
    const [bc, bctx] = makeCanvas(S, S);
    ctx.fillStyle = "#6a655d"; // mortar
    ctx.fillRect(0, 0, S, S);
    bctx.fillStyle = "#464646";
    bctx.fillRect(0, 0, S, S);
    const N = 12;
    const st = S / N;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const x = i * st + 0.8, y = j * st + 0.8;
        const w = st - 1.8 - rnd() * 1.2, h = st - 1.8 - rnd() * 1.2;
        const v = 0.78 + rnd() * 0.32;
        const warm = (rnd() - 0.5) * 0.08;
        ctx.fillStyle = `rgb(${Math.min(255, (156 * v * (1 + warm)) | 0)},${Math.min(255, (150 * v) | 0)},${Math.min(255, (138 * v * (1 - warm)) | 0)})`;
        ctx.fillRect(x, y, w, h);
        // bevel: lit top/left, shaded bottom/right
        ctx.fillStyle = "rgba(255,255,255,0.14)";
        ctx.fillRect(x, y, w, 1.2);
        ctx.fillRect(x, y, 1.2, h);
        ctx.fillStyle = "rgba(30,26,22,0.22)";
        ctx.fillRect(x, y + h - 1.2, w, 1.2);
        ctx.fillRect(x + w - 1.2, y, 1.2, h);
        const bv = (150 + rnd() * 70) | 0;
        bctx.fillStyle = `rgb(${bv},${bv},${bv})`;
        bctx.fillRect(x, y, w, h);
      }
    }
    // moss and grime settling in the joints
    wrapStain(ctx, S, S, rnd, 16, "rgba(84,92,64,A)", 6, 26, 0.1);
    speckle(ctx, S, S, 8);
    speckle(bctx, S, S, 10);
    return { map: c, bump: bc };
  }
  if (variant === "gravel" || variant === "dirt" || variant === "soft") {
    const rnd = mulberry(
      variant === "gravel" ? 4409 : variant === "soft" ? 9907 : 8813,
    );
    const [c, ctx] = makeCanvas(S, S);
    const [bc, bctx] = makeCanvas(S, S);
    // disc drawn across the tile edges too, so the texture stays seamless
    const disc = (g, x, y, r, fill) => {
      for (const [ox, oy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
        const px = x + ox,
          py = y + oy;
        if (px + r < 0 || px - r > S || py + r < 0 || py - r > S) continue;
        g.fillStyle = fill;
        g.beginPath();
        g.arc(px, py, r, 0, Math.PI * 2);
        g.fill();
      }
    };
    if (variant === "gravel") {
      ctx.fillStyle = "#938d81";
      ctx.fillRect(0, 0, S, S);
      bctx.fillStyle = "#6f6f6f";
      bctx.fillRect(0, 0, S, S);
      // packed pebbles: lit tops, darker bodies, raised in the bump map
      for (let i = 0; i < 1500; i++) {
        const x = rnd() * S,
          y = rnd() * S,
          r = 0.9 + rnd() * 2.4;
        const v = 0.72 + rnd() * 0.5;
        const warm = (rnd() - 0.5) * 0.08;
        disc(
          ctx,
          x,
          y,
          r,
          `rgba(${(168 * v * (1 + warm)) | 0},${(162 * v) | 0},${(150 * v * (1 - warm)) | 0},0.85)`,
        );
        disc(ctx, x - r * 0.25, y - r * 0.3, r * 0.5, "rgba(226,222,210,0.35)");
        disc(bctx, x, y, r, "rgba(190,190,190,0.8)");
      }
      // fines and dust settled between the stones
      speckle(ctx, S, S, 16);
      speckle(bctx, S, S, 26);
    } else {
      // compacted dirt with twin wheel ruts
      ctx.fillStyle = "#7d6b54";
      ctx.fillRect(0, 0, S, S);
      bctx.fillStyle = "#808080";
      bctx.fillRect(0, 0, S, S);
      wrapBlotch(ctx, S, rnd, 30, "rgba(54,42,28,A)", 8, 40, 0.12);
      wrapBlotch(ctx, S, rnd, 22, "rgba(168,148,116,A)", 8, 34, 0.1);
      const band = (cx, w, color, a) => {
        const g = ctx.createLinearGradient(cx - w, 0, cx + w, 0);
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(0.5, color.replace("A", String(a)));
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.fillRect(cx - w, 0, w * 2, S);
      };
      band(S * 0.3, S * 0.1, "rgba(44,34,22,A)", 0.28);
      band(S * 0.7, S * 0.1, "rgba(44,34,22,A)", 0.28);
      band(S * 0.5, S * 0.06, "rgba(176,158,124,A)", 0.16); // dry centre ridge
      // embedded stones
      for (let i = 0; i < 260; i++) {
        const x = rnd() * S,
          y = rnd() * S,
          r = 0.7 + rnd() * 1.8;
        disc(
          ctx,
          x,
          y,
          r,
          `rgba(${(120 + rnd() * 60) | 0},${(112 + rnd() * 55) | 0},${(98 + rnd() * 45) | 0},0.75)`,
        );
        disc(bctx, x, y, r, "rgba(170,170,170,0.7)");
      }
      // sparse weeds along the verges
      for (let i = 0; i < 140; i++) {
        const edge = rnd() < 0.5 ? rnd() * S * 0.12 : S - rnd() * S * 0.12;
        const y = rnd() * S;
        ctx.strokeStyle = `rgba(${(86 + rnd() * 40) | 0},${(104 + rnd() * 45) | 0},${(58 + rnd() * 30) | 0},${0.25 + rnd() * 0.3})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(edge, y);
        ctx.lineTo(edge + (rnd() - 0.5) * 4, y - 2 - rnd() * 3);
        ctx.stroke();
      }
      if (variant === "soft") {
        // grade5: grass creeping over the ruts
        wrapBlotch(ctx, S, rnd, 40, "rgba(86,108,58,A)", 8, 34, 0.22);
        wrapBlotch(ctx, S, rnd, 24, "rgba(122,140,74,A)", 6, 22, 0.18);
        for (let i = 0; i < 900; i++) {
          const x = rnd() * S,
            y = rnd() * S;
          ctx.strokeStyle = `rgba(${(92 + rnd() * 46) | 0},${(112 + rnd() * 52) | 0},${(58 + rnd() * 30) | 0},${0.25 + rnd() * 0.35})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + (rnd() - 0.5) * 3, y - 2 - rnd() * 3);
          ctx.stroke();
        }
      }
      speckle(ctx, S, S, 12);
      speckle(bctx, S, S, 8);
    }
    return { map: c, bump: bc };
  }
  const COLS = 4, ROWS = 6;
  const cw = S / COLS, ch = S / ROWS;
  const rnd = mulberry(7711);
  const [c, ctx] = makeCanvas(S, S);
  const [bc, bctx] = makeCanvas(S, S);
  ctx.fillStyle = "#b9b4aa";
  ctx.fillRect(0, 0, S, S);
  bctx.fillStyle = "#6c6c6c";
  bctx.fillRect(0, 0, S, S);
  for (let r = 0; r < ROWS; r++) {
    for (let q = 0; q < COLS; q++) {
      const x = q * cw, y = r * ch;
      const v = 0.86 + rnd() * 0.13;
      const warm = (rnd() - 0.5) * 0.045;
      const R = Math.min(255, 214 * v * (1 + warm)) | 0;
      const G = Math.min(255, 211 * v) | 0;
      const B = Math.min(255, 204 * v * (1 - warm)) | 0;
      ctx.fillStyle = `rgb(${R},${G},${B})`;
      ctx.fillRect(x, y, cw, ch);
      // bevel: light top/left edge, dark bottom/right edge
      ctx.fillStyle = "rgba(255,255,255,0.20)";
      ctx.fillRect(x + 1.5, y + 1.5, cw - 3, 1.5);
      ctx.fillRect(x + 1.5, y + 1.5, 1.5, ch - 3);
      ctx.fillStyle = "rgba(42,38,34,0.20)";
      ctx.fillRect(x + 1.5, y + ch - 3, cw - 3, 1.5);
      ctx.fillRect(x + cw - 3, y + 1.5, 1.5, ch - 3);
      // joint groove
      ctx.fillStyle = "rgba(54,50,44,0.42)";
      ctx.fillRect(x, y, cw, 2);
      ctx.fillRect(x, y, 2, ch);
      // bump: raised slab with beveled edge
      bctx.fillStyle = "#b6b6b6";
      bctx.fillRect(x + 2, y + 2, cw - 3, ch - 3);
      bctx.fillStyle = "#d8d8d8";
      bctx.fillRect(x + 2, y + 2, cw - 4, 1.5);
      bctx.fillStyle = "#747474";
      bctx.fillRect(x + 2, y + ch - 2.5, cw - 3, 1.5);
      if (rnd() < 0.16) {
        // crack / chipped corner
        ctx.fillStyle = "rgba(54,50,44,0.25)";
        ctx.fillRect(x + 4 + rnd() * (cw - 12), y + 4 + rnd() * (ch - 10), 6 + rnd() * 10, 1.5 + rnd() * 2);
        bctx.fillStyle = "#767676";
        bctx.fillRect(x + 6, y + 6, 6, 2);
      }
    }
  }
  // grime / moss in the joints + soft wear
  for (let i = 0; i < 14; i++) {
    const px = rnd() * S, py = rnd() * S, r = 8 + rnd() * 26;
    for (const [tx, ty] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
      const x = px + tx, y = py + ty;
      if (x + r < 0 || x - r > S || y + r < 0 || y - r > S) continue;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rnd() < 0.55 ? "rgba(88,82,72,0.10)" : "rgba(92,104,74,0.10)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }
  speckle(ctx, S, S, 10);
  speckle(bctx, S, S, 10);
  return { map: c, bump: bc };
}
export function makePathTexture(anisotropy = 8, variant = "default") {
  const key = variant + ":" + anisotropy;
  let set = pathTexCache.get(key);
  if (!set) {
    const built = buildPathMaps(variant);
    const map = canvasTex(built.map, { anisotropy });
    const bumpMap = canvasTex(built.bump, { srgb: false, anisotropy });
    set = { map, bumpMap };
    pathTexCache.set(key, set);
  }
  return set.map;
}
export function makePathBump(anisotropy = 8, variant = "default") {
  makePathTexture(anisotropy, variant);
  return pathTexCache.get(variant + ":" + String(anisotropy)).bumpMap;
}

/**
 * Parking lot surface. One tile = one bay wide (2.7 m) x (5.2 m bay + 7.0 m
 * drive aisle = 12.2 m) along v. u runs along the lot's longest edge so the
 * bay separators line up with the kerb-side rows.
 */
export function makeParkingTexture(anisotropy = 8) {
  const { plain } = buildRoadLayers();
  const W = ROAD_W, H = ROAD_H; // same asphalt pixel density as the road
  const BAY = Math.round((H * 5.2) / 12.2); // bay depth in pixels
  const rnd = mulberry(51423);
  const [c, ctx] = makeCanvas(W, H);
  ctx.drawImage(plain, 0, 0, W, H);

  // subtle wheel-track polish and oil / water stains in the bay
  const wear = ctx.createLinearGradient(0, 0, W, 0);
  wear.addColorStop(0, "rgba(0,0,0,0)");
  wear.addColorStop(0.24, "rgba(210,208,200,0.07)");
  wear.addColorStop(0.38, "rgba(210,208,200,0)");
  wear.addColorStop(0.62, "rgba(210,208,200,0)");
  wear.addColorStop(0.76, "rgba(210,208,200,0.07)");
  wear.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = wear;
  ctx.fillRect(0, 0, W, BAY);
  const oil = (ox, oy, rx, ry, a) => {
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(rx, ry);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, `rgba(22,20,18,${a})`);
    g.addColorStop(0.6, `rgba(22,20,18,${a * 0.5})`);
    g.addColorStop(1, "rgba(22,20,18,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };
  oil(W * 0.5, BAY * 0.38, W * 0.20, BAY * 0.14, 0.18);
  oil(W * 0.46, BAY * 0.58, W * 0.09, BAY * 0.07, 0.12);
  oil(W * 0.82, BAY * 0.22, W * 0.08, BAY * 0.05, 0.10);

  // painted bay markings on a scratch canvas so wear can be punched out
  const [pc, pctx] = makeCanvas(W, H);
  const lw = Math.round(W / 25.6); // ~10 cm lines
  pctx.fillStyle = "rgba(238,232,214,0.86)";
  pctx.fillRect(0, 0, lw, BAY);          // separator (wraps on u)
  pctx.fillRect(0, 0, W, lw);            // back line
  pctx.fillRect(0, BAY - lw + 1, W, Math.max(2, lw - 3)); // worn front edge
  pctx.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 900; i++) {
    pctx.fillStyle = `rgba(0,0,0,${0.25 + rnd() * 0.55})`;
    const alongBay = rnd() < 0.65;
    const x = alongBay ? rnd() * 12 : rnd() * W;
    const y = alongBay ? rnd() * BAY : rnd() * 12;
    pctx.fillRect(x, y, 1 + rnd() * 7, 1 + rnd() * 5);
  }
  // heavier wear where tyres cross the bay lines
  for (const yy of [BAY * 0.2, BAY * 0.82]) {
    pctx.fillStyle = "rgba(0,0,0,0.55)";
    pctx.fillRect(0, yy, W, 14);
  }
  pctx.globalCompositeOperation = "source-over";
  ctx.drawImage(pc, 0, 0);

  // a few cracks / repaired patches in the drive aisle
  ctx.strokeStyle = "rgba(28,26,24,0.28)";
  ctx.lineWidth = 1.6;
  for (let i = 0; i < 4; i++) {
    let x = rnd() * W, y = BAY + rnd() * (H - BAY);
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let k = 0; k < 5; k++) {
      x += (rnd() - 0.5) * 50;
      y += 8 + rnd() * 28;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.fillStyle = "rgba(210,206,198,0.045)";
  ctx.fillRect(rnd() * W * 0.5, BAY + rnd() * (H - BAY) * 0.6, 110 + rnd() * 120, 40 + rnd() * 70);

  return canvasTex(c, { anisotropy });
}

/**
 * Tunnel lining: precast concrete arch segments. UV space (see bore UVs in
 * roads/tunnels.js): u runs around the arch, 2 tiles per bore, so u=0 and
 * u=1 in tile space are foot/crown on one side and crown/foot on the
 * other — the painting is symmetric in x so soot (crown) and splash grime
 * (foot) both land at the tile edges. v runs along the tunnel, one tile
 * every 8 m. Seamless both ways.
 */
export function makeTunnelMaps(anisotropy = 8) {
  const S = 512;
  const rnd = mulberry(91731);
  const [c, ctx] = makeCanvas(S, S);
  const [bc, bctx] = makeCanvas(S, S);
  ctx.fillStyle = "#7a776f";
  ctx.fillRect(0, 0, S, S);
  bctx.fillStyle = "#808080";
  bctx.fillRect(0, 0, S, S);

  // per-panel tonal variation (4 around x 2 along per tile)
  const PX = S / 4, PY = S / 2;
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 2; j++) {
      const v = (rnd() - 0.5) * 22;
      ctx.fillStyle = v > 0 ? `rgba(196,192,180,${v / 160})` : `rgba(44,42,38,${-v / 140})`;
      ctx.fillRect(i * PX, j * PY, PX, PY);
    }
  }
  // broad damp / soot variation
  wrapBlotch(ctx, S, rnd, 52, "rgba(46,44,40,A)", 20, 95, 0.1);
  wrapBlotch(ctx, S, rnd, 26, "rgba(176,172,160,A)", 18, 70, 0.08);
  wrapBlotch(bctx, S, rnd, 36, "rgba(118,118,118,A)", 20, 80, 0.1);

  // soot at the crown + splash grime at the foot: both are tile x-edges
  for (const edge of [0, S]) {
    const dir = edge === 0 ? 1 : -1;
    const g = ctx.createLinearGradient(edge, 0, edge + dir * S * 0.24, 0);
    g.addColorStop(0, "rgba(30,29,26,0.42)");
    g.addColorStop(1, "rgba(30,29,26,0)");
    ctx.fillStyle = g;
    ctx.fillRect(Math.min(edge, edge + dir * S * 0.24), 0, S * 0.24, S);
  }

  // panel joints with a light lip, offset half a panel off the tile edge
  const joint = (x, y, w, h) => {
    ctx.fillStyle = "rgba(26,25,23,0.62)";
    ctx.fillRect(x, y, w, h);
    bctx.fillStyle = "rgba(16,16,16,0.85)";
    bctx.fillRect(x, y, w, h);
    ctx.fillStyle = "rgba(214,210,198,0.16)";
    if (w > h) ctx.fillRect(x, y + h, w, 1);
    else ctx.fillRect(x + w, y, 1, h);
  };
  for (let x = PX / 2; x < S; x += PX) joint(x, 0, 3, S);
  for (let y = PY / 2; y < S; y += PY) joint(0, y, S, 3);

  // segment bolts near panel corners + formwork tie holes
  const bolt = (x, y, r, dark) => {
    for (const ox of [-S, 0, S]) {
      ctx.fillStyle = dark;
      ctx.beginPath(); ctx.arc(x + ox, y, r, 0, Math.PI * 2); ctx.fill();
      bctx.fillStyle = "rgba(30,30,30,0.8)";
      bctx.beginPath(); bctx.arc(x + ox, y, r, 0, Math.PI * 2); bctx.fill();
    }
  };
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 2; j++) {
      const x0 = i * PX + PX / 2, y0 = j * PY + PY / 2;
      for (const [dx, dy] of [[14, 14], [PX - 14, 14], [14, PY - 14], [PX - 14, PY - 14]])
        bolt((x0 + dx) % S, (y0 + dy) % S, 3.2, "rgba(38,37,34,0.75)");
      bolt((x0 + PX / 2) % S, (y0 + PY / 2) % S, 2.2, "rgba(52,50,46,0.55)");
    }
  }

  // water streaks run DOWN the arch (x direction), mostly from ring joints
  for (let i = 0; i < 60; i++) {
    const y = rnd() * S;
    const x0 = rnd() * S;
    const len = 50 + rnd() * 190;
    const dir = x0 < S / 2 ? -1 : 1; // toward the nearer foot
    const w = 2 + rnd() * 9;
    const a = 0.05 + rnd() * 0.1;
    for (const oy of [-S, 0, S]) {
      const g = ctx.createLinearGradient(x0, 0, x0 + dir * len, 0);
      g.addColorStop(0, `rgba(34,33,29,${a})`);
      g.addColorStop(1, "rgba(34,33,29,0)");
      ctx.fillStyle = g;
      ctx.fillRect(Math.min(x0, x0 + dir * len), y + oy, len, w);
    }
  }
  // pale calcite weeps
  for (let i = 0; i < 18; i++) {
    const y = rnd() * S, x0 = rnd() * S, len = 30 + rnd() * 90;
    const dir = x0 < S / 2 ? -1 : 1;
    const g = ctx.createLinearGradient(x0, 0, x0 + dir * len, 0);
    g.addColorStop(0, "rgba(206,202,188,0.13)");
    g.addColorStop(1, "rgba(206,202,188,0)");
    ctx.fillStyle = g;
    ctx.fillRect(Math.min(x0, x0 + dir * len), y, len, 3 + rnd() * 6);
  }

  // longitudinal cable conduit on each wall (symmetric x), with brackets
  for (const fx of [0.17, 0.83]) {
    const x = fx * S;
    ctx.fillStyle = "rgba(40,40,42,0.85)";
    ctx.fillRect(x - 3, 0, 6, S);
    ctx.fillStyle = "rgba(190,190,196,0.35)";
    ctx.fillRect(x - 3, 0, 1.5, S);
    bctx.fillStyle = "rgba(200,200,200,0.7)";
    bctx.fillRect(x - 3, 0, 6, S);
    ctx.fillStyle = "rgba(30,30,32,0.9)";
    for (let y = 32; y < S; y += 128) ctx.fillRect(x - 6, y, 12, 5);
  }
  // worn white guide stripe low on each wall
  for (const fx of [0.045, 0.955]) {
    ctx.fillStyle = "rgba(222,218,204,0.5)";
    ctx.fillRect(fx * S - 4, 0, 8, S);
  }

  // fine grain + pitting (also erodes the guide stripe)
  speckle(ctx, S, S, 11);
  speckle(bctx, S, S, 14);

  return {
    map: canvasTex(c, { anisotropy }),
    bumpMap: canvasTex(bc, { srgb: false, anisotropy }),
  };
}
