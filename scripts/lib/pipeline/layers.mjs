// OSM element -> feature layers: buildings, roads, rails, water, greens, ...
// Split out of fetch-city.mjs; data in, data out (plus memorials.json).

import fs from "node:fs";
import path from "node:path";
import { T_X0, T_X1, T_Z0, T_Z1, OUT_DIR, project, log } from "../config.mjs";
import { simplifyFlat, ringArea, clipFlat, longestEdgeAngle } from "../geo.mjs";
import { LANDUSE_GREEN, LEISURE_GREEN, URBAN_LANDUSE } from "../osm.mjs";
import {
  ROAD_INDEX, LINK_MAP, GREEN_INDEX, WATERWAY_WIDTH, TRACK_GRADES, SURFACE_CODES,
  buildingKind, pickColor, parseLen, buildingHeight, roofInfo, bridgeLayer, PARKING_IGNORED,
} from "../classify.mjs";
import { ringFromWay, ringFromCoords, polylinesFromWay } from "../geometry.mjs";
import { round1 } from "../export.mjs";

export function buildNodeLayers(osm) {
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
    .map((n) => ({ ...nodeAt(n), n: n.name || "", shelter: !!n.shelter, bench: !!n.bench, bin: !!n.bin }))
    .filter(inBounds);
  const fountains = (osm.fountainNodes || [])
    .map((n) => ({ ...nodeAt(n), n: n.name || "" }))
    .filter(inBounds);
  const crossings = (osm.crossingNodes || [])
    .map(nodeAt)
    .filter(inBounds)
    .map(({ x, z }) => [x, z]);
  const shelters = (osm.shelterNodes || [])
    .map((n) => {
      const cap = parseFloat(n.capacity);
      const dir = parseFloat(n.direction);
      const rec = { ...nodeAt(n), t: n.type || "", n: n.name || "" };
      if (Number.isFinite(cap) && cap > 0) rec.cap = cap;
      if (n.operator) rec.op = String(n.operator).slice(0, 32);
      if (n.bench != null) rec.bench = !!n.bench;
      if (n.bin) rec.bin = true;
      if (Number.isFinite(dir)) rec.dir = dir;
      return rec;
    })
    .filter(inBounds);
  const memorials = (osm.memorialNodes || [])
    .map((n) => ({ ...nodeAt(n), n: n.name || "", k: n.kind || "memorial", m: n.memorial || "" }))
    .filter(inBounds);
  const powerPoles = (osm.powerNodes || [])
    .map((n) => {
      const rec = {
        ...nodeAt(n),
        k: n.kind === "tower" ? "tower" : n.kind === "portal" ? "portal" : "pole",
      };
      const h = parseLen(n.height);
      if (h > 0) rec.h = Math.round(h * 10) / 10;
      const circuits = parseInt(n.circuits, 10);
      if (Number.isFinite(circuits) && circuits > 0) rec.c = circuits;
      if (n.design) rec.d = String(n.design).slice(0, 24);
      if (n.material) rec.m = String(n.material).slice(0, 24);
      return rec;
    })
    .filter(inBounds);
  const chimneys = (osm.chimneyNodes || [])
    .map((n) => {
      const p = nodeAt(n);
      const h = parseLen(n.height);
      const d = parseLen(n.diameter);
      return { ...p, h: h > 0 ? Math.round(h * 10) / 10 : 20, d: d > 0 ? Math.round(d * 10) / 10 : null };
    })
    .filter(inBounds);
  const commTowers = (osm.commTowerNodes || [])
    .map((n) => {
      const p = nodeAt(n);
      const h = parseLen(n.height);
      return { ...p, h: h > 0 ? Math.round(h * 10) / 10 : 35, c: n.construction || "" };
    })
    .filter(inBounds);
  const observationTowers = (osm.observationTowerNodes || [])
    .map((n) => {
      const p = nodeAt(n);
      const h = parseLen(n.height);
      return { ...p, h: h > 0 ? Math.round(h * 10) / 10 : 18 };
    })
    .filter(inBounds);
  const huntingStands = (osm.huntingStandNodes || [])
    .map((n) => {
      const p = nodeAt(n);
      const h = parseLen(n.height);
      const dir = parseFloat(n.direction);
      const rec = { ...p, h: h > 0 ? Math.round(h * 10) / 10 : 5 };
      if (Number.isFinite(dir)) rec.dir = dir;
      if (n.type) rec.t = String(n.type).slice(0, 24);
      return rec;
    })
    .filter(inBounds);
  const waysideCrosses = (osm.waysideCrossNodes || [])
    .map((n) => {
      const p = nodeAt(n);
      const h = parseLen(n.height);
      const dir = parseFloat(n.direction);
      const rec = { ...p, h: h > 0 ? Math.round(h * 10) / 10 : 2.6 };
      if (Number.isFinite(dir)) rec.dir = dir;
      if (n.material) rec.m = String(n.material).slice(0, 24);
      return rec;
    })
    .filter(inBounds);
  const furniture = (osm.furnitureNodes || [])
    .map((n) => {
      const p = nodeAt(n);
      const dir = parseFloat(n.direction);
      const cap = parseInt(n.capacity, 10);
      const rec = { ...p, k: n.kind };
      if (n.type) rec.t = String(n.type).slice(0, 24);
      if (Number.isFinite(dir)) rec.dir = dir;
      if (Number.isFinite(cap) && cap > 0) rec.cap = cap;
      return rec;
    })
    .filter(inBounds);
  const waysideShrines = (osm.waysideShrineNodes || [])
    .map((n) => {
      const p = nodeAt(n);
      const h = parseLen(n.height);
      const dir = parseFloat(n.direction);
      const rec = { ...p };
      if (h > 0) rec.h = Math.round(h * 10) / 10;
      if (Number.isFinite(dir)) rec.dir = dir;
      return rec;
    })
    .filter(inBounds);
  // Node-mapped marketplaces get a synthetic 34x22 m stall area.
  const marketplaceAreas = (osm.marketplaceNodes || [])
    .map(nodeAt)
    .filter(inBounds)
    .map(({ x, z }) => [
      x - 17, z - 11, x + 17, z - 11, x + 17, z + 11, x - 17, z + 11,
    ]);
  const firepits = (osm.firepitNodes || [])
    .map((n) => nodeAt(n))
    .filter(inBounds);
  fs.writeFileSync(
    path.join(OUT_DIR, "memorials.json"),
    JSON.stringify(memorials),
  );
  log(`memorials: ${memorials.length} exported -> memorials.json`);
  return { treePoints, fuelStations, trafficSignals, busStops, fountains, crossings, shelters, memorials, powerPoles, chimneys, commTowers, observationTowers, huntingStands, waysideCrosses, waysideShrines, furniture, firepits, marketplaceAreas };
}

