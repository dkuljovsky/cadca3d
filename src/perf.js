// Frame-time instrumentation and adaptive resolution: the ?stats=1 overlay
// (frame time, draw calls, triangles) and the pixel-ratio controller that
// trades resolution for smoothness when frames run long.

export function createStatsOverlay(renderer, extraText = null) {
  const box = document.createElement("div");
  box.style.cssText =
    "position:fixed;top:8px;left:8px;z-index:60;padding:6px 8px;border-radius:0;" +
    "border:1px solid rgba(255,255,255,0.2);box-shadow:5px 5px 0 rgba(0,0,0,0.35);" +
    "background:rgba(10,10,10,.82);color:#f2f2f2;" +
    "font:11px/1.45 ui-monospace,Consolas,monospace;white-space:pre;pointer-events:none";
  const text = document.createElement("div");
  const graph = document.createElement("canvas");
  graph.width = 180;
  graph.height = 48;
  graph.style.cssText = "display:block;margin-top:4px;width:180px;height:48px";
  box.append(text, graph);
  document.body.appendChild(box);
  // manual reset: with the post chain the renderer draws several passes per
  // frame, and autoReset would leave only the last pass's counters behind
  renderer.info.autoReset = false;
  const ctx = graph.getContext("2d", { willReadFrequently: true });
  const samples = new Float32Array(180).fill(16.7);
  let at = 0;
  let redraw = 0;

  function begin() {
    renderer.info.reset();
  }

  function update(dt) {
    samples[at] = Math.min(dt * 1000, 100);
    at = (at + 1) % samples.length;
    redraw -= dt;
    if (redraw > 0) return;
    redraw = 0.25;
    let sum = 0,
      max = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i];
      sum += v;
      if (v > max) max = v;
    }
    const avg = sum / samples.length;
    const sorted = [...samples].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)];
    const info = renderer.info.render;
    text.textContent =
      `fps ${Math.round(1000 / Math.max(avg, 0.1))}  frame ${avg.toFixed(1)} ms  p95 ${p95.toFixed(1)} ms  worst ${max.toFixed(1)} ms\n` +
      `draws ${info.calls}  tris ${(info.triangles / 1e6).toFixed(2)}M  dpr ${renderer.getPixelRatio().toFixed(2)}` +
      (extraText ? "\n" + extraText() : "");
    const W = 180,
      H = 48;
    ctx.fillStyle = "rgba(255,255,255,0.05)";
    ctx.fillRect(0, 0, W, H);
    for (const [ms, col] of [
      [16.7, "rgba(255,255,255,0.35)"],
      [33.3, "rgba(255,255,255,0.16)"],
    ]) {
      ctx.fillStyle = col;
      ctx.fillRect(0, H - (ms / 60) * H, W, 1);
    }
    for (let i = 0; i < samples.length; i++) {
      const v = samples[(at + i) % samples.length];
      const h = Math.min(1, v / 60) * H;
      ctx.fillStyle = v > 33 ? "#e5484d" : v > 20 ? "#f5a524" : "#46a758";
      ctx.fillRect(i, H - h, 1, h);
    }
  }

  return { begin, update };
}

// Adaptive resolution: when frames run long, step the pixel ratio down; when
// there is headroom again, climb back toward the display's ratio. Hysteresis
// plus a cooldown keep it from oscillating.
export function createDprController({
  renderer,
  maxDpr,
  getPostfx = () => null,
}) {
  let ema = 16.7; // smoothed frame time in ms
  let cooldown = 5; // seconds before the next decision

  function apply(v) {
    renderer.setPixelRatio(v);
    const w = window.innerWidth,
      h = window.innerHeight;
    renderer.setSize(w, h, false);
    getPostfx()?.setSize(w, h);
  }

  function reset() {
    ema = 16.7;
    cooldown = 4;
  }

  function update(dt, enabled) {
    if (!enabled) return;
    ema += (dt * 1000 - ema) * Math.min(1, dt * 4);
    cooldown -= dt;
    if (cooldown > 0) return;
    const cur = renderer.getPixelRatio();
    if (ema > 19 && cur > 0.75) {
      apply(Math.max(0.75, cur - 0.25));
      cooldown = 2.5;
      ema = 16.7;
    } else if (ema < 12.5 && cur < maxDpr) {
      apply(Math.min(maxDpr, cur + 0.25));
      cooldown = 4;
      ema = 16.7;
    }
  }

  return { apply, update, reset };
}
