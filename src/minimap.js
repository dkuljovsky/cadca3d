// Minimap: vector top-down view of the neighbourhood, drawn every frame straight
// from the city data (crisp at any zoom). Uses spatial indexes so only features
// near the player are touched.

import { buildPolyIndex } from "./geo.js";

const ROAD_STYLE = {
  motorway: "#ffd28c",
  trunk: "#ffd28c",
  primary: "#ffd28c",
  motorway_link: "#ffd28c",
  trunk_link: "#ffd28c",
  primary_link: "#ffd28c",
  secondary: "#eccb92",
  tertiary: "#eccb92",
  secondary_link: "#eccb92",
  tertiary_link: "#eccb92",
  residential: "#b6ab9b",
  unclassified: "#b6ab9b",
  living_street: "#bab0a0",
  pedestrian: "#cdc3b2",
  service: "#8f877b",
  footway: "#7e868f",
  path: "#7e868f",
  cycleway: "#7e868f",
  steps: "#7e868f",
  track: "#8a8170",
};

const GREEN_FILL = {
  forest: "#2b4a30",
  scrub: "#33503a",
  farmland: "#4b5138",
  meadow: "#3a573a",
  grass: "#3f6339",
  park: "#3f6339",
  pitch: "#466d3b",
  cemetery: "#3e5a41",
  orchard: "#3d5c37",
  garden: "#3f6339",
};

const CELL = 140; // spatial index cell size (m)
const VIEW_RADIUS = 135; // metres from centre to edge of the minimap

function makeLayer(polys) {
  return {
    idx: buildPolyIndex(polys, CELL),
    seen: new Int32Array(polys.length),
  };
}

