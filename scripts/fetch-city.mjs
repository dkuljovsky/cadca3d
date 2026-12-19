// Builds the Čadca dataset from OpenStreetMap + LiDAR elevation:
//   1. downloads the Žilina-region OSM extract (.pbf) if not cached
//   2. streams it and keeps only the tags/ways we render inside the Čadca bbox
//   3. projects everything to local metres, simplifies and rounds
//   4. samples the ÚGKK SR DMR 5.0 LiDAR terrain (WCS, cached 5 m mosaic)
//   5. writes compact files into public/data/
//
//   npm run fetch
//
// Outputs:
//   public/data/city.json    buildings, roads, water, green areas, rail, meta
//   public/data/terrain.bin  int16 height grid (0.1 m units), little endian


import fs from "node:fs";
import path from "node:path";
import { fromArrayBuffer } from "geotiff";
import { createProfiler } from "./road-profile.mjs";
import {
  NX, NZ, T_X0, T_X1, T_Z0, T_Z1, OUT_DIR, CACHE_DIR, BBOX, CITY_NAME, SPAWN_HINT,
  lat0, lon0, M_PER_DEG_LAT, M_PER_DEG_LON, project, log,
} from "./lib/config.mjs";
import { simplifyFlat, ringArea, clipFlat, longestEdgeAngle } from "./lib/geo.mjs";
import { fetchOsm, LANDUSE_GREEN, LEISURE_GREEN, URBAN_LANDUSE } from "./lib/osm.mjs";
import { latLonToUTM, fetchLidar, makeLidarSampler, sampleGeoTiffToGrid } from "./lib/lidar.mjs";
import {
  ROAD_CLASSES, ROAD_INDEX, LINK_MAP, GREEN_INDEX, GREEN_TYPES, WATERWAY_WIDTH,
  buildingKind, pickColor, parseLen, buildingHeight, roofInfo, bridgeLayer, PARKING_IGNORED,
} from "./lib/classify.mjs";
import { ringFromWay, ringFromCoords, polylinesFromWay } from "./lib/geometry.mjs";
import { ATTRIBUTION, densestCluster, pickSpawn, round1, writeCityJson } from "./lib/export.mjs";

