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
import { fileURLToPath } from "node:url";
import { fromArrayBuffer } from "geotiff";
import parseOSM from "osm-pbf-parser";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, "../public/data");
const CACHE_DIR = path.resolve(__dirname, "../.cache");
const PBF_FILE = path.join(CACHE_DIR, "zilinsky.osm.pbf");
const PBF_URL = "https://download.openstreetmap.fr/extracts/europe/slovakia/zilinsky-latest.osm.pbf";

// Čadca, Slovakia — administrative bounds from Nominatim (~13.4 × 12.3 km).
const BBOX = { minLat: 49.3807, maxLat: 49.5016, minLon: 18.7130, maxLon: 18.8833 };
const CITY_NAME = "Čadca";
// Where the player starts (Námestie slobody, the main square). If null, the
// densest cluster of buildings is used instead.
const SPAWN_HINT = { lat: 49.4373, lon: 18.7888 };

const R_EARTH = 6378137;
const lat0 = (BBOX.minLat + BBOX.maxLat) / 2;
const lon0 = (BBOX.minLon + BBOX.maxLon) / 2;
const M_PER_DEG_LAT = (Math.PI / 180) * R_EARTH;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((lat0 * Math.PI) / 180);

const project = (lat, lon) => [
  (lon - lon0) * M_PER_DEG_LON,
  -(lat - lat0) * M_PER_DEG_LAT,
];

// Terrain grid: bbox + 300 m margin, sampled on a 1024² grid (~12.6 × 13.7 m).
// The margin keeps the horizon filled out around the playable bbox.
const MARGIN = 300;
const NX = 1024, NZ = 1024;
const T_X0 = (BBOX.minLon - lon0) * M_PER_DEG_LON - MARGIN;
const T_X1 = (BBOX.maxLon - lon0) * M_PER_DEG_LON + MARGIN;
const T_Z0 = -(BBOX.maxLat - lat0) * M_PER_DEG_LAT - MARGIN;
const T_Z1 = -(BBOX.minLat - lat0) * M_PER_DEG_LAT + MARGIN;

// ---------------------------------------------------------------- helpers

