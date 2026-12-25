// Minimap: vector top-down view of the neighbourhood, drawn every frame straight
// from the city data (crisp at any zoom). Uses spatial indexes so only features
// near the player are touched.

import { buildPolyIndex, pointInPoly, ringArea } from "./geo.js";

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
  pitch: "#4c8f45",
  cemetery: "#3e5a41",
  orchard: "#3d5c37",
  garden: "#3f6339",
  stadium: "#46684a",
  allotments: "#4a6b3c",
  quarry: "#6e6a60",
  landfill: "#5d584c",
};

// Pitch fill by sport/surface, matching the 3D surface colours in
// nature/pitches.js classifyPitch (kept local so the map stays free of
// the Three.js import chain). Untagged large pitches read as soccer.
function pitchFill(g) {
  const sport = String(g.s || "").toLowerCase();
  const surface = String(g.surface || "").toLowerCase();
  if (/tennis/.test(sport) && !/table_tennis/.test(sport))
    return surface.includes("clay") ? "#b06a44"
      : surface.includes("grass") ? "#5d9a52"
      : surface.includes("asphalt") ? "#5a6068"
      : "#38639e"; // hardcourt blue
  if (/basketball|netball/.test(sport))
    return surface.includes("asphalt") ? "#565c63" : "#7a6a58";
  if (/volleyball|beachvolleyball/.test(sport))
    return surface.includes("sand") || /beach/.test(sport) ? "#d9c391" : "#4f8a72";
  if (/soccer|football|futsal/.test(sport))
    return surface.includes("artificial") ? "#41854a" : "#4c9455";
  if (!sport) {
    // untagged: large reads as soccer, small as a generic court (as in 3D)
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < g.p.length; i += 2) {
      minX = Math.min(minX, g.p[i]); maxX = Math.max(maxX, g.p[i]);
      minZ = Math.min(minZ, g.p[i + 1]); maxZ = Math.max(maxZ, g.p[i + 1]);
    }
    if (Math.max(maxX - minX, maxZ - minZ) >= 60)
      return surface.includes("artificial") ? "#41854a" : "#4c9455";
  }
  return surface.includes("asphalt") ? "#5c625f" : "#5f9a72";
}

const CELL = 140; // spatial index cell size (m)
const VIEW_RADIUS = 190; // metres from centre to edge of the minimap

function makeLayer(polys) {
  return {
    idx: buildPolyIndex(polys, CELL),
    seen: new Int32Array(polys.length),
  };
}

