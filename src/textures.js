// Procedural canvas textures: building facades (with night-window emissive map),
// roofs, asphalt, footpaths. No image files needed.

import * as THREE from "three";

function makeCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")];
}

function speckle(ctx, w, h, amount) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amount;
    d[i] = Math.max(0, Math.min(255, d[i] + n));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);
}

function canvasTex(canvas, { srgb = true, anisotropy = 8, repeat = true } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = anisotropy;
  t.needsUpdate = true;
  return t;
}

// ---- facade generation ---------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function windowPath(c, wx, wy, ww, wh, arch) {
  c.beginPath();
  if (arch) {
    const r = ww / 2;
    c.moveTo(wx, wy + wh);
    c.lineTo(wx, wy + r);
    c.arc(wx + r, wy + r, r, Math.PI, 0, false);
    c.lineTo(wx + ww, wy + wh);
    c.closePath();
  } else {
    c.rect(wx, wy, ww, wh);
  }
}

function glassPath(c, wx, wy, ww, wh, ft, arch) {
  c.beginPath();
  if (arch) {
    const r = (ww - 2 * ft) / 2;
    const cx = wx + ww / 2;
    const topArc = wy + ft + r;
    c.moveTo(wx + ft, wy + wh - ft);
    c.lineTo(wx + ft, topArc);
    c.arc(cx, topArc, r, Math.PI, 0, false);
    c.lineTo(wx + ww - ft, wy + wh - ft);
    c.closePath();
  } else {
    c.rect(wx + ft, wy + ft, ww - 2 * ft, wh - 2 * ft);
  }
}

function wrapBlotch(ctx, S, rnd, n, color, rMin, rMax, alpha) {
  for (let i = 0; i < n; i++) {
    const px = rnd() * S, py = rnd() * S, r = rMin + rnd() * (rMax - rMin);
    for (const [tx, ty] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
      const x = px + tx, y = py + ty;
      if (x + r < 0 || x - r > S || y + r < 0 || y - r > S) continue;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, color.replace("A", alpha.toFixed(3)));
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }
}

function drawWallWeathering(ctx, bctx, S, style, rnd) {
  const heavy = style === "industrial" || style === "garage";
  const historic = style === "historic";
  wrapBlotch(ctx, S, rnd, 16, "rgba(112,104,92,A)", 26, 110, heavy ? 0.055 : 0.04);
  wrapBlotch(ctx, S, rnd, 12, "rgba(255,252,244,A)", 22, 88, 0.055);
  wrapBlotch(bctx, S, rnd, 10, "rgba(184,184,184,A)", 30, 120, 0.10);
  wrapBlotch(bctx, S, rnd, 8, "rgba(90,90,90,A)", 30, 110, 0.08);
  // rainwater streaks from sills / cornices (subtle, vertical)
  const streaks = heavy ? 28 : historic ? 16 : 22;
  for (let i = 0; i < streaks; i++) {
    const x = rnd() * S, w = 2 + rnd() * 9;
    const y0 = rnd() * S * 0.72, h = 46 + rnd() * 190;
    for (const tx of [0, S, -S]) {
      const g = ctx.createLinearGradient(0, y0, 0, y0 + h);
      g.addColorStop(0, heavy ? "rgba(78,72,64,0.085)" : "rgba(88,82,72,0.05)");
      g.addColorStop(1, "rgba(88,82,72,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x + tx, y0, w, h);
    }
  }
  // horizontal grime just below the roofline / top of tile
  const top = ctx.createLinearGradient(0, 0, 0, 64);
  top.addColorStop(0, "rgba(72,68,60,0.11)");
  top.addColorStop(1, "rgba(72,68,60,0)");
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, S, 64);
}

function drawPlinth(ctx, bctx, S, { h = 28, color = "#c7c1b5", joints = 64 } = {}) {
  ctx.fillStyle = color;
  ctx.fillRect(0, S - h, S, h);
  ctx.fillStyle = "rgba(255,255,255,0.30)";
  ctx.fillRect(0, S - h, S, 2.5);
  const sh = ctx.createLinearGradient(0, S - h, 0, S);
  sh.addColorStop(0, "rgba(0,0,0,0.02)");
  sh.addColorStop(1, "rgba(0,0,0,0.16)");
  ctx.fillStyle = sh;
  ctx.fillRect(0, S - h, S, h);
  ctx.fillStyle = "rgba(70,64,56,0.18)";
  for (let x = 0; x < S; x += joints) ctx.fillRect(x, S - h, 1.5, h);
  ctx.fillStyle = "rgba(72,66,58,0.28)";
  ctx.fillRect(0, S - h - 1.5, S, 2);
  bctx.fillStyle = "#a6a6a6";
  bctx.fillRect(0, S - h, S, h);
  bctx.fillStyle = "#d2d2d2";
  bctx.fillRect(0, S - h, S, 2.5);
  bctx.fillStyle = "#5a5a5a";
  bctx.fillRect(0, S - h - 1.5, S, 2);
  bctx.fillStyle = "#6c6c6c";
  for (let x = 0; x < S; x += joints) bctx.fillRect(x, S - h, 1.5, h);
}

function drawCornice(ctx, bctx, S, y = 0, h = 12) {
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, "rgba(255,255,255,0.30)");
  g.addColorStop(0.5, "rgba(255,255,255,0.12)");
  g.addColorStop(0.58, "rgba(50,46,40,0.16)");
  g.addColorStop(1, "rgba(50,46,40,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, y, S, h);
  bctx.fillStyle = "#bcbcbc";
  bctx.fillRect(0, y, S, Math.max(2, h * 0.45));
  bctx.fillStyle = "#525252";
  bctx.fillRect(0, y + h * 0.45, S, 2);
}

function drawFloorBands(ctx, bctx, S, CELL, N, alpha = 1) {
  for (let r = 1; r < N; r++) {
    const y = r * CELL;
    ctx.fillStyle = `rgba(255,255,255,${0.13 * alpha})`;
    ctx.fillRect(0, y - 2, S, 2);
    ctx.fillStyle = `rgba(48,44,38,${0.13 * alpha})`;
    ctx.fillRect(0, y, S, 2.5);
    bctx.fillStyle = "#a2a2a2";
    bctx.fillRect(0, y - 2, S, 2);
    bctx.fillStyle = "#585858";
    bctx.fillRect(0, y, S, 2.5);
  }
}

function drawShutters(ctx, bctx, wx, wy, ww, wh, col, open = true) {
  const sw = Math.max(14, Math.round(ww * 0.32));
  const slat = Math.max(4, Math.round(wh / 13));
  for (const sx of [wx - sw - 1, wx + ww + 1]) {
    ctx.fillStyle = "rgba(30,28,24,0.22)";
    ctx.fillRect(sx + 2, wy + 2, sw, wh);
    ctx.fillStyle = col;
    ctx.fillRect(sx, wy, sw, wh);
    ctx.fillStyle = "rgba(255,255,255,0.20)";
    ctx.fillRect(sx, wy, 2, wh);
    ctx.fillRect(sx + sw - 2, wy, 1.5, wh);
    ctx.fillStyle = "rgba(28,26,22,0.20)";
    ctx.fillRect(sx + 3, wy + 2, sw - 6, 1.5);
    ctx.fillRect(sx + 3, wy + wh - 4, sw - 6, 1.5);
    for (let yy = wy + slat + 2; yy < wy + wh - 4; yy += slat) {
      ctx.fillStyle = "rgba(24,22,18,0.23)";
      ctx.fillRect(sx + 3, yy, sw - 6, 1.6);
      ctx.fillStyle = "rgba(255,255,255,0.13)";
      ctx.fillRect(sx + 3, yy + 1.6, sw - 6, 1);
    }
    bctx.fillStyle = "#9e9e9e";
    bctx.fillRect(sx, wy, sw, wh);
    bctx.fillStyle = "#bcbcbc";
    bctx.fillRect(sx, wy, 2, wh);
    bctx.fillRect(sx + sw - 2, wy, 2, wh);
    bctx.fillStyle = "#6a6a6a";
    for (let yy = wy + slat + 2; yy < wy + wh - 4; yy += slat) bctx.fillRect(sx + 3, yy, sw - 6, 1.6);
  }
}