const log = (...a) => console.log(`[fetch]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Ramer–Douglas–Peucker on a flat [x0,z0,x1,z1,...] array (endpoints are kept).
function simplifyFlat(flat, tol) {
  const n = flat.length / 2;
  if (n < 3) return flat;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const tol2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const ax = flat[a * 2], az = flat[a * 2 + 1];
    const bx = flat[b * 2], bz = flat[b * 2 + 1];
    const dx = bx - ax, dz = bz - az;
    const len2 = dx * dx + dz * dz || 1e-9;
    let best = -1, bestD = tol2;
    for (let i = a + 1; i < b; i++) {
      const px = flat[i * 2], pz = flat[i * 2 + 1];
      let t = ((px - ax) * dx + (pz - az) * dz) / len2;
      t = Math.max(0, Math.min(1, t));
      const qx = ax + t * dx, qz = az + t * dz;
      const d = (px - qx) ** 2 + (pz - qz) ** 2;
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(flat[i * 2], flat[i * 2 + 1]);
  return out;
}

function ringArea(flat) {
  let a = 0;
  const n = flat.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    a += flat[j * 2] * flat[i * 2 + 1] - flat[i * 2] * flat[j * 2 + 1];
  }
  return a / 2;
}

function pointInPolyFlat(x, y, flat) {
  let inside = false;
  const n = flat.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = flat[i * 2], yi = flat[i * 2 + 1];
    const xj = flat[j * 2], yj = flat[j * 2 + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-12) + xi) inside = !inside;
  }
  return inside;
}

// ---------------------------------------------------------------- OSM source (PBF)

// Bump when `wantsWay` or the parsed element shape changes so the cached
// parsed extract (.cache/cadca-osm.json) is rebuilt from the PBF.
const CACHE_V = 25;

const LANDUSE_GREEN = {
  forest: "forest", grass: "grass", village_green: "grass", recreation_ground: "grass",
  meadow: "meadow", cemetery: "cemetery", orchard: "orchard", vineyard: "orchard",
  allotments: "orchard", farmland: "farmland", grassland: "grass", flowerbed: "garden",
  greenfield: "grass", landfill: "landfill",
};
const LEISURE_GREEN = { park: "park", garden: "garden", pitch: "pitch", playground: "park", common: "grass", dog_park: "park", stadium: "stadium", sports_centre: "stadium" };
// Built-up land uses: paved / hard-surfaced town ground (OSM landuse as the
// reference for where streets, yards and parking sit between buildings).
const URBAN_LANDUSE = new Set([
  "residential", "commercial", "retail", "industrial", "railway", "construction",
  "education", "religious", "military", "garages", "brownfield", "institutional",
]);

function wantsWay(t) {
  if (t.building && t.building !== "no") return true;
  if (t.highway) return true;
  if (t.amenity === "parking" || t.amenity === "hospital" || t.amenity === "clinic" || t.amenity === "university" || t.amenity === "school" || t.amenity === "bus_station") return true;
  if (t.natural === "water" || t.natural === "wood" || t.natural === "scrub" || t.natural === "heath" || t.natural === "grassland" || t.natural === "tree_row") return true;
  if (t.waterway) return true;
  if (t.landuse && (LANDUSE_GREEN[t.landuse] || URBAN_LANDUSE.has(t.landuse))) return true;
  if (t.leisure && (LEISURE_GREEN[t.leisure] || t.leisure === "swimming_pool" || t.leisure === "track")) return true;
  if (t.railway && /^(rail|light_rail|tram)$/.test(t.railway)) return true;
  if (t.railway === "platform" || t.public_transport === "platform" || t.highway === "platform") return true;
  if (t.public_transport === "station") return true;
  if (t.aeroway === "runway") return true;
  if (t.barrier && /^(fence|wall|hedge|retaining_wall|handrail|guard_rail|chain|cable_barrier|city_wall|ditch)$/.test(t.barrier)) return true;
  return false;
}

async function ensurePbf() {
  if (fs.existsSync(PBF_FILE) && fs.statSync(PBF_FILE).size > 10e6) return;
  log("OSM extract missing — downloading Žilina region (63 MB) …");
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(process.execPath, [path.join(__dirname, "download-pbf.mjs"), PBF_URL, PBF_FILE], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("PBF download failed");
}

function parsePbf() {
  const N_MIN_LAT = BBOX.minLat - 0.05, N_MAX_LAT = BBOX.maxLat + 0.05;
  const N_MIN_LON = BBOX.minLon - 0.07, N_MAX_LON = BBOX.maxLon + 0.07;

  return new Promise((resolve, reject) => {
    const nodes = new Map();
    const rawWays = [];
    const allWayRefs = new Map(); // id -> refs (for relation member resolution)
    const buildingRelations = [];
    const greenRelations = [];
    const treeNodes = [];
    const poiNodes = [];
    const trafficNodes = [];
    const busStopNodes = [];
    const fountainNodes = [];
    const crossingNodes = [];
    const shelterNodes = [];
    const memorialNodes = [];
    const stream = fs.createReadStream(PBF_FILE).pipe(parseOSM());
    stream.on("data", (items) => {
      for (const it of items) {
        if (it.type === "node") {
          if (it.lat >= N_MIN_LAT && it.lat <= N_MAX_LAT && it.lon >= N_MIN_LON && it.lon <= N_MAX_LON) {
            nodes.set(it.id, [it.lat, it.lon]);
            if (it.tags && it.tags.natural === "tree") {
              treeNodes.push({ lat: it.lat, lon: it.lon });
            }
            if (it.tags && it.tags.amenity === "fuel") {
              poiNodes.push({ lat: it.lat, lon: it.lon, tags: it.tags });
            }
            if (it.tags && (it.tags.highway === "traffic_signals" || it.tags.crossing === "traffic_signals")) {
              trafficNodes.push({ lat: it.lat, lon: it.lon, crossing: it.tags.crossing === "traffic_signals", railway: it.tags.railway || null });
            }
            if (it.tags && (it.tags.highway === "bus_stop" || (it.tags.public_transport === "platform" && it.tags.bus === "yes"))) {
              busStopNodes.push({ lat: it.lat, lon: it.lon, name: it.tags.name || "", shelter: it.tags.shelter === "yes", bench: it.tags.bench === "yes" });
            }
            if (it.tags && it.tags.amenity === "fountain") {
              fountainNodes.push({ lat: it.lat, lon: it.lon, name: it.tags.name || "" });
            }
            if (it.tags && (it.tags.highway === "crossing" || it.tags.crossing)) {
              const t2 = it.tags;
              const markings = (t2["crossing:markings"] || "").toLowerCase();
              const ref = (t2.crossing_ref || "").toLowerCase();
              const isZebra = markings.includes("zebra") || ref === "zebra" || (t2.crossing || "").toLowerCase() === "zebra";
              if (isZebra) crossingNodes.push({ lat: it.lat, lon: it.lon });
            }
            if (it.tags && it.tags.amenity === "shelter" && !it.tags.building) {
              shelterNodes.push({ lat: it.lat, lon: it.lon, type: it.tags.shelter_type || "", name: it.tags.name || "" });
            }
            if (it.tags && (it.tags.historic === "memorial" || it.tags.historic === "monument")) {
              memorialNodes.push({ lat: it.lat, lon: it.lon, name: it.tags.name || "", kind: it.tags.historic, memorial: it.tags.memorial || "" });
            }
          }
        } else if (it.type === "way") {
          // keep refs for any way that touches bbox (needed for relation assembly)
          let any = false;
          for (const ref of it.refs) if (nodes.has(ref)) { any = true; break; }
          if (!any) continue;
          allWayRefs.set(it.id, it.refs);
          if (it.tags && wantsWay(it.tags)) rawWays.push(it);
        } else if (it.type === "relation") {
          const t = it.tags;
          if (!t) continue;
          // Support building multipolygons (common for hospitals/complex buildings)
          if ((t.type === "multipolygon" || t.type === "boundary") && t.building && t.building !== "no") {
            buildingRelations.push(it);
          } else if ((t.type === "multipolygon" || t.type === "boundary") && (
            (t.landuse && (LANDUSE_GREEN[t.landuse] || URBAN_LANDUSE.has(t.landuse))) ||
            (t.leisure && (LEISURE_GREEN[t.leisure] || t.leisure === "swimming_pool" || t.leisure === "track")) ||
            t.amenity === "bus_station" || t.amenity === "parking" ||
            t.public_transport === "station" ||
            t.natural === "water" || t.natural === "wood" || t.natural === "scrub" || t.natural === "heath" || t.natural === "grassland"
          )) {
            greenRelations.push(it);
          }
        }
      }
    });
    stream.on("end", () => {
      const elements = [];
      const geomFromRefs = (refs) => {
        const geometry = [];
        for (const ref of refs) {
          const n = nodes.get(ref);
          if (n) geometry.push({ lat: n[0], lon: n[1] });
          else geometry.push(null);
        }
        return geometry;
      };

      const emittedBuildingIds = new Set();
      for (const w of rawWays) {
        elements.push({ type: "way", id: w.id, tags: w.tags, geometry: geomFromRefs(w.refs) });
        if (w.tags && w.tags.building && w.tags.building !== "no") emittedBuildingIds.add(w.id);
      }

      // Assemble building multipolygon relations into one or more outer rings.
      let relRings = 0;
      const stitch = (parts) => {
        const rings = [];
        const remaining = parts.map((p) => p.slice());
        while (remaining.length) {
          let ring = remaining.shift().slice();
          let changed = true;
          while (changed) {
            changed = false;
            const head = ring[0], tail = ring[ring.length - 1];
            if (head === tail) break;
            for (let i = 0; i < remaining.length; i++) {
              const p = remaining[i];
              const pHead = p[0], pTail = p[p.length - 1];
              if (pHead === tail) { ring = ring.concat(p.slice(1)); remaining.splice(i, 1); changed = true; break; }
              if (pTail === tail) { ring = ring.concat(p.slice(0, -1).reverse()); remaining.splice(i, 1); changed = true; break; }
              if (pTail === head) { ring = p.slice(0, -1).concat(ring); remaining.splice(i, 1); changed = true; break; }
              if (pHead === head) { ring = p.slice(1).reverse().concat(ring); remaining.splice(i, 1); changed = true; break; }
            }
          }
          if (ring.length >= 4) rings.push(ring);
        }
        return rings;
      };
      for (const rel of buildingRelations) {
        const outerRefs = [];
        const innerRefs = [];
        let duplicate = false;
        for (const m of (rel.members || [])) {
          if (m.type !== "way") continue;
          const memberId = m.ref ?? m.id;
          const isInner = m.role === "inner";
          // Only treat outer members as duplicates; an inner member can legitimately
          // be a standalone tagged way (e.g. grass island) without invalidating the relation.
          if (!isInner && emittedBuildingIds.has(memberId)) { duplicate = true; break; }
          const refs = allWayRefs.get(memberId);
          if (!refs || refs.length < 2) continue;
          if (isInner) innerRefs.push(refs.slice());
          else outerRefs.push(refs.slice()); // outer or empty role
        }
        if (duplicate) continue;
        const outers = stitch(outerRefs);
        const inners = stitch(innerRefs).map((ringRefs) => geomFromRefs(ringRefs)).filter((g) => g.some((p) => p));
        for (const ringRefs of outers) {
          const geometry = geomFromRefs(ringRefs);
          if (!geometry.some((p) => p)) continue;
          const el = { type: "way", id: rel.id, tags: rel.tags, geometry, relation: true };
          if (inners.length) {
            // assign inner rings whose centroid falls inside this outer ring
            const outerFlat = [];
            for (const p of geometry) { if (p) outerFlat.push(p.lon, p.lat); }
            const holes = [];
            for (const innerGeom of inners) {
              let cx = 0, cy = 0, n = 0;
              for (const p of innerGeom) { if (p) { cx += p.lon; cy += p.lat; n++; } }
              if (n && pointInPolyFlat(cx / n, cy / n, outerFlat)) holes.push(innerGeom);
            }
            if (holes.length) el.holes = holes;
          }
          elements.push(el);
          relRings++;
        }
      }

      // Assemble landuse/leisure/water/station multipolygon relations (e.g. landfills, bus stations).
      let greenRelRings = 0;
      const emittedWayIds = new Set(rawWays.map((w) => w.id));
      for (const rel of greenRelations) {
        const tRel = rel.tags || {};
        const allowDuplicateMembers = tRel.amenity === "bus_station" || tRel.public_transport === "station";
        const outerRefs = [];
        let duplicate = false;
        for (const m of (rel.members || [])) {
          if (m.type !== "way") continue;
          const memberId = m.ref ?? m.id;
          const isInner = m.role === "inner";
          // Only treat outer members as duplicates; an inner member can legitimately
          // be a standalone tagged way (e.g. grass island) without invalidating the relation.
          if (!isInner && !allowDuplicateMembers && emittedWayIds.has(memberId)) { duplicate = true; break; }
          const refs = allWayRefs.get(memberId);
          if (!refs || refs.length < 2) continue;
          if (isInner) continue;
          outerRefs.push(refs.slice());
        }
        if (duplicate) continue;
        const outers = stitch(outerRefs);
        for (const ringRefs of outers) {
          const geometry = geomFromRefs(ringRefs);
          if (!geometry.some((p) => p)) continue;
          elements.push({ type: "way", id: rel.id, tags: rel.tags, geometry, relation: true });
          greenRelRings++;
        }
      }

      log(`pbf: ${nodes.size} nodes in bbox, ${rawWays.length} tagged ways in region, ${elements.length} elements touch the bbox (${relRings} building relation rings), ${treeNodes.length} tree nodes, ${poiNodes.length} fuel nodes, ${trafficNodes.length} traffic signals, ${busStopNodes.length} bus stops, ${fountainNodes.length} fountains, ${crossingNodes.length} zebra crossings, ${shelterNodes.length} shelters, ${memorialNodes.length} memorials`);
      resolve({ elements, treeNodes, poiNodes, trafficNodes, busStopNodes, fountainNodes, crossingNodes, shelterNodes, memorialNodes });
    });
    stream.on("error", reject);
  });
}

async function fetchOsm() {
  await ensurePbf();
  const cacheFile = path.join(CACHE_DIR, "cadca-osm.json");
  if (fs.existsSync(cacheFile)) {
    const cached = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    if (cached.v === CACHE_V && cached.elements && cached.elements.length > 100) {
      log(`using cached parsed extract (${cached.elements.length} ways, ${(cached.treeNodes || []).length} tree nodes)`);
      return cached;
    }
    log("parsed extract is outdated (cache version) — re-reading PBF");
  }
  const json = await parsePbf();
  json.v = CACHE_V;
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(json));
  log(`parsed & cached extract (${json.elements.length} ways, ${(json.treeNodes || []).length} tree nodes)`);
  return json;
}

// ---------------------------------------------------------------- LiDAR terrain

// ÚGKK SR DMR 5.0 — 1 m digital terrain model (first ALS cycle), CC BY 4.0.
// Served by the national INSPIRE WCS (GeoServer coverage el__EL.GridCoverage)
// in ETRS89-TM34 (EPSG:3046) with ellipsoidal heights. `scaleFactor=0.2`
// resamples it to 5 m server-side, so the whole 13.4 × 14.5 km map is a single
// request, cached as a raw float32 mosaic for offline re-bakes.
const WCS_URL =
  "https://inspirews.skgeodesy.sk/geoserver/el/ows?service=WCS&version=2.0.1&request=GetCoverage&coverageId=el__EL.GridCoverage&format=image/tiff";
const LIDAR_SF = 0.2; // WCS scale factor: 1 m native → 5 m output
const LIDAR_SRC = "ÚGKK SR DMR 5.0 (CC BY 4.0)";
const LIDAR_BIN = path.join(CACHE_DIR, "dmr5-mosaic.bin");
const LIDAR_META = path.join(CACHE_DIR, "dmr5-mosaic.json");
const LIDAR_MIN = -200, LIDAR_MAX = 4000; // plausible ellipsoidal heights (m)
// ETRS89 ellipsoidal heights → Bpv normal heights: subtract the quasigeoid
// height (~EGM2008) at the map centre (49.44°N, 18.80°E). Local agreement is
// sub-decimetre across the bbox and reproduces the 373–910 m altitude range.
const QUASIGEOID_M = 42.64;

// Transverse Mercator on GRS80 / ETRS89-TM34 (UTM zone 34N, central meridian 21°E).
function latLonToUTM(latDeg, lonDeg) {
  const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, cm = (21 * Math.PI) / 180;
  const e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const phi = (latDeg * Math.PI) / 180, dl = (lonDeg * Math.PI) / 180 - cm;
  const sp = Math.sin(phi), cp = Math.cos(phi), tp = Math.tan(phi);
  const Nrad = a / Math.sqrt(1 - e2 * sp * sp);
  const T = tp * tp, C = ep2 * cp * cp, A = cp * dl;
  const e4 = e2 * e2, e6 = e4 * e2;
  const M = a * ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * phi
    - ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * phi)
    + ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * phi)
    - ((35 * e6) / 3072) * Math.sin(6 * phi));
  const E = 500000 + k0 * Nrad * (A + ((1 - T + C) * A ** 3) / 6
    + ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120);
  const N = k0 * (M + Nrad * tp * (A * A / 2
    + ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24
    + ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720));
  return [E, N];
}

// Fill NoData pixels (the DMR covers Slovak territory, so the extreme
// north-west corner crosses into Czechia). The hole is up to ~3 km wide, so
// nearest-neighbour BFS would propagate edge values unchanged and meet in a
// cliff ridge inside the hole. Instead, solve a smooth interpolation: build a
// block-averaged pyramid until the hole is only a few pixels wide, smooth it
// there, then pour the result back down level by level while keeping every
// original LiDAR pixel fixed. No seam against any other elevation source.
function fillLidarNoData(data, w, h) {
  const n = w * h;
  const known = new Uint8Array(n);
  let filled = 0;
  for (let i = 0; i < n; i++) {
    const v = data[i];
    if (Number.isFinite(v) && v > LIDAR_MIN && v < LIDAR_MAX) known[i] = 1;
    else { data[i] = 0; filled++; }
  }
  if (!filled) return;

  const levels = [{ w, h, v: data, k: known }];
  for (;;) {
    const L = levels[levels.length - 1];
    if (L.w <= 4 || L.h <= 4) break;
    const cw = (L.w + 1) >> 1, ch = (L.h + 1) >> 1;
    const v = new Float32Array(cw * ch), k = new Uint8Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      let sum = 0, cnt = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const fx = x * 2 + dx, fy = y * 2 + dy;
        if (fx >= L.w || fy >= L.h) continue;
        const j = fy * L.w + fx;
        if (L.k[j]) { sum += L.v[j]; cnt++; }
      }
      const i = y * cw + x;
      if (cnt) { v[i] = sum / cnt; k[i] = 1; }
    }
    levels.push({ w: cw, h: ch, v, k });
  }

  // In-place Gauss–Seidel relaxation of unknown cells toward the average of
  // their four neighbours; known cells never move.
  const relax = (L, passes) => {
    const { w: lw, h: lh, v, k } = L;
    for (let p = 0; p < passes; p++) {
      for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
        const i = y * lw + x;
        if (k[i]) continue;
        let sum = 0, cnt = 0;
        if (x > 0) { sum += v[i - 1]; cnt++; }
        if (x < lw - 1) { sum += v[i + 1]; cnt++; }
        if (y > 0) { sum += v[i - lw]; cnt++; }
        if (y < lh - 1) { sum += v[i + lw]; cnt++; }
        if (cnt) v[i] = sum / cnt;
      }
    }
  };
  const upsample = (C, x, y) => {
    const cx = Math.min(C.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5));
    const cy = Math.min(C.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
    const x0 = Math.floor(cx), y0 = Math.floor(cy);
    const x1 = Math.min(C.w - 1, x0 + 1), y1 = Math.min(C.h - 1, y0 + 1);
    const fx = cx - x0, fy = cy - y0;
    return (C.v[y0 * C.w + x0] * (1 - fx) + C.v[y0 * C.w + x1] * fx) * (1 - fy)
      + (C.v[y1 * C.w + x0] * (1 - fx) + C.v[y1 * C.w + x1] * fx) * fy;
  };

  const top = levels.length - 1;
  relax(levels[top], 200);
  for (let l = top - 1; l >= 0; l--) {
    const L = levels[l], C = levels[l + 1];
    for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) {
      const i = y * L.w + x;
      if (!L.k[i]) L.v[i] = upsample(C, x, y);
    }
    relax(L, l === 0 ? 80 : 12);
  }
  log(`  lidar: filled ${filled} nodata pixels (outside Slovak territory)`);
}

async function fetchLidar(x0, z0, x1, z1) {
  // WCS request extent = UTM bounding box of the four terrain-grid corners + pad
  let eMin = Infinity, eMax = -Infinity, nMin = Infinity, nMax = -Infinity;
  for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) {
    const lat = lat0 - z / M_PER_DEG_LAT, lon = lon0 + x / M_PER_DEG_LON;
    const [E, N] = latLonToUTM(lat, lon);
    if (E < eMin) eMin = E; if (E > eMax) eMax = E;
    if (N < nMin) nMin = N; if (N > nMax) nMax = N;
  }
  const PAD = 60;
  const E0 = Math.floor((eMin - PAD) / 10) * 10, E1 = Math.ceil((eMax + PAD) / 10) * 10;
  const N0 = Math.floor((nMin - PAD) / 10) * 10, N1 = Math.ceil((nMax + PAD) / 10) * 10;

  let meta = null;
  if (fs.existsSync(LIDAR_META) && fs.existsSync(LIDAR_BIN)) {
    try {
      const m = JSON.parse(fs.readFileSync(LIDAR_META, "utf8"));
      if (m.w > 0 && m.h > 0 && m.source === LIDAR_SRC && m.scaleFactor === LIDAR_SF
        && m.req && m.req.E0 === E0 && m.req.E1 === E1 && m.req.N0 === N0 && m.req.N1 === N1
        && fs.statSync(LIDAR_BIN).size === m.w * m.h * 4) meta = m;
    } catch { meta = null; }
  }
  if (meta) {
    log(`lidar: using cached DMR 5.0 mosaic ${meta.w}×${meta.h} @ ${(1 / LIDAR_SF).toFixed(0)} m`);
    const raw = fs.readFileSync(LIDAR_BIN);
    let data;
    if (raw.byteOffset % 4 === 0) data = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
    else { data = new Float32Array(raw.byteLength / 4); Buffer.from(data.buffer).set(raw); }
    return { data, w: meta.w, h: meta.h, bbox: meta.bbox };
  }

  const url = `${WCS_URL}&subset=E(${E0},${E1})&subset=N(${N0},${N1})&scaleFactor=${LIDAR_SF}`;
  log(`lidar: requesting DMR 5.0 (${E1 - E0}×${N1 - N0} m @ ${(1 / LIDAR_SF).toFixed(0)} m, ~30 MB) …`);
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const t0 = Date.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(480_000) });
      const buf = Buffer.from(await res.arrayBuffer());
      if (!res.ok) throw new Error(`HTTP ${res.status} ${buf.toString("utf8").replace(/\s+/g, " ").slice(0, 120)}`);
      if (buf.length < 1000 || buf[0] !== 0x4d || buf[1] !== 0x4d) throw new Error(`not a TIFF (${buf.length} bytes)`);
      const tiff = await fromArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      const img = await tiff.getImage();
      const w = img.getWidth(), h = img.getHeight();
      const bbox = (await img.getBoundingBox()).map(Number);
      const raster = await img.readRasters();
      const src = raster[0];
      const data = new Float32Array(w * h);
      for (let i = 0; i < data.length; i++) data[i] = src[i];
      fillLidarNoData(data, w, h);
      meta = {
        source: LIDAR_SRC, scaleFactor: LIDAR_SF, w, h, bbox,
        req: { E0, E1, N0, N1 },
        vertical: "ellipsoidal ETRS89 heights (m); subtract QUASIGEOID_M for Bpv",
        fetched: new Date().toISOString(),
      };
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(LIDAR_BIN, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
      fs.writeFileSync(LIDAR_META, JSON.stringify(meta));
      log(`lidar: got ${w}×${h} mosaic (${(buf.length / 1e6).toFixed(1)} MB) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      return { data, w, h, bbox };
    } catch (e) {
      lastErr = e;
      log(`  lidar attempt ${attempt} failed: ${e.message} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      if (attempt < 4) await sleep(4000 * attempt);
    }
  }
  throw new Error(`LiDAR (DMR 5.0) download failed: ${lastErr && lastErr.message}`);
}

function makeLidarSampler(lidar) {
  const { data, w, h, bbox } = lidar;
  const px = (bbox[2] - bbox[0]) / w, py = (bbox[3] - bbox[1]) / h;
  const maxX = w - 1, maxY = h - 1;
  return (lat, lon) => {
    const [E, N] = latLonToUTM(lat, lon);
    let cx = (E - bbox[0]) / px - 0.5;
    let cy = (bbox[3] - N) / py - 0.5;
    if (cx < 0) cx = 0; else if (cx > maxX) cx = maxX;
    if (cy < 0) cy = 0; else if (cy > maxY) cy = maxY;
    const ix = Math.floor(cx), iy = Math.floor(cy);
    const jx = ix < maxX ? ix + 1 : ix, jy = iy < maxY ? iy + 1 : iy;
    const fx = cx - ix, fy = cy - iy;
    const r0 = iy * w, r1 = jy * w;
    const a = data[r0 + ix], b = data[r0 + jx], c = data[r1 + ix], d = data[r1 + jx];
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy - QUASIGEOID_M;
  };
}

async function sampleGeoTiffToGrid(filePath, gridW, gridH, x0, z0, stepX, stepZ) {
  const raw = fs.readFileSync(filePath);
  const tiff = await fromArrayBuffer(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const image = await tiff.getImage();
  const width = image.getWidth();
  const height = image.getHeight();
  const bbox = image.getBoundingBox(); // [minX,minY,maxX,maxY]
  const noData = image.getGDALNoData();
  log(`dsm: GeoTIFF ${width}×${height}, bbox=[${bbox.map((v)=>v.toFixed(1)).join(", ")}], nodata=${noData}`);
  const [raster] = await image.readRasters({ interleave: true });
  const isProjected = Math.abs(bbox[0]) > 1000 || Math.abs(bbox[2]) > 1000; // meters (e.g. EPSG:3046)
  const isLonLat = !isProjected && Math.abs(bbox[0]) <= 180 && Math.abs(bbox[2]) <= 180;
  const out = new Float32Array(gridW * gridH);
  out.fill(NaN);
  let filled = 0;
  for (let j = 0; j < gridH; j++) {
    const z = z0 + j * stepZ;
    const lat = lat0 - z / M_PER_DEG_LAT;
    for (let i = 0; i < gridW; i++) {
      const x = x0 + i * stepX;
      const lon = lon0 + x / M_PER_DEG_LON;
      let sx, sy;
      if (isProjected) {
        const [E, N] = latLonToUTM(lat, lon);
        sx = (E - bbox[0]) / (bbox[2] - bbox[0]) * width;
        sy = (bbox[3] - N) / (bbox[3] - bbox[1]) * height;
      } else if (isLonLat) {
        sx = (lon - bbox[0]) / (bbox[2] - bbox[0]) * width;
        sy = (bbox[3] - lat) / (bbox[3] - bbox[1]) * height;
      } else {
        continue;
      }
      if (sx < 0 || sy < 0 || sx > width - 1 || sy > height - 1) continue;
      const ix = Math.floor(sx), iy = Math.floor(sy);
      const jx = Math.min(width - 1, ix + 1), jy = Math.min(height - 1, iy + 1);
      const fx = sx - ix, fy = sy - iy;
      const v00 = raster[iy * width + ix];
      const v10 = raster[iy * width + jx];
      const v01 = raster[jy * width + ix];
      const v11 = raster[jy * width + jx];
      const vals = [v00, v10, v01, v11];
      if (vals.some((v) => v == null || !Number.isFinite(v) || (noData != null && Math.abs(v - noData) < 0.01) || v < LIDAR_MIN || v > LIDAR_MAX)) continue;
      const v = (v00 + (v10 - v00) * fx) * (1 - fy) + (v01 + (v11 - v01) * fx) * fy;
      // DMR/DSM products from ÚGKK are ellipsoidal heights; convert to quasigeoid like DMR sampler.
      const h = (isProjected && v > 100) ? (v - QUASIGEOID_M) : v;
      if (Number.isFinite(h)) { out[j * gridW + i] = h; filled++; }
    }
  }
  log(`dsm: sampled ${filled}/${gridW * gridH} grid points`);
  return out;
}

// ---------------------------------------------------------------- classify

const ROAD_CLASSES = [
  // name, width (m), y offset
  ["motorway", 13, 0.34], ["trunk", 12, 0.32], ["primary", 10.5, 0.30],
  ["secondary", 9, 0.28], ["tertiary", 8, 0.26], ["unclassified", 6.5, 0.24],
  ["residential", 7, 0.24], ["living_street", 5.5, 0.22], ["service", 4.5, 0.20],
  ["pedestrian", 5, 0.22], ["footway", 2.2, 0.16], ["path", 1.8, 0.16],
  ["cycleway", 2.2, 0.16], ["steps", 2.0, 0.16], ["track", 3, 0.18],
  ["motorway_link", 7, 0.33], ["trunk_link", 7, 0.31], ["primary_link", 6, 0.29],
  ["secondary_link", 5.5, 0.27], ["tertiary_link", 5, 0.25],
];
const ROAD_INDEX = new Map(ROAD_CLASSES.map(([n], i) => [n, i]));
const LINK_MAP = { motorway_link: "motorway", trunk_link: "trunk", primary_link: "primary", secondary_link: "secondary", tertiary_link: "tertiary" };

const GREEN_TYPES = ["forest", "grass", "meadow", "park", "pitch", "cemetery", "orchard", "farmland", "scrub", "garden", "stadium", "landfill"];
const GREEN_INDEX = new Map(GREEN_TYPES.map((n, i) => [n, i]));

const WATERWAY_WIDTH = { river: 13, canal: 8, stream: 3, ditch: 1.6, drain: 1.4 };

const BUILDING_COLORS = {
  residential: [0xf5f4f1, 0xefeeeb, 0xe8e7e4, 0xe1e0dd, 0xf0efed, 0xdbdad8],
  apartments: [0xf2f2f0, 0xeaeae8, 0xe2e2e0, 0xdadad8, 0xe8e7e4],
  house: [0xf6f5f2, 0xf0efec, 0xeae9e6, 0xe3e2df, 0xf2f1ee, 0xdcdbd8],
  church: [0xf3f2ef, 0xeae9e6, 0xe0dfdc],
  school: [0xf0efec, 0xe6e5e2, 0xdcdbd8],
  hospital: [0xf7f4f2, 0xf2efed, 0xeceae8, 0xf4f1ee],
  industrial: [0xd6d7d8, 0xcdcecf, 0xc4c5c7, 0xdcdcdc],
  retail: [0xf0efed, 0xe7e6e3, 0xdddcda],
  mall: [0xdde6ee, 0xd4e0ea, 0xcfdbe6, 0xe3ebf2],
  garage: [0xd2d2d0, 0xc8c8c6, 0xbfc0c0],
  shelter: [0xd8d2c8, 0xcfc8bc, 0xbeb7a9, 0xded8ce],
  default: [0xf1f0ee, 0xe9e8e5, 0xe1e0de, 0xd9d8d6, 0xededeb],
};

function buildingKind(tags) {
  const b = (tags.building || "").toLowerCase();
  if (b === "church" || b === "cathedral") return "church";
  if (tags.shop === "mall" || b === "mall") return "mall";
  if (/hospital/.test(b) || tags.amenity === "hospital" || tags.healthcare === "hospital") return "hospital";
  if (/school|university|college|kindergarten/.test(b) || /school|university|college/.test(tags.amenity || "")) return "school";
  if (/industrial|warehouse|factory|hangar|manufacture/.test(b)) return "industrial";
  if (/retail|commercial|office|supermarket|kiosk/.test(b) || tags.shop) return "retail";
  if (/shelter|hut/.test(b) || tags.amenity === "shelter") return "shelter";
  if (/garage|garages|carport|shed/.test(b)) return "garage";
  if (/apartments|residential|dormitory|hotel/.test(b)) return "apartments";
  if (/house|detached|terrace|semidetached|bungalow|villa|farm/.test(b)) return "house";
  return "default";
}

function pickColor(kind, seed) {
  const list = BUILDING_COLORS[kind] || BUILDING_COLORS.default;
  return list[seed % list.length];
}

function parseLen(v) {
  if (!v) return null;
  const m = String(v).match(/([\d.]+)\s*(m|ft|'|")?/i);
  if (!m) return null;
  let n = parseFloat(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (/ft|'/.test(m[2] || "")) n *= 0.3048;
  return n;
}

function buildingHeight(tags, kind) {
  const explicit = parseLen(tags.height);
  if (explicit && explicit > 2 && explicit < 400) return explicit;

  const lv = parseFloat(tags["building:levels"]);
  if (Number.isFinite(lv) && lv > 0) return Math.min(lv, 40) * 3.1 + 0.6;

  switch (kind) {
    case "church": return 16;
    case "hospital": return 14;
    case "school": return 11;
    case "industrial": return 8;
    case "retail": return 7;
    case "shelter": return 2.6;
    case "garage": return 3;
    case "apartments": return 14;
    case "house": return 7;
    default: return 8.5;
  }
}

const ROOF_SHAPE = {
  gabled: "gabled", gabled_height_moved: "gabled", gambrel: "gabled", mansard: "gabled",
  hipped: "hipped", "half-hipped": "hipped", side_hipped: "hipped", "hipped-and-gabled": "hipped",
  pyramidal: "pyramidal",
  skillion: "skillion", saltbox: "skillion", double_saltbox: "skillion", quadruple_saltbox: "skillion",
  flat: "flat",
  dome: "dome", onion: "dome", round: "dome",
};

function roofInfo(tags) {
  const raw = (tags["roof:shape"] || "").toLowerCase().trim();
  const shape = ROOF_SHAPE[raw] || null;
  const mat = (tags["roof:material"] || "").toLowerCase().trim();
  const col = (tags["roof:colour"] || tags["roof:color"] || "").toLowerCase().trim();
  if (!shape && !mat && !col) return null;
  const out = {};
  if (shape) out.s = shape;
  const h = parseLen(tags["roof:height"]);
  if (h && h > 0.2 && h < 60) out.h = Math.round(h * 10) / 10;
  const lv = parseFloat(tags["roof:levels"]);
  if (!out.h && Number.isFinite(lv) && lv > 0 && lv < 20) out.h = Math.round(lv * 2.8 * 10) / 10;
  const dir = tags["roof:direction"] || tags["roof:orientation"] || "";
  if (dir) out.d = String(dir).toLowerCase().trim();
  if (col) out.c = String(col).slice(0, 32);
  if (mat) out.m = String(mat).slice(0, 24);
  return out;
}

// ---------------------------------------------------------------- geometry from ways

// Returns a flat closed ring [x,z,x,z,...] (first point repeated at the end) or null.
function ringFromCoords(g) {
  if (!g || g.length < 3) return null;
  const flat = [];
  for (let i = 0; i < g.length; i++) {
    const p = g[i];
    if (!p) return null;
    if (i === g.length - 1 && flat.length && Math.abs(p.lat - g[0].lat) < 1e-9 && Math.abs(p.lon - g[0].lon) < 1e-9) break;
    const [x, z] = project(p.lat, p.lon);
    flat.push(x, z);
  }
  if (flat.length < 6) return null;
  flat.push(flat[0], flat[1]);
  return flat;
}

function ringFromWay(el) {
  return ringFromCoords(el.geometry);
}

// Splits a way into runs of consecutive known points (null geometry entries break a run).
function polylinesFromWay(el) {
  const runs = [];
  let cur = [];
  for (const p of el.geometry) {
    if (!p) {
      if (cur.length >= 2) runs.push(cur);
      cur = [];
    } else {
      cur.push(p);
    }
  }
  if (cur.length >= 2) runs.push(cur);
  return runs;
}

// Liang–Barsky: clips segment a→b to rect. Returns [t0, t1] or null.
function clipSegment(ax, az, bx, bz, minX, minZ, maxX, maxZ) {
  const dx = bx - ax, dz = bz - az;
  const p = [-dx, dx, -dz, dz];
  const q = [ax - minX, maxX - ax, az - minZ, maxZ - az];
  let t0 = 0, t1 = 1;
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
      else { if (r < t0) return null; if (r < t1) t1 = r; }
    }
  }
  return t1 - t0 > 1e-9 ? [t0, t1] : null;
}

// Clips a polyline (flat [x,z,...]) to a rectangle, returning one clipped
// polyline (the rect is convex) or null. Keeps roads/rails/streams from
// running off the edge of the terrain mesh.
function clipFlat(flat, rect) {
  const out = [];
  const n = flat.length / 2;
  for (let i = 1; i < n; i++) {
    const ax = flat[(i - 1) * 2], az = flat[(i - 1) * 2 + 1];
    const bx = flat[i * 2], bz = flat[i * 2 + 1];
    const c = clipSegment(ax, az, bx, bz, rect.minX, rect.minZ, rect.maxX, rect.maxZ);
    if (!c) continue;
    const [t0, t1] = c;
    const sx = ax + (bx - ax) * t0, sz = az + (bz - az) * t0;
    const ex = ax + (bx - ax) * t1, ez = az + (bz - az) * t1;
    if (!out.length || Math.abs(out[out.length - 2] - sx) > 1e-6 || Math.abs(out[out.length - 1] - sz) > 1e-6) {
      out.push(sx, sz);
    }
    if (Math.abs(out[out.length - 2] - ex) > 1e-6 || Math.abs(out[out.length - 1] - ez) > 1e-6) {
      out.push(ex, ez);
    }
  }
  return out.length >= 4 ? out : null;
}

// Angle (radians) of the longest edge of a ring — used to align parking bays.
function longestEdgeAngle(ring) {
  let best = -1, angle = 0;
  const n = ring.length / 2 - 1;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = ring[j * 2] - ring[i * 2], dz = ring[j * 2 + 1] - ring[i * 2 + 1];
    const l = dx * dx + dz * dz;
    if (l > best) { best = l; angle = Math.atan2(dz, dx); }
  }
  return Math.round(angle * 1000) / 1000;
}

// Bridge layer (≥ 1) when the way is a bridge, 0 otherwise.
function bridgeLayer(t) {
  if (!t.bridge || t.bridge === "no") return 0;
  const l = parseFloat(t.layer);
  return Number.isFinite(l) && l > 0 ? Math.min(3, l) : 1;
}

const PARKING_IGNORED = /^(underground|roof|multi-storey|garage_boxes|carports)$/;

// ---------------------------------------------------------------- main

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const osm = await fetchOsm();
  const lidar = await fetchLidar(T_X0, T_Z0, T_X1, T_Z1);
  const heightAt = makeLidarSampler(lidar);
  log("sources ready");

  const memorials = (osm.memorialNodes || [])
    .filter((n) => Number.isFinite(n.lat) && Number.isFinite(n.lon))
    .map((n) => {
      const [x, z] = project(n.lat, n.lon);
      return { x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10, n: n.name || "", k: n.kind || "memorial", m: n.memorial || "" };
    })
    .filter((m) => m.x >= T_X0 && m.x <= T_X1 && m.z >= T_Z0 && m.z <= T_Z1);
  fs.writeFileSync(path.join(OUT_DIR, "memorials.json"), JSON.stringify(memorials));
  log(`memorials: ${memorials.length} exported -> memorials.json`);

  const cityPath = path.join(OUT_DIR, "city.json");
  if (fs.existsSync(cityPath)) {
    try {
      const city = JSON.parse(fs.readFileSync(cityPath, "utf8"));
      city.memorials = memorials;
      fs.writeFileSync(cityPath, JSON.stringify(city));
      log(`memorials: merged ${memorials.length} into city.json`);
    } catch (e) {
      log(`memorials: failed to merge into city.json: ${e.message}`);
    }
  }

  const buildings = [];
  const roads = [];
  const greens = [];
  const waters = [];
  const waterLines = [];
  const rails = [];
  const parkings = []; // amenity=parking polygons (surface lots)
  const paved = [];    // highway=* + area=yes pedestrian squares / plazas
  const urban = [];    // built-up landuse polygons (paved ground around buildings)
  const treeRows = []; // natural=tree_row lines
  const stadiumAreas = []; // leisure=stadium / sports_centre polygons
  const runningTracks = []; // leisure=track (athletics/running track) polygons
  const swimmingPools = []; // leisure=swimming_pool polygons
  const platforms = []; // public_transport/railway platforms (ground surfaces)
  const roofOnly = [];  // building=roof structures (roof without walls)
  const busStationAreas = []; // amenity=bus_station ground areas
  const fences = []; // barrier=fence lines

  // ---- terrain grid covering the bbox + margin, aligned with the projected metres
  const x0 = T_X0, x1 = T_X1, z0 = T_Z0, z1 = T_Z1;
  const stepX = (x1 - x0) / (NX - 1);
  const stepZ = (z1 - z0) / (NZ - 1);
  // linear features are clipped a little inside the terrain mesh so nothing
  // floats past the edge of the world
  const CLIP = { minX: x0 + 10, maxX: x1 - 10, minZ: z0 + 10, maxZ: z1 - 10 };

  // helper: generate simplified, clipped, rounded road/rail/stream polylines
  const addLines = (el, list, extra = null) => {
    for (const run of polylinesFromWay(el)) {
      const flat = [];
      for (const p of run) { const [x, z] = project(p.lat, p.lon); flat.push(x, z); }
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
    if ((t.public_transport === "platform" || t.railway === "platform" || t.highway === "platform") && t.building !== "roof") {
      const covered = (t.covered === "yes" || t.covered === "partial" || t.covered === "roof" || t.shelter === "yes") ? 1 : 0;
      const ph = Math.max(0.2, Math.min(1.2, parseFloat(t.height) || (t.railway === "platform" ? 0.55 : 0.25)));
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 0.5);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) > 4) {
          platforms.push({ p: simp.map((v) => Math.round(v * 10) / 10), n: t.name || "", train: t.train === "yes" || t.railway === "platform", h: Math.round(ph * 100) / 100, cv: covered });
        }
      } else {
        // line platform
        for (const run of polylinesFromWay(el)) {
          const flat = [];
          for (const p of run) { const [x, z] = project(p.lat, p.lon); flat.push(x, z); }
          const clipped = clipFlat(flat, CLIP);
          if (!clipped) continue;
          const s = simplifyFlat(clipped, 0.6);
          if (s.length >= 4) platforms.push({ line: s.map((v) => Math.round(v * 10) / 10), w: Math.min(8, Math.max(1.5, parseFloat(t.width) || 3.0)), n: t.name || "", train: t.train === "yes" || t.railway === "platform", h: Math.round(ph * 100) / 100, cv: covered });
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
        if (!ring) { skipped++; continue; }
        const simp = simplifyFlat(ring, 0.35);
        if (simp.length < 8) { skipped++; continue; }
        const area = Math.abs(ringArea(simp));
        if (area < 6) { skipped++; continue; }
        const minH = parseFloat(t.min_height) || parseFloat(t.height) || 3.0;
        const h = parseFloat(t.height) || (minH + 0.5);
        const roofH = Math.max(0.3, h - minH);
        roofOnly.push({
          p: simp.map((v) => Math.round(v * 10) / 10),
          mh: Math.round(minH * 10) / 10,
          h: Math.round((minH + roofH) * 10) / 10,
          roof: roofInfo(t) || { s: "flat" },
          c: 0x9a9994,
          st: (t.shelter_type || (t.public_transport ? "public_transport" : "")) || "",
        });
        continue;
      }

      const ring = ringFromWay(el);
      if (!ring) { skipped++; continue; }
      const simp = simplifyFlat(ring, 0.35);
      if (simp.length < 8) { skipped++; continue; }
      const area = Math.abs(ringArea(simp));
      if (area < 6) { skipped++; continue; }
      const holes = [];
      if (el.holes && el.holes.length) {
        for (const hg of el.holes) {
          const hr = ringFromCoords(hg);
          if (!hr) continue;
          const hs = simplifyFlat(hr, 0.35);
          if (hs.length >= 8 && Math.abs(ringArea(hs)) > 2) holes.push(hs.map((v) => Math.round(v * 10) / 10));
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
      } else if (t.amenity === "community_centre" || t.amenity === "arts_centre" || t.amenity === "theatre" || t.amenity === "cinema") {
        lm = { t: "cultural", n: name };
      } else if (t.historic && t.historic !== "wayside_shrine" && t.historic !== "yes") {
        lm = { t: "historic", n: name };
      } else if (t.building === "hospital" || t.amenity === "hospital" || t.healthcare === "hospital") {
        lm = { t: "hospital", n: name || "Nemocnica" };
      }

      // Signature buildings (hand-picked) that deserve a distinct silhouette.
      let hAdj = h;
      if (!lm) {
        let cx = 0, cz = 0; const nn = Math.max(1, (simp.length / 2 - 1));
        for (let i = 0; i < nn; i++) { cx += simp[i * 2]; cz += simp[i * 2 + 1]; }
        cx /= nn; cz /= nn;
        // Dom kultúry Čadca ("Kysucká hviezda") - cultural centre at Matičné námestie.
        if (Math.hypot(cx - (-828), cz - 157) < 40) { lm = { t: "cultural", n: name || "Dom kultúry" }; hAdj = Math.max(hAdj, 13.5); }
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
        if (st === "public_transport" || t.public_transport === "shelter" || t.public_transport === "waiting_room") rec.st = "pt";
        else if (st) rec.st = st.slice(0, 24);
      }
      const roof = roofInfo(t);
      if (roof) rec.roof = roof;
      buildings.push(rec);
      continue;
    }

    // ---- barriers (fence/wall/hedge/...)
    if (t.barrier && /^(fence|wall|hedge|retaining_wall|handrail|guard_rail|chain|cable_barrier|city_wall|ditch)$/.test(t.barrier)) {
      const defH = t.barrier === "hedge" ? 1.4 : t.barrier === "retaining_wall" ? 1.2 : t.barrier === "wall" || t.barrier === "city_wall" ? 1.8 : t.barrier === "handrail" || t.barrier === "guard_rail" ? 0.9 : t.barrier === "ditch" ? 0.4 : 1.5;
      const h = Math.max(0.4, Math.min(4, parseLen(t.height) || defH));
      addLines(el, fences, { h: Math.round(h * 10) / 10, t: t.barrier });
      continue;
    }

    // ---- roads
    if (t.highway) {
      const hw = t.highway;
      if (hw === "proposed" || hw === "construction" || hw === "platform" || hw === "raceway" || hw === "bus_guideway") continue;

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

      const cls = ROAD_INDEX.has(hw) ? hw : (LINK_MAP[hw] ? hw : "residential");
      const width = Math.min(30, parseFloat(t.width) || 0) || null;
      const b = bridgeLayer(t);
      const ow = (t.oneway === "yes" || t.oneway === "1" || t.oneway === "true" || t.oneway === "-1") ? 1 : 0;
      const tu = (t.tunnel && t.tunnel !== "no") ? 1 : 0;
      const extra = { k: ROAD_INDEX.get(cls), w: width, b, ow };
      if (tu) extra.tu = 1;
      addLines(el, roads, extra);
      continue;
    }

    // ---- rail
    if (t.railway) {
      const b = bridgeLayer(t);
      const tu = (t.tunnel && t.tunnel !== "no") ? 1 : 0;
      const extra = { b };
      if (tu) extra.tu = 1;
      addLines(el, rails, extra);
      continue;
    }

    // ---- bus/station ground (asphalt)
    if (t.amenity === "bus_station" || (t.public_transport === "station" && !t.building)) {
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
    if (t.natural === "water" || t.waterway === "riverbank" || t.landuse === "reservoir") {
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
      const isCulvert = t.tunnel === "culvert" || t.tunnel === "yes" || t.culvert === "yes" || t.covered === "yes";
      if (isCulvert) continue;
      const w = WATERWAY_WIDTH[t.waterway];
      for (const run of polylinesFromWay(el)) {
        const flat = [];
        for (const p of run) { const [x, z] = project(p.lat, p.lon); flat.push(x, z); }
        const clipped = clipFlat(flat, CLIP);
        if (!clipped) continue;
        const s = simplifyFlat(clipped, 1.2);
        if (s.length >= 4) waterLines.push({ w, p: s.map((v) => Math.round(v * 10) / 10) });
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
          runningTracks.push({ p: simp.map((v) => Math.round(v * 10) / 10), sport: t.sport || null });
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
          stadiumAreas.push({ p: poly, name: t.name || null, sport: t.sport || null });
          // also ensure it's present as a green surface
          if (GREEN_INDEX.has("stadium")) greens.push({ k: GREEN_INDEX.get("stadium"), p: poly });
        }
      }
      continue;
    }

    // ---- built-up / urban ground
    if ((t.landuse && URBAN_LANDUSE.has(t.landuse)) || ((t.amenity === "hospital" || t.amenity === "clinic" || t.amenity === "university" || t.amenity === "school") && !t.building)) {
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
    if (!green && t.leisure && LEISURE_GREEN[t.leisure]) green = LEISURE_GREEN[t.leisure];
    if (!green && (t.natural === "wood" || t.natural === "scrub" || t.natural === "heath")) green = "forest";
    if (!green && t.natural === "grassland") green = "grass";

    if (green) {
      const ring = ringFromWay(el);
      if (ring) {
        const simp = simplifyFlat(ring, 1.2);
        if (simp.length >= 8 && Math.abs(ringArea(simp)) > 120) {
          greens.push({ k: GREEN_INDEX.get(green), p: simp.map((v) => Math.round(v * 10) / 10) });
        }
      }
    }
  }

  const bridgeWays = roads.filter((r) => r.b > 0).length + rails.filter((r) => r.b > 0).length;
  log(`buildings ${buildings.length} (skipped ${skipped}), roads ${roads.length}, green ${greens.length}, water ${waters.length}+${waterLines.length} lines, rail ${rails.length}`);
  const urbanArea = urban.reduce((a, p) => a + Math.abs(ringArea(p)), 0);
  log(`parkings ${parkings.length}, paved areas ${paved.length}, urban areas ${urban.length} (${(urbanArea / 1e6).toFixed(2)} km²), bridge ways ${bridgeWays}`);

  const grid = new Float32Array(NX * NZ);
  let minH = Infinity, maxH = -Infinity;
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
  log(`terrain grid ${NX}×${NZ} from DMR 5.0 (${stepX.toFixed(1)}×${stepZ.toFixed(1)} m), elevation ${minH.toFixed(0)}–${maxH.toFixed(0)} m`);

  // ---- synthetic landmarks missing from OSM footprints (keep small & explicit)
  {
    const addSynthetic = (rec, nearX, nearZ, nearR = 60) => {
      const exists = buildings.some((b) => {
        if (!b.lm || b.lm.t !== rec.lm.t) return false;
        const p = b.p; let cx = 0, cz = 0; const n = p.length / 2 - 1;
        for (let i = 0; i < n; i++) { cx += p[i * 2]; cz += p[i * 2 + 1]; }
        cx /= Math.max(1, n); cz /= Math.max(1, n);
        return Math.hypot(cx - nearX, cz - nearZ) < nearR;
      });
      if (!exists) buildings.push(rec);
    };
    const box = (cx, cz, hw, hd) => [cx - hw, cz - hd, cx + hw, cz - hd, cx + hw, cz + hd, cx - hw, cz + hd, cx - hw, cz - hd].map((v) => Math.round(v * 10) / 10);
  }

  // ---- sculpt the height grid before baking:
  //   1. water: rivers/streams get real channels carved below the banks, so they
  //      read as recessed water instead of blue paint lying on the ground
  //   2. roads & rails: their beds are graded to the local centreline elevation
  //      (cut uphill, fill downhill) so draped ribbons never sink under terrain
  const sculptStats = (() => {
    const orig = new Float32Array(grid);
    const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
    const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
    const sampleOrig = (x, z) => {
      const fx = clamp((x - x0) / stepX, 0, NX - 1.001), fz = clamp((z - z0) / stepZ, 0, NZ - 1.001);
      const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz;
      const i = iz * NX + ix;
      const a = orig[i], b = orig[i + 1], c = orig[i + NX], d = orig[i + NX + 1];
      return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
    };
    const segDist2 = (px, pz, ax, az, bx, bz) => {
      const dx = bx - ax, dz = bz - az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + dx * t - px, ez = az + dz * t - pz;
      return ex * ex + ez * ez;
    };

    // -- 1. graded road/rail beds
    const gradeInf = new Float32Array(grid.length);
    const gradeScore = new Float32Array(grid.length);
    const gradeY = new Float32Array(grid.length);
    const gradeLine = (p, width, bed) => {
      const hw = width / 2;
      const blend = Math.max(6, hw);
      const reach = hw + blend;
      const put = (sx, sz) => {
        const y = sampleOrig(sx, sz) - bed;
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
      for (let s = 0; s < n - 1; s++) {
        const ax = p[s * 2], az = p[s * 2 + 1], bx = p[s * 2 + 2], bz = p[s * 2 + 3];
        const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 3));
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          put(ax + (bx - ax) * t, az + (bz - az) * t);
        }
      }
    };
    for (const r of roads) {
      if (r.b > 0 || r.tu) continue; // bridges/tunnels must not shape surface terrain
      const cls = ROAD_CLASSES[r.k];
      gradeLine(r.p, Math.min(30, r.w || cls[1]), 0.3);
    }
    for (const r of rails) {
      if (r.b > 0 || r.tu) continue;
      gradeLine(r.p, 3.2, 0.1);
    }
    // -- 2. water channels
    const waterLow = new Float32Array(grid.length);
    const lower = (key, v) => { if (v > waterLow[key]) waterLow[key] = v; };

    // streams / rivers mapped as centre lines
    const inRing = (x, z, p) => {
      let inside = false;
      for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
        const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
        if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
      }
      return inside;
    };
    for (const wl of waterLines) {
      const p = wl.p;
      const halfW = Math.max(1.3, wl.w) / 2;
      // Bed slightly below water surface (water surface is rendered ~0.35m above
      // the carved bed). Keep this shallow so rivers read as water, not canyons.
      const depth = clamp(0.55 + wl.w * 0.05, 0.65, 1.25);
      const full = halfW + 1.0, reach = halfW + 10;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < p.length; i += 2) {
        minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
        minZ = Math.min(minZ, p[i + 1]); maxZ = Math.max(maxZ, p[i + 1]);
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
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < ring.length; i += 2) {
        minX = Math.min(minX, ring[i]); maxX = Math.max(maxX, ring[i]);
        minZ = Math.min(minZ, ring[i + 1]); maxZ = Math.max(maxZ, ring[i + 1]);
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
            const dd = segDist2(nx, nz, ring[s], ring[s + 1], ring[(s + 2) % m], ring[(s + 3) % m]);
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
    let graded = 0, carved = 0, deepest = 0;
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
  minH = Infinity; maxH = -Infinity;
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] < minH) minH = grid[i];
    if (grid[i] > maxH) maxH = grid[i];
  }
  log(`sculpted terrain: ${sculptStats.graded} graded road nodes, ${sculptStats.carved} carved channel nodes (up to ${sculptStats.deepest} m deep); final elevation ${minH.toFixed(0)}–${maxH.toFixed(0)} m`);

  const scale = 0.1;
  const ints = new Int16Array(grid.length);
  for (let i = 0; i < grid.length; i++) ints[i] = Math.round((grid[i] - minH) / scale);
  fs.writeFileSync(path.join(OUT_DIR, "terrain.bin"), Buffer.from(ints.buffer, ints.byteOffset, ints.byteLength));

  // ---- optional canopy height model (CHM = DSM - DTM) for lidar tree heights
  // Provide either:
  //  - .cache/dsm-mosaic.bin + .cache/dsm-mosaic.json (same format as DMR mosaic), or
  //  - .cache/dsm.tif / .cache/dsm.tiff (GeoTIFF DSM/DMP; EPSG:3046 or WGS84)
  // Then re-run fetch. CHM is sampled on the same grid as terrain.bin and written as chm.bin (float32 meters).
  const chm = new Float32Array(NX * NZ);
  let chmFilled = 0;
  const dsmBin = path.join(CACHE_DIR, "dsm-mosaic.bin");
  const dsmMetaPath = path.join(CACHE_DIR, "dsm-mosaic.json");
  const dsmTif = [path.join(CACHE_DIR, "dsm.tif"), path.join(CACHE_DIR, "dsm.tiff"), path.join(CACHE_DIR, "dmp.tif"), path.join(CACHE_DIR, "dmp.tiff")].find((p) => fs.existsSync(p));
  let dsm = null;
  let dsmGrid = null;
  if (fs.existsSync(dsmMetaPath) && fs.existsSync(dsmBin)) {
    try {
      const m = JSON.parse(fs.readFileSync(dsmMetaPath, "utf8"));
      if (m.w > 0 && m.h > 0 && fs.statSync(dsmBin).size === m.w * m.h * 4) {
        const raw = fs.readFileSync(dsmBin);
        dsm = { data: new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4), ...m };
        log(`chm: using cached DSM mosaic ${m.w}×${m.h}`);
      }
    } catch (e) { log(`chm: DSM cache read failed: ${e.message}`); }
  } else if (dsmTif) {
    try {
      log(`chm: sampling DSM GeoTIFF ${path.basename(dsmTif)}...`);
      dsmGrid = await sampleGeoTiffToGrid(dsmTif, NX, NZ, x0, z0, stepX, stepZ);
    } catch (e) { log(`chm: DSM GeoTIFF read failed: ${e.message}`); }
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
        if (Number.isFinite(h) && h > 0.5 && h < 60) { chm[j * NX + i] = h; chmFilled++; }
      }
    }
    fs.writeFileSync(path.join(OUT_DIR, "chm.bin"), Buffer.from(chm.buffer, chm.byteOffset, chm.byteLength));
    log(`chm: wrote ${NX}×${NZ} canopy-height grid (${chmFilled} cells > 0.5m) -> chm.bin`);
  } else {
    log("chm: no DSM source found (.cache/dsm.tif or .cache/dsm-mosaic.bin+json). Trees will use procedural heights until a DSM/DMP source is provided.");
  }

  // ---- optional land-cover import (Copernicus/WorldCover-style RGB GeoTIFF)
  // Drop a classified RGB GeoTIFF (e.g. coverage.tiff) in .cache/ to bake green coverage.
  // Writes public/data/lcm.bin (Uint8, NX*NZ) with classes: 0 none,1 forest,2 grass,3 scrub,4 farmland.
  const lcmPath = [path.join(CACHE_DIR, "coverage.tiff"), path.join(CACHE_DIR, "coverage.tif"), path.join(CACHE_DIR, "lcm.tif"), path.join(CACHE_DIR, "lcm.tiff")].find((p) => fs.existsSync(p));
  if (lcmPath) {
    try {
      log(`lcm: reading ${path.basename(lcmPath)}...`);
      const raw = fs.readFileSync(lcmPath);
      const tiff = await fromArrayBuffer(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
      const image = await tiff.getImage();
      const width = image.getWidth();
      const height = image.getHeight();
      const bbox = image.getBoundingBox();
      const samples = image.getSamplesPerPixel();
      const rasters = await image.readRasters({ interleave: true });
      // geotiff may return a single interleaved typed array, or an array of bands.
      const raster = (ArrayBuffer.isView(rasters) || (rasters && typeof rasters.length === "number" && typeof rasters[0] === "number"))
        ? rasters
        : (Array.isArray(rasters) && rasters.length === 1 && ArrayBuffer.isView(rasters[0]) ? rasters[0] : null);
      if (!raster) throw new Error(`unexpected raster format (samples=${samples}, type=${Object.prototype.toString.call(rasters)})`);
      const isProjected = Math.abs(bbox[0]) > 1000 || Math.abs(bbox[2]) > 1000;
      const isLonLat = !isProjected && Math.abs(bbox[0]) <= 180 && Math.abs(bbox[2]) <= 180;
      const classOf = (r, g, b) => {
        if (r < 40 && g > 60 && g < 150 && b < 40) return 1;        // forest (dark green)
        if (r > 220 && g > 220 && b < 140) return 2;                // grass (yellow-green)
        if (r > 200 && g > 130 && g < 220 && b > 10 && b < 100) return 3; // scrub/orange
        if (r > 180 && g > 110 && g < 200 && b > 180) return 4;     // farmland/cropland (pink)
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
            sx = (E - bbox[0]) / (bbox[2] - bbox[0]) * width;
            sy = (bbox[3] - N) / (bbox[3] - bbox[1]) * height;
          } else if (isLonLat) {
            sx = (lon - bbox[0]) / (bbox[2] - bbox[0]) * width;
            sy = (bbox[3] - lat) / (bbox[3] - bbox[1]) * height;
          } else { continue; }
          if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
          const px = Math.min(width - 1, Math.floor(sx));
          const py = Math.min(height - 1, Math.floor(sy));
          const idx = (py * width + px) * samples;
          const c = classOf(raster[idx], raster[idx + 1], raster[idx + 2]);
          lcm[j * NX + i] = c;
          if (c) { filled++; classCounts[c]++; }
        }
      }
      fs.writeFileSync(path.join(OUT_DIR, "lcm.bin"), Buffer.from(lcm.buffer, lcm.byteOffset, lcm.byteLength));
      log(`lcm: wrote ${NX}×${NZ} land-cover grid (${filled} green cells; forest=${classCounts[1]} grass=${classCounts[2]} scrub=${classCounts[3]} farmland=${classCounts[4]}) -> lcm.bin`);
    } catch (e) {
      log(`lcm: failed: ${e.message}`);
    }
  } else {
    log("lcm: no land-cover GeoTIFF found in .cache (coverage.tiff/lcm.tif).");
  }

  log(`wrote terrain outputs in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main().catch((e) => { console.error(e); process.exit(1); });
