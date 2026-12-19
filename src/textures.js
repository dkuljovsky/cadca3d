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

function winRect(ctx, ectx, wx, wy, ww, wh, { frame = "#f8f6f1", glassTop = "#7b8fa3", glassMid = "#46576a", glassBot = "#2c3744", litChance = 0.4, lit = null, mullion = true, arch = false } = {}) {
  ctx.fillStyle = "rgba(0,0,0,0.24)";
  ctx.fillRect(wx - 2, wy - 2, ww + 4, wh + 4);
  ctx.fillStyle = frame;
  ctx.fillRect(wx - 1, wy - 1, ww + 2, wh + 2);

  const g = ctx.createLinearGradient(0, wy, 0, wy + wh);
  g.addColorStop(0, glassTop);
  g.addColorStop(0.5, glassMid);
  g.addColorStop(1, glassBot);
  ctx.fillStyle = g;
  if (arch) {
    const r = ww / 2;
    ctx.beginPath();
    ctx.moveTo(wx + 2, wy + wh - 2);
    ctx.lineTo(wx + 2, wy + r + 2);
    ctx.arc(wx + ww / 2, wy + r + 2, r - 2, Math.PI, 0);
    ctx.lineTo(wx + ww - 2, wy + wh - 2);
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
  }

  // sky reflection streak (glassy)
  ctx.fillStyle = "rgba(220,240,255,0.22)";
  ctx.beginPath();
  ctx.moveTo(wx + 3, wy + Math.min(wh - 6, 16));
  ctx.lineTo(wx + Math.min(ww - 6, 18), wy + 3);
  ctx.lineTo(wx + Math.min(ww - 4, 28), wy + 3);
  ctx.lineTo(wx + 3, wy + Math.min(wh - 4, 28));
  ctx.closePath();
  ctx.fill();
  // secondary reflection
  ctx.fillStyle = "rgba(255,255,255,0.10)";
  ctx.fillRect(wx + ww - 10, wy + wh * 0.45, 4, wh * 0.28);

  if (mullion) {
    ctx.fillStyle = frame;
    ctx.fillRect(wx + ww / 2 - 1, wy + 2, 2, wh - 4);
    ctx.fillRect(wx + 2, wy + wh * 0.44, ww - 4, 2);
  }

  // sill shadow
  ctx.fillStyle = "rgba(0,0,0,0.18)";
  ctx.fillRect(wx - 3, wy + wh + 2, ww + 6, 2);

  const isLit = lit != null ? lit : Math.random() < litChance;
  if (isLit) {
    const eg = ectx.createLinearGradient(0, wy, 0, wy + wh);
    eg.addColorStop(0, "#ffdf9c");
    eg.addColorStop(1, "#ffb255");
    ectx.fillStyle = eg;
    if (arch) {
      const r = ww / 2;
      ectx.beginPath();
      ectx.moveTo(wx + 2, wy + wh - 2);
      ectx.lineTo(wx + 2, wy + r + 2);
      ectx.arc(wx + ww / 2, wy + r + 2, r - 2, Math.PI, 0);
      ectx.lineTo(wx + ww - 2, wy + wh - 2);
      ectx.closePath();
      ectx.fill();
    } else {
      ectx.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
    }
    if (mullion) {
      ectx.fillStyle = "#000";
      ectx.fillRect(wx + ww / 2 - 1, wy + 2, 2, wh - 4);
      ectx.fillRect(wx + 2, wy + wh * 0.44, ww - 4, 2);
    }
  }
}

/**
 * Facade texture: 4 bays x 4 floors per tile (16 m x 12.4 m in world units).
 * Wall pixels are near-white so the per-building vertex colour tints them.
 * A matching emissive map lights a subset of windows at night.
 * `style` selects the window/layout pattern.
 */