function drawFlowerBox(ctx, wx, wy, wh, ww, rnd) {
  const fx = wx - 5, fy = wy + wh + 8, fw = ww + 10, fh = 10;
  ctx.fillStyle = "rgba(20,18,16,0.26)";
  ctx.fillRect(fx + 2, fy + fh, fw, 3);
  ctx.fillStyle = "#75604c";
  ctx.fillRect(fx, fy, fw, fh);
  ctx.fillStyle = "rgba(255,255,255,0.20)";
  ctx.fillRect(fx, fy, fw, 2);
  ctx.fillStyle = "rgba(20,16,12,0.25)";
  ctx.fillRect(fx, fy + fh - 2, fw, 2);
  const greens = ["#6c8558", "#7f9464", "#5d7750"];
  for (let i = 0; i < 9; i++) {
    const px = fx + 3 + (i / 8) * (fw - 6);
    ctx.fillStyle = greens[i % greens.length];
    ctx.beginPath();
    ctx.arc(px, fy - 2 + ((i * 5) % 4) - rnd() * 2, 3.6 + rnd() * 1.4, 0, Math.PI * 2);
    ctx.fill();
    if (i % 2 === 0) {
      ctx.fillStyle = ["#c9857c", "#e0c57b", "#d9d4c3", "#b87c85"][i % 4];
      ctx.beginPath();
      ctx.arc(px - 1, fy - 5 - rnd() * 2, 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawWindow(ctx, bctx, ectx, gctx, wx, wy, ww, wh, opts = {}) {
  const {
    frame = "#f4f0e7",
    glassTop = "#a5bfd4",
    glassMid = "#7894aa",
    glassBot = "#506b7e",
    cols = 2,
    rows = 2,
    lit = false,
    arch = false,
    sill = true,
    surround = null,
    lintel = false,
    blind = false,
    curtain = false,
    handle = null,
    shade = 0,
    frameScale = 1,
  } = opts;
  const ft = Math.max(3, Math.round(Math.min(ww, wh) * 0.075 * frameScale));

  // stone / plaster surround
  if (surround) {
    ctx.fillStyle = surround;
    windowPath(ctx, wx - 6, wy - 6, ww + 12, wh + 11, arch);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.24)";
    if (!arch) ctx.fillRect(wx - 6, wy - 6, ww + 12, 2.5);
    ctx.fillStyle = "rgba(40,36,30,0.20)";
    if (!arch) ctx.fillRect(wx - 6, wy + wh + 3, ww + 12, 2.5);
    else ctx.fillRect(wx - 4, wy + wh + 4, ww + 8, 2.5);
    bctx.fillStyle = "#b6b6b6";
    windowPath(bctx, wx - 6, wy - 6, ww + 12, wh + 11, arch);
    bctx.fill();
  }
  if (lintel) {
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    ctx.fillRect(wx - 6, wy - 10, ww + 12, 4);
    ctx.fillStyle = "rgba(40,36,30,0.16)";
    ctx.fillRect(wx - 6, wy - 6, ww + 12, 2);
    bctx.fillStyle = "#b0b0b0";
    bctx.fillRect(wx - 6, wy - 10, ww + 12, 4);
  }

  // deep reveal / recess
  ctx.fillStyle = "rgba(22,20,18,0.42)";
  windowPath(ctx, wx, wy, ww, wh, arch);
  ctx.fill();

  // outer frame
  ctx.fillStyle = frame;
  windowPath(ctx, wx + 1.2, wy + 1.2, ww - 2.4, wh - 2.4, arch);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.20)";
  if (!arch) ctx.fillRect(wx + 1.2, wy + 1.2, ww - 2.4, 1.5);

  // glass gradient
  const g = ctx.createLinearGradient(0, wy, 0, wy + wh);
  if (shade > 0) {
    // closed curtains behind the glass: softer, warmer pane with folds
    g.addColorStop(0, shade > 1 ? "#cfc5b3" : "#c3b8a5");
    g.addColorStop(0.55, shade > 1 ? "#b9ad99" : "#ab9f8b");
    g.addColorStop(1, "#8b8377");
  } else {
    g.addColorStop(0, glassTop);
    g.addColorStop(0.48, glassMid);
    g.addColorStop(1, glassBot);
  }
  ctx.fillStyle = g;
  glassPath(ctx, wx, wy, ww, wh, ft, arch);
  ctx.fill();

  // glass mask (reflection shader)
  gctx.fillStyle = "#fff";
  glassPath(gctx, wx, wy, ww, wh, ft, arch);
  gctx.fill();

  // interior darkness near the top + sky reflection streaks
  ctx.save();
  glassPath(ctx, wx, wy, ww, wh, ft, arch);
  ctx.clip();
  const topShade = ctx.createLinearGradient(0, wy, 0, wy + wh * 0.5);
  topShade.addColorStop(0, "rgba(12,18,26,0.36)");
  topShade.addColorStop(1, "rgba(12,18,26,0)");
  ctx.fillStyle = topShade;
  ctx.fillRect(wx, wy, ww, wh * 0.5);
  ctx.fillStyle = "rgba(226,242,255,0.27)";
  ctx.beginPath();
  ctx.moveTo(wx, wy + wh * 0.32);
  ctx.lineTo(wx + ww * 0.58, wy);
  ctx.lineTo(wx + ww * 0.82, wy);
  ctx.lineTo(wx, wy + wh * 0.52);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.10)";
  ctx.beginPath();
  ctx.moveTo(wx + ww * 0.52, wy + wh);
  ctx.lineTo(wx + ww, wy + wh * 0.38);
  ctx.lineTo(wx + ww, wy + wh * 0.56);
  ctx.lineTo(wx + ww * 0.68, wy + wh);
  ctx.closePath();
  ctx.fill();
  // faint interior room hint (curtain / shelf silhouette)
  ctx.fillStyle = "rgba(20,24,28,0.16)";
  ctx.fillRect(wx + ww * 0.50, wy + wh * 0.55, ww * 0.5, wh * 0.45);

  if (blind) {
    ctx.fillStyle = "rgba(230,224,208,0.52)";
    ctx.fillRect(wx + ft, wy + ft, ww - 2 * ft, (wh - 2 * ft) * 0.44);
    ctx.strokeStyle = "rgba(86,80,70,0.22)";
    ctx.lineWidth = 1;
    const step = Math.max(4, (wh * 0.42) / 12);
    for (let yy = wy + ft + step; yy < wy + wh * 0.44; yy += step) {
      ctx.beginPath();
      ctx.moveTo(wx + ft, yy + 0.5);
      ctx.lineTo(wx + ww - ft, yy + 0.5);
      ctx.stroke();
    }
  }
  if (curtain && shade === 0) {
    ctx.fillStyle = "rgba(244,232,208,0.42)";
    const strand = (ww - 2 * ft) * 0.27;
    ctx.beginPath();
    ctx.moveTo(wx + ft, wy + ft);
    ctx.lineTo(wx + ft + strand, wy + ft);
    ctx.quadraticCurveTo(wx + ft + strand * 0.5, wy + wh * 0.55, wx + ft + 2, wy + wh * 0.78);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(wx + ww - ft, wy + ft);
    ctx.lineTo(wx + ww - ft - strand, wy + ft);
    ctx.quadraticCurveTo(wx + ww - ft - strand * 0.5, wy + wh * 0.55, wx + ww - ft - 2, wy + wh * 0.78);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(110,98,82,0.25)";
    ctx.lineWidth = 1;
    for (let k = 1; k <= 2; k++) {
      const off = (strand * k) / 3;
      ctx.beginPath();
      ctx.moveTo(wx + ft + strand - off, wy + ft + 2);
      ctx.lineTo(wx + ft + strand - off - 1, wy + wh * 0.62);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(wx + ww - ft - strand + off, wy + ft + 2);
      ctx.lineTo(wx + ww - ft - strand + off + 1, wy + wh * 0.62);
      ctx.stroke();
    }
  }
  if (shade > 1) {
    // vertical curtain folds for closed/shaded windows
    ctx.strokeStyle = "rgba(64,58,50,0.20)";
    ctx.lineWidth = 1.5;
    for (let xx = wx + ft + 5; xx < wx + ww - ft; xx += 6) {
      ctx.beginPath();
      ctx.moveTo(xx, wy + ft);
      ctx.lineTo(xx + 1, wy + wh - ft);
      ctx.stroke();
    }
  }
  ctx.restore();

  // mullions / glazing bars
  const mw = Math.max(2, Math.round(ft * 0.72));
  const bars = [];
  for (let c = 1; c < cols; c++) {
    const bx = wx + ft + ((ww - 2 * ft) * c) / cols;
    bars.push([bx - mw / 2, wy + ft, mw, wh - 2 * ft]);
  }
  for (let r2 = 1; r2 < rows; r2++) {
    const by = wy + ft + ((wh - 2 * ft) * r2) / rows;
    bars.push([wx + ft, by - mw / 2, ww - 2 * ft, mw]);
  }
  for (const [bx, by, bw, bh] of bars) {
    ctx.fillStyle = "rgba(18,20,24,0.34)";
    ctx.fillRect(bx + 1.5, by + 1.5, bw, bh);
    ctx.fillStyle = frame;
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = "rgba(255,255,255,0.34)";
    ctx.fillRect(bx, by, bw, 1);
    gctx.fillStyle = "#000";
    gctx.fillRect(bx, by, bw, bh);
    bctx.fillStyle = "#d4d4d4";
    bctx.fillRect(bx, by, bw, bh);
  }
  if (handle) {
    ctx.fillStyle = handle;
    const hx = cols > 1 ? wx + ww / 2 + 3 : wx + ww * 0.72;
    ctx.fillRect(hx, wy + wh * 0.56, 3, Math.max(6, wh * 0.11));
    ctx.fillRect(hx - 2, wy + wh * 0.56, 5, 2);
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.fillRect(hx, wy + wh * 0.56, 1, Math.max(5, wh * 0.1));
  }

  // bump: glass recessed, frame raised
  bctx.fillStyle = "#282828";
  glassPath(bctx, wx, wy, ww, wh, ft, arch);
  bctx.fill();
  bctx.strokeStyle = "#dedede";
  bctx.lineWidth = Math.max(2, ft * 0.78);
  if (arch) {
    const r = (ww - 2 * ft) / 2, cx = wx + ww / 2, topArc = wy + ft + r;
    bctx.beginPath();
    bctx.moveTo(wx + ft, wy + wh - ft);
    bctx.lineTo(wx + ft, topArc);
    bctx.arc(cx, topArc, r, Math.PI, 0, false);
    bctx.lineTo(wx + ww - ft, wy + wh - ft);
    bctx.stroke();
  } else {
    bctx.strokeRect(wx + ft, wy + ft, ww - 2 * ft, wh - 2 * ft);
  }

  // emissive night glass
  if (lit) {
    const eg = ectx.createLinearGradient(0, wy, 0, wy + wh);
    eg.addColorStop(0, "#ffe5b1");
    eg.addColorStop(0.55, "#ffcb7c");
    eg.addColorStop(1, "#eda04d");
    ectx.fillStyle = eg;
    glassPath(ectx, wx, wy, ww, wh, ft, arch);
    ectx.fill();
    ectx.save();
    glassPath(ectx, wx, wy, ww, wh, ft, arch);
    ectx.clip();
    if (curtain) {
      ectx.fillStyle = "rgba(0,0,0,0.28)";
      const strand = (ww - 2 * ft) * 0.27;
      ectx.fillRect(wx + ft, wy + ft, strand * 0.72, wh);
      ectx.fillRect(wx + ww - ft - strand * 0.72, wy + ft, strand * 0.72, wh);
    }
    if (blind) {
      ectx.fillStyle = "rgba(0,0,0,0.36)";
      ectx.fillRect(wx + ft, wy + ft, ww - 2 * ft, (wh - 2 * ft) * 0.4);
    }
    // small lamp / furniture shadow
    ectx.fillStyle = "rgba(0,0,0,0.16)";
    ectx.fillRect(wx + ww * 0.58, wy + wh * 0.6, ww * 0.25, wh * 0.4);
    ectx.restore();
    ectx.fillStyle = "#000";
    for (const [bx, by, bw, bh] of bars) ectx.fillRect(bx, by, bw, bh);
  }

  // sill: bright top ledge, dark underside + rain streaks
  if (sill) {
    const sw = Math.max(5, Math.round(wh * 0.075));
    const over = arch ? 5 : 7;
    ctx.fillStyle = "rgba(0,0,0,0.24)";
    ctx.fillRect(wx - over + 2, wy + wh + sw + 1, ww + over * 2, Math.max(2, sw * 0.6));
    ctx.fillStyle = surround ? "#d9d2c4" : frame;
    ctx.fillRect(wx - over, wy + wh + 1, ww + over * 2, sw);
    ctx.fillStyle = "rgba(255,255,255,0.42)";
    ctx.fillRect(wx - over, wy + wh + 1, ww + over * 2, Math.max(1.5, sw * 0.28));
    ctx.fillStyle = "rgba(60,54,46,0.22)";
    ctx.fillRect(wx - over, wy + wh + 1 + sw - 1.5, ww + over * 2, 1.5);
    const streak = ctx.createLinearGradient(0, wy + wh + sw + 2, 0, wy + wh + sw + 34);
    streak.addColorStop(0, "rgba(74,68,60,0.16)");
    streak.addColorStop(1, "rgba(74,68,60,0)");
    ctx.fillStyle = streak;
    ctx.fillRect(wx + 4, wy + wh + sw + 2, Math.max(4, ww * 0.10), 34);
    ctx.fillRect(wx + ww - 8 - Math.max(3, ww * 0.08), wy + wh + sw + 2, Math.max(3, ww * 0.08), 26);
    bctx.fillStyle = "#e4e4e4";
    bctx.fillRect(wx - over, wy + wh + 1, ww + over * 2, sw);
    bctx.fillStyle = "#484848";
    bctx.fillRect(wx - over, wy + wh + 1 + sw, ww + over * 2, Math.max(1.5, sw * 0.5));
  }
}

function drawDoor(ctx, bctx, ectx, gctx, wx, wy, ww, wh, opts = {}) {
  const {
    frame = "#e9e4d8",
    surround = null,
    wood = "#7b624a",
    panels = 2,
    transom = true,
    arch = false,
    lit = false,
    step = true,
  } = opts;
  const transH = transom ? Math.round(wh * 0.2) : 0;

  if (surround) {
    ctx.fillStyle = surround;
    windowPath(ctx, wx - 7, wy - 7, ww + 14, wh + 11, arch);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    ctx.fillRect(wx - 7, wy - 7, ww + 14, 2.5);
    bctx.fillStyle = "#b8b8b8";
    windowPath(bctx, wx - 7, wy - 7, ww + 14, wh + 11, arch);
    bctx.fill();
  }
  // dark reveal
  ctx.fillStyle = "rgba(20,18,16,0.46)";
  windowPath(ctx, wx, wy, ww, wh, arch);
  ctx.fill();
  // frame
  ctx.fillStyle = frame;
  windowPath(ctx, wx + 1, wy + 1, ww - 2, wh - 2, arch);
  ctx.fill();
  // door leaf
  const leafTop = wy + (transH ? transH + 4 : 2);
  const leafH = wy + wh - 2 - leafTop;
  ctx.fillStyle = wood;
  ctx.fillRect(wx + 3, leafTop, ww - 6, leafH);
  const woodG = ctx.createLinearGradient(wx, 0, wx + ww, 0);
  woodG.addColorStop(0, "rgba(255,255,255,0.10)");
  woodG.addColorStop(0.5, "rgba(255,255,255,0)");
  woodG.addColorStop(1, "rgba(0,0,0,0.16)");
  ctx.fillStyle = woodG;
  ctx.fillRect(wx + 3, leafTop, ww - 6, leafH);
  // recessed panels
  const gap = 5;
  const pw = (ww - 6 - gap * (panels + 1)) / panels;
  const ph = leafH - 14;
  for (let i = 0; i < panels; i++) {
    const px = wx + 3 + gap + i * (pw + gap);
    ctx.strokeStyle = "rgba(26,18,12,0.45)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(px + 1, leafTop + 7, pw, ph);
    ctx.strokeStyle = "rgba(255,255,255,0.16)";
    ctx.lineWidth = 1;
    ctx.strokeRect(px, leafTop + 6, pw, ph);
    bctx.fillStyle = "#5e5e5e";
    bctx.fillRect(px, leafTop + 6, pw, ph);
    bctx.strokeStyle = "#9a9a9a";
    bctx.lineWidth = 1.5;
    bctx.strokeRect(px, leafTop + 6, pw, ph);
  }
  // centre split (double door)
  ctx.fillStyle = "rgba(16,12,8,0.42)";
  ctx.fillRect(wx + ww / 2 - 1, leafTop, 2, leafH);
  // handles + kick plate
  ctx.fillStyle = "#cbb985";
  ctx.fillRect(wx + ww / 2 - 8, leafTop + leafH * 0.52, 3, 11);
  ctx.fillRect(wx + ww / 2 + 5, leafTop + leafH * 0.52, 3, 11);
  ctx.fillStyle = "rgba(30,26,22,0.35)";
  ctx.fillRect(wx + 4, leafTop + leafH - 9, ww - 8, 7);
  bctx.fillStyle = "#c8c8c8";
  bctx.fillRect(wx + ww / 2 - 8, leafTop + leafH * 0.52, 3, 11);
  bctx.fillRect(wx + ww / 2 + 5, leafTop + leafH * 0.52, 3, 11);

  // transom glass
  if (transH) {
    const tx = wx + 4, ty = wy + 4, tw = ww - 8, th = transH - 3;
    const tg = ctx.createLinearGradient(0, ty, 0, ty + th);
    tg.addColorStop(0, "#a8c1d5");
    tg.addColorStop(1, "#66829a");
    ctx.fillStyle = tg;
    ctx.fillRect(tx, ty, tw, th);
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    ctx.beginPath();
    ctx.moveTo(tx, ty + th * 0.7);
    ctx.lineTo(tx + tw * 0.55, ty);
    ctx.lineTo(tx + tw * 0.78, ty);
    ctx.lineTo(tx, ty + th);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = frame;
    ctx.fillRect(tx + tw / 2 - 1.5, ty, 3, th);
    ctx.fillRect(tx, wy + 4 + transH - 4, tw, 3);
    gctx.fillStyle = "#fff";
    gctx.fillRect(tx, ty, tw, th);
    gctx.fillStyle = "#000";
    gctx.fillRect(tx + tw / 2 - 1.5, ty, 3, th);
    bctx.fillStyle = "#303030";
    bctx.fillRect(tx, ty, tw, th);
    if (lit) {
      ectx.fillStyle = "#ffd28a";
      ectx.fillRect(tx, ty, tw, th);
      ectx.fillStyle = "#000";
      ectx.fillRect(tx + tw / 2 - 1.5, ty, 3, th);
    }
  }
  // stone threshold / step
  if (step) {
    ctx.fillStyle = "#b7b1a5";
    ctx.fillRect(wx - 8, wy + wh + 1, ww + 16, 8);
    ctx.fillStyle = "rgba(255,255,255,0.30)";
    ctx.fillRect(wx - 8, wy + wh + 1, ww + 16, 2);
    ctx.fillStyle = "rgba(0,0,0,0.26)";
    ctx.fillRect(wx - 8, wy + wh + 9, ww + 16, 2.5);
    bctx.fillStyle = "#d0d0d0";
    bctx.fillRect(wx - 8, wy + wh + 1, ww + 16, 8);
  }
}

function paintFacadeBase(ctx, bctx, S, base) {
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, S, S);
  bctx.fillStyle = "#808080";
  bctx.fillRect(0, 0, S, S);
}