export function createMinimap(city, terrain, canvas) {
  canvas = canvas || document.getElementById("minimap");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const SIZE = canvas.width;
  const scale = SIZE / (2 * VIEW_RADIUS);
  const types = city.meta.greenTypes;
  const classes = city.meta.roadClasses;

  const layers = {
    greens: makeLayer(city.greens.map((g) => g.p)),
    waters: makeLayer(city.waters),
    waterLines: makeLayer((city.waterLines || []).map((w) => w.p)),
    buildings: makeLayer(city.buildings.map((b) => b.p)),
    rails: makeLayer(city.rails.map((r) => r.p)),
    roads: makeLayer(city.roads.map((r) => r.p)),
    parkings: makeLayer((city.parkings || []).map((p) => p.p)),
    paved: makeLayer(city.paved || []),
  };

  let stamp = 0;
  function gather(layer, px, pz, out) {
    stamp++;
    out.length = 0;
    const { grid } = layer.idx;
    const lim = VIEW_RADIUS + 30;
    const cx0 = Math.floor((px - lim) / CELL),
      cx1 = Math.floor((px + lim) / CELL);
    const cz0 = Math.floor((pz - lim) / CELL),
      cz1 = Math.floor((pz + lim) / CELL);
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const arr = grid.get(cx + "," + cz);
        if (!arr) continue;
        for (let q = 0; q < arr.length; q++) {
          const i = arr[q];
          if (layer.seen[i] === stamp) continue;
          layer.seen[i] = stamp;
          out.push(i);
        }
      }
    }
    return out;
  }

  function tracePoly(p) {
    const n = p.length / 2 - 1;
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    for (let i = 1; i < n; i++) ctx.lineTo(p[i * 2], p[i * 2 + 1]);
    ctx.closePath();
  }

  function traceLine(p) {
    const n = p.length / 2;
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    for (let i = 1; i < n; i++) ctx.lineTo(p[i * 2], p[i * 2 + 1]);
  }

  // Roads are drawn minor → major so major roads sit on top. Only the ways
  // near the player are gathered each frame, so rank them once and sort the
  // small nearby set instead of scanning every road.
  const roadRank = Uint8Array.from(city.roads, (r) => r.k);
  const scratch = [];

  // Screen-space overlay gradients are independent of the player: build them
  // once instead of allocating two gradient objects every frame.
  const vignette = ctx.createRadialGradient(
    SIZE / 2,
    SIZE / 2,
    SIZE * 0.36,
    SIZE / 2,
    SIZE / 2,
    SIZE * 0.74,
  );
  vignette.addColorStop(0, "rgba(0,0,0,0)");
  vignette.addColorStop(1, "rgba(0,0,0,0.42)");
  const cone = ctx.createRadialGradient(0, 0, 2, 0, 0, 56);
  cone.addColorStop(0, "rgba(255,180,84,0.45)");
  cone.addColorStop(1, "rgba(255,180,84,0)");

  // The map only changes when the player moves or turns; redraw at most at
  // ~12 Hz and skip entirely while standing still.
  const MIN_INTERVAL = 80; // ms
  let lastT = -Infinity,
    lastX = Infinity,
    lastZ = Infinity,
    lastYaw = Infinity;

  function update(px, pz, yaw) {
    const now = performance.now();
    const dx = px - lastX,
      dz = pz - lastZ;
    const moved = dx * dx + dz * dz > 0.09 || Math.abs(yaw - lastYaw) > 0.01;
    if (!moved || now - lastT < MIN_INTERVAL) return;
    lastT = now;
    lastX = px;
    lastZ = pz;
    lastYaw = yaw;

    // ---- static part in world coordinates
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#1f2a2a";
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.setTransform(
      scale,
      0,
      0,
      scale,
      SIZE / 2 - px * scale,
      SIZE / 2 - pz * scale,
    );
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // parks & fields
    gather(layers.greens, px, pz, scratch);
    for (const i of scratch) {
      ctx.fillStyle = GREEN_FILL[types[city.greens[i].k]] || "#33502f";
      tracePoly(city.greens[i].p);
      ctx.fill();
    }

    // water polygons + streams
    gather(layers.waters, px, pz, scratch);
    ctx.fillStyle = "#2e6582";
    for (const i of scratch) {
      tracePoly(city.waters[i]);
      ctx.fill();
    }

    gather(layers.waterLines, px, pz, scratch);
    ctx.strokeStyle = "#2e6582";
    for (const i of scratch) {
      ctx.lineWidth = Math.max(1.2, city.waterLines[i].w);
      traceLine(city.waterLines[i].p);
      ctx.stroke();
    }

    // parking lots (dark asphalt with faint bay lines) & paved squares
    if (city.parkings && city.parkings.length) {
      gather(layers.parkings, px, pz, scratch);
      ctx.fillStyle = "#565b63";
      ctx.strokeStyle = "#7d848e";
      ctx.lineWidth = 0.8;
      for (const i of scratch) {
        tracePoly(city.parkings[i].p);
        ctx.fill();
        ctx.stroke();
      }
    }
    if (city.paved && city.paved.length) {
      gather(layers.paved, px, pz, scratch);
      ctx.fillStyle = "#8f887c";
      for (const i of scratch) {
        tracePoly(city.paved[i]);
        ctx.fill();
      }
    }

    // buildings
    gather(layers.buildings, px, pz, scratch);
    ctx.fillStyle = "#aeb9c4";
    for (const i of scratch) {
      tracePoly(city.buildings[i].p);
      ctx.fill();
    }

    // railways
    gather(layers.rails, px, pz, scratch);
    ctx.strokeStyle = "#70757c";
    ctx.lineWidth = 1.1;
    ctx.setLineDash([3.5, 3]);
    for (const i of scratch) {
      traceLine(city.rails[i].p);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // roads: only the nearby ways, in minor→major order
    gather(layers.roads, px, pz, scratch);
    scratch.sort((a, b) => roadRank[b] - roadRank[a]);
    for (const i of scratch) {
      const r = city.roads[i];
      const cls = classes[r.k];
      let col = ROAD_STYLE[cls.name];
      if (cls.name === "track") {
        // match the 3D surfaces: grade2 gravel, grade3/4 dirt, grade5 soft
        col =
          r.tt === 2
            ? "#a09580"
            : r.tt === 5
              ? "#6f7a52"
              : r.tt >= 3
                ? "#8a7458"
                : "#8a8170";
      }
      if (!col) continue;
      const w = r.w || cls.width;
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(1.6, w);
      traceLine(r.p);
      ctx.stroke();
    }

    // ---- screen-space overlays
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, SIZE, SIZE);

    // player: view cone + arrow (forward is up after rotating by -yaw)
    ctx.save();
    ctx.translate(SIZE / 2, SIZE / 2);
    ctx.rotate(-yaw);

    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 56, -Math.PI / 2 - 0.62, -Math.PI / 2 + 0.62);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#ffb454";
    ctx.strokeStyle = "#1a1206";
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 4);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  return { update };
}