export function buildOsmLayers(elements) {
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
  const marketplaces = []; // amenity=marketplace polygons
  const fences = []; // barrier=fence lines
  const powerLines = []; // overhead power lines
  const chimneys = []; // chimney ways (nodes handled in buildNodeLayers)
  const fountainAreas = []; // fountain ways (nodes handled in buildNodeLayers)
  const shrineWays = []; // historic=wayside_shrine outlines -> shrine model at centroid

  // linear features are clipped a little inside the terrain mesh so nothing
  // floats past the edge of the world
  const CLIP = { minX: T_X0 + 10, maxX: T_X1 - 10, minZ: T_Z0 + 10, maxZ: T_Z1 - 10 };

  // helper: generate simplified, clipped, rounded road/rail/stream polylines
  const addLines = (el, list, extra = null, simplifyTol = 0.8) => {
    for (const run of polylinesFromWay(el)) {
      const flat = [];
      const nodeByXY = new Map();
      for (const p of run) {
        const [x, z] = project(p.lat, p.lon);
        flat.push(x, z);
        if (p.id != null) nodeByXY.set(Math.round(x * 10) + "," + Math.round(z * 10), p.id);
      }
      const clipped = clipFlat(flat, CLIP);
      if (!clipped) continue;
      const s = simplifyTol > 0 ? simplifyFlat(clipped, simplifyTol) : clipped;
      if (s.length < 4) continue;
      const rec = { ...extra, p: s.map((v) => Math.round(v * 10) / 10) };
      // Retain source OSM node identity for each retained road vertex.
      // Clipped synthetic endpoints intentionally have no node id.
      if (el.tags?.highway) {
        rec.nd = [];
        for (let i = 0; i + 1 < s.length; i += 2)
          rec.nd.push(nodeByXY.get(Math.round(s[i] * 10) + "," + Math.round(s[i + 1] * 10)) ?? null);
      }
      list.push(rec);
    }
  };

  let skipped = 0;

  for (const el of elements) {
    const t = el.tags;
    if (!t) continue;

    // ---- wayside shrines mapped as outlines: render the shrine model at
    // the centroid instead of a generic building box (small footprints
    // only; a real chapel-sized outline stays a building)
    if (t.historic === "wayside_shrine") {
      const ring = ringFromWay(el);
      if (ring && Math.abs(ringArea(ring)) < 30) {
        let cx = 0, cz = 0;
        const n = ring.length / 2 - 1;
        for (let i = 0; i < n; i++) { cx += ring[i * 2]; cz += ring[i * 2 + 1]; }
        const h = parseLen(t.height);
        const dir = parseFloat(t.direction);
        const rec = { x: round1(cx / n), z: round1(cz / n) };
        if (h > 0) rec.h = Math.round(h * 10) / 10;
        if (Number.isFinite(dir)) rec.dir = dir;
        shrineWays.push(rec);
        continue;
      }
    }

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
            ref: t.ref || "",
            lit: t.lit === "yes" ? 1 : 0,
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
              ref: t.ref || "",
              lit: t.lit === "yes" ? 1 : 0,
            });
        }
      }
      // if it's only a platform (no building), don't fall through to building/road logic except maybe not needed
      if (!t.building || t.building === "no") continue;
    }

    // ---- chimneys (ways; nodes handled separately)
    if (t.man_made === "chimney") {
      const ring = ringFromWay(el);
      if (ring && ring.length >= 6) {
        let sx = 0, sz = 0, n = 0;
        for (let i = 0; i + 1 < ring.length - 2; i += 2) { sx += ring[i]; sz += ring[i + 1]; n++; }
        if (n > 0) {
          const h = parseLen(t.height) || parseLen(t["building:height"]) || 20;
          const d = parseLen(t.diameter) || parseLen(t.width) || null;
          chimneys.push({ x: round1(sx / n), z: round1(sz / n), h: Math.round(h * 10) / 10, d: d ? Math.round(d * 10) / 10 : null });
        }
      } else {
        // line/point fallback
        for (const run of polylinesFromWay(el)) {
          if (!run.length) continue;
          const [x, z] = project(run[0].lat, run[0].lon);
          const h = parseLen(t.height) || parseLen(t["building:height"]) || 20;
          chimneys.push({ x: round1(x), z: round1(z), h: Math.round(h * 10) / 10, d: null });
          break;
        }
      }
      continue;
    }

    // ---- open shelters mapped as polygons (bus shelters, picnic
    // shelters, lean-tos): roof on posts, not a solid building box.
    const shelterType = (t.shelter_type || "").toLowerCase();
    const openShelter =
      (t.amenity === "shelter" || t.building === "shelter" || t.public_transport === "shelter") &&
      ["public_transport", "picnic_shelter", "lean_to", "weather_shelter", ""].includes(shelterType) &&
      t.public_transport !== "waiting_room";
    if (openShelter && (t.building || t.amenity === "shelter")) {
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 0.35);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) >= 3) {
          const top = parseFloat(t.height) || 2.55;
          roofOnly.push({
            p: simp.map((v) => Math.round(v * 10) / 10),
            mh: Math.round(Math.max(2.1, top - 0.2) * 10) / 10,
            h: Math.round(top * 10) / 10,
            roof: roofInfo(t) || { s: "flat" },
            c: 0x8b9094,
            st: shelterType || "public_transport",
          });
          continue;
        }
      }
      if (!t.building) continue;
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
            t.amenity === "car_wash" ? "car_wash" :
            t.shelter_type ||
            (t.railway === "platform" || t.public_transport === "platform"
              ? "platform"
              : t.public_transport
                ? "public_transport"
                : "") ||
            "",
          n: t.name || "",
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
      const denom = (t.denomination || "").toLowerCase();
      // place_of_worship alone is not a church: Kingdom Halls, mosques
      // etc. are plain halls. Only treat as church/chapel when it looks
      // like a traditional church building. Chapel is checked first and
      // "chapel" is not in the church pattern: building=chapel used to
      // match the church regex via the building value itself, so most
      // chapels got a full church tower instead of the small turret.
      const isPlaceOfWorship =
        t.amenity === "place_of_worship" &&
        (t.religion || "christian") === "christian" &&
        !/jehovah|mormon|latter|adventist|baptist|pentecostal/.test(denom);
      const isChapelBuilding =
        t.building === "chapel" ||
        (isPlaceOfWorship && /chapel|kaplnka/.test((name || "").toLowerCase()));
      const isChurchBuilding =
        t.building === "church" ||
        t.building === "cathedral" ||
        (isPlaceOfWorship &&
          /church|cathedral|kostol|chrám/.test((t.building || "") + " " + (name || "").toLowerCase()));
      if (isChapelBuilding) {
        lm = { t: "chapel", n: name };
      } else if (isChurchBuilding) {
        lm = { t: "church", n: name };
      } else if (t.building === "grandstand") {
        lm = { t: "grandstand", n: name };
      } else if (t.amenity === "townhall") {
        lm = { t: "townhall", n: name };
      } else if (
        (t.building === "tower" || t.man_made === "tower") &&
        t["tower:type"] === "observation"
      ) {
        lm = { t: "observation", n: name };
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

    // ---- power lines (overhead)
    if (t.power === "line" || t.power === "minor_line" || t.power === "cable") {
      // power=cable is underground unless explicitly overhead; drawing
      // it as an overhead line puts phantom wires across the city.
      const loc = (t.location || "").toLowerCase();
      if (t.power === "cable" && loc !== "overhead") continue;
      // Voltage may be "110000" or "110000;220000" (multi-circuit).
      const kv = Math.max(
        0,
        ...String(t.voltage || "")
          .split(";")
          .map((v) => parseFloat(v) / 1000)
          .filter((v) => Number.isFinite(v)),
      );
      const circuits = parseInt(t.circuits, 10);
      const extra = {
        k: t.power === "line" ? "line" : t.power === "minor_line" ? "minor" : "cable",
      };
      if (kv > 0) extra.v = kv;
      if (Number.isFinite(circuits) && circuits > 0) extra.c = circuits;
      if (loc) extra.loc = loc;
      // no simplification: keep vertices aligned with pole/tower nodes
      addLines(el, powerLines, extra, 0);
      continue;
    }

    // ---- barriers (fence/wall/hedge/...)
    if (
      t.barrier &&
      /^(fence|wall|hedge|retaining_wall|handrail|guard_rail|chain|cable_barrier|city_wall|ditch)$/.test(
        t.barrier,
      )
    ) {
      const isNoise = t.barrier === "wall" && t.wall === "noise_barrier";
      const defH = isNoise
        ? 5.4 // ~3x a garden wall; motorway noise barriers are 4-6 m
        : t.barrier === "hedge"
          ? 1.4
          : t.barrier === "retaining_wall"
            ? 2.2
            : t.barrier === "wall" || t.barrier === "city_wall"
              ? 1.8
              : t.barrier === "handrail" || t.barrier === "guard_rail"
                ? 0.9
                : t.barrier === "ditch"
                  ? 0.4
                  : 1.5;
      const h = Math.max(0.4, Math.min(isNoise ? 8 : t.barrier === "retaining_wall" ? 6 : 4, parseLen(t.height) || defH));
      const layer = parseInt(t.layer, 10) || 0;
      addLines(el, fences, {
        h: Math.round(h * 10) / 10,
        t: isNoise ? "noise_barrier" : t.barrier,
        // a noise wall on the bridge deck carries layer>=1 (or bridge=yes);
        // one on the ground beside/under it does not. This is what tells
        // the runtime which level to build it at.
        ...(layer !== 0 || t.bridge === "yes" ? { l: Math.max(1, layer) } : {}),
        ...(t.material ? { m: String(t.material).slice(0, 24) } : {}),
      });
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
            paved.push({ p: simp.map((v) => Math.round(v * 10) / 10),
              sf: SURFACE_CODES[(t.surface || "").toLowerCase()] || 0 });
          }
        }
        continue;
      }

      const cls = ROAD_INDEX.has(hw) ? hw : LINK_MAP[hw] ? hw : "residential";
      const width = Math.min(30, parseFloat(t.width) || 0) || null;
      const b = bridgeLayer(t);
      const ow =
        t.oneway === "-1" ? -1
        : t.oneway === "yes" || t.oneway === "1" || t.oneway === "true" ? 1
        : 0;
      const tu = t.tunnel && t.tunnel !== "no" ? 1 : 0;
      const extra = { k: ROAD_INDEX.get(cls), w: width, b, ow };
      // explicit two-way: residential etc. otherwise default to one lane
      if (t.oneway === "no") extra.tw = 1;
      if (tu) extra.tu = 1;
      // tracktype drives the surface (gravel / dirt) the renderer picks
      if (hw === "track" && t.tracktype) {
        const tt = TRACK_GRADES[t.tracktype];
        if (tt) extra.tt = tt;
      }
      // lanes and surface drive width, markings and material in the renderer
      const lanes = parseInt(t.lanes, 10);
      if (lanes > 0 && lanes <= 8) extra.ln = lanes;
      const sf = SURFACE_CODES[(t.surface || "").toLowerCase()];
      if (sf) extra.sf = sf;
      // lit roads get street lamps in the renderer
      if (t.lit === "yes") extra.lt = 1;
      // sidewalks render raised with a curb edge
      if (t.footway === "sidewalk") extra.sw = 1;
      // route ref ties parallel bridge carriageways of the same road together
      if (t.ref) extra.ref = String(t.ref).slice(0, 24);
      addLines(el, roads, extra);
      continue;
    }

    // ---- rail
    if (t.railway) {
      const b = bridgeLayer(t);
      const tu = t.tunnel && t.tunnel !== "no" ? 1 : 0;
      const extra = { b };
      if (tu) extra.tu = 1;
      if (t.electrified && t.electrified !== "no") extra.el = 1;
      addLines(el, rails, extra);
      continue;
    }

    // ---- fountains (ways; nodes handled separately)
    if (t.amenity === "fountain" && !t.building) {
      const ring = ringFromWay(el);
      if (ring && ring.length >= 6) {
        let sx = 0, sz = 0, n = 0;
        for (let i = 0; i + 1 < ring.length - 2; i += 2) { sx += ring[i]; sz += ring[i + 1]; n++; }
        if (n > 0) fountainAreas.push({ x: round1(sx / n), z: round1(sz / n), n: t.name || "" });
      } else {
        for (const run of polylinesFromWay(el)) {
          if (!run.length) continue;
          const [x, z] = project(run[0].lat, run[0].lon);
          fountainAreas.push({ x: round1(x), z: round1(z), n: t.name || "" });
          break;
        }
      }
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

    // ---- marketplaces (stall rows rendered inside)
    if (t.amenity === "marketplace") {
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 0.6);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) > 40)
          marketplaces.push(simp.map((v) => Math.round(v * 10) / 10));
      }
      continue;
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
            surface: t.surface || null,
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
    if (!green && t.natural === "wood") green = "forest";
    if (!green && (t.natural === "scrub" || t.natural === "heath")) green = "scrub";
    if (!green && t.natural === "grassland") green = "grass";

    if (green) {
      const ring = ringFromWay(el);
      if (ring) {
        const isPitch = green === "pitch";
        const simp = simplifyFlat(ring, isPitch ? 0.6 : 1.2);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) > (isPitch ? 60 : 120)) {
          const item = {
            k: GREEN_INDEX.get(green),
            p: simp.map((v) => Math.round(v * 10) / 10),
          };
          if (isPitch && t.sport) item.s = t.sport;
          if (isPitch && t.surface) item.surface = t.surface;
          greens.push(item);
        }
      }
    }
  }

  return { buildings, roads, greens, waters, waterLines, rails, parkings, paved, urban, treeRows, stadiumAreas, runningTracks, swimmingPools, platforms, roofOnly, busStationAreas, marketplaces, fences, powerLines, chimneys, fountainAreas, shrineWays, skipped };
}