function finishFacade(ctx, bctx, ec, S, style, rnd, speckAmount = 8) {
  speckle(ctx, S, S, speckAmount);
  speckle(bctx, S, S, 9);
  // keep emissive background pure black
  // (ec already filled black by caller)
}

/**
 * Facade texture: 4 bays x 4 floors per tile (16 m x 12.4 m in world units).
 * Wall pixels are near-white so the per-building vertex colour tints them.
 * Returns colour, night-window emissive, glass mask and bump detail maps.
 */
export function makeFacadeTextures(styleOrAnisotropy = 8, maybeAnisotropy = 8) {
  let style = "default";
  let anisotropy = 8;
  if (typeof styleOrAnisotropy === "number") anisotropy = styleOrAnisotropy;
  else {
    style = styleOrAnisotropy || "default";
    anisotropy = typeof maybeAnisotropy === "number" ? maybeAnisotropy : 8;
  }

  const S = 512, CELL = 128, N = 4;
  const [c, ctx] = makeCanvas(S, S);
  const [ec, ectx] = makeCanvas(S, S);
  const [gc, gctx] = makeCanvas(S, S);
  const [bc, bctx] = makeCanvas(S, S);
  const pack = () => ({
    map: canvasTex(c, { anisotropy }),
    emissiveMap: canvasTex(ec, { anisotropy }),
    glassMap: canvasTex(gc, { srgb: false, anisotropy }),
    bumpMap: canvasTex(bc, { srgb: false, anisotropy }),
  });

  let seed = (style.length * 2654435761 + 0x9e3779b9) >>> 0;
  const rnd = mulberry32(seed);
  ectx.fillStyle = "#000";
  ectx.fillRect(0, 0, S, S);
  gctx.fillStyle = "#000";
  gctx.fillRect(0, 0, S, S);

  const base = {
    default: "#efece6",
    residential: "#f2ede2",
    apartment: "#e8e7e3",
    commercial: "#edece7",
    industrial: "#dedcd7",
    historic: "#f1e8d8",
    retail: "#f3f3f0",
    garage: "#e4e2de",
    mall: "#e9edf0",
    government: "#f0ece3",
  }[style] || "#efece6";
  paintFacadeBase(ctx, bctx, S, base);
  drawWallWeathering(ctx, bctx, S, style, rnd);

  // ---------------------------------------------------------------- garage
  if (style === "garage") {
    const concrete = ["#c9c6bf", "#d2cfc6", "#c4c2bb"];
    for (let r = 0; r < N; r++) {
      for (let q = 0; q < N; q++) {
        const x = q * CELL, y = r * CELL;
        // stained concrete surround / piers
        const dx = x + 12, dy = y + 18, dw = CELL - 24, dh = CELL - 26;
        ctx.fillStyle = "rgba(30,28,24,0.28)";
        ctx.fillRect(dx - 4, dy - 4, dw + 8, dh + 6);
        ctx.fillStyle = "rgba(255,255,255,0.20)";
        ctx.fillRect(dx - 6, dy - 8, dw + 12, 4);
        bctx.fillStyle = "#bcbcbc";
        bctx.fillRect(dx - 6, dy - 8, dw + 12, 4);
        ctx.fillStyle = "rgba(24,22,20,0.24)";
        ctx.fillRect(dx - 2, dy - 2, dw + 4, dh + 4);
        const dc = ["#c6c9cc", "#cfc9bb", "#b9c2c7", "#cbc4b6", "#bcc4be", "#d3d1cb"][(r * 3 + q * 5) % 6];
        const grad = ctx.createLinearGradient(0, dy, 0, dy + dh);
        grad.addColorStop(0, dc);
        grad.addColorStop(0.55, dc);
        grad.addColorStop(1, "#a5a8aa");
        ctx.fillStyle = grad;
        ctx.fillRect(dx, dy, dw, dh);
        // horizontal slats
        for (let yy = dy + 5; yy < dy + dh - 3; yy += 9) {
          ctx.fillStyle = "rgba(255,255,255,0.28)";
          ctx.fillRect(dx + 1, yy, dw - 2, 2);
          ctx.fillStyle = "rgba(28,30,34,0.24)";
          ctx.fillRect(dx + 1, yy + 2, dw - 2, 2);
          bctx.fillStyle = "#c4c4c4";
          bctx.fillRect(dx, yy, dw, 2);
          bctx.fillStyle = "#707070";
          bctx.fillRect(dx, yy + 2.5, dw, 2);
        }
        // side guides + lock + number plate
        ctx.fillStyle = "rgba(20,22,24,0.30)";
        ctx.fillRect(dx, dy, 2.5, dh);
        ctx.fillRect(dx + dw - 2.5, dy, 2.5, dh);
        ctx.fillStyle = "rgba(20,22,24,0.42)";
        ctx.fillRect(dx + dw * 0.5 - 8, dy + dh - 17, 16, 4);
        ctx.fillStyle = "#d8d2b9";
        ctx.fillRect(dx + dw * 0.5 - 10, dy + 8, 20, 8);
        ctx.fillStyle = "rgba(40,38,34,0.55)";
        ctx.fillRect(dx + dw * 0.5 - 7, dy + 11, 14, 2);
        // door head shadow
        const hs = ctx.createLinearGradient(0, dy, 0, dy + 12);
        hs.addColorStop(0, "rgba(0,0,0,0.34)");
        hs.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = hs;
        ctx.fillRect(dx, dy, dw, 12);
        // ground shadow
        const gs = ctx.createLinearGradient(0, dy + dh, 0, dy + dh + 10);
        gs.addColorStop(0, "rgba(0,0,0,0.30)");
        gs.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = gs;
        ctx.fillRect(dx - 4, dy + dh, dw + 8, 10);
        bctx.fillStyle = "#4a4a4a";
        bctx.fillRect(dx - 3, dy - 3, dw + 6, dh + 5);
        bctx.fillStyle = "#9a9a9a";
        bctx.fillRect(dx, dy, dw, dh);
        // concrete pier joints
        ctx.fillStyle = "rgba(60,56,50,0.18)";
        ctx.fillRect(x, y, 2, CELL);
        bctx.fillStyle = "#6e6e6e";
        bctx.fillRect(x, y, 2, CELL);
      }
    }
    drawPlinth(ctx, bctx, S, { h: 22, color: "#bdb9b0", joints: 64 });
    return pack();
  }

  // ------------------------------------------------------------------- mall
  if (style === "mall") {
    const paneTints = [
      ["#c4d7e5", "#93aec3", "#6d899f"],
      ["#b9cfdf", "#89a5bb", "#648096"],
      ["#caddE9", "#9ab4c8", "#738fa5"],
      ["#b2c9da", "#829fb6", "#5f7c93"],
    ];
    for (let r = 0; r < N; r++) {
      for (let q = 0; q < N; q++) {
        const x = q * CELL, y = r * CELL;
        const ground = r === N - 1;
        const px = x + 7, py = y + 7, pw = CELL - 14, ph = CELL - 14;
        ctx.fillStyle = "#63717c";
        ctx.fillRect(x, y, CELL, CELL);
        const g = ctx.createLinearGradient(px, py, px + pw * 0.35, py + ph);
        const tint = paneTints[(r * 2 + q) % paneTints.length];
        g.addColorStop(0, tint[0]);
        g.addColorStop(0.5, tint[1]);
        g.addColorStop(1, tint[2]);
        ctx.fillStyle = g;
        ctx.fillRect(px, py, pw, ph);
        ctx.save();
        ctx.beginPath();
        ctx.rect(px, py, pw, ph);
        ctx.clip();
        // diagonal sky reflections
        ctx.fillStyle = "rgba(255,255,255,0.20)";
        ctx.beginPath();
        ctx.moveTo(px, py + ph * 0.56);
        ctx.lineTo(px + pw * 0.78, py);
        ctx.lineTo(px + pw, py);
        ctx.lineTo(px, py + ph * 0.84);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "rgba(255,255,255,0.09)";
        ctx.beginPath();
        ctx.moveTo(px + pw * 0.42, py + ph);
        ctx.lineTo(px + pw, py + ph * 0.38);
        ctx.lineTo(px + pw, py + ph * 0.56);
        ctx.lineTo(px + pw * 0.64, py + ph);
        ctx.closePath();
        ctx.fill();
        // interior darkness toward ceiling
        const sg = ctx.createLinearGradient(0, py, 0, py + ph * 0.5);
        sg.addColorStop(0, "rgba(20,28,36,0.38)");
        sg.addColorStop(1, "rgba(20,28,36,0)");
        ctx.fillStyle = sg;
        ctx.fillRect(px, py, pw, ph * 0.5);
        ctx.restore();
        // mullions + transom
        ctx.fillStyle = "#52606b";
        ctx.fillRect(px + pw / 2 - 2.5, py, 5, ph);
        ctx.fillRect(px, py + ph * 0.34, pw, 4);
        ctx.fillStyle = "rgba(255,255,255,0.20)";
        ctx.fillRect(px + pw / 2 - 2.5, py, 1.5, ph);
        // spandrel band
        const sp = ground ? 12 : 24;
        ctx.fillStyle = "#53606a";
        ctx.fillRect(px - 1, py + ph - sp, pw + 2, sp);
        ctx.fillStyle = "rgba(255,255,255,0.16)";
        ctx.fillRect(px - 1, py + ph - sp, pw + 2, 2);
        // glass mask
        gctx.fillStyle = "#fff";
        gctx.fillRect(px, py, pw, ph);
        gctx.fillStyle = "#000";
        gctx.fillRect(px + pw / 2 - 2.5, py, 5, ph);
        gctx.fillRect(px, py + ph * 0.34 - 1, pw, 4);
        gctx.fillRect(px - 1, py + ph - sp, pw + 2, sp);
        bctx.fillStyle = "#333";
        bctx.fillRect(px, py, pw, ph);
        bctx.fillStyle = "#c8c8c8";
        bctx.fillRect(px + pw / 2 - 2.5, py, 5, ph);
        bctx.fillRect(px, py + ph * 0.34, pw, 4);
        bctx.fillRect(px - 2, py + ph - sp, pw + 4, sp);
        // lit interiors
        if (ground) {
          const eg = ectx.createLinearGradient(0, py, 0, py + ph);
          eg.addColorStop(0, "#ffe8b8");
          eg.addColorStop(0.6, "#f3bf6d");
          eg.addColorStop(1, "#d99343");
          ectx.fillStyle = eg;
          ectx.fillRect(px + 2, py + 2, pw - 4, ph - sp - 4);
          ectx.fillStyle = "rgba(40,30,20,0.35)";
          ectx.fillRect(px + 2, py + ph - sp - 14, pw - 4, 10);
          ectx.fillStyle = "#000";
          ectx.fillRect(px + pw / 2 - 2.5, py, 5, ph);
          ectx.fillRect(px, py + ph * 0.34, pw, 4);
        } else if ((r * 3 + q * 5) % 7 < 2) {
          const eg = ectx.createLinearGradient(0, py, 0, py + ph);
          eg.addColorStop(0, "#ffe6b0");
          eg.addColorStop(1, "#efb264");
          ectx.fillStyle = eg;
          ectx.fillRect(px + 2, py + 2, pw - 4, ph - sp - 4);
          ectx.fillStyle = "#000";
          ectx.fillRect(px + pw / 2 - 2.5, py, 5, ph);
          ectx.fillRect(px, py + ph * 0.34, pw, 4);
        }
      }
    }
    return pack();
  }

  // ---------------------------------------------------------------- retail
  if (style === "retail") {
    // r = 0,1: light metal cladding with standing seams; r = 2: plaster band with
    // small windows; r = 3: shopfront glazing, doors and sign bands.
    for (let r = 0; r < N; r++) {
      const y0 = r * CELL;
      if (r < 2) {
        const grad = ctx.createLinearGradient(0, y0, 0, y0 + CELL);
        grad.addColorStop(0, "#dfe2e5");
        grad.addColorStop(0.5, "#d0d5da");
        grad.addColorStop(1, "#e2e5e8");
        ctx.fillStyle = grad;
        ctx.fillRect(0, y0, S, CELL);
        for (let x = 0; x < S; x += 24) {
          ctx.fillStyle = "rgba(255,255,255,0.42)";
          ctx.fillRect(x, y0, 2, CELL);
          ctx.fillStyle = "rgba(52,58,66,0.18)";
          ctx.fillRect(x + 2, y0, 2.5, CELL);
          bctx.fillStyle = "#c2c2c2";
          bctx.fillRect(x, y0, 2, CELL);
          bctx.fillStyle = "#626262";
          bctx.fillRect(x + 2, y0, 2.5, CELL);
        }
        ctx.fillStyle = "rgba(50,56,64,0.20)";
        ctx.fillRect(0, y0 + CELL - 3, S, 3);
        ctx.fillStyle = "rgba(255,255,255,0.22)";
        ctx.fillRect(0, y0, S, 2);
        bctx.fillStyle = "#9c9c9c";
        bctx.fillRect(0, y0 + CELL - 3, S, 3);
      } else if (r === 2) {
        ctx.fillStyle = "#f1f0ec";
        ctx.fillRect(0, y0, S, CELL);
        for (let q = 0; q < N; q++) {
          const x = q * CELL;
          if (q % 2 === 0) {
            drawWindow(ctx, bctx, ectx, gctx, x + 38, y0 + 34, 52, 44, {
              lit: false, frame: "#dedcd7", cols: 2, rows: 1, sill: true, frameScale: 0.8,
              glassTop: "#a9bfce", glassMid: "#849caa", glassBot: "#6b8291",
            });
          } else {
            // flush panel with louvre
            ctx.fillStyle = "#e3e2de";
            ctx.fillRect(x + 32, y0 + 39, 64, 34);
            ctx.fillStyle = "rgba(54,60,66,0.25)";
            for (let yy = y0 + 44; yy < y0 + 70; yy += 5) ctx.fillRect(x + 36, yy, 56, 2);
            bctx.fillStyle = "#6a6a6a";
            bctx.fillRect(x + 32, y0 + 39, 64, 34);
          }
        }
        ctx.fillStyle = "rgba(70,75,82,0.18)";
        ctx.fillRect(0, y0 + CELL - 3, S, 3);
      } else {
        // ground floor: off-white plaster with shopfront bays
        ctx.fillStyle = "#f4f3ef";
        ctx.fillRect(0, y0, S, CELL);
        for (let q = 0; q < N; q++) {
          const x = q * CELL;
          const dx = x + 9, dy = y0 + 26, dw = CELL - 18, dh = 72;
          // sign band above the glazing
          const signCols = ["#8f6f63", "#6f8276", "#6f7f90", "#a08b67", "#837683", "#7d8a8a"];
          ctx.fillStyle = signCols[q % signCols.length];
          ctx.fillRect(x + 7, y0 + 8, CELL - 14, 14);
          ctx.fillStyle = "rgba(255,255,255,0.80)";
          ctx.fillRect(x + 24, y0 + 12, 32, 5);
          ctx.fillRect(x + 62, y0 + 12, 22, 5);
          ctx.fillStyle = "rgba(0,0,0,0.28)";
          ctx.fillRect(x + 7, y0 + 22, CELL - 14, 2.5);
          bctx.fillStyle = "#d0d0d0";
          bctx.fillRect(x + 7, y0 + 8, CELL - 14, 14);
          // frame recess
          ctx.fillStyle = "#47505a";
          ctx.fillRect(dx - 3, dy - 3, dw + 6, dh + 6);
          const g = ctx.createLinearGradient(0, dy, 0, dy + dh);
          g.addColorStop(0, "#b9d0df");
          g.addColorStop(0.5, "#8aa6bc");
          g.addColorStop(1, "#5d7890");
          ctx.fillStyle = g;
          ctx.fillRect(dx, dy, dw, dh);
          ctx.save();
          ctx.beginPath();
          ctx.rect(dx, dy, dw, dh);
          ctx.clip();
          ctx.fillStyle = "rgba(255,255,255,0.22)";
          ctx.beginPath();
          ctx.moveTo(dx, dy + dh * 0.58);
          ctx.lineTo(dx + dw * 0.62, dy);
          ctx.lineTo(dx + dw * 0.82, dy);
          ctx.lineTo(dx, dy + dh * 0.82);
          ctx.closePath();
          ctx.fill();
          const sg = ctx.createLinearGradient(0, dy, 0, dy + dh * 0.5);
          sg.addColorStop(0, "rgba(20,26,32,0.34)");
          sg.addColorStop(1, "rgba(20,26,32,0)");
          ctx.fillStyle = sg;
          ctx.fillRect(dx, dy, dw, dh * 0.5);
          ctx.restore();
          // mullions, door leaf, handle
          ctx.fillStyle = "#47505a";
          ctx.fillRect(dx + dw * 0.52 - 2, dy, 4, dh);
          ctx.fillRect(dx + dw * 0.80 - 2, dy, 4, dh);
          ctx.fillRect(dx + dw * 0.80, dy + dh * 0.48, dw * 0.2 - 1, 3);
          ctx.fillRect(dx, dy + 22, dw, 3);
          ctx.fillStyle = "#c9b98c";
          ctx.fillRect(dx + dw * 0.74, dy + dh * 0.55, 3, 13);
          ctx.fillStyle = "rgba(255,255,255,0.24)";
          ctx.fillRect(dx + dw * 0.52 - 2, dy, 1.5, dh);
          // glass mask
          gctx.fillStyle = "#fff";
          gctx.fillRect(dx, dy, dw, dh);
          gctx.fillStyle = "#000";
          gctx.fillRect(dx + dw * 0.52 - 2, dy, 4, dh);
          gctx.fillRect(dx + dw * 0.80 - 2, dy, 4, dh);
          gctx.fillRect(dx, dy + 22, dw, 3);
          gctx.fillRect(dx + dw * 0.80, dy + dh * 0.48, dw * 0.2 - 1, 3);
          bctx.fillStyle = "#282828";
          bctx.fillRect(dx, dy, dw, dh);
          bctx.fillStyle = "#c6c6c6";
          bctx.fillRect(dx + dw * 0.52 - 2, dy, 4, dh);
          bctx.fillRect(dx + dw * 0.80 - 2, dy, 4, dh);
          bctx.fillRect(dx, dy + 22, dw, 3);
          // warm interior on alternating bays
          if ((q + r) % 2 === 0) {
            const eg = ectx.createLinearGradient(0, dy, 0, dy + dh);
            eg.addColorStop(0, "#ffe8b6");
            eg.addColorStop(1, "#efae59");
            ectx.fillStyle = eg;
            ectx.fillRect(dx, dy, dw, dh);
            ectx.fillStyle = "rgba(40,30,20,0.30)";
            ectx.fillRect(dx + 4, dy + dh - 28, dw * 0.34, 24);
            ectx.fillRect(dx + dw * 0.58, dy + dh - 20, dw * 0.20, 16);
            ectx.fillStyle = "#000";
            ectx.fillRect(dx + dw * 0.52 - 2, dy, 4, dh);
            ectx.fillRect(dx + dw * 0.80 - 2, dy, 4, dh);
            ectx.fillRect(dx, dy + 22, dw, 3);
          }
        }
        ctx.fillStyle = "rgba(60,64,70,0.22)";
        ctx.fillRect(0, y0 + CELL - 2, S, 2);
        bctx.fillStyle = "#5a5a5a";
        bctx.fillRect(0, y0 + CELL - 2, S, 2);
      }
    }
    drawPlinth(ctx, bctx, S, { h: 20, color: "#c9c8c3", joints: 128 });
    return pack();
  }

  // ------------------------------------------------------------ industrial
  if (style === "industrial") {
    const ribStep = 10;
    for (let x = 0; x < S; x += ribStep) {
      ctx.fillStyle = "rgba(255,255,255,0.27)";
      ctx.fillRect(x, 0, 2.5, S);
      ctx.fillStyle = "rgba(52,56,62,0.18)";
      ctx.fillRect(x + 2.5, 0, 3, S);
      ctx.fillStyle = "rgba(0,0,0,0.06)";
      ctx.fillRect(x + 6, 0, 4, S);
      bctx.fillStyle = "#b4b4b4";
      bctx.fillRect(x, 0, 2.5, S);
      bctx.fillStyle = "#5e5e5e";
      bctx.fillRect(x + 2.5, 0, 3, S);
    }
    for (let y = 0; y < S; y += 64) {
      ctx.fillStyle = "rgba(40,44,50,0.16)";
      ctx.fillRect(0, y, S, 2.5);
      ctx.fillStyle = "rgba(255,255,255,0.20)";
      ctx.fillRect(0, y + 2.5, S, 1.5);
      bctx.fillStyle = "#5a5a5a";
      bctx.fillRect(0, y, S, 2.5);
    }
    // a couple of weathered patch panels
    for (let i = 0; i < 3; i++) {
      const px = Math.floor(rnd() * 3) * CELL + 20, py = Math.floor(rnd() * 2) * CELL + 26;
      ctx.fillStyle = "rgba(96,98,100,0.11)";
      ctx.fillRect(px, py, 86, 62);
      ctx.strokeStyle = "rgba(60,60,58,0.16)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(px + 0.5, py + 0.5, 86, 62);
    }
    for (let r = 0; r < N; r++) {
      for (let q = 0; q < N; q++) {
        const x = q * CELL, y = r * CELL;
        const ground = r === N - 1;
        if (ground && (q === 0 || q === 2)) {
          // roller shutter loading door
          const dx = x + 18, dy = y + 18, dw = CELL - 36, dh = CELL - 32;
          ctx.fillStyle = "rgba(22,24,26,0.34)";
          ctx.fillRect(dx - 5, dy - 5, dw + 10, dh + 6);
          ctx.fillStyle = "#4d5257";
          ctx.fillRect(dx - 4, dy - 5, dw + 8, 6);
          ctx.fillStyle = "#d7d2c2";
          ctx.fillRect(dx + dw * 0.5 - 22, dy - 13, 44, 8);
          ctx.fillStyle = "rgba(40,40,38,0.55)";
          ctx.fillRect(dx + dw * 0.5 - 16, dy - 10, 32, 2);
          const g = ctx.createLinearGradient(0, dy, 0, dy + dh);
          g.addColorStop(0, "#c1c4c6");
          g.addColorStop(0.5, "#b3b7ba");
          g.addColorStop(1, "#999da0");
          ctx.fillStyle = g;
          ctx.fillRect(dx, dy, dw, dh);
          for (let yy = dy + 4; yy < dy + dh - 2; yy += 8) {
            ctx.fillStyle = "rgba(255,255,255,0.26)";
            ctx.fillRect(dx, yy, dw, 2);
            ctx.fillStyle = "rgba(24,26,30,0.22)";
            ctx.fillRect(dx, yy + 2, dw, 2);
            bctx.fillStyle = "#bfbfbf";
            bctx.fillRect(dx, yy, dw, 2);
            bctx.fillStyle = "#6e6e6e";
            bctx.fillRect(dx, yy + 2.5, dw, 2);
          }
          ctx.fillStyle = "rgba(20,22,24,0.3)";
          ctx.fillRect(dx, dy, 3, dh);
          ctx.fillRect(dx + dw - 3, dy, 3, dh);
          bctx.fillStyle = "#3e3e3e";
          bctx.fillRect(dx - 2, dy - 2, dw + 4, dh + 4);
        } else if ((q + r) % 3 !== 2) {
          // strip window with concrete lintel + sill
          drawWindow(ctx, bctx, ectx, gctx, x + 20, y + 46, 88, 34, {
            lit: ((r * 7 + q * 2) % 9) === 0,
            frame: "#6f767c",
            cols: 3,
            rows: 1,
            sill: true,
            surround: "#c5c4bf",
            glassTop: "#a3b8c6",
            glassMid: "#7891a2",
            glassBot: "#566d7e",
            frameScale: 0.72,
          });
          ctx.fillStyle = "rgba(255,255,255,0.22)";
          ctx.fillRect(x + 16, y + 40, 96, 3);
          bctx.fillStyle = "#bcbcbc";
          bctx.fillRect(x + 16, y + 40, 96, 3);
        } else {
          // louvred vent panel
          const vx = x + 30, vy = y + 42, vw = 68, vh = 42;
          ctx.fillStyle = "rgba(24,24,24,0.25)";
          ctx.fillRect(vx - 3, vy - 3, vw + 6, vh + 6);
          ctx.fillStyle = "#adb1b4";
          ctx.fillRect(vx, vy, vw, vh);
          ctx.fillStyle = "rgba(20,22,24,0.32)";
          for (let yy = vy + 5; yy < vy + vh - 2; yy += 6) ctx.fillRect(vx + 2, yy, vw - 4, 2.5);
          ctx.fillStyle = "rgba(255,255,255,0.18)";
          for (let yy = vy + 7.5; yy < vy + vh - 2; yy += 6) ctx.fillRect(vx + 2, yy, vw - 4, 1);
          ctx.strokeStyle = "rgba(20,22,24,0.38)";
          ctx.lineWidth = 2;
          ctx.strokeRect(vx, vy, vw, vh);
          bctx.fillStyle = "#585858";
          bctx.fillRect(vx, vy, vw, vh);
          for (let yy = vy + 5; yy < vy + vh - 2; yy += 6) {
            bctx.fillStyle = "#a8a8a8";
            bctx.fillRect(vx + 2, yy, vw - 4, 2.5);
          }
        }
      }
    }
    // vertical downpipes at bay edges
    for (let q = 0; q < N; q++) {
      const px = q * CELL + 3;
      ctx.fillStyle = "rgba(60,60,58,0.24)";
      ctx.fillRect(px + 2, 0, 4, S - 24);
      ctx.fillStyle = "#8c8f90";
      ctx.fillRect(px, 0, 4, S - 24);
      ctx.fillStyle = "rgba(255,255,255,0.30)";
      ctx.fillRect(px, 0, 1.5, S - 24);
      bctx.fillStyle = "#b8b8b8";
      bctx.fillRect(px, 0, 4, S - 24);
    }
    drawPlinth(ctx, bctx, S, { h: 26, color: "#b7b5ae", joints: 96 });
    return pack();
  }

  // ------------------------------------------------------------- commercial
  if (style === "commercial") {
    drawFloorBands(ctx, bctx, S, CELL, N, 0.9);
    for (let r = 0; r < N; r++) {
      for (let q = 0; q < N; q++) {
        const x = q * CELL, y = r * CELL;
        const ground = r === N - 1;
        if (ground) {
          const dx = x + 10, dy = y + 30, dw = CELL - 20, dh = 76;
          // stone / concrete shopfront frame
          ctx.fillStyle = "#5a6068";
          ctx.fillRect(dx - 4, dy - 4, dw + 8, dh + 8);
          const g = ctx.createLinearGradient(0, dy, 0, dy + dh);
          g.addColorStop(0, "#b7cddc");
          g.addColorStop(0.5, "#86a2b8");
          g.addColorStop(1, "#5d778d");
          ctx.fillStyle = g;
          ctx.fillRect(dx, dy, dw, dh);
          ctx.save();
          ctx.beginPath();
          ctx.rect(dx, dy, dw, dh);
          ctx.clip();
          ctx.fillStyle = "rgba(255,255,255,0.22)";
          ctx.beginPath();
          ctx.moveTo(dx, dy + dh * 0.56);
          ctx.lineTo(dx + dw * 0.62, dy);
          ctx.lineTo(dx + dw * 0.84, dy);
          ctx.lineTo(dx, dy + dh * 0.80);
          ctx.closePath();
          ctx.fill();
          const sg = ctx.createLinearGradient(0, dy, 0, dy + dh * 0.48);
          sg.addColorStop(0, "rgba(18,24,30,0.36)");
          sg.addColorStop(1, "rgba(18,24,30,0)");
          ctx.fillStyle = sg;
          ctx.fillRect(dx, dy, dw, dh * 0.48);
          ctx.restore();
          // frame bars, door leaf, handles
          const frame = "#4e5660";
          ctx.fillStyle = frame;
          ctx.fillRect(dx + dw * 0.50 - 2.5, dy, 5, dh);
          ctx.fillRect(dx + dw * 0.77 - 2.5, dy, 5, dh);
          ctx.fillRect(dx + dw * 0.77, dy + dh * 0.40, dw * 0.23 - 1, 3.5);
          ctx.fillRect(dx, dy + 20, dw, 3.5);
          ctx.fillRect(dx - 4, dy - 4, dw + 8, 6);
          ctx.fillStyle = "rgba(255,255,255,0.24)";
          ctx.fillRect(dx + dw * 0.50 - 2.5, dy, 1.5, dh);
          ctx.fillStyle = "#d0bc88";
          ctx.fillRect(dx + dw * 0.73, dy + dh * 0.52, 3, 14);
          // glazing mask
          gctx.fillStyle = "#fff";
          gctx.fillRect(dx, dy, dw, dh);
          gctx.fillStyle = "#000";
          gctx.fillRect(dx + dw * 0.50 - 2.5, dy, 5, dh);
          gctx.fillRect(dx + dw * 0.77 - 2.5, dy, 5, dh);
          gctx.fillRect(dx + dw * 0.77, dy + dh * 0.40, dw * 0.23 - 1, 3.5);
          gctx.fillRect(dx, dy + 20, dw, 3.5);
          gctx.fillRect(dx - 4, dy - 4, dw + 8, 6);
          bctx.fillStyle = "#2e2e2e";
          bctx.fillRect(dx, dy, dw, dh);
          bctx.fillStyle = "#c4c4c4";
          bctx.fillRect(dx + dw * 0.50 - 2.5, dy, 5, dh);
          bctx.fillRect(dx + dw * 0.77 - 2.5, dy, 5, dh);
          bctx.fillRect(dx, dy + 20, dw, 3.5);
          // sign board band (fascia)
          const signCols = ["#77665f", "#5f756c", "#667587", "#8c7e62", "#7d7485", "#74827f"];
          const sc = signCols[(r * 3 + q * 5 + style.length) % signCols.length];
          ctx.fillStyle = sc;
          ctx.fillRect(dx - 6, y + 8, dw + 12, 13);
          ctx.fillStyle = "rgba(255,255,255,0.82)";
          ctx.fillRect(x + 24, y + 12, 38, 5);
          ctx.fillRect(x + 68, y + 12, 24, 5);
          ctx.fillStyle = "rgba(0,0,0,0.28)";
          ctx.fillRect(dx - 6, y + 21, dw + 12, 2.5);
          bctx.fillStyle = "#d2d2d2";
          bctx.fillRect(dx - 6, y + 8, dw + 12, 13);
          bctx.fillStyle = "#5a5a5a";
          bctx.fillRect(dx - 6, y + 21, dw + 12, 2.5);
          // shop light
          if ((q * 3 + r) % 3 !== 0) {
            const eg = ectx.createLinearGradient(0, dy, 0, dy + dh);
            eg.addColorStop(0, "#ffe8b8");
            eg.addColorStop(0.65, "#f6bd6a");
            eg.addColorStop(1, "#df9644");
            ectx.fillStyle = eg;
            ectx.fillRect(dx, dy, dw, dh);
            ectx.fillStyle = "rgba(35,26,16,0.30)";
            ectx.fillRect(dx + 4, dy + dh - 26, dw * 0.30, 22);
            ectx.fillStyle = "rgba(35,26,16,0.22)";
            ectx.fillRect(dx + dw * 0.54, dy + dh - 38, dw * 0.18, 34);
            ectx.fillStyle = "#000";
            ectx.fillRect(dx + dw * 0.50 - 2.5, dy, 5, dh);
            ectx.fillRect(dx + dw * 0.77 - 2.5, dy, 5, dh);
            ectx.fillRect(dx + dw * 0.77, dy + dh * 0.40, dw * 0.23 - 1, 3.5);
            ectx.fillRect(dx, dy + 20, dw, 3.5);
          }
        } else {
          // upper floors: recessed ribbon windows in concrete / plaster bands
          const bandH = 64;
          const bandY = y + 30;
          ctx.fillStyle = "rgba(255,255,255,0.16)";
          ctx.fillRect(x + 4, bandY - 5, CELL - 8, bandH + 10);
          ctx.fillStyle = "rgba(50,48,44,0.12)";
          ctx.fillRect(x + 4, bandY + bandH + 5, CELL - 8, 2);
          bctx.fillStyle = "#a2a2a2";
          bctx.fillRect(x + 4, bandY - 5, CELL - 8, bandH + 10);
          const wx = x + 11, wy = bandY, ww = CELL - 22, wh = bandH;
          // spandrel shadow
          ctx.fillStyle = "rgba(26,26,26,0.26)";
          ctx.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);
          drawWindow(ctx, bctx, ectx, gctx, wx, wy, ww, wh, {
            lit: ((r * 5 + q * 3 + 1) % 9) < 2,
            frame: "#656d74",
            cols: 4,
            rows: 1,
            sill: true,
            lintel: false,
            glassTop: "#acc4d6",
            glassMid: "#7e9ab0",
            glassBot: "#587287",
            blind: ((r + q) % 3) === 0,
            curtain: ((r + q) % 3) === 1,
            frameScale: 0.72,
          });
          // vertical mullion pier at bay edges
          ctx.fillStyle = "rgba(255,255,255,0.12)";
          ctx.fillRect(x + 1, y, 3, CELL);
          ctx.fillStyle = "rgba(40,38,36,0.10)";
          ctx.fillRect(x + 4, y, 2, CELL);
          bctx.fillStyle = "#a8a8a8";
          bctx.fillRect(x + 1, y, 3, CELL);
        }
      }
    }
    drawCornice(ctx, bctx, S, 2, 15);
    drawPlinth(ctx, bctx, S, { h: 18, color: "#c2beb5", joints: 64 });
    return pack();
  }

  // --------------------------------------------------------------- historic
  if (style === "historic") {
    // pilaster strips at bay edges
    for (let q = 0; q < N; q++) {
      const x = q * CELL;
      ctx.fillStyle = "rgba(255,255,255,0.20)";
      ctx.fillRect(x, 0, 7, S);
      ctx.fillStyle = "rgba(60,54,46,0.16)";
      ctx.fillRect(x + 7, 0, 4, S);
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      ctx.fillRect(x + 11, 0, 3, S);
      bctx.fillStyle = "#b8b8b8";
      bctx.fillRect(x, 0, 7, S);
      bctx.fillStyle = "#646464";
      bctx.fillRect(x + 7, 0, 4, S);
    }
    // string courses
    for (let r = 1; r < N; r++) {
      const y = r * CELL;
      ctx.fillStyle = "rgba(255,255,255,0.26)";
      ctx.fillRect(0, y - 3, S, 3);
      ctx.fillStyle = "rgba(56,50,42,0.20)";
      ctx.fillRect(0, y, S, 4);
      bctx.fillStyle = "#c0c0c0";
      bctx.fillRect(0, y - 3, S, 3);
      bctx.fillStyle = "#5a5a5a";
      bctx.fillRect(0, y, S, 4);
    }
    for (let r = 0; r < N; r++) {
      for (let q = 0; q < N; q++) {
        const x = q * CELL, y = r * CELL;
        const ground = r === N - 1;
        if (ground && q === 1) {
          // arched wooden entrance door with fanlight
          const ww2 = 54, wh2 = 88, wx = x + (CELL - ww2) / 2, wy = y + 16;
          drawDoor(ctx, bctx, ectx, gctx, wx, wy, ww2, wh2, {
            frame: "#e7dfd0", surround: "#d8cfbe", wood: "#755d45",
            panels: 2, transom: true, arch: true,
            lit: ((r + q) % 2) === 0,
          });
          // keystone
          ctx.fillStyle = "#cfc4b2";
          ctx.fillRect(wx + ww2 / 2 - 5, wy - 11, 10, 9);
          ctx.fillStyle = "rgba(40,34,28,0.24)";
          ctx.fillRect(wx + ww2 / 2 - 5, wy - 3, 10, 2);
          bctx.fillStyle = "#d6d6d6";
          bctx.fillRect(wx + ww2 / 2 - 5, wy - 11, 10, 9);
        } else {
          const ww2 = ground ? 48 : 44;
          const wh2 = ground ? 72 : 70;
          const wx = x + (CELL - ww2) / 2, wy = y + (ground ? 26 : 24);
          const lit = ((r * 7 + q * 2) % 5) < 2;
          // stone lintel + keystone
          ctx.fillStyle = "#d9d1c1";
          ctx.fillRect(wx - 8, wy - 12, ww2 + 16, 7);
          ctx.fillStyle = "rgba(48,42,34,0.20)";
          ctx.fillRect(wx - 8, wy - 5, ww2 + 16, 2.5);
          bctx.fillStyle = "#c6c6c6";
          bctx.fillRect(wx - 8, wy - 12, ww2 + 16, 7);
          drawWindow(ctx, bctx, ectx, gctx, wx, wy, ww2, wh2, {
            lit,
            arch: true,
            cols: 2,
            rows: 2,
            frame: "#efe7d8",
            surround: "#d7cdbb",
            glassTop: "#9db6c9",
            glassMid: "#6f899d",
            glassBot: "#496072",
            blind: lit && ((r + q) % 3) === 0,
            curtain: lit && ((r + q) % 3) !== 0,
            handle: "#5c5348",
            frameScale: 0.9,
          });
          ctx.fillStyle = "#cfc4b1";
          ctx.fillRect(wx + ww2 / 2 - 4, wy - 13, 8, 8);
          bctx.fillStyle = "#dcdcdc";
          bctx.fillRect(wx + ww2 / 2 - 4, wy - 13, 8, 8);
          // occasional open shutters in muted tone
          if (r < N - 1 && (q + r) % 3 === 0) {
            drawShutters(ctx, bctx, wx, wy + 6, ww2, wh2 - 6, "#8f8577");
          }
        }
      }
    }
    drawCornice(ctx, bctx, S, 0, 18);
    // stone plinth with block courses
    drawPlinth(ctx, bctx, S, { h: 28, color: "#c7bead", joints: 64 });
    ctx.fillStyle = "rgba(70,62,52,0.20)";
    ctx.fillRect(0, S - 15, S, 1.5);
    bctx.fillStyle = "#666";
    bctx.fillRect(0, S - 15, S, 1.5);
    return pack();
  }

