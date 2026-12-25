// Dense green grass-tuft card for the instanced ground-cover grass.
//
// One 512x512 alpha-tested texture is mapped onto one camera-facing billboard
// per tuft (see nature/grass.js). The blades fan out of a central clump so the
// silhouette is an irregular dome with transparent corners instead of a filled
// quad; overlapping tufts then read as a continuous green carpet rather than
// rows of rectangles. Colours sit in the same soft green range as the overlay
// greens and the ground texture.

import * as THREE from "three";
import { makeCanvas, canvasTex, mulberry } from "./core.js";

export function makeGrassTuftTexture(anisotropy = 8) {
  const S = 512;
  const rnd = mulberry(4711);
  const [c, ctx] = makeCanvas(S, S);
  ctx.clearRect(0, 0, S, S);
  const cx = S * 0.5;
  const baseY = S - 2;

  // [root, mid, tip] colours: light greens matched to the ground's grass
  // texture (no dark/shadowed blades, which read as separate clumps).
  const PAL = [
    ["rgb(140,168,120)", "rgb(156,180,132)", "rgb(172,192,148)"],
    ["rgb(146,172,124)", "rgb(162,184,136)", "rgb(178,196,152)"],
    ["rgb(150,174,124)", "rgb(168,186,138)", "rgb(184,200,154)"],
    ["rgb(136,164,116)", "rgb(152,176,128)", "rgb(168,188,144)"],
    ["rgb(154,176,128)", "rgb(170,188,138)", "rgb(186,200,152)"],
  ];

  // Draw one tapered blade along a bent quadratic spine.
  const blade = (rootX, rootY, tipX, height, width, pal) => {
    const rx = rootX;
    const ry = rootY;
    const ty = Math.max(24, ry - height);
    const h = ry - ty;
    if (h < 8) return;
    const ctrlX = rx + (tipX - rx) * 0.36 + (rnd() - 0.5) * 18;
    const ctrlY = ry - h * (0.55 + rnd() * 0.14);

    const N = 7;
    const left = [];
    const right = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const u = 1 - t;
      const px = u * u * rx + 2 * u * t * ctrlX + t * t * tipX;
      const py = u * u * ry + 2 * u * t * ctrlY + t * t * ty;
      const dx = 2 * u * (ctrlX - rx) + 2 * t * (tipX - ctrlX);
      const dy = 2 * u * (ctrlY - ry) + 2 * t * (ty - ctrlY);
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      // Broad root, gently swelling lower down, then tapering to a sharp tip.
      const taper =
        Math.pow(1 - t, 0.62) *
        (0.78 + 0.3 * Math.sin(Math.PI * Math.min(1, t * 1.35 + 0.08)));
      const hw = Math.max(0.35, width * taper);
      left.push([px + nx * hw, py + ny * hw]);
      right.push([px - nx * hw, py - ny * hw]);
    }

    const grad = ctx.createLinearGradient(rx, ry, tipX, ty);
    grad.addColorStop(0, pal[0]);
    grad.addColorStop(0.5, pal[1]);
    grad.addColorStop(1, pal[2]);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(left[0][0], left[0][1]);
    for (let i = 1; i <= N; i++) ctx.lineTo(left[i][0], left[i][1]);
    for (let i = N; i >= 0; i--) ctx.lineTo(right[i][0], right[i][1]);
    ctx.closePath();
    ctx.fill();
  };

  // Clump envelope: tallest in the middle, short toward the flanks, with the
  // outer roots lifted off the ground line so the bottom corners of the card
  // stay transparent. Nothing is allowed to touch the card edges, so the quad
  // outline is never visible.
  const placement = () => {
    const u = rnd() * 2 - 1;
    const off = Math.sign(u) * Math.pow(Math.abs(u), 1.55) * 182;
    const rootX = cx + off;
    const reach = Math.abs(off) / 182;
    const rootY = baseY - Math.pow(reach, 1.7) * 92 - rnd() * 12 - (rnd() < 0.2 ? rnd() * 26 : 0);
    const drift = off * (0.9 + rnd() * 0.42) + (rnd() - 0.5) * 76;
    const tipX = Math.min(S - 38, Math.max(38, cx + drift));
    return { rootX, rootY, tipX, reach };
  };

  // Back layer: tall blades giving the tuft its silhouette.
  for (let i = 0; i < 44; i++) {
    const { rootX, rootY, tipX, reach } = placement();
    const pal = PAL[0 + ((rnd() * 3) | 0)];
    const tall = S * (0.78 - 0.3 * Math.pow(reach, 1.2));
    blade(rootX, rootY, tipX, tall * (0.82 + rnd() * 0.26), 6 + rnd() * 4.5, pal);
  }

  // Middle layer: the bulk of the fan.
  for (let i = 0; i < 64; i++) {
    const { rootX, rootY, tipX, reach } = placement();
    const pal = PAL[(rnd() * PAL.length) | 0];
    const tall = S * (0.64 - 0.28 * Math.pow(reach, 1.15));
    blade(rootX, rootY, tipX, tall * (0.72 + rnd() * 0.42), 5.5 + rnd() * 4.5, pal);
  }

  // Front layer: shorter, brighter blades covering the middle and lower half.
  for (let i = 0; i < 48; i++) {
    const { rootX, rootY, tipX, reach } = placement();
    const pal = PAL[1 + ((rnd() * 3) | 0)];
    const tall = S * (0.46 - 0.16 * reach);
    blade(rootX, rootY, tipX, tall * (0.65 + rnd() * 0.5), 5.5 + rnd() * 4.5, pal);
  }

  // Low, short blades near the root crown: a ragged base instead of a solid
  // full-width strip.
  for (let i = 0; i < 34; i++) {
    const { rootX, rootY, tipX, reach } = placement();
    const pal = PAL[1 + ((rnd() * 3) | 0)];
    const short = 34 + rnd() * 54;
    blade(
      cx + (rootX - cx) * 0.72,
      rootY + rnd() * 8,
      cx + (rootX - cx) * 0.9 + (tipX - rootX) * (0.2 + rnd() * 0.35),
      short * (1 - 0.25 * reach),
      5.5 + rnd() * 4.5,
      pal,
    );
  }

  const tex = canvasTex(c, { anisotropy, repeat: false });
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  // Alpha-tested coverage (~0.45) would average above the alphaTest threshold
  // on lower mip levels and turn every card into a solid quad at distance.
  // Sampling the full-res texture keeps the blade silhouette crisp instead.
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}
