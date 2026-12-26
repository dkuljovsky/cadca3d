// OSM source: tag tables that decide what to keep, the PBF reader that keeps
// only ways/relations touching the city bbox, and the parsed-extract cache.

import fs from "node:fs";
import path from "node:path";
import parseOSM from "osm-pbf-parser";
import {
  BBOX, CACHE_DIR, PBF_FILE, PBF_URL, SCRIPTS_DIR,
  T_X0, T_X1, T_Z0, T_Z1, project, log,
} from "./config.mjs";
import { pointInPolyFlat } from "./geo.mjs";

const CACHE_V = 48; // way geometry now retains source OSM node ids

export const LANDUSE_GREEN = {
  forest: "forest",
  grass: "grass",
  village_green: "grass",
  recreation_ground: "grass",
  meadow: "meadow",
  cemetery: "cemetery",
  orchard: "orchard",
  vineyard: "orchard",
  allotments: "allotments",
  farmland: "farmland",
  grassland: "grass",
  flowerbed: "garden",
  greenfield: "grass",
  landfill: "landfill",
  quarry: "quarry",
};
export const LEISURE_GREEN = {
  park: "park",
  garden: "garden",
  pitch: "pitch",
  playground: "park",
  common: "grass",
  dog_park: "park",
  stadium: "stadium",
  sports_centre: "stadium",
};
// Built-up land uses: paved / hard-surfaced town ground (OSM landuse as the
// reference for where streets, yards and parking sit between buildings).
export const URBAN_LANDUSE = new Set([
  "residential",
  "commercial",
  "retail",
  "industrial",
  "railway",
  "construction",
  "education",
  "religious",
  "military",
  "garages",
  "brownfield",
  "institutional",
]);

function wantsWay(t) {
  if (t.building && t.building !== "no") return true;
  if (t.highway) return true;
  if (
    t.amenity === "parking" ||
    t.amenity === "hospital" ||
    t.amenity === "clinic" ||
    t.amenity === "university" ||
    t.amenity === "school" ||
    t.amenity === "bus_station" ||
    t.amenity === "shelter" ||
    t.amenity === "fountain" ||
    t.amenity === "marketplace"
  )
    return true;
  // small shrine outlines render as the shrine model, not a building box;
  // without this the way is dropped here and never reaches the layers
  if (t.historic === "wayside_shrine") return true;
  if (
    t.natural === "water" ||
    t.natural === "wood" ||
    t.natural === "scrub" ||
    t.natural === "heath" ||
    t.natural === "grassland" ||
    t.natural === "tree_row"
  )
    return true;
  if (t.waterway) return true;
  if (t.landuse && (LANDUSE_GREEN[t.landuse] || URBAN_LANDUSE.has(t.landuse)))
    return true;
  if (
    t.leisure &&
    (LEISURE_GREEN[t.leisure] ||
      t.leisure === "swimming_pool" ||
      t.leisure === "track")
  )
    return true;
  if (t.railway && /^(rail|light_rail|tram)$/.test(t.railway)) return true;
  if (
    t.railway === "platform" ||
    t.public_transport === "platform" ||
    t.highway === "platform"
  )
    return true;
  if (t.public_transport === "station") return true;
  if (t.aeroway === "runway") return true;
  if (
    t.barrier &&
    /^(fence|wall|hedge|retaining_wall|handrail|guard_rail|chain|cable_barrier|city_wall|ditch)$/.test(
      t.barrier,
    )
  )
    return true;
  if (t.power === "line" || t.power === "minor_line" || t.power === "cable") return true;
  if (t.man_made === "chimney") return true;
  return false;
}

// Streams the PBF through the parser and calls onItems for each decoded batch.
function streamPbf(onItems) {
  return new Promise((resolve, reject) => {
    const stream = fs.createReadStream(PBF_FILE).pipe(parseOSM());
    stream.on("data", onItems);
    stream.on("end", resolve);
    stream.on("error", reject);
  });
}