﻿  // -------------------------------------------------------------- government
  // Monumental civic facade: limestone ashlar, giant pilasters, tall stone
  // framed windows, and a central portico entrance on the ground floor.
  if (style === "government") {
    // ashlar stone courses
    for (let y = 0; y < S; y += 32) {
      ctx.fillStyle = "rgba(96,90,78,0.05)";
      ctx.fillRect(0, y, S, 1.4);
      const off = ((y / 32) | 0) % 2 ? 32 : 0;
      for (let x = off; x < S; x += 64) {
        ctx.fillStyle = "rgba(96,90,78,0.035)";
        ctx.fillRect(x, y, 1.2, 32);
      }
      bctx.fillStyle = "#8e8e8e";
      bctx.fillRect(0, y, S, 1.4);
    }
    // giant pilasters at every bay edge, with a capital at each floor line
    for (let q = 0; q < N; q++) {
      const x = q * CELL;
      ctx.fillStyle = "rgba(255,255,255,0.22)";
      ctx.fillRect(x, 0, 12, S);
      ctx.fillStyle = "rgba(64,58,48,0.14)";
      ctx.fillRect(x + 12, 0, 5, S);
      ctx.fillStyle = "rgba(255,255,255,0.10)";
      ctx.fillRect(x + 17, 0, 2, S);
      bctx.fillStyle = "#c0c0c0";
      bctx.fillRect(x, 0, 12, S);
      bctx.fillStyle = "#5c5c5c";
      bctx.fillRect(x + 12, 0, 5, S);
      for (let r = 0; r <= N; r++) {
        const y = r * CELL;
        ctx.fillStyle = "rgba(255,255,255,0.26)";
        ctx.fillRect(x, y - 4, 20, 3);
        ctx.fillStyle = "rgba(60,54,46,0.18)";
        ctx.fillRect(x, y, 20, 2);
        bctx.fillStyle = "#d0d0d0";
        bctx.fillRect(x, y - 4, 20, 3);
        bctx.fillStyle = "#585858";
        bctx.fillRect(x, y, 20, 2);
      }
    }
    for (let r = 0; r < N; r++) {
      for (let q = 0; q < N; q++) {
        const x = q * CELL, y = r * CELL;
        const ground = r === N - 1;
        if (ground && q === 1) {
          // central portico: steps, paired columns, pediment and entrance door
          for (let k = 0; k < 3; k++) {
            ctx.fillStyle = k % 2 ? "#d7d0c2" : "#e0dacd";
            ctx.fillRect(x + 22 - k * 4, y + CELL - 10 - k * 5, CELL - 44 + k * 8, 5);
            bctx.fillStyle = k % 2 ? "#d8d8d8" : "#c2c2c2";
            bctx.fillRect(x + 22 - k * 4, y + CELL - 10 - k * 5, CELL - 44 + k * 8, 5);
          }
          for (const sx of [x + 24, x + CELL - 34]) {
            ctx.fillStyle = "rgba(255,255,255,0.32)";
            ctx.fillRect(sx, y + 22, 10, 92);
            ctx.fillStyle = "rgba(60,54,46,0.16)";
            ctx.fillRect(sx + 8, y + 22, 3, 92);
            bctx.fillStyle = "#d4d4d4";
            bctx.fillRect(sx, y + 22, 10, 92);
            bctx.fillStyle = "#606060";
            bctx.fillRect(sx + 8, y + 22, 3, 92);
          }
          drawDoor(ctx, bctx, ectx, gctx, x + 42, y + 30, 44, 84, {
            frame: "#e8e2d5", surround: "#d2cbbb", wood: "#5f4c39",
            panels: 2, transom: true, arch: false, lit: true,
          });
          ctx.fillStyle = "#ddd6c7";
          ctx.beginPath();
          ctx.moveTo(x + 20, y + 22);
          ctx.lineTo(x + CELL / 2, y + 2);
          ctx.lineTo(x + CELL - 20, y + 22);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = "rgba(60,54,46,0.18)";
          ctx.fillRect(x + 20, y + 21, CELL - 40, 3);
          bctx.fillStyle = "#dedede";
          bctx.beginPath();
          bctx.moveTo(x + 20, y + 22);
          bctx.lineTo(x + CELL / 2, y + 2);
          bctx.lineTo(x + CELL - 20, y + 22);
          bctx.closePath();
          bctx.fill();
          ctx.fillStyle = "#c9c2b3";
          ctx.beginPath();
          ctx.arc(x + CELL / 2, y + 14, 5, 0, Math.PI * 2);
          ctx.fill();
          continue;
        }
        const ww2 = 48;
        const wh2 = ground ? 66 : 74;
        const wx = x + (CELL - ww2) / 2;
        const wy = y + (ground ? 34 : 24);
        const lit = ((r * 5 + q * 3 + 1) % 6) < 2;
        // stone lintel
        ctx.fillStyle = "#d8d1c2";
        ctx.fillRect(wx - 9, wy - 12, ww2 + 18, 8);
        ctx.fillStyle = "rgba(48,42,34,0.18)";
        ctx.fillRect(wx - 9, wy - 4, ww2 + 18, 3);
        bctx.fillStyle = "#cccccc";
        bctx.fillRect(wx - 9, wy - 12, ww2 + 18, 8);
        drawWindow(ctx, bctx, ectx, gctx, wx, wy, ww2, wh2, {
          lit,
          cols: 2,
          rows: r === 0 ? 3 : 2,
          frame: "#efe9dc",
          surround: "#d9d2c3",
          glassTop: "#9fb8cb",
          glassMid: "#6f889b",
          glassBot: "#4b6274",
          blind: lit && ((r + q) % 4) === 0,
          curtain: lit && ((r + q) % 4) !== 0,
          handle: "#5c5348",
          frameScale: 0.9,
        });
        // keystone
        ctx.fillStyle = "#dcd5c6";
        ctx.fillRect(wx + ww2 / 2 - 4, wy - 14, 8, 8);
        bctx.fillStyle = "#e0e0e0";
        bctx.fillRect(wx + ww2 / 2 - 4, wy - 14, 8, 8);
        // stone balustrade under the upper windows
        if (r < N - 1) {
          const by = wy + wh2 + 9;
          ctx.fillStyle = "rgba(255,255,255,0.22)";
          ctx.fillRect(wx - 6, by, ww2 + 12, 3);
          ctx.fillStyle = "rgba(60,54,46,0.14)";
          for (let bx = wx - 2; bx < wx + ww2; bx += 7) ctx.fillRect(bx, by + 3, 2.5, 6);
          bctx.fillStyle = "#d0d0d0";
          bctx.fillRect(wx - 6, by, ww2 + 12, 3);
        }
      }
    }
    drawCornice(ctx, bctx, S, 0, 20);
    drawPlinth(ctx, bctx, S, { h: 34, color: "#c8c1b2", joints: 64 });
    return pack();
  }

  // -------------------------------------------------------------- apartment
  if (style === "apartment") {
    const panelTone = ["rgba(255,255,255,0.10)", "rgba(0,0,0,0.035)", "rgba(255,255,255,0.02)", "rgba(0,0,0,0.055)"];
    for (let r = 0; r < N; r++) {
      for (let q = 0; q < N; q++) {
        const x = q * CELL, y = r * CELL;
        ctx.fillStyle = panelTone[(r * 3 + q * 5) % panelTone.length];
        ctx.fillRect(x, y, CELL, CELL);
      }
    }
    // precast panel joints
    for (let q = 0; q < N; q++) {
      const x = q * CELL;
      ctx.fillStyle = "rgba(46,48,50,0.20)";
      ctx.fillRect(x, 0, 2.5, S);
      ctx.fillStyle = "rgba(255,255,255,0.28)";
      ctx.fillRect(x + 2.5, 0, 2, S);
      bctx.fillStyle = "#585858";
      bctx.fillRect(x, 0, 2.5, S);
      bctx.fillStyle = "#b4b4b4";
      bctx.fillRect(x + 2.5, 0, 2, S);
    }
    for (let r = 0; r < N; r++) {
      const y = r * CELL;
      ctx.fillStyle = "rgba(46,48,50,0.16)";
      ctx.fillRect(0, y, S, 2.5);
      ctx.fillStyle = "rgba(255,255,255,0.22)";
      ctx.fillRect(0, y + 2.5, S, 2);
      bctx.fillStyle = "#585858";
      bctx.fillRect(0, y, S, 2.5);
      bctx.fillStyle = "#b4b4b4";
      bctx.fillRect(0, y + 2.5, S, 2);
      for (let q = 0; q < N; q++) {
        const x = q * CELL;
        const ground = r === N - 1;
        const lit = ((r * 5 + q * 3 + 1) % 7) < 4;
        if (ground && q === 2) {
          // building entrance: glazed timber/steel door
          drawDoor(ctx, bctx, ectx, gctx, x + 42, y + 22, 44, 86, {
            frame: "#e4e2dd", surround: "#c3c1bb", wood: "#5f6b6c",
            panels: 1, transom: true, arch: false, lit: true,
          });
        } else {
          // tall balcony door / living-room window centred on the bay
          const ww = 62, wh = 82, wx = x + (CELL - ww) / 2, wy = y + 18;
          drawWindow(ctx, bctx, ectx, gctx, wx, wy, ww, wh, {
            lit,
            cols: 2,
            rows: 2,
            frame: "#e7e5e0",
            surround: "#d0cec8",
            glassTop: "#a5c1d5",
            glassMid: "#7696ae",
            glassBot: "#506d83",
            blind: lit && ((r + q) % 4) === 0,
            curtain: lit && ((r + q) % 4) !== 0,
            handle: "#6e747a",
            frameScale: 0.9,
          });
          // small vent grille beside the opening
          ctx.fillStyle = "rgba(50,52,54,0.30)";
          ctx.fillRect(x + 104, y + 34, 12, 24);
          bctx.fillStyle = "#5c5c5c";
          bctx.fillRect(x + 104, y + 34, 12, 24);
        }
      }
    }
    drawPlinth(ctx, bctx, S, { h: 22, color: "#b9b8b3", joints: 64 });
    return pack();
  }

  // ---------------------------------------------- residential / default
  if (style === "residential" || style === "default") {
    const residential = style === "residential";
    const shutters = ["#89988d", "#9b8f7b", "#7b8a95", "#8e887c", "#a18876", "#75847b", "#8b7b6d"];
    const blueGreys = ["#9ebcd3", "#6e90a9", "#46637a"];
    const warmGreys = ["#a8c2d4", "#7895a9", "#506b7e"];
    // floor bands
    drawFloorBands(ctx, bctx, S, CELL, N, 0.75);
    for (let r = 0; r < N; r++) {
      for (let q = 0; q < N; q++) {
        const x = q * CELL, y = r * CELL;
        const ground = r === N - 1;
        const doorBay = residential ? 1 : 2;
        if (ground && q === doorBay) {
          // entrance door with transom + small canopy/step, stone surround
          drawDoor(ctx, bctx, ectx, gctx, x + 43, y + 24, 42, 84, {
            frame: "#eae5da", surround: "#cfc8ba", wood: residential ? "#775f49" : "#695a4a",
            panels: 2, transom: true, arch: false,
            lit: ((r + q) % 2) === 0,
          });
          // address plate
          ctx.fillStyle = "#d8d3c4";
          ctx.fillRect(x + 90, y + 42, 12, 8);
          ctx.fillStyle = "rgba(40,36,30,0.5)";
          ctx.fillRect(x + 92, y + 45, 8, 2);
          continue;
        }
        const ww = residential ? 44 : 48;
        const wh = residential ? 64 : 68;
        const wx = x + (CELL - ww) / 2;
        const wy = y + (residential ? 30 : 27);
        const lit = ((r * 5 + q * 3 + ((r * q) % 3)) % 7) < (residential ? 3 : 3);
        const useShutters = residential
          ? ((q * 3 + r * 2 + 1) % 5) < 3
          : ((q * 5 + r * 3 + 2) % 7) < 2;
        const shCol = shutters[(q * 2 + r + style.length + (residential ? 0 : 3)) % shutters.length];
        if (useShutters) drawShutters(ctx, bctx, wx, wy, ww, wh, shCol);
        // window lintel / surround variety
        const surround = useShutters && (q + r) % 2 === 0 ? "#d6d0c4" : null;
        drawWindow(ctx, bctx, ectx, gctx, wx, wy, ww, wh, {
          lit,
          cols: 2,
          rows: 2,
          frame: residential ? "#f4efe6" : "#f7f4ee",
          surround,
          lintel: !surround && (q + r) % 3 === 0,
          glassTop: residential ? blueGreys[0] : warmGreys[0],
          glassMid: residential ? blueGreys[1] : warmGreys[1],
          glassBot: residential ? blueGreys[2] : warmGreys[2],
          blind: lit && ((r + q) % 3) === 0,
          curtain: lit && ((r + q) % 3) !== 0,
          handle: "#6e747a",
        });
        // flower box under some windows (houses/residential)
        if (residential && (q + r * 2) % 3 === 0) {
          drawFlowerBox(ctx, wx, wy, wh, ww, rnd);
        } else if (!residential && !useShutters && (q + r) % 4 === 0) {
          drawFlowerBox(ctx, wx, wy, wh, ww, rnd);
        }
        // occasional shaded/closed shutter or drawn curtain for variety
        if (!useShutters && ((q + r * 3) % 11) === 0) {
          // nothing extra: keeps the tile calm
        }
      }
    }
    drawCornice(ctx, bctx, S, 0, 14);
    drawPlinth(ctx, bctx, S, {
      h: 26,
      color: residential ? "#c4bdb0" : "#c8c3b9",
      joints: 64,
    });
    return pack();
  }

  // fallback basic facade
  for (let r = 0; r < N; r++) {
    for (let q = 0; q < N; q++) {
      const x = q * CELL, y = r * CELL;
      drawWindow(ctx, bctx, ectx, gctx, x + 36, y + 28, 56, 68, {
        lit: ((r + q) % 3) === 0, cols: 2, rows: 2,
      });
    }
  }
  return pack();
}