// ---------------------------------------------------------------- main

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const osm = await fetchOsm();
  const lidar = await fetchLidar(T_X0, T_Z0, T_X1, T_Z1);
  const heightAt = makeLidarSampler(lidar);
  log("sources ready");

  // ---- node-derived layers (points of interest, trees, crossings, ...)
  const nodeAt = (n) => {
    const [x, z] = project(n.lat, n.lon);
    return { x: round1(x), z: round1(z) };
  };
  const inBounds = ({ x, z }) => x >= T_X0 && x <= T_X1 && z >= T_Z0 && z <= T_Z1;
  const treePoints = (osm.treeNodes || [])
    .map(nodeAt)
    .filter(inBounds)
    .map(({ x, z }) => [x, z]);
  const fuelStations = (osm.poiNodes || [])
    .map((n) => ({ ...nodeAt(n), n: n.tags.name || "", brand: n.tags.brand || n.tags.operator || "" }))
    .filter(inBounds);
  const trafficSignals = (osm.trafficNodes || [])
    .map((n) => ({ ...nodeAt(n), crossing: !!n.crossing, railway: !!n.railway }))
    .filter(inBounds);
  const busStops = (osm.busStopNodes || [])
    .map((n) => ({ ...nodeAt(n), n: n.name || "", shelter: !!n.shelter, bench: !!n.bench }))
    .filter(inBounds);
  const fountains = (osm.fountainNodes || [])
    .map((n) => ({ ...nodeAt(n), n: n.name || "" }))
    .filter(inBounds);
  const crossings = (osm.crossingNodes || [])
    .map(nodeAt)
    .filter(inBounds)
    .map(({ x, z }) => [x, z]);
  const shelters = (osm.shelterNodes || [])
    .map((n) => ({ ...nodeAt(n), t: n.type || "", n: n.name || "" }))
    .filter(inBounds);
  const memorials = (osm.memorialNodes || [])
    .map((n) => ({ ...nodeAt(n), n: n.name || "", k: n.kind || "memorial", m: n.memorial || "" }))
    .filter(inBounds);
  fs.writeFileSync(
    path.join(OUT_DIR, "memorials.json"),
    JSON.stringify(memorials),
  );
  log(`memorials: ${memorials.length} exported -> memorials.json`);

  const buildings = [];
  const roads = [];
  const greens = [];
  const waters = [];
  const waterLines = [];
  const rails = [];
  const parkings = []; // amenity=parking polygons (surface lots)
  const paved = []; // highway=* + area=yes pedestrian squares / plazas
  const urban = []; // built-up landuse polygons (paved ground around buildings)
  const treeRows = []; // natural=tree_row lines
  const stadiumAreas = []; // leisure=stadium / sports_centre polygons
  const runningTracks = []; // leisure=track (athletics/running track) polygons
  const swimmingPools = []; // leisure=swimming_pool polygons
  const platforms = []; // public_transport/railway platforms (ground surfaces)
  const roofOnly = []; // building=roof structures (roof without walls)
  const busStationAreas = []; // amenity=bus_station ground areas
  const fences = []; // barrier=fence lines

  // ---- terrain grid covering the bbox + margin, aligned with the projected metres
  const x0 = T_X0,
    x1 = T_X1,
    z0 = T_Z0,
    z1 = T_Z1;
  const stepX = (x1 - x0) / (NX - 1);
  const stepZ = (z1 - z0) / (NZ - 1);
  // linear features are clipped a little inside the terrain mesh so nothing
  // floats past the edge of the world
  const CLIP = { minX: x0 + 10, maxX: x1 - 10, minZ: z0 + 10, maxZ: z1 - 10 };

  // helper: generate simplified, clipped, rounded road/rail/stream polylines
  const addLines = (el, list, extra = null) => {
    for (const run of polylinesFromWay(el)) {
      const flat = [];
      for (const p of run) {
        const [x, z] = project(p.lat, p.lon);
        flat.push(x, z);
      }
      const clipped = clipFlat(flat, CLIP);
      if (!clipped) continue;
      const s = simplifyFlat(clipped, 0.8);
      if (s.length < 4) continue;
      list.push({ ...extra, p: s.map((v) => Math.round(v * 10) / 10) });
    }
  };

  let skipped = 0;

  for (const el of osm.elements) {
    const t = el.tags;
    if (!t) continue;

    // ---- platforms (ground surface)
    if (
      (t.public_transport === "platform" ||
        t.railway === "platform" ||
        t.highway === "platform") &&
      t.building !== "roof"
    ) {
      const covered =
        t.covered === "yes" ||
        t.covered === "partial" ||
        t.covered === "roof" ||
        t.shelter === "yes"
          ? 1
          : 0;
      const ph = Math.max(
        0.2,
        Math.min(
          1.2,
          parseFloat(t.height) || (t.railway === "platform" ? 0.55 : 0.25),
        ),
      );
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 0.5);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) > 4) {
          platforms.push({
            p: simp.map((v) => Math.round(v * 10) / 10),
            n: t.name || "",
            train: t.train === "yes" || t.railway === "platform",
            h: Math.round(ph * 100) / 100,
            cv: covered,
          });
        }
      } else {
        // line platform
        for (const run of polylinesFromWay(el)) {
          const flat = [];
          for (const p of run) {
            const [x, z] = project(p.lat, p.lon);
            flat.push(x, z);
          }
          const clipped = clipFlat(flat, CLIP);
          if (!clipped) continue;
          const s = simplifyFlat(clipped, 0.6);
          if (s.length >= 4)
            platforms.push({
              line: s.map((v) => Math.round(v * 10) / 10),
              w: Math.min(8, Math.max(1.5, parseFloat(t.width) || 3.0)),
              n: t.name || "",
              train: t.train === "yes" || t.railway === "platform",
              h: Math.round(ph * 100) / 100,
              cv: covered,
            });
        }
      }
      // if it's only a platform (no building), don't fall through to building/road logic except maybe not needed
      if (!t.building || t.building === "no") continue;
    }

    // ---- buildings
    if (t.building && t.building !== "no") {
      // building=roof: render as roof-only structure (no walls)
      if ((t.building || "").toLowerCase() === "roof") {
        const ring = ringFromWay(el);
        if (!ring) {
          skipped++;
          continue;
        }
        const simp = simplifyFlat(ring, 0.35);
        if (simp.length < 8) {
          skipped++;
          continue;
        }
        const area = Math.abs(ringArea(simp));
        if (area < 6) {
          skipped++;
          continue;
        }
        const minH = parseFloat(t.min_height) || parseFloat(t.height) || 3.0;
        const h = parseFloat(t.height) || minH + 0.5;
        const roofH = Math.max(0.3, h - minH);
        roofOnly.push({
          p: simp.map((v) => Math.round(v * 10) / 10),
          mh: Math.round(minH * 10) / 10,
          h: Math.round((minH + roofH) * 10) / 10,
          roof: roofInfo(t) || { s: "flat" },
          c: 0x9a9994,
          st:
            t.shelter_type ||
            (t.public_transport ? "public_transport" : "") ||
            "",
        });
        continue;
      }

      const ring = ringFromWay(el);
      if (!ring) {
        skipped++;
        continue;
      }
      const simp = simplifyFlat(ring, 0.35);
      if (simp.length < 8) {
        skipped++;
        continue;
      }
      const area = Math.abs(ringArea(simp));
      if (area < 6) {
        skipped++;
        continue;
      }
      const holes = [];
      if (el.holes && el.holes.length) {
        for (const hg of el.holes) {
          const hr = ringFromCoords(hg);
          if (!hr) continue;
          const hs = simplifyFlat(hr, 0.35);
          if (hs.length >= 8 && Math.abs(ringArea(hs)) > 2)
            holes.push(hs.map((v) => Math.round(v * 10) / 10));
        }
      }

      const kind = buildingKind(t);
      const h = buildingHeight(t, kind);
      const minH = parseFloat(t.min_height) || 0;
      const seed = (el.id * 2654435761) >>> 0;
      const col = pickColor(kind, seed);

      // Notable landmarks get a name + type so the renderer can give them a
      // distinctive silhouette (spire, tower, cupola) instead of a plain box.
      let lm = null;
      const name = t.name || t["name:sk"] || null;
      if (t.building === "church") {
        lm = { t: "church", n: name };
      } else if (t.building === "chapel") {
        lm = { t: "chapel", n: name };
      } else if (t.amenity === "townhall") {
        lm = { t: "townhall", n: name };
      } else if (t.man_made === "tower" || t.building === "tower") {
        lm = { t: "tower", n: name };
      } else if (
        t.amenity === "community_centre" ||
        t.amenity === "arts_centre" ||
        t.amenity === "theatre" ||
        t.amenity === "cinema"
      ) {
        lm = { t: "cultural", n: name };
      } else if (
        t.historic &&
        t.historic !== "wayside_shrine" &&
        t.historic !== "yes"
      ) {
        lm = { t: "historic", n: name };
      } else if (
        t.building === "hospital" ||
        t.amenity === "hospital" ||
        t.healthcare === "hospital"
      ) {
        lm = { t: "hospital", n: name || "Nemocnica" };
      }

      // Signature buildings (hand-picked) that deserve a distinct silhouette.
      let hAdj = h;
      if (!lm) {
        let cx = 0,
          cz = 0;
        const nn = Math.max(1, simp.length / 2 - 1);
        for (let i = 0; i < nn; i++) {
          cx += simp[i * 2];
          cz += simp[i * 2 + 1];
        }
        cx /= nn;
        cz /= nn;
        // Dom kultúry Čadca ("Kysucká hviezda") - cultural centre at Matičné námestie.
        if (Math.hypot(cx - -828, cz - 157) < 40) {
          lm = { t: "cultural", n: name || "Dom kultúry" };
          hAdj = Math.max(hAdj, 13.5);
        }
      }

      const rec = {
        h: Math.round(hAdj * 10) / 10,
        mh: minH,
        c: col,
        k: kind,
        p: simp.map((v) => Math.round(v * 10) / 10),
      };
      if (holes.length) rec.holes = holes;
      if (lm) rec.lm = lm;
      if (kind === "shelter") {
        const st = (t.shelter_type || "").toLowerCase();
        if (
          st === "public_transport" ||
          t.public_transport === "shelter" ||
          t.public_transport === "waiting_room"
        )
          rec.st = "pt";
        else if (st) rec.st = st.slice(0, 24);
      }
      const roof = roofInfo(t);
      if (roof) rec.roof = roof;
      buildings.push(rec);
      continue;
    }

    // ---- barriers (fence/wall/hedge/...)
    if (
      t.barrier &&
      /^(fence|wall|hedge|retaining_wall|handrail|guard_rail|chain|cable_barrier|city_wall|ditch)$/.test(
        t.barrier,
      )
    ) {
      const defH =
        t.barrier === "hedge"
          ? 1.4
          : t.barrier === "retaining_wall"
            ? 1.2
            : t.barrier === "wall" || t.barrier === "city_wall"
              ? 1.8
              : t.barrier === "handrail" || t.barrier === "guard_rail"
                ? 0.9
                : t.barrier === "ditch"
                  ? 0.4
                  : 1.5;
      const h = Math.max(0.4, Math.min(4, parseLen(t.height) || defH));
      addLines(el, fences, { h: Math.round(h * 10) / 10, t: t.barrier });
      continue;
    }

    // ---- roads
    if (t.highway) {
      const hw = t.highway;
      if (
        hw === "proposed" ||
        hw === "construction" ||
        hw === "platform" ||
        hw === "raceway" ||
        hw === "bus_guideway"
      )
        continue;

      // pedestrian squares / plazas mapped as areas: filled paved polygons
      // instead of a ribbon following the outline
      if (t.area === "yes") {
        const ring = ringFromWay(el);
        if (ring) {
          const simp = simplifyFlat(ring, 0.6);
          if (simp.length >= 8 && Math.abs(ringArea(simp)) > 25) {
            paved.push(simp.map((v) => Math.round(v * 10) / 10));
          }
        }
        continue;
      }

      const cls = ROAD_INDEX.has(hw) ? hw : LINK_MAP[hw] ? hw : "residential";
      const width = Math.min(30, parseFloat(t.width) || 0) || null;
      const b = bridgeLayer(t);
      const ow =
        t.oneway === "yes" ||
        t.oneway === "1" ||
        t.oneway === "true" ||
        t.oneway === "-1"
          ? 1
          : 0;
      const tu = t.tunnel && t.tunnel !== "no" ? 1 : 0;
      const extra = { k: ROAD_INDEX.get(cls), w: width, b, ow };
      if (tu) extra.tu = 1;
      addLines(el, roads, extra);
      continue;
    }

    // ---- rail
    if (t.railway) {
      const b = bridgeLayer(t);
      const tu = t.tunnel && t.tunnel !== "no" ? 1 : 0;
      const extra = { b };
      if (tu) extra.tu = 1;
      addLines(el, rails, extra);
      continue;
    }

    // ---- bus/station ground (asphalt)
    if (
      t.amenity === "bus_station" ||
      (t.public_transport === "station" && !t.building)
    ) {
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 0.6);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) > 20) {
          busStationAreas.push(simp.map((v) => Math.round(v * 10) / 10));
        }
      }
      if (t.amenity === "bus_station") continue;
      // public_transport=station may have other tags; continue if no building
      if (!t.building || t.building === "no") continue;
    }

    // ---- parking lots (surface areas)
    if (t.amenity === "parking") {
      if (PARKING_IGNORED.test(t.parking || "")) continue;
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 0.5);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) >= 35) {
          parkings.push({
            p: simp.map((v) => Math.round(v * 10) / 10),
            a: longestEdgeAngle(simp),
          });
        }
      }
      continue;
    }

    // ---- tree rows
    if (t.natural === "tree_row") {
      addLines(el, treeRows, {});
      continue;
    }

    // ---- water polygons
    if (
      t.natural === "water" ||
      t.waterway === "riverbank" ||
      t.landuse === "reservoir"
    ) {
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 0.8);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) > 40) {
          waters.push(simp.map((v) => Math.round(v * 10) / 10));
        }
      }
      continue;
    }

    // ---- water centre lines (streams, rivers, canals)
    if (t.waterway && WATERWAY_WIDTH[t.waterway]) {
      const isCulvert =
        t.tunnel === "culvert" ||
        t.tunnel === "yes" ||
        t.culvert === "yes" ||
        t.covered === "yes";
      if (isCulvert) continue;
      const w = WATERWAY_WIDTH[t.waterway];
      for (const run of polylinesFromWay(el)) {
        const flat = [];
        for (const p of run) {
          const [x, z] = project(p.lat, p.lon);
          flat.push(x, z);
        }
        const clipped = clipFlat(flat, CLIP);
        if (!clipped) continue;
        const s = simplifyFlat(clipped, 1.2);
        if (s.length >= 4)
          waterLines.push({ w, p: s.map((v) => Math.round(v * 10) / 10) });
      }
      continue;
    }

    // ---- swimming pools
    if (t.leisure === "swimming_pool") {
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 0.5);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) > 4) {
          swimmingPools.push({ p: simp.map((v) => Math.round(v * 10) / 10) });
        }
      }
      continue;
    }

    // ---- running tracks (athletics)
    if (t.leisure === "track") {
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 1.0);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) > 30) {
          runningTracks.push({
            p: simp.map((v) => Math.round(v * 10) / 10),
            sport: t.sport || null,
          });
        }
      }
      continue;
    }

    // ---- stadiums / sports centres
    if (t.leisure === "stadium" || t.leisure === "sports_centre") {
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 1.2);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) > 120) {
          const poly = simp.map((v) => Math.round(v * 10) / 10);
          stadiumAreas.push({
            p: poly,
            name: t.name || null,
            sport: t.sport || null,
          });
          // also ensure it's present as a green surface
          if (GREEN_INDEX.has("stadium"))
            greens.push({ k: GREEN_INDEX.get("stadium"), p: poly });
        }
      }
      continue;
    }

    // ---- built-up / urban ground
    if (
      (t.landuse && URBAN_LANDUSE.has(t.landuse)) ||
      ((t.amenity === "hospital" ||
        t.amenity === "clinic" ||
        t.amenity === "university" ||
        t.amenity === "school") &&
        !t.building)
    ) {
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 1.2);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) > 150) {
          urban.push(simp.map((v) => Math.round(v * 10) / 10));
        }
      }
      continue;
    }

    // ---- green areas
    let green = null;
    if (t.landuse && LANDUSE_GREEN[t.landuse]) green = LANDUSE_GREEN[t.landuse];
    if (!green && t.leisure && LEISURE_GREEN[t.leisure])
      green = LEISURE_GREEN[t.leisure];
    if (
      !green &&
      (t.natural === "wood" || t.natural === "scrub" || t.natural === "heath")
    )
      green = "forest";
    if (!green && t.natural === "grassland") green = "grass";

    if (green) {
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 1.2);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) > 120) {
          greens.push({
            k: GREEN_INDEX.get(green),
            p: simp.map((v) => Math.round(v * 10) / 10),
          });
        }
      }
    }
  }

  const bridgeWays =
    roads.filter((r) => r.b > 0).length + rails.filter((r) => r.b > 0).length;
  log(
    `buildings ${buildings.length} (skipped ${skipped}), roads ${roads.length}, green ${greens.length}, water ${waters.length}+${waterLines.length} lines, rail ${rails.length}`,
  );
  const urbanArea = urban.reduce((a, p) => a + Math.abs(ringArea(p)), 0);
  log(
    `parkings ${parkings.length}, paved areas ${paved.length}, urban areas ${urban.length} (${(urbanArea / 1e6).toFixed(2)} km²), bridge ways ${bridgeWays}`,
  );

  const grid = new Float32Array(NX * NZ);
  let minH = Infinity,
    maxH = -Infinity;
  for (let j = 0; j < NZ; j++) {
    const z = z0 + j * stepZ;
    const lat = lat0 - z / M_PER_DEG_LAT;
    for (let i = 0; i < NX; i++) {
      const x = x0 + i * stepX;
      const lon = lon0 + x / M_PER_DEG_LON;
      const e = heightAt(lat, lon);
      grid[j * NX + i] = e;
      if (e < minH) minH = e;
      if (e > maxH) maxH = e;
    }
  }
  log(
    `terrain grid ${NX}×${NZ} from DMR 5.0 (${stepX.toFixed(1)}×${stepZ.toFixed(1)} m), elevation ${minH.toFixed(0)}–${maxH.toFixed(0)} m`,
  );

  // ---- synthetic landmarks missing from OSM footprints (keep small & explicit)
  {
    const addSynthetic = (rec, nearX, nearZ, nearR = 60) => {
      const exists = buildings.some((b) => {
        if (!b.lm || b.lm.t !== rec.lm.t) return false;
        const p = b.p;
        let cx = 0,
          cz = 0;
        const n = p.length / 2 - 1;
        for (let i = 0; i < n; i++) {
          cx += p[i * 2];
          cz += p[i * 2 + 1];
        }
        cx /= Math.max(1, n);
        cz /= Math.max(1, n);
        return Math.hypot(cx - nearX, cz - nearZ) < nearR;
      });
      if (!exists) buildings.push(rec);
    };
    const box = (cx, cz, hw, hd) =>
      [
        cx - hw,
        cz - hd,
        cx + hw,
        cz - hd,
        cx + hw,
        cz + hd,
        cx - hw,
        cz + hd,
        cx - hw,
        cz - hd,
      ].map((v) => Math.round(v * 10) / 10);
  }

  // ---- sculpt the height grid before baking:
  //   1. water: rivers/streams get real channels carved below the banks, so they
  //      read as recessed water instead of blue paint lying on the ground
  //   2. roads & rails: their beds are graded to the local centreline elevation
  //      (cut uphill, fill downhill) so draped ribbons never sink under terrain
  const sculptStats = (() => {
    const orig = new Float32Array(grid);
    const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
    const smooth = (t) => {
      t = clamp(t, 0, 1);
      return t * t * (3 - 2 * t);
    };
    const sampleOrig = (x, z) => {
      const fx = clamp((x - x0) / stepX, 0, NX - 1.001),
        fz = clamp((z - z0) / stepZ, 0, NZ - 1.001);
      const ix = fx | 0,
        iz = fz | 0,
        tx = fx - ix,
        tz = fz - iz;
      const i = iz * NX + ix;
      const a = orig[i],
        b = orig[i + 1],
        c = orig[i + NX],
        d = orig[i + NX + 1];
      return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
    };
    const segDist2 = (px, pz, ax, az, bx, bz) => {
      const dx = bx - ax,
        dz = bz - az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + dx * t - px,
        ez = az + dz * t - pz;
      return ex * ex + ez * ez;
    };

    // -- 1. graded road/rail beds
    const gradeInf = new Float32Array(grid.length);
    const gradeScore = new Float32Array(grid.length);
    const gradeY = new Float32Array(grid.length);
    const gradeLine = (p, width, bed, prof = null) => {
      const hw = width / 2;
      const blend = Math.max(6, hw);
      const reach = hw + blend;
      const put = (sx, sz, arc) => {
        // smooth design profile when given (see road-profile.mjs), raw LiDAR otherwise
        const y = (prof ? prof(arc) : sampleOrig(sx, sz)) - bed;
        const i0 = Math.max(0, Math.floor((sx - reach - x0) / stepX));
        const i1 = Math.min(NX - 1, Math.ceil((sx + reach - x0) / stepX));
        const j0 = Math.max(0, Math.floor((sz - reach - z0) / stepZ));
        const j1 = Math.min(NZ - 1, Math.ceil((sz + reach - z0) / stepZ));
        for (let j = j0; j <= j1; j++) {
          const nz = z0 + j * stepZ;
          for (let i = i0; i <= i1; i++) {
            const nx = x0 + i * stepX;
            const d = Math.hypot(nx - sx, nz - sz);
            if (d > reach) continue;
            const inf = d <= hw ? 1 : smooth(1 - (d - hw) / blend);
            if (inf <= 0) continue;
            const key = j * NX + i;
            const score = inf - d * 1e-4;
            if (score > gradeScore[key]) {
              gradeScore[key] = score;
              gradeInf[key] = inf;
              gradeY[key] = y;
            }
          }
        }
      };
      const n = p.length / 2;
      let arc = 0;
      for (let s = 0; s < n - 1; s++) {
        const ax = p[s * 2],
          az = p[s * 2 + 1],
          bx = p[s * 2 + 2],
          bz = p[s * 2 + 3];
        const segLen = Math.hypot(bx - ax, bz - az);
        const steps = Math.max(1, Math.ceil(segLen / 3));
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          put(ax + (bx - ax) * t, az + (bz - az) * t, arc + segLen * t);
        }
        arc += segLen;
      }
    };
    // Smooth vertical profiles: roads/rails no longer copy every LiDAR bump, and passing
    // under a bridge they run straight through instead of climbing the DTM's interpolated fill.
    const NON_PROFILED = new Set([9, 10, 11, 12, 13, 14]); // pedestrian, footway, path, cycleway, steps, track keep raw terrain
    // Low-pass radius of the design grade, and the disc radius used to pin way
    // ends: big roads are smoothed hard and pinned to a wide terrain average so
    // neighbouring ways agree; small roads stay close to the ground.
    const profileRadius = (k) =>
      [0, 1, 15, 16].includes(k) ? 120 : [2, 3, 17, 18].includes(k) ? 80 : 40;
    const profileTarget = (k) =>
      [0, 1, 15, 16].includes(k) ? 250 : [2, 3, 17, 18].includes(k) ? 120 : 30;
    const bridgeFootprints = [
      ...roads
        .filter((r) => r.b > 0 && !r.tu)
        .map((r) => ({
          p: r.p,
          halfW: Math.min(30, r.w || ROAD_CLASSES[r.k][1]) / 2,
        })),
      ...rails
        .filter((r) => r.b > 0 && !r.tu)
        .map((r) => ({ p: r.p, halfW: 2.5 })),
    ];
    const profiler = createProfiler({ sampleOrig, bridges: bridgeFootprints });
    for (const r of roads) {
      if (r.b > 0 || r.tu) continue; // bridges/tunnels must not shape surface terrain
      const cls = ROAD_CLASSES[r.k];
      const prof = NON_PROFILED.has(r.k)
        ? null
        : profiler.profile(r.p, profileRadius(r.k), profileTarget(r.k));
      gradeLine(r.p, Math.min(30, r.w || cls[1]), 0.3, prof);
    }
    for (const r of rails) {
      if (r.b > 0 || r.tu) continue;
      gradeLine(r.p, 3.2, 0.1, profiler.profile(r.p, 80, 150));
    }
    // -- 2. water channels
    const waterLow = new Float32Array(grid.length);
    const lower = (key, v) => {
      if (v > waterLow[key]) waterLow[key] = v;
    };

    // streams / rivers mapped as centre lines
    const inRing = (x, z, p) => {
      let inside = false;
      for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
        const xi = p[i],
          zi = p[i + 1],
          xj = p[j],
          zj = p[j + 1];
        if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi)
          inside = !inside;
      }
      return inside;
    };
    for (const wl of waterLines) {
      const p = wl.p;
      const halfW = Math.max(1.3, wl.w) / 2;
      // Bed slightly below water surface (water surface is rendered ~0.35m above
      // the carved bed). Keep this shallow so rivers read as water, not canyons.
      const depth = clamp(0.55 + wl.w * 0.05, 0.65, 1.25);
      const full = halfW + 1.0,
        reach = halfW + 10;
      let minX = Infinity,
        maxX = -Infinity,
        minZ = Infinity,
        maxZ = -Infinity;
      for (let i = 0; i < p.length; i += 2) {
        minX = Math.min(minX, p[i]);
        maxX = Math.max(maxX, p[i]);
        minZ = Math.min(minZ, p[i + 1]);
        maxZ = Math.max(maxZ, p[i + 1]);
      }
      const i0 = Math.max(0, Math.floor((minX - reach - x0) / stepX));
      const i1 = Math.min(NX - 1, Math.ceil((maxX + reach - x0) / stepX));
      const j0 = Math.max(0, Math.floor((minZ - reach - z0) / stepZ));
      const j1 = Math.min(NZ - 1, Math.ceil((maxZ + reach - z0) / stepZ));
      for (let j = j0; j <= j1; j++) {
        const nz = z0 + j * stepZ;
        for (let i = i0; i <= i1; i++) {
          const nx = x0 + i * stepX;
          let d2 = Infinity;
          for (let s = 0; s < p.length - 2; s += 2) {
            const dd = segDist2(nx, nz, p[s], p[s + 1], p[s + 2], p[s + 3]);
            if (dd < d2) d2 = dd;
          }
          const d = Math.sqrt(d2);
          if (d >= reach) continue;
          // Flat-bottom channel so the water surface sits level across the river.
          const f = d <= full ? 1 : smooth(1 - (d - full) / (reach - full));
          lower(j * NX + i, depth * f);
        }
      }
    }

    // rivers / ponds mapped as polygons
    for (const ring of waters) {
      const area = Math.abs(ringArea(ring));
      const depth = clamp(0.85 + Math.sqrt(area) * 0.003, 0.9, 1.4);
      const feather = 12;
      let minX = Infinity,
        maxX = -Infinity,
        minZ = Infinity,
        maxZ = -Infinity;
      for (let i = 0; i < ring.length; i += 2) {
        minX = Math.min(minX, ring[i]);
        maxX = Math.max(maxX, ring[i]);
        minZ = Math.min(minZ, ring[i + 1]);
        maxZ = Math.max(maxZ, ring[i + 1]);
      }
      const i0 = Math.max(0, Math.floor((minX - feather - x0) / stepX));
      const i1 = Math.min(NX - 1, Math.ceil((maxX + feather - x0) / stepX));
      const j0 = Math.max(0, Math.floor((minZ - feather - z0) / stepZ));
      const j1 = Math.min(NZ - 1, Math.ceil((maxZ + feather - z0) / stepZ));
      const m = ring.length;
      for (let j = j0; j <= j1; j++) {
        const nz = z0 + j * stepZ;
        for (let i = i0; i <= i1; i++) {
          const nx = x0 + i * stepX;
          let d2 = Infinity;
          for (let s = 0; s < m; s += 2) {
            const dd = segDist2(
              nx,
              nz,
              ring[s],
              ring[s + 1],
              ring[(s + 2) % m],
              ring[(s + 3) % m],
            );
            if (dd < d2) d2 = dd;
          }
          const d = Math.sqrt(d2);
          const inside = inRing(nx, nz, ring);
          let fac = 0;
          // Flat-bottom bed so the water surface reads level across the river.
          // Banks feather smoothly to avoid a hard cliff.
          if (inside) fac = 1.0;
          else if (d < feather) fac = 0.5 * (1 - smooth(d / feather));
          if (fac > 0) lower(j * NX + i, depth * fac);
        }
      }
    }

    // -- 3. apply: water channels first, then graded road/rail corridors on top
    //    so roads stay level across streams (culvert-like) instead of dipping in
    let graded = 0,
      carved = 0,
      deepest = 0;
    for (let i = 0; i < grid.length; i++) {
      let v = orig[i];
      if (waterLow[i] > 0) {
        v -= waterLow[i];
        carved++;
        if (waterLow[i] > deepest) deepest = waterLow[i];
      }
      if (gradeInf[i] > 0) {
        v = orig[i] + (gradeY[i] - orig[i]) * gradeInf[i];
        graded++;
      }
      grid[i] = v;
    }
    return { graded, carved, deepest: +deepest.toFixed(2) };
  })();
  minH = Infinity;
  maxH = -Infinity;
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] < minH) minH = grid[i];
    if (grid[i] > maxH) maxH = grid[i];
  }
  log(
    `sculpted terrain: ${sculptStats.graded} graded road nodes, ${sculptStats.carved} carved channel nodes (up to ${sculptStats.deepest} m deep); final elevation ${minH.toFixed(0)}–${maxH.toFixed(0)} m`,
  );

  const scale = 0.1;
  const ints = new Int16Array(grid.length);
  for (let i = 0; i < grid.length; i++)
    ints[i] = Math.round((grid[i] - minH) / scale);
  fs.writeFileSync(
    path.join(OUT_DIR, "terrain.bin"),
    Buffer.from(ints.buffer, ints.byteOffset, ints.byteLength),
  );

  // ---- full city dataset: meta (projection, terrain grid, class tables) plus
  // every feature layer, so the runtime needs nothing but these static files.
  const spawnHint = SPAWN_HINT
    ? project(SPAWN_HINT.lat, SPAWN_HINT.lon)
    : densestCluster(buildings);
  const lookAt = spawnHint.map(round1);
  const spawn = pickSpawn(roads, buildings, spawnHint);
  writeCityJson(OUT_DIR, {
    meta: {
      name: CITY_NAME,
      generated: new Date().toISOString(),
      origin: { lat: lat0, lon: lon0 },
      bbox: BBOX,
      bounds: { x0: T_X0, z0: T_Z0, x1: T_X1, z1: T_Z1 },
      spawn,
      lookAt,
      terrain: { nx: NX, nz: NZ, x0, z0, stepX, stepZ, base: minH, scale },
      roadClasses: ROAD_CLASSES.map(([name, width, y]) => ({ name, width, y })),
      greenTypes: GREEN_TYPES,
      attribution: ATTRIBUTION,
    },
    buildings,
    roads,
    greens,
    waters,
    waterLines,
    rails,
    parkings,
    paved,
    urban,
    treePoints,
    treeRows,
    fuelStations,
    trafficSignals,
    busStops,
    fountains,
    crossings,
    shelters,
    platforms,
    roofOnly,
    busStationAreas,
    fences,
    stadiumAreas,
    runningTracks,
    swimmingPools,
    memorials,
  });
  log(
    `city.json: ${buildings.length} buildings, ${roads.length} roads, ${rails.length} rails, ` +
    `${greens.length} greens, ${waters.length}+${waterLines.length} water, ${parkings.length} parkings, ` +
    `${treePoints.length} tree points, ${fences.length} fences; spawn ${spawn.join(", ")}`,
  );

  // ---- optional canopy height model (CHM = DSM - DTM) for lidar tree heights
  // Provide either:
  //  - .cache/dsm-mosaic.bin + .cache/dsm-mosaic.json (same format as DMR mosaic), or
  //  - .cache/dsm.tif / .cache/dsm.tiff (GeoTIFF DSM/DMP; EPSG:3046 or WGS84)
  // Then re-run fetch. CHM is sampled on the same grid as terrain.bin and written as chm.bin (float32 meters).
  const chm = new Float32Array(NX * NZ);
  let chmFilled = 0;
  const dsmBin = path.join(CACHE_DIR, "dsm-mosaic.bin");
  const dsmMetaPath = path.join(CACHE_DIR, "dsm-mosaic.json");
  const dsmTif = [
    path.join(CACHE_DIR, "dsm.tif"),
    path.join(CACHE_DIR, "dsm.tiff"),
    path.join(CACHE_DIR, "dmp.tif"),
    path.join(CACHE_DIR, "dmp.tiff"),
  ].find((p) => fs.existsSync(p));
  let dsm = null;
  let dsmGrid = null;
  if (fs.existsSync(dsmMetaPath) && fs.existsSync(dsmBin)) {
    try {
      const m = JSON.parse(fs.readFileSync(dsmMetaPath, "utf8"));
      if (m.w > 0 && m.h > 0 && fs.statSync(dsmBin).size === m.w * m.h * 4) {
        const raw = fs.readFileSync(dsmBin);
        dsm = {
          data: new Float32Array(
            raw.buffer,
            raw.byteOffset,
            raw.byteLength / 4,
          ),
          ...m,
        };
        log(`chm: using cached DSM mosaic ${m.w}×${m.h}`);
      }
    } catch (e) {
      log(`chm: DSM cache read failed: ${e.message}`);
    }
  } else if (dsmTif) {
    try {
      log(`chm: sampling DSM GeoTIFF ${path.basename(dsmTif)}...`);
      dsmGrid = await sampleGeoTiffToGrid(dsmTif, NX, NZ, x0, z0, stepX, stepZ);
    } catch (e) {
      log(`chm: DSM GeoTIFF read failed: ${e.message}`);
    }
  }
  if (dsm || dsmGrid) {
    const dsmH = dsm ? makeLidarSampler(dsm) : null;
    for (let j = 0; j < NZ; j++) {
      const z = z0 + j * stepZ;
      const lat = lat0 - z / M_PER_DEG_LAT;
      for (let i = 0; i < NX; i++) {
        const x = x0 + i * stepX;
        const lon = lon0 + x / M_PER_DEG_LON;
        const ground = grid[j * NX + i]; // final sculpted ground elevation (m)
        const surface = dsmGrid ? dsmGrid[j * NX + i] : dsmH(lat, lon);
        if (!Number.isFinite(surface)) continue;
        const h = surface - ground;
        if (Number.isFinite(h) && h > 0.5 && h < 60) {
          chm[j * NX + i] = h;
          chmFilled++;
        }
      }
    }
    fs.writeFileSync(
      path.join(OUT_DIR, "chm.bin"),
      Buffer.from(chm.buffer, chm.byteOffset, chm.byteLength),
    );
    log(
      `chm: wrote ${NX}×${NZ} canopy-height grid (${chmFilled} cells > 0.5m) -> chm.bin`,
    );
  } else {
    log(
      "chm: no DSM source found (.cache/dsm.tif or .cache/dsm-mosaic.bin+json). Trees will use procedural heights until a DSM/DMP source is provided.",
    );
  }

  // ---- optional land-cover import (Copernicus/WorldCover-style RGB GeoTIFF)
  // Drop a classified RGB GeoTIFF (e.g. coverage.tiff) in .cache/ to bake green coverage.
  // Writes public/data/lcm.bin (Uint8, NX*NZ) with classes: 0 none,1 forest,2 grass,3 scrub,4 farmland.
  const lcmPath = [
    path.join(CACHE_DIR, "coverage.tiff"),
    path.join(CACHE_DIR, "coverage.tif"),
    path.join(CACHE_DIR, "lcm.tif"),
    path.join(CACHE_DIR, "lcm.tiff"),
  ].find((p) => fs.existsSync(p));
  if (lcmPath) {
    try {
      log(`lcm: reading ${path.basename(lcmPath)}...`);
      const raw = fs.readFileSync(lcmPath);
      const tiff = await fromArrayBuffer(
        raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
      );
      const image = await tiff.getImage();
      const width = image.getWidth();
      const height = image.getHeight();
      const bbox = image.getBoundingBox();
      const samples = image.getSamplesPerPixel();
      const rasters = await image.readRasters({ interleave: true });
      // geotiff may return a single interleaved typed array, or an array of bands.
      const raster =
        ArrayBuffer.isView(rasters) ||
        (rasters &&
          typeof rasters.length === "number" &&
          typeof rasters[0] === "number")
          ? rasters
          : Array.isArray(rasters) &&
              rasters.length === 1 &&
              ArrayBuffer.isView(rasters[0])
            ? rasters[0]
            : null;
      if (!raster)
        throw new Error(
          `unexpected raster format (samples=${samples}, type=${Object.prototype.toString.call(rasters)})`,
        );
      const isProjected = Math.abs(bbox[0]) > 1000 || Math.abs(bbox[2]) > 1000;
      const isLonLat =
        !isProjected && Math.abs(bbox[0]) <= 180 && Math.abs(bbox[2]) <= 180;
      const classOf = (r, g, b) => {
        if (r < 40 && g > 60 && g < 150 && b < 40) return 1; // forest (dark green)
        if (r > 220 && g > 220 && b < 140) return 2; // grass (yellow-green)
        if (r > 200 && g > 130 && g < 220 && b > 10 && b < 100) return 3; // scrub/orange
        if (r > 180 && g > 110 && g < 200 && b > 180) return 4; // farmland/cropland (pink)
        return 0;
      };
      const lcm = new Uint8Array(NX * NZ);
      let filled = 0;
      const classCounts = [0, 0, 0, 0, 0];
      for (let j = 0; j < NZ; j++) {
        const z = z0 + j * stepZ;
        const lat = lat0 - z / M_PER_DEG_LAT;
        for (let i = 0; i < NX; i++) {
          const x = x0 + i * stepX;
          const lon = lon0 + x / M_PER_DEG_LON;
          let sx, sy;
          if (isProjected) {
            const [E, N] = latLonToUTM(lat, lon);
            sx = ((E - bbox[0]) / (bbox[2] - bbox[0])) * width;
            sy = ((bbox[3] - N) / (bbox[3] - bbox[1])) * height;
          } else if (isLonLat) {
            sx = ((lon - bbox[0]) / (bbox[2] - bbox[0])) * width;
            sy = ((bbox[3] - lat) / (bbox[3] - bbox[1])) * height;
          } else {
            continue;
          }
          if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
          const px = Math.min(width - 1, Math.floor(sx));
          const py = Math.min(height - 1, Math.floor(sy));
          const idx = (py * width + px) * samples;
          const c = classOf(raster[idx], raster[idx + 1], raster[idx + 2]);
          lcm[j * NX + i] = c;
          if (c) {
            filled++;
            classCounts[c]++;
          }
        }
      }
      fs.writeFileSync(
        path.join(OUT_DIR, "lcm.bin"),
        Buffer.from(lcm.buffer, lcm.byteOffset, lcm.byteLength),
      );
      log(
        `lcm: wrote ${NX}×${NZ} land-cover grid (${filled} green cells; forest=${classCounts[1]} grass=${classCounts[2]} scrub=${classCounts[3]} farmland=${classCounts[4]}) -> lcm.bin`,
      );
    } catch (e) {
      log(`lcm: failed: ${e.message}`);
    }
  } else {
    log("lcm: no land-cover GeoTIFF found in .cache (coverage.tiff/lcm.tif).");
  }

  log(`wrote terrain outputs in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