export function makeFacadeTextures(styleOrAnisotropy = 8, maybeAnisotropy = 8) {
  let style = "default";
  let anisotropy = 8;
  if (typeof styleOrAnisotropy === "number") {
    anisotropy = styleOrAnisotropy;
  } else {
    style = styleOrAnisotropy || "default";
    anisotropy = typeof maybeAnisotropy === "number" ? maybeAnisotropy : 8;
  }

  const S = 256, CELL = 64, N = 4;
  const [c, ctx] = makeCanvas(S, S);
  const [ec, ectx] = makeCanvas(S, S);

  const base = {
    default: "#efece6",
    residential: "#f1ece2",
    apartment: "#e8e7e3",
    commercial: "#eeece8",
    industrial: "#dcdad5",
    historic: "#efe8da",
    retail: "#f4f4f2",
  }[style] || "#efece6";
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, S, S);
  speckle(ctx, S, S, style === "industrial" ? 18 : style === "historic" ? 10 : 12);
  ectx.fillStyle = "#000000";
  ectx.fillRect(0, 0, S, S);

  // horizontal siding / panel lines for some styles
  if (style === "apartment") {
    ctx.strokeStyle = "rgba(0,0,0,0.07)";
    for (let y = 0; y < S; y += 16) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(S, y + 0.5); ctx.stroke(); }
  }
  if (style === "industrial") {
    ctx.strokeStyle = "rgba(0,0,0,0.06)";
    for (let y = 0; y < S; y += 32) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(S, y + 0.5); ctx.stroke(); }
  }
  if (style === "garage") {
    // Garages: solid/metallic panels, no windows.
    for (let r = 0; r < N; r++) {
      const y0 = r * CELL;
      const metallic = (r % 2 === 0);
      if (metallic) {
        const grad = ctx.createLinearGradient(0, y0, 0, y0 + CELL);
        grad.addColorStop(0, "#c2c6cc");
        grad.addColorStop(0.5, "#aeb4bc");
        grad.addColorStop(1, "#d0d4d9");
        ctx.fillStyle = grad;
      } else {
        ctx.fillStyle = "#d7d8d6";
      }
      ctx.fillRect(0, y0, S, CELL);
      // panel seams
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      for (let x = 0; x < S; x += 32) { ctx.beginPath(); ctx.moveTo(x + 0.5, y0); ctx.lineTo(x + 0.5, y0 + CELL); ctx.stroke(); }
      ctx.strokeStyle = "rgba(40,45,52,0.10)";
      for (let y = y0; y < y0 + CELL; y += 32) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(S, y + 0.5); ctx.stroke(); }
      // door line hint on ground row
      if (r === N - 1) {
        ctx.strokeStyle = "rgba(60,60,60,0.18)";
        ctx.lineWidth = 1;
        ctx.strokeRect(8, y0 + 10, CELL - 16, CELL - 14);
        ctx.lineWidth = 1;
      }
    }
    return {
      map: canvasTex(c, { anisotropy }),
      emissiveMap: canvasTex(ec, { anisotropy }),
    };
  }

  if (style === "mall") {
    // Mall: mostly glass facade.
    for (let r = 0; r < N; r++) {
      for (let q = 0; q < N; q++) {
        const x = q * CELL, y = r * CELL;
        // big glass panels
        ctx.fillStyle = "#cfd8df";
        ctx.fillRect(x, y, CELL, CELL);
        winRect(ctx, ectx, x + 3, y + 3, CELL - 6, CELL - 6, {
          lit: r % 2 === 0 && q % 3 === 0,
          mullion: true,
          frame: "#9aa6b1",
          glassTop: "#c7d8e6", glassMid: "#8ea8be", glassBot: "#6f8ea8",
        });
        // horizontal spandrel band
        ctx.fillStyle = "rgba(120,132,145,0.45)";
        ctx.fillRect(x + 2, y + CELL - 9, CELL - 4, 7);
      }
    }
    return {
      map: canvasTex(c, { anisotropy }),
      emissiveMap: canvasTex(ec, { anisotropy }),
    };
  }

  if (style === "retail") {
    // Upper half metallic (no windows), lower half white with a few subtle windows.
    // r=0,1 are top half (upper building); r=2,3 are bottom half.
    for (let r = 0; r < N; r++) {
      const y0 = r * CELL;
      if (r < 2) {
        // metallic panels
        const grad = ctx.createLinearGradient(0, y0, 0, y0 + CELL);
        grad.addColorStop(0, "#b8bcc2");
        grad.addColorStop(0.5, "#9ea4ac");
        grad.addColorStop(1, "#c6cace");
        ctx.fillStyle = grad;
        ctx.fillRect(0, y0, S, CELL);
        // subtle panel seams
        ctx.strokeStyle = "rgba(255,255,255,0.25)";
        for (let x = 0; x < S; x += 32) { ctx.beginPath(); ctx.moveTo(x + 0.5, y0); ctx.lineTo(x + 0.5, y0 + CELL); ctx.stroke(); }
        ctx.strokeStyle = "rgba(40,45,52,0.12)";
        for (let y = y0; y < y0 + CELL; y += 16) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(S, y + 0.5); ctx.stroke(); }
      } else {
        // white lower half
        ctx.fillStyle = r === 2 ? "#f7f7f5" : "#ffffff";
        ctx.fillRect(0, y0, S, CELL);
        // subtle base/plinth line
        ctx.fillStyle = "rgba(0,0,0,0.04)";
        ctx.fillRect(0, y0 + CELL - 2, S, 2);
        // a few subtle windows on lower part
        for (let q = 0; q < N; q++) {
          const x = q * CELL;
          const ground = r === N - 1;
          if (ground) {
            // small storefront/window, subtle
            winRect(ctx, ectx, x + 10, y0 + 16, 44, 30, {
              lit: false, mullion: false,
              frame: "#e6e6e3",
              glassTop: "#aebbc6", glassMid: "#8a9aa8", glassBot: "#6f7f8d",
            });
          } else if (q % 2 === 0) {
            // sparse upper-lower windows
            winRect(ctx, ectx, x + 16, y0 + 18, 32, 24, {
              lit: false, mullion: false,
              frame: "#ececea",
              glassTop: "#b8c5cf", glassMid: "#95a6b3", glassBot: "#7a8a96",
            });
          }
        }
      }
    }
    // separation line between upper/lower halves
    ctx.fillStyle = "rgba(70,75,82,0.18)";
    ctx.fillRect(0, 2 * CELL - 1, S, 2);
    return {
      map: canvasTex(c, { anisotropy }),
      emissiveMap: canvasTex(ec, { anisotropy }),
    };
  }

  for (let r = 0; r < N; r++) {
    for (let q = 0; q < N; q++) {
      const x = q * CELL, y = r * CELL;

      // floor separation lines
      ctx.fillStyle = "rgba(0,0,0,0.08)";
      ctx.fillRect(x, y + CELL - 2, CELL, 2);
      ctx.fillStyle = "rgba(255,255,255,0.10)";
      ctx.fillRect(x, y, CELL, 1);

      // bottom row (r === N-1 in canvas coords = ground floor in UV terms? UV 0 is bottom)
      // Texture is sampled by v from 0..vTop; v=0 maps to canvas bottom in Three.js CanvasTexture.
      // Our rows are drawn top-to-bottom (r=0 top). Ground floor should be bottom rows: r===3.
      const ground = r === N - 1;
      const litRoll = ((r * 5 + q * 3 + ((r * q) % 3) + (style === "apartment" ? 1 : 0)) % 7) < (style === "apartment" ? 4 : style === "industrial" ? 1 : 3);
      const common = { lit: litRoll };

      if (style === "commercial" && ground) {
        // shopfront: wide pane
        winRect(ctx, ectx, x + 6, y + 8, 52, 48, { ...common, lit: ((q + r) % 2) === 0, mullion: true, glassTop: "#6f8ea8", glassMid: "#4f6a82", glassBot: "#2f4458" });
        // awning stripe
        ctx.fillStyle = "rgba(80,70,60,0.10)";
        ctx.fillRect(x + 2, y + 6, 60, 3);
      } else if (style === "industrial") {
        // sparse narrow windows
        if ((q + r) % 2 === 0) {
          winRect(ctx, ectx, x + 18, y + 18, 28, 22, { ...common, lit: litRoll && q % 2 === 0, mullion: false, frame: "#d8d5cf", glassTop: "#8a959f", glassMid: "#5e6a74", glassBot: "#3d464d" });
        } else {
          // vent / blank panel
          ctx.fillStyle = "rgba(0,0,0,0.05)";
          ctx.fillRect(x + 16, y + 20, 32, 20);
          ctx.strokeStyle = "rgba(0,0,0,0.08)";
          ctx.strokeRect(x + 16, y + 20, 32, 20);
        }
      } else if (style === "historic") {
        const ww = 28, wh = 42;
        const wx = x + (CELL - ww) / 2, wy = y + 12;
        winRect(ctx, ectx, wx, wy, ww, wh, { ...common, lit: ((r * 7 + q * 2) % 5) < 2, mullion: true, frame: "#efe7d8", glassTop: "#70869b", glassMid: "#435567", glassBot: "#2a3642", arch: true });
        // decorative lintel
        ctx.fillStyle = "rgba(255,255,255,0.18)";
        ctx.fillRect(wx - 4, wy - 4, ww + 8, 3);
      } else if (style === "apartment") {
        const ww = 40, wh = 34;
        const wx = x + (CELL - ww) / 2, wy = y + 14;
        winRect(ctx, ectx, wx, wy, ww, wh, { ...common, lit: litRoll, mullion: true, frame: "#eceae6", glassTop: "#7ea0b8", glassMid: "#4f6f88", glassBot: "#31485a" });
        // balcony rail hint
        ctx.strokeStyle = "rgba(70,70,70,0.22)";
        ctx.lineWidth = 1.2;
        ctx.strokeRect(wx - 4, wy + wh + 3, ww + 8, 7);
        ctx.beginPath(); ctx.moveTo(wx + ww / 2, wy + wh + 3); ctx.lineTo(wx + ww / 2, wy + wh + 10); ctx.stroke();
      } else {
        // default / residential
        const ww = style === "residential" ? 22 : 24;
        const wh = style === "residential" ? 28 : 30;
        const wx = x + (CELL - ww) / 2, wy = y + (style === "residential" ? 18 : 16);
        winRect(ctx, ectx, wx, wy, ww, wh, {
          ...common,
          lit: ((r * 5 + q * 3 + ((r * q) % 3)) % 7) < (style === "residential" ? 3 : 3),
          frame: style === "residential" ? "#f3eee5" : "#f8f6f1",
          glassTop: style === "residential" ? "#9ec0da" : "#93b7d2",
          glassMid: style === "residential" ? "#5f86a3" : "#567f9d",
          glassBot: style === "residential" ? "#3b5a72" : "#355269",
        });
        if (style === "residential") {
          // shutter hints
          ctx.fillStyle = "rgba(90,70,55,0.10)";
          ctx.fillRect(wx - 6, wy + 2, 4, wh - 4);
          ctx.fillRect(wx + ww + 2, wy + 2, 4, wh - 4);
        }
      }
    }
  }

  return {
    map: canvasTex(c, { anisotropy }),
    emissiveMap: canvasTex(ec, { anisotropy }),
  };
}