/** Prebuild the small set of facade styles used by buildings. */
export function makeFacadeSet(anisotropy = 8) {
  const styles = ["default", "residential", "apartment", "commercial", "industrial", "historic", "retail", "garage", "mall", "government"];
  const out = {};
  for (const s of styles) out[s] = makeFacadeTextures(s, anisotropy);
  return out;
}

export function facadeStyleForBuilding(b) {
  const kind = b.k || "default";
  const lm = b.lm;
  if (lm && (lm.t === "church" || lm.t === "chapel" || lm.t === "historic")) return "historic";
  if (lm && lm.t === "townhall") return "government";
  if (lm && (lm.t === "cultural" || lm.t === "station")) return "commercial";
  switch (kind) {
    case "apartments": return "apartment";
    case "house": case "detached": case "residential": case "hut": case "cabin": return "residential";
    case "retail": return "retail";
    case "mall": return "mall";
    case "office": return "government";
    case "commercial": case "civic": case "hospital": case "school": case "university": case "hotel": case "transportation": case "public": return "commercial";
    case "industrial": case "warehouse": case "manufacture": case "farm": case "barn": return "industrial";
    case "garage": case "garages": return "garage";
    case "church": case "historic": return "historic";
    default: {
      // Generic OSM buildings: mix styles so rows of houses don't look identical.
      const h = b.h || 0;
      const fp = b.p ? b.p.length : 0;
      if (h >= 15) return "apartment";
      if (h >= 10 && fp > 24) return "commercial";
      // stable pseudo-random from footprint coords
      const seed = (((b.p?.[0] || 0) * 10) | 0) + (((b.p?.[1] || 0) * 10) | 0) * 131 + ((h * 10) | 0) * 17;
      const r = Math.abs(seed % 100);
      if (r < 45) return "residential";
      if (r < 75) return "default";
      return "commercial";
    }
  }
}