// Joins open way node-ref runs into closed rings by matching endpoints.
function stitchClosedRings(parts) {
  const rings = [];
  const remaining = parts.map((p) => p.slice());
  while (remaining.length) {
    let ring = remaining.shift();
    let changed = true;
    while (changed) {
      changed = false;
      const head = ring[0],
        tail = ring[ring.length - 1];
      if (head === tail) break;
      for (let i = 0; i < remaining.length; i++) {
        const p = remaining[i];
        const pHead = p[0],
          pTail = p[p.length - 1];
        if (pHead === tail) {
          ring = ring.concat(p.slice(1));
          remaining.splice(i, 1);
          changed = true;
          break;
        }
        if (pTail === tail) {
          ring = ring.concat(p.slice(0, -1).reverse());
          remaining.splice(i, 1);
          changed = true;
          break;
        }
        if (pTail === head) {
          ring = p.slice(0, -1).concat(ring);
          remaining.splice(i, 1);
          changed = true;
          break;
        }
        if (pHead === head) {
          ring = p.slice(1).reverse().concat(ring);
          remaining.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    if (ring.length >= 4 && ring[0] === ring[ring.length - 1])
      rings.push(ring);
  }
  return rings;
}

// Cadastral community boundaries (boundary=cadastral relations) are not
// emitted as renderable OSM elements: relations come after ways in the PBF,
// so their member ways/nodes need dedicated passes. Only rings that touch
// the terrain extent are kept, projected and rounded like other layers.
async function parseCadastralRings() {
  const relations = [];
  await streamPbf((items) => {
    for (const it of items) {
      if (it.type !== "relation") continue;
      const t = it.tags || {};
      if (
        t.boundary === "cadastral" ||
        t.border_type === "cadastral_community"
      ) {
        relations.push({ id: it.id, tags: t, members: it.members || [] });
      }
    }
  });
  if (!relations.length) return [];

  const memberWayIds = new Set();
  for (const rel of relations)
    for (const m of rel.members)
      if (m.type === "way") memberWayIds.add(m.ref ?? m.id);
  const wayRefs = new Map();
  await streamPbf((items) => {
    for (const it of items) {
      if (it.type === "way" && memberWayIds.has(it.id))
        wayRefs.set(it.id, it.refs);
    }
  });

  const nodeIds = new Set();
  for (const refs of wayRefs.values())
    for (const ref of refs) nodeIds.add(ref);
  const nodeCoords = new Map();
  await streamPbf((items) => {
    for (const it of items) {
      if (it.type === "node" && nodeIds.has(it.id))
        nodeCoords.set(it.id, [it.lat, it.lon]);
    }
  });

  const projectRing = (ring) => {
    const flat = [];
    for (const id of ring) {
      const c = nodeCoords.get(id);
      if (!c) return null;
      const [x, z] = project(c[0], c[1]);
      flat.push(Math.round(x * 10) / 10, Math.round(z * 10) / 10);
    }
    return flat;
  };
  const ringBBox = (flat) => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < flat.length; i += 2) {
      const x = flat[i], z = flat[i + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    return [minX, minZ, maxX, maxZ];
  };

  const out = [];
  for (const rel of relations) {
    const outerParts = [],
      innerParts = [];
    for (const m of rel.members) {
      if (m.type !== "way") continue;
      const refs = wayRefs.get(m.ref ?? m.id);
      if (!refs || refs.length < 2) continue;
      (m.role === "inner" ? innerParts : outerParts).push(refs);
    }
    const outerRings = stitchClosedRings(outerParts);
    const innerFlats = stitchClosedRings(innerParts)
      .map(projectRing)
      .filter((f) => f && f.length >= 8);
    for (const ring of outerRings) {
      const p = projectRing(ring);
      if (!p || p.length < 8) continue;
      const b = ringBBox(p);
      if (b[2] < T_X0 || b[0] > T_X1 || b[3] < T_Z0 || b[1] > T_Z1)
        continue;
      const rec = {
        id: rel.id,
        n: rel.tags.name || rel.tags["name:sk"] || "",
        p,
        b: b.map((v) => Math.round(v * 10) / 10),
      };
      const holes = innerFlats.filter((h) => pointInPolyFlat(h[0], h[1], p));
      if (holes.length) rec.holes = holes;
      out.push(rec);
    }
  }
  return out;
}

async function ensurePbf() {
  if (fs.existsSync(PBF_FILE) && fs.statSync(PBF_FILE).size > 10e6) return;
  log("OSM extract missing — downloading Žilina region (63 MB) …");
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(
    process.execPath,
    [path.join(SCRIPTS_DIR, "download-pbf.mjs"), PBF_URL, PBF_FILE],
    { stdio: "inherit" },
  );
  if (r.status !== 0) throw new Error("PBF download failed");
}

function parsePbf() {
  const N_MIN_LAT = BBOX.minLat - 0.05,
    N_MAX_LAT = BBOX.maxLat + 0.05;
  const N_MIN_LON = BBOX.minLon - 0.07,
    N_MAX_LON = BBOX.maxLon + 0.07;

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
    const powerNodes = [];
    const chimneyNodes = [];
    const commTowerNodes = [];
    const observationTowerNodes = [];
    const huntingStandNodes = [];
    const waysideCrossNodes = [];
    const waysideShrineNodes = [];
    const furnitureNodes = [];
    const firepitNodes = [];
    const marketplaceNodes = [];
    const stream = fs.createReadStream(PBF_FILE).pipe(parseOSM());
    stream.on("data", (items) => {
      for (const it of items) {
        if (it.type === "node") {
          if (
            it.lat >= N_MIN_LAT &&
            it.lat <= N_MAX_LAT &&
            it.lon >= N_MIN_LON &&
            it.lon <= N_MAX_LON
          ) {
            nodes.set(it.id, [it.lat, it.lon]);
            if (it.tags && it.tags.natural === "tree") {
              treeNodes.push({ lat: it.lat, lon: it.lon });
            }
            if (it.tags && it.tags.amenity === "fuel") {
              poiNodes.push({ lat: it.lat, lon: it.lon, tags: it.tags });
            }
            if (
              it.tags &&
              (it.tags.highway === "traffic_signals" ||
                it.tags.crossing === "traffic_signals")
            ) {
              trafficNodes.push({
                lat: it.lat,
                lon: it.lon,
                crossing: it.tags.crossing === "traffic_signals",
                railway: it.tags.railway || null,
              });
            }
            if (
              it.tags &&
              (it.tags.highway === "bus_stop" ||
                (it.tags.public_transport === "platform" &&
                  it.tags.bus === "yes"))
            ) {
              busStopNodes.push({
                lat: it.lat,
                lon: it.lon,
                name: it.tags.name || "",
                shelter: it.tags.shelter === "yes",
                bench: it.tags.bench === "yes",
                bin: it.tags.bin === "yes",
              });
            }
            if (it.tags && it.tags.amenity === "marketplace") {
              marketplaceNodes.push({ lat: it.lat, lon: it.lon });
            }
            if (it.tags && it.tags.amenity === "fountain") {
              fountainNodes.push({
                lat: it.lat,
                lon: it.lon,
                name: it.tags.name || "",
              });
            }
            if (
              it.tags &&
              (it.tags.highway === "crossing" || it.tags.crossing)
            ) {
              const t2 = it.tags;
              const markings = (t2["crossing:markings"] || "").toLowerCase();
              const ref = (t2.crossing_ref || "").toLowerCase();
              const isZebra =
                markings.includes("zebra") ||
                ref === "zebra" ||
                (t2.crossing || "").toLowerCase() === "zebra";
              if (isZebra) crossingNodes.push({ lat: it.lat, lon: it.lon });
            }
            if (it.tags && it.tags.amenity === "shelter" && !it.tags.building) {
              shelterNodes.push({
                lat: it.lat,
                lon: it.lon,
                type: it.tags.shelter_type || "",
                name: it.tags.name || "",
                capacity: it.tags.capacity || null,
                operator: it.tags.operator || it.tags.brand || "",
                bench: it.tags.bench ? it.tags.bench === "yes" : null,
                bin: it.tags.bin === "yes",
                direction: it.tags.direction || null,
              });
            }
            if (
              it.tags &&
              (it.tags.historic === "memorial" ||
                it.tags.historic === "monument")
            ) {
              memorialNodes.push({
                lat: it.lat,
                lon: it.lon,
                name: it.tags.name || "",
                kind: it.tags.historic,
                memorial: it.tags.memorial || "",
              });
            }
            if (it.tags && it.tags.historic === "wayside_cross") {
              waysideCrossNodes.push({
                lat: it.lat,
                lon: it.lon,
                name: it.tags.name || "",
                height: it.tags.height || null,
                material: it.tags.material || "",
                direction: it.tags.direction || null,
              });
            }
            if (it.tags && it.tags.historic === "wayside_shrine") {
              waysideShrineNodes.push({
                lat: it.lat,
                lon: it.lon,
                name: it.tags.name || "",
                height: it.tags.height || null,
                material: it.tags.material || "",
                direction: it.tags.direction || null,
              });
            }
            if (it.tags && (
              it.tags.amenity === "bench" ||
              it.tags.amenity === "waste_basket" ||
              it.tags.amenity === "bicycle_parking" ||
              it.tags.amenity === "post_box" ||
              it.tags.amenity === "atm" ||
              it.tags.traffic_sign ||
              it.tags.railway === "level_crossing" ||
              it.tags.highway === "street_lamp" ||
              it.tags.barrier === "gate" ||
              ["water_tower", "silo", "storage_tank"].includes(it.tags.man_made) ||
              it.tags.tourism === "information"
            )) {
              furnitureNodes.push({
                lat: it.lat,
                lon: it.lon,
                kind: it.tags.traffic_sign ? "sign"
                  : it.tags.railway === "level_crossing" ? "crossing"
                  : it.tags.highway === "street_lamp" ? "lamp"
                  : it.tags.barrier === "gate" ? "gate"
                  : ["water_tower", "silo", "storage_tank"].includes(it.tags.man_made) ? it.tags.man_made
                  : it.tags.tourism === "information" ? "info" : it.tags.amenity,
                type: it.tags.traffic_sign || it.tags.information || it.tags.bicycle_parking || it.tags.crossing || "",
                operator: it.tags.operator || it.tags.brand || "",
                capacity: it.tags.capacity || null,
                direction: it.tags.direction || null,
              });
            }
            if (it.tags && it.tags.leisure === "firepit") {
              firepitNodes.push({ lat: it.lat, lon: it.lon });
            }
            if (
              it.tags &&
              (it.tags.power === "pole" ||
                it.tags.power === "tower" ||
                it.tags.power === "portal" ||
                it.tags.power === "terminal")
            ) {
              powerNodes.push({
                lat: it.lat,
                lon: it.lon,
                kind: it.tags.power,
                height: it.tags.height || null,
                design: it.tags.design || it.tags["tower:construction"] || "",
                material: it.tags.material || "",
                circuits: it.tags.circuits || null,
              });
            }
            if (it.tags && it.tags.man_made === "chimney") {
              chimneyNodes.push({
                lat: it.lat,
                lon: it.lon,
                height: it.tags.height || it.tags["building:height"] || null,
                diameter: it.tags.diameter || it.tags.width || null,
                name: it.tags.name || "",
              });
            }
            if (
              it.tags &&
              (it.tags["tower:type"] === "communication" ||
                it.tags.man_made === "communications_tower" ||
                (it.tags.man_made === "mast" && it.tags["tower:type"] === "communication"))
            ) {
              commTowerNodes.push({
                lat: it.lat,
                lon: it.lon,
                height: it.tags.height || null,
                construction: it.tags["tower:construction"] || "",
                name: it.tags.name || "",
              });
            }
            if (
              it.tags &&
              it.tags["tower:type"] === "observation" &&
              (it.tags.man_made === "tower" || it.tags.building === "tower")
            ) {
              observationTowerNodes.push({
                lat: it.lat,
                lon: it.lon,
                height: it.tags.height || null,
                name: it.tags.name || "",
              });
            }
            if (it.tags && it.tags.amenity === "hunting_stand") {
              huntingStandNodes.push({
                lat: it.lat,
                lon: it.lon,
                height: it.tags.height || it.tags["stand:height"] || null,
                direction: it.tags.direction || null,
                type: it.tags["hunting_stand:type"] || it.tags.type || "",
              });
            }
          }
        } else if (it.type === "way") {
          // keep refs for any way that touches bbox (needed for relation assembly)
          let any = false;
          for (const ref of it.refs)
            if (nodes.has(ref)) {
              any = true;
              break;
            }
          if (!any) continue;
          allWayRefs.set(it.id, it.refs);
          if (it.tags && wantsWay(it.tags)) rawWays.push(it);
        } else if (it.type === "relation") {
          const t = it.tags;
          if (!t) continue;
          // Support building multipolygons (common for hospitals/complex buildings)
          if (
            (t.type === "multipolygon" || t.type === "boundary") &&
            t.building &&
            t.building !== "no"
          ) {
            buildingRelations.push(it);
          } else if (
            (t.type === "multipolygon" || t.type === "boundary") &&
            ((t.landuse &&
              (LANDUSE_GREEN[t.landuse] || URBAN_LANDUSE.has(t.landuse))) ||
              (t.leisure &&
                (LEISURE_GREEN[t.leisure] ||
                  t.leisure === "swimming_pool" ||
                  t.leisure === "track")) ||
              t.amenity === "bus_station" ||
              t.amenity === "parking" ||
              t.amenity === "marketplace" ||
              t.public_transport === "station" ||
              t.natural === "water" ||
              t.natural === "wood" ||
              t.natural === "scrub" ||
              t.natural === "heath" ||
              t.natural === "grassland")
          ) {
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
          if (n) geometry.push({ lat: n[0], lon: n[1], id: ref });
          else geometry.push(null);
        }
        return geometry;
      };

      const emittedBuildingIds = new Set();
      for (const w of rawWays) {
        elements.push({
          type: "way",
          id: w.id,
          tags: w.tags,
          geometry: geomFromRefs(w.refs),
        });
        if (w.tags && w.tags.building && w.tags.building !== "no")
          emittedBuildingIds.add(w.id);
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
            const head = ring[0],
              tail = ring[ring.length - 1];
            if (head === tail) break;
            for (let i = 0; i < remaining.length; i++) {
              const p = remaining[i];
              const pHead = p[0],
                pTail = p[p.length - 1];
              if (pHead === tail) {
                ring = ring.concat(p.slice(1));
                remaining.splice(i, 1);
                changed = true;
                break;
              }
              if (pTail === tail) {
                ring = ring.concat(p.slice(0, -1).reverse());
                remaining.splice(i, 1);
                changed = true;
                break;
              }
              if (pTail === head) {
                ring = p.slice(0, -1).concat(ring);
                remaining.splice(i, 1);
                changed = true;
                break;
              }
              if (pHead === head) {
                ring = p.slice(1).reverse().concat(ring);
                remaining.splice(i, 1);
                changed = true;
                break;
              }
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
        for (const m of rel.members || []) {
          if (m.type !== "way") continue;
          const memberId = m.ref ?? m.id;
          const isInner = m.role === "inner";
          // Only treat outer members as duplicates; an inner member can legitimately
          // be a standalone tagged way (e.g. grass island) without invalidating the relation.
          if (!isInner && emittedBuildingIds.has(memberId)) {
            duplicate = true;
            break;
          }
          const refs = allWayRefs.get(memberId);
          if (!refs || refs.length < 2) continue;
          if (isInner) innerRefs.push(refs.slice());
          else outerRefs.push(refs.slice()); // outer or empty role
        }
        if (duplicate) continue;
        const outers = stitch(outerRefs);
        const inners = stitch(innerRefs)
          .map((ringRefs) => geomFromRefs(ringRefs))
          .filter((g) => g.some((p) => p));
        for (const ringRefs of outers) {
          const geometry = geomFromRefs(ringRefs);
          if (!geometry.some((p) => p)) continue;
          const el = {
            type: "way",
            id: rel.id,
            tags: rel.tags,
            geometry,
            relation: true,
          };
          if (inners.length) {
            // assign inner rings whose centroid falls inside this outer ring
            const outerFlat = [];
            for (const p of geometry) {
              if (p) outerFlat.push(p.lon, p.lat);
            }
            const holes = [];
            for (const innerGeom of inners) {
              let cx = 0,
                cy = 0,
                n = 0;
              for (const p of innerGeom) {
                if (p) {
                  cx += p.lon;
                  cy += p.lat;
                  n++;
                }
              }
              if (n && pointInPolyFlat(cx / n, cy / n, outerFlat))
                holes.push(innerGeom);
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
      const wayTagsById = new Map(rawWays.map((w) => [w.id, w.tags || {}]));
      // A member way being emitted on its own only makes the relation a
      // duplicate if that way is itself a green/area feature. A fence or wall
      // ringing a landfill must not cause the landfill to be dropped.
      const isGreenWay = (id) => {
        const t = wayTagsById.get(id);
        if (!t) return false;
        return !!(
          (t.landuse && (LANDUSE_GREEN[t.landuse] || URBAN_LANDUSE.has(t.landuse))) ||
          (t.leisure && LEISURE_GREEN[t.leisure]) ||
          t.natural === "water" ||
          t.natural === "wood" ||
          t.natural === "scrub" ||
          t.natural === "heath" ||
          t.natural === "grassland" ||
          t.amenity === "parking" ||
          t.amenity === "bus_station" ||
          t.amenity === "marketplace" ||
          t.public_transport === "station"
        );
      };
      for (const rel of greenRelations) {
        const tRel = rel.tags || {};
        const allowDuplicateMembers =
          tRel.amenity === "bus_station" || tRel.public_transport === "station";
        const outerRefs = [];
        let duplicate = false;
        for (const m of rel.members || []) {
          if (m.type !== "way") continue;
          const memberId = m.ref ?? m.id;
          const isInner = m.role === "inner";
          // Only treat outer members as duplicates; an inner member can legitimately
          // be a standalone tagged way (e.g. grass island) without invalidating the relation.
          if (
            !isInner &&
            !allowDuplicateMembers &&
            emittedWayIds.has(memberId) &&
            isGreenWay(memberId)
          ) {
            duplicate = true;
            break;
          }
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
          elements.push({
            type: "way",
            id: rel.id,
            tags: rel.tags,
            geometry,
            relation: true,
          });
          greenRelRings++;
        }
      }

      log(
        `pbf: ${nodes.size} nodes in bbox, ${rawWays.length} tagged ways in region, ${elements.length} elements touch the bbox (${relRings} building relation rings), ${treeNodes.length} tree nodes, ${poiNodes.length} fuel nodes, ${trafficNodes.length} traffic signals, ${busStopNodes.length} bus stops, ${fountainNodes.length} fountains, ${crossingNodes.length} zebra crossings, ${shelterNodes.length} shelters, ${memorialNodes.length} memorials, ${powerNodes.length} power nodes, ${chimneyNodes.length} chimneys, ${commTowerNodes.length} comm towers, ${huntingStandNodes.length} hunting stands, ${waysideCrossNodes.length} wayside crosses, ${firepitNodes.length} firepits, ${marketplaceNodes.length} marketplace nodes`,
      );
      resolve({
        elements,
        treeNodes,
        poiNodes,
        trafficNodes,
        busStopNodes,
        fountainNodes,
        crossingNodes,
        shelterNodes,
        memorialNodes,
        powerNodes,
        chimneyNodes,
        commTowerNodes,
        observationTowerNodes,
        huntingStandNodes,
        waysideCrossNodes,
      waysideShrineNodes,
      furnitureNodes,
        firepitNodes,
        marketplaceNodes,
      });
    });
    stream.on("error", reject);
  });
}

export async function fetchOsm() {
  await ensurePbf();
  const cacheFile = path.join(CACHE_DIR, "cadca-osm.json");
  if (fs.existsSync(cacheFile)) {
    const cached = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    if (
      cached.v === CACHE_V &&
      cached.elements &&
      cached.elements.length > 100
    ) {
      log(
        `using cached parsed extract (${cached.elements.length} ways, ${(cached.cadastrals || []).length} cadastral areas, ${(cached.treeNodes || []).length} tree nodes)`,
      );
      return cached;
    }
    log("parsed extract is outdated (cache version) — re-reading PBF");
  }
  const json = await parsePbf();
  json.cadastrals = await parseCadastralRings();
  json.v = CACHE_V;
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(json));
  log(
    `parsed & cached extract (${json.elements.length} ways, ${json.cadastrals.length} cadastral areas, ${(json.treeNodes || []).length} tree nodes)`,
  );
  return json;
}