/** Prebuild the small set of facade styles used by buildings. */
export function makeFacadeSet(anisotropy = 8) {
  const styles = ["default", "residential", "apartment", "commercial", "industrial", "historic", "retail", "garage", "mall"];
  const out = {};
  for (const s of styles) out[s] = makeFacadeTextures(s, anisotropy);
  return out;
}

export function facadeStyleForBuilding(b) {
  const kind = b.k || "default";
  const lm = b.lm;
  if (lm && (lm.t === "church" || lm.t === "chapel" || lm.t === "historic")) return "historic";
  if (lm && (lm.t === "cultural" || lm.t === "station" || lm.t === "townhall")) return "commercial";
  switch (kind) {
    case "apartments": return "apartment";
    case "house": case "detached": case "residential": case "hut": case "cabin": return "residential";
    case "retail": return "retail";
    case "mall": return "mall";
    case "commercial": case "office": case "civic": case "hospital": case "school": case "university": case "hotel": case "transportation": case "public": return "commercial";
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

export function makeRoofTexture(anisotropy = 8) {
  const S = 128;
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = "#928d85";
  ctx.fillRect(0, 0, S, S);
  speckle(ctx, S, S, 22);
  // faint roofing seams
  ctx.strokeStyle = "rgba(0,0,0,0.10)";
  ctx.lineWidth = 1;
  for (let y = 0; y < S; y += 16) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(S, y + 0.5);
    ctx.stroke();
  }
  return canvasTex(c, { anisotropy });
}

/**
 * Road surface: u spans the full road width, v repeats every 12 m.
 * Contains the asphalt grain and an optional dashed centre line.
 */
export function makeRoadTexture(anisotropy = 8, { centerLine = true } = {}) {
  const W = 128, H = 256;
  const [c, ctx] = makeCanvas(W, H);
  ctx.fillStyle = "#50535a";
  ctx.fillRect(0, 0, W, H);
  speckle(ctx, W, H, 20);

  // slightly worn wheel tracks
  ctx.fillStyle = "rgba(255,255,255,0.045)";
  ctx.fillRect(30, 0, 14, H);
  ctx.fillRect(W - 44, 0, 14, H);

  // centre dashes: 3 m painted, 3 m gap (2 dashes per 12 m tile)
  if (centerLine) {
    ctx.fillStyle = "rgba(238,236,224,0.92)";
    ctx.fillRect(W / 2 - 3, 0, 6, 74);
    ctx.fillRect(W / 2 - 3, H / 2, 6, 74);
  }

  const t = canvasTex(c, { anisotropy });
  t.wrapS = THREE.ClampToEdgeWrapping;
  return t;
}

/** Footpath / pedestrian surface, tiles every 3 m along v. */
export function makePathTexture(anisotropy = 8) {
  const S = 64;
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = "#b4afa4";
  ctx.fillRect(0, 0, S, S);
  speckle(ctx, S, S, 18);
  ctx.strokeStyle = "rgba(0,0,0,0.10)";
  ctx.beginPath();
  ctx.moveTo(0, 0.5);
  ctx.lineTo(S, 0.5);
  ctx.stroke();
  return canvasTex(c, { anisotropy });
}

/**
 * Parking lot surface. One tile = one bay wide (2.7 m) x (5.2 m bay + 7.0 m
 * drive aisle = 12.2 m) along v. u runs along the lot's longest edge so the
 * bay separators line up with the kerb-side rows.
 */
export function makeParkingTexture(anisotropy = 8) {
  const W = 128, H = 512;
  const BAY = Math.round((H * 5.2) / 12.2); // bay depth in pixels
  const [c, ctx] = makeCanvas(W, H);
  ctx.fillStyle = "#515459";
  ctx.fillRect(0, 0, W, H);
  speckle(ctx, W, H, 18);

  // faint tyre polish in the aisle
  ctx.fillStyle = "rgba(255,255,255,0.03)";
  ctx.fillRect(0, BAY + 60, W, 90);

  // oil drips at the head of each bay
  ctx.fillStyle = "rgba(0,0,0,0.10)";
  ctx.beginPath();
  ctx.ellipse(W * 0.5, BAY * 0.35, W * 0.16, BAY * 0.12, 0, 0, Math.PI * 2);
  ctx.fill();

  // painted bay markings
  ctx.fillStyle = "rgba(236,233,222,0.82)";
  ctx.fillRect(0, 0, 5, BAY);      // separator between neighbouring bays (wraps on u)
  ctx.fillRect(0, 0, W, 5);        // back line of the bay
  ctx.fillRect(0, BAY - 3, W, 3);  // subtle worn front edge

  const t = canvasTex(c, { anisotropy });
  return t;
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
  blotch(34, 24, 100, "rgba(66,92,42,ALPHA)", 0.14);   // dark green clumps
  blotch(24, 18, 70, "rgba(170,190,110,ALPHA)", 0.14);  // sunlit yellow-green
  blotch(14, 8, 28, "rgba(110,95,60,ALPHA)", 0.12);     // dry/bare soil spots
  blotch(18, 10, 40, "rgba(90,130,60,ALPHA)", 0.10);    // mid green variation

  // ground shadow / thatch
  for (let i = 0; i < 2600; i++) {
    const x = Math.random() * S, y = Math.random() * S;
    ctx.strokeStyle = `rgba(55,70,35,${0.03 + Math.random() * 0.05})`;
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
    ctx.strokeStyle = `rgba(${r | 0},${g | 0},${b | 0},${0.14 + Math.random() * 0.22})`;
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
    ctx.strokeStyle = `rgba(${rr | 0},${g | 0},${bb | 0},${0.18 + Math.random() * 0.28})`;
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

  speckle(ctx, S, S, 10);
  return canvasTex(c, { anisotropy });
}

/**
 * Neutral pavement detail map for built-up ground, tiled every ~18 m: concrete
 * grain, aggregate, stains and faint joints, multiplied by the grey vertex
 * colours painted between buildings.
 */
export function makePavementTexture(anisotropy = 8) {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = "#e4e2dc";
  ctx.fillRect(0, 0, S, S);

  // wrapped stains and worn patches
  for (let i = 0; i < 30; i++) {
    const px = Math.random() * S, py = Math.random() * S, r = 10 + Math.random() * 46;
    for (let ty = -1; ty <= 1; ty++) {
      for (let tx = -1; tx <= 1; tx++) {
        const x = px + tx * S, y = py + ty * S;
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        const dark = Math.random() < 0.6;
        g.addColorStop(0, dark ? "rgba(66,62,56,0.055)" : "rgba(255,255,255,0.05)");
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
      }
    }
  }

  // expansion joints (tile = 18 m, so joints every 9 m)
  ctx.strokeStyle = "rgba(60,56,50,0.16)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, 1); ctx.lineTo(S, 1);
  ctx.moveTo(1, 0); ctx.lineTo(1, S);
  ctx.moveTo(0, S / 2); ctx.lineTo(S, S / 2);
  ctx.moveTo(S / 2, 0); ctx.lineTo(S / 2, S);
  ctx.stroke();

  // aggregate and hairline cracks
  speckle(ctx, S, S, 24);
  ctx.strokeStyle = "rgba(52,48,44,0.12)";
  for (let i = 0; i < 10; i++) {
    let x = Math.random() * S, y = Math.random() * S;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let k = 0; k < 4; k++) {
      x += (Math.random() - 0.5) * 22;
      y += (Math.random() - 0.5) * 22;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  return canvasTex(c, { anisotropy });
}

/** Paved plaza / square: 2.4 m tile with 3 x 3 concrete slabs. */
export function makePavingTexture(anisotropy = 8) {
  const S = 192, CELL = S / 3;
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = "#a9a397";
  ctx.fillRect(0, 0, S, S);
  // per-slab tone variation
  for (let y = 0; y < 3; y++) {
    for (let x = 0; x < 3; x++) {
      const v = 158 + Math.floor(Math.random() * 20);
      ctx.fillStyle = `rgb(${v + 8},${v + 3},${v - 8})`;
      ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
    }
  }
  speckle(ctx, S, S, 14);
  ctx.strokeStyle = "rgba(70,64,56,0.38)";
  ctx.lineWidth = 3;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.moveTo(i * CELL + 1.5, 0);
    ctx.lineTo(i * CELL + 1.5, S);
    ctx.moveTo(0, i * CELL + 1.5);
    ctx.lineTo(S, i * CELL + 1.5);
    ctx.stroke();
  }
  return canvasTex(c, { anisotropy });
}