// ---- roofs ---------------------------------------------------------------
// Neutral, near-white detail maps: roof colour comes from the per-vertex tint
// in buildings.js. Three surface families share the same mesh layout:
//   tile  - staggered clay / concrete roof tiles (pitched roofs)
//   metal - standing-seam metal sheet (industrial halls, explicit metal roofs)
//   flat  - bitumen / gravel membrane with laps and patches (flat roofs)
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

export function makeRoofTexture(anisotropy = 8, kind = "tile") {
  return makeRoofMaps(anisotropy)[kind]?.map || makeRoofMaps(anisotropy).tile.map;
}

﻿// ---- railway ballast ------------------------------------------------------
// Crushed-stone bed with weathered sleepers and tie plates. The rail ribbon's
// UVs map u across the 2.8 m bed and v every 3 m, so the texture is drawn at a
// near-square world scale and tiles seamlessly in both directions.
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

// ---- asphalt -------------------------------------------------------------
// One tile = full road width (u) x 12 m (v). Built once per size and cached; the colour
// map and the bump map share the same stone / crack layout so they line up.
const ROAD_W = 512, ROAD_H = 1024;
let roadLayers = null;

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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
 * Contains the asphalt grain and an optional dashed centre line.
 */
const roadTexCache = new Map();
export function makeRoadTexture(anisotropy = 8, { centerLine = true } = {}) {
  const key = (centerLine ? "l" : "n") + anisotropy;
  if (roadTexCache.has(key)) return roadTexCache.get(key);
  const { color } = buildRoadLayers();
  const W = ROAD_W, H = ROAD_H;
  const [c, ctx] = makeCanvas(W, H);
  ctx.drawImage(color, 0, 0);
  // centre dashes: 3 m painted, 3 m gap (2 dashes per 12 m tile), slightly worn
  if (centerLine) {
    const rnd = mulberry(99);
    // paint on a scratch canvas: destination-out would erase the asphalt too
    const [dc, dctx] = makeCanvas(W, H);
    const paint = (y0) => {
      dctx.fillStyle = "rgba(240,233,213,0.84)";
      dctx.fillRect(W / 2 - 8, y0, 16, 296);
      dctx.globalCompositeOperation = "destination-out";
      for (let i = 0; i < 260; i++) {
        dctx.fillStyle = `rgba(0,0,0,${0.15 + rnd() * 0.45})`;
        dctx.fillRect(W / 2 - 8 + rnd() * 16, y0 + rnd() * 296, 1 + rnd() * 3, 1 + rnd() * 3);
      }
      dctx.globalCompositeOperation = "source-over";
    };
    paint(0);
    paint(H / 2);
    ctx.drawImage(dc, 0, 0);
  }
  const t = canvasTex(c, { anisotropy });
  t.wrapS = THREE.ClampToEdgeWrapping;
  roadTexCache.set(key, t);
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

/** Footpath / sidewalk surface: 4 x 6 concrete slabs per 3 m tile, with a
 *  matching bump map. u spans the path width, v tiles every 3 m. */
const pathTexCache = new Map();
function buildPathMaps() {
  const S = 192, COLS = 4, ROWS = 6;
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
export function makePathTexture(anisotropy = 8) {
  const key = String(anisotropy);
  let set = pathTexCache.get(key);
  if (!set) {
    const built = buildPathMaps();
    const map = canvasTex(built.map, { anisotropy });
    const bumpMap = canvasTex(built.bump, { srgb: false, anisotropy });
    set = { map, bumpMap };
    pathTexCache.set(key, set);
  }
  return set.map;
}
export function makePathBump(anisotropy = 8) {
  makePathTexture(anisotropy);
  return pathTexCache.get(String(anisotropy)).bumpMap;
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
 * Neutral grass ground texture, tiled every ~9 m and multiplied with the
 * terrain / park vertex colours: fine blade grain, clumps, dry patches and a
 * little bare soil so meadows read as vegetation rather than flat green paint.
 * Kept light and low-saturation so the green comes from the vertex colours.
 */
export function makeGrassTexture(anisotropy = 8) {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = "#dfe6c8";
  ctx.fillRect(0, 0, S, S);

  // soft tonal patches, drawn 3x3 so the tile wraps seamlessly
  const blotch = (n, rMin, rMax, color, alpha) => {
    for (let i = 0; i < n; i++) {
      const px = Math.random() * S, py = Math.random() * S, r = rMin + Math.random() * (rMax - rMin);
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
    }
  };
  blotch(34, 24, 100, "rgba(78,102,58,ALPHA)", 0.10);   // dark green clumps
  blotch(24, 18, 70, "rgba(176,192,128,ALPHA)", 0.10);  // sunlit yellow-green
  blotch(14, 8, 28, "rgba(124,112,82,ALPHA)", 0.07);    // dry/bare soil spots
  blotch(18, 10, 40, "rgba(106,136,82,ALPHA)", 0.08);   // mid green variation

  // ground shadow / thatch
  for (let i = 0; i < 2600; i++) {
    const x = Math.random() * S, y = Math.random() * S;
    ctx.strokeStyle = `rgba(70,84,52,${0.02 + Math.random() * 0.035})`;
    ctx.lineWidth = 0.8 + Math.random() * 1.2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (Math.random() - 0.5) * 4, y + 2 + Math.random() * 4);
    ctx.stroke();
  }

  // coarser tufts so the pattern still reads a few metres away
  for (let i = 0; i < 2600; i++) {
    const x = Math.random() * S, y = Math.random() * S;
    const len = 4 + Math.random() * 8;
    const lean = (Math.random() - 0.5) * 5;
    const g = 118 + Math.random() * 85;
    const r = g - 28 - Math.random() * 10;
    const b = g - 58 - Math.random() * 10;
    ctx.strokeStyle = `rgba(${r | 0},${g | 0},${b | 0},${0.10 + Math.random() * 0.16})`;
    ctx.lineWidth = 1.2 + Math.random() * 1.6;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + lean * 0.4, y - len * 0.6, x + lean, y - len);
    ctx.stroke();
  }

  // fine grass blades
  for (let i = 0; i < 26000; i++) {
    const x = Math.random() * S, y = Math.random() * S;
    const len = 1.2 + Math.random() * 4.2;
    const lean = (Math.random() - 0.5) * 1.6;
    const g = 125 + Math.random() * 95;
    const dark = Math.random() < 0.25;
    const rr = g - (dark ? 38 : 26);
    const bb = g - (dark ? 62 : 52);
    ctx.strokeStyle = `rgba(${rr | 0},${g | 0},${bb | 0},${0.12 + Math.random() * 0.20})`;
    ctx.lineWidth = Math.random() < 0.75 ? 1 : 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + lean, y - len);
    ctx.stroke();
  }

  // tiny highlights / dry tips
  for (let i = 0; i < 1400; i++) {
    const x = Math.random() * S, y = Math.random() * S;
    ctx.fillStyle = `rgba(${170 + ((Math.random() * 40) | 0)},${175 + ((Math.random() * 45) | 0)},${90 + ((Math.random() * 30) | 0)},${0.10 + Math.random() * 0.12})`;
    ctx.fillRect(x, y, 1, 1 + Math.random() * 2);
  }

  // occasional tiny flowers / dry stalks
  for (let i = 0; i < 320; i++) {
    const x = Math.random() * S, y = Math.random() * S;
    ctx.fillStyle = Math.random() < 0.55
      ? "rgba(244,238,180,0.55)"
      : "rgba(250,250,250,0.45)";
    ctx.fillRect(x, y, 1.6, 1.6);
  }

  speckle(ctx, S, S, 6);
  return canvasTex(c, { anisotropy });
}