export function createMinimap(
  city,
  terrain,
  canvas,
  viewRadius = VIEW_RADIUS,
  { headingUp = false, north = null } = {},
) {
  canvas = canvas || document.getElementById("minimap");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const SIZE = canvas.width;
  const scale = SIZE / (2 * viewRadius);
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
    runningTracks: makeLayer((city.runningTracks || []).map((t) => t.p)),
    swimmingPools: makeLayer((city.swimmingPools || []).map((p) => p.p || p)),
  };

  let stamp = 0;
  function gather(layer, px, pz, out) {
    stamp++;
    out.length = 0;
    const { grid } = layer.idx;
    const lim = viewRadius + 30;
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

  // Grandstands, mirroring nature/stadiums.js isGrandstand: explicit
  // building=grandstand tagging, or a large building inside a stadium /
  // sports-centre polygon (works on data from before the explicit tag).
  const grandstandIdx = new Set();
  {
    const areas = city.stadiumAreas || [];
    city.buildings.forEach((b, i) => {
      if (b.lm && b.lm.t === "grandstand") { grandstandIdx.add(i); return; }
      if (!areas.length || Math.abs(ringArea(b.p)) < 250) return;
      const n = b.p.length / 2 - 1;
      let cx = 0, cz = 0;
      for (let j = 0; j < n; j++) { cx += b.p[j * 2]; cz += b.p[j * 2 + 1]; }
      if (areas.some((a) => pointInPoly(cx / n, cz / n, a.p)))
        grandstandIdx.add(i);
    });
  }

  // Tower markers: hilltop landmarks worth finding on the map.
  // Observation towers (footprints + nodes, deduped like the 3D builder)
  // get a warm diamond; communication towers a small pale dot.
  const towerMarkers = [];
  for (const b of city.buildings) {
    if (!b.lm || b.lm.t !== "observation") continue;
    const n = b.p.length / 2 - 1;
    let cx = 0, cz = 0;
    for (let j = 0; j < n; j++) { cx += b.p[j * 2]; cz += b.p[j * 2 + 1]; }
    towerMarkers.push({ x: cx / n, z: cz / n, obs: true });
  }
  for (const t of city.observationTowers || []) {
    if (towerMarkers.some((m) => Math.hypot(m.x - t.x, m.z - t.z) < 12))
      continue;
    towerMarkers.push({ x: t.x, z: t.z, obs: true });
  }
  for (const t of city.commTowers || [])
    towerMarkers.push({ x: t.x, z: t.z, obs: false });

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
    // Heading-up mode rotates the world so the player's forward is up.
    const rot = headingUp ? yaw : 0;
    const cos = Math.cos(rot), sin = Math.sin(rot);
    ctx.setTransform(
      cos * scale,
      sin * scale,
      -sin * scale,
      cos * scale,
      SIZE / 2 - (px * cos - pz * sin) * scale,
      SIZE / 2 - (px * sin + pz * cos) * scale,
    );
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // parks & fields (pitches drawn after running tracks, below, so a
    // track oval mapped as one polygon doesn't paint over its infield)
    gather(layers.greens, px, pz, scratch);
    const greenIdx = scratch.slice();
    for (const i of greenIdx) {
      const type = types[city.greens[i].k];
      if (type === "pitch") continue;
      ctx.fillStyle = GREEN_FILL[type] || "#33502f";
      tracePoly(city.greens[i].p);
      ctx.fill();
    }

    // clay tracks (tartan, as in 3D) under the pitches they surround;
    // other tracks are not filled (racetrack grounds stay green)
    if (city.runningTracks && city.runningTracks.length) {
      gather(layers.runningTracks, px, pz, scratch);
      ctx.fillStyle = "#9e4d3d";
      for (const i of scratch) {
        if (!String(city.runningTracks[i].surface || "").includes("clay")) continue;
        tracePoly(city.runningTracks[i].p);
        ctx.fill();
      }
    }

    // pitches, coloured by sport/surface like their 3D surfaces
    for (const i of greenIdx) {
      if (types[city.greens[i].k] !== "pitch") continue;
      ctx.fillStyle = pitchFill(city.greens[i]);
      tracePoly(city.greens[i].p);
      ctx.fill();
    }

    // swimming pools (bright pool blue, distinct from river water)
    if (city.swimmingPools && city.swimmingPools.length) {
      gather(layers.swimmingPools, px, pz, scratch);
      ctx.fillStyle = "#4db8db";
      for (const i of scratch) {
        const item = city.swimmingPools[i];
        tracePoly(item.p || item);
        ctx.fill();
      }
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

    // buildings (churches warm stone, grandstands seat-red,
    // observation towers warm timber, rest neutral)
    gather(layers.buildings, px, pz, scratch);
    for (const i of scratch) {
      const b = city.buildings[i];
      const lm = b.lm && b.lm.t;
      ctx.fillStyle =
        lm === "church" || lm === "chapel" || b.k === "church" ? "#c9b8a3"
        : grandstandIdx.has(i) ? "#a85a4e"
        : lm === "observation" ? "#b08968"
        : "#aeb9c4";
      tracePoly(b.p);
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
      ctx.lineWidth = Math.max(1.5 / scale, w);
      traceLine(r.p);
      ctx.stroke();
    }

    // tower markers, screen-constant size at either zoom
    for (const m of towerMarkers) {
      if (Math.abs(m.x - px) > viewRadius + 20 ||
          Math.abs(m.z - pz) > viewRadius + 20) continue;
      const r = (m.obs ? 4.2 : 2.6) / scale;
      ctx.beginPath();
      if (m.obs) {
        ctx.moveTo(m.x, m.z - r);
        ctx.lineTo(m.x + r, m.z);
        ctx.lineTo(m.x, m.z + r);
        ctx.lineTo(m.x - r, m.z);
        ctx.closePath();
        ctx.fillStyle = "#d9a05b";
      } else {
        ctx.arc(m.x, m.z, r, 0, Math.PI * 2);
        ctx.fillStyle = "#9fb4c4";
      }
      ctx.fill();
      ctx.strokeStyle = "rgba(20,16,10,0.75)";
      ctx.lineWidth = 1.1 / scale;
      ctx.stroke();
    }

    // world edge indicator
    if (city.meta.bounds) {
      const b = city.meta.bounds;
      ctx.strokeStyle = "#ffb454";
      ctx.lineWidth = 2.5 / scale;
      ctx.setLineDash([10 / scale, 7 / scale]);
      ctx.strokeRect(b.x0, b.z0, b.x1 - b.x0, b.z1 - b.z0);
      ctx.setLineDash([]);
    }

    // ---- screen-space overlays
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, SIZE, SIZE);

    // player: view cone + arrow (forward points up in heading-up mode,
    // otherwise the arrow rotates while the map stays north-up)
    ctx.save();
    ctx.translate(SIZE / 2, SIZE / 2);
    if (!headingUp) ctx.rotate(-yaw);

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

    // Orbiting north badge: north is world -z, which lands at
    // (sin(yaw), -cos(yaw)) on screen when the map is heading-up.
    if (north) {
      north.style.left = `${50 + 40 * Math.sin(yaw)}%`;
      north.style.top = `${50 - 40 * Math.cos(yaw)}%`;
    }
  }

  return {
    update,
    invalidate: () => { lastX = Infinity; },
  };
}