/**
 * Neutral pavement detail map for built-up ground, tiled every ~18 m:
 * 16 x 16 concrete paving slabs laid in running bond, with per-slab tone
 * variation, beveled joints, expansion joints, patches, cracks and dirt.
 * Multiplied by the grey vertex colours painted between buildings.
 */
export function makePavementTexture(anisotropy = 8) {
  const S = 512, N = 16, CELL = S / N;
  const rnd = mulberry(2287);
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = "#b4b0a7";
  ctx.fillRect(0, 0, S, S);

  for (let r = 0; r < N; r++) {
    const off = (r % 2) * (CELL / 2);
    for (let k = -1; k < N; k++) {
      const x = k * CELL + off, y = r * CELL;
      const v = 0.86 + rnd() * 0.13;
      const warm = (rnd() - 0.5) * 0.04;
      const R = Math.min(255, 224 * v * (1 + warm)) | 0;
      const G = Math.min(255, 220 * v) | 0;
      const B = Math.min(255, 213 * v * (1 - warm)) | 0;
      ctx.fillStyle = `rgb(${R},${G},${B})`;
      ctx.fillRect(x, y, CELL, CELL);
      // bevel highlight + shade
      ctx.fillStyle = "rgba(255,255,255,0.19)";
      ctx.fillRect(x + 2, y + 2, CELL - 4, 1.5);
      ctx.fillRect(x + 2, y + 2, 1.5, CELL - 4);
      ctx.fillStyle = "rgba(46,42,36,0.20)";
      ctx.fillRect(x + 2, y + CELL - 3, CELL - 4, 1.5);
      ctx.fillRect(x + CELL - 3, y + 2, 1.5, CELL - 4);
      // joint
      ctx.fillStyle = "rgba(66,61,53,0.42)";
      ctx.fillRect(x, y, CELL, 2);
      ctx.fillRect(x, y, 2, CELL);
      // worn / replaced paver
      if (rnd() < 0.06) {
        ctx.fillStyle = rnd() < 0.5 ? "rgba(60,56,50,0.10)" : "rgba(250,248,242,0.10)";
        ctx.fillRect(x + 2, y + 2, CELL - 4, CELL - 4);
      }
    }
  }
  // expansion joints every 4 slabs (4.5 m)
  ctx.fillStyle = "rgba(52,48,42,0.34)";
  ctx.fillRect(0, 0, S, 4);
  ctx.fillRect(0, 0, 4, S);
  ctx.fillRect(0, S - 2, S, 4);
  ctx.fillRect(S - 2, 0, 4, S);
  ctx.fillStyle = "rgba(255,255,255,0.15)";
  ctx.fillRect(0, 4, S, 1.5);
  ctx.fillRect(4, 0, 1.5, S);

  // stains, wear patches, moss/dirt collecting in the joints
  for (let i = 0; i < 26; i++) {
    const px = rnd() * S, py = rnd() * S, r = 14 + rnd() * 68;
    for (const [tx, ty] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
      const x = px + tx, y = py + ty;
      if (x + r < 0 || x - r > S || y + r < 0 || y - r > S) continue;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      const pick = rnd();
      g.addColorStop(0, pick < 0.46 ? "rgba(90,84,74,0.085)" : pick < 0.72 ? "rgba(255,252,244,0.075)" : "rgba(94,104,78,0.075)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }
  // hairline cracks, drawn wrapped in x
  ctx.strokeStyle = "rgba(64,58,50,0.20)";
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 7; i++) {
    let x = rnd() * S, y = rnd() * S;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let k = 0; k < 5; k++) {
      x += (rnd() - 0.5) * 30;
      y += (rnd() - 0.5) * 30;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  speckle(ctx, S, S, 9);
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
