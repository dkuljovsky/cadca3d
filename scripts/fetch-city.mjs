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

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  NX,
  NZ,
  T_X0,
  T_Z0,
  T_X1,
  T_Z1,
  OUT_DIR,
  BBOX,
  CITY_NAME,
  SPAWN_HINT,
  lat0,
  lon0,
  M_PER_DEG_LAT,
  M_PER_DEG_LON,
  project,
  log,
} from "./lib/config.mjs";
import { fetchOsm } from "./lib/osm.mjs";
import { fetchLidar, makeLidarSampler } from "./lib/lidar.mjs";
import { ringArea } from "./lib/geo.mjs";
import { ROAD_CLASSES, GREEN_TYPES } from "./lib/classify.mjs";
import {
  ATTRIBUTION,
  densestCluster,
  pickSpawn,
  round1,
  writeCityJson,
} from "./lib/export.mjs";
import { buildNodeLayers, buildOsmLayers } from "./lib/pipeline/layers.mjs";
import { sculptTerrain } from "./lib/pipeline/sculpt.mjs";
import { writeChm, writeLcm } from "./lib/pipeline/rasters.mjs";

// ---------------------------------------------------------------- main

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const osm = await fetchOsm();
  const lidar = await fetchLidar(T_X0, T_Z0, T_X1, T_Z1);
  const heightAt = makeLidarSampler(lidar);
  log("sources ready");

  const x0 = T_X0,
    x1 = T_X1,
    z0 = T_Z0,
    z1 = T_Z1;
  const stepX = (x1 - x0) / (NX - 1);
  const stepZ = (z1 - z0) / (NZ - 1);

  // ---- feature layers from the OSM extract
  const {
    treePoints,
    fuelStations,
    trafficSignals,
    busStops,
    fountains: fountainNodes,
    crossings,
    shelters,
    memorials,
    powerPoles,
    chimneys: chimneyNodes,
    commTowers,
    observationTowers,
    huntingStands,
    waysideCrosses,
    waysideShrines,
    furniture,
    firepits,
    marketplaceAreas,
  } = buildNodeLayers(osm);
  const {
    buildings,
    roads,
    greens,
    waters,
    waterLines,
    rails,
    parkings,
    paved,
    urban,
    treeRows,
    stadiumAreas,
    runningTracks,
    swimmingPools,
    platforms,
    roofOnly,
    busStationAreas,
    marketplaces,
    fences,
    powerLines,
    chimneys: chimneyWays,
    fountainAreas,
    shrineWays,
    skipped,
  } = buildOsmLayers(osm.elements);
  const chimneys = [...chimneyNodes, ...chimneyWays];
  const fountains = [...fountainNodes, ...fountainAreas];
  marketplaces.push(...marketplaceAreas);
  const allShrines = [...waysideShrines, ...shrineWays];
  const cadastrals = osm.cadastrals || [];

  const bridgeWays =
    roads.filter((r) => r.b > 0).length + rails.filter((r) => r.b > 0).length;
  log(
    `buildings ${buildings.length} (skipped ${skipped}), roads ${roads.length}, green ${greens.length}, water ${waters.length}+${waterLines.length} lines, rail ${rails.length}`,
  );
  const urbanArea = urban.reduce((a, p) => a + Math.abs(ringArea(p)), 0);
  log(
    `parkings ${parkings.length}, paved areas ${paved.length}, gates ${furniture.filter((f) => f.k === "gate").length}, urban areas ${urban.length} (${(urbanArea / 1e6).toFixed(2)} km²), bridge ways ${bridgeWays}`,
  );
  log(
    `power: ${powerPoles.length} poles/towers, ${powerLines.length} line ways, chimneys ${chimneys.length}, comm towers ${commTowers.length}, hunting stands ${huntingStands.length}, wayside crosses ${waysideCrosses.length}, wayside shrines ${allShrines.length}, street furniture ${furniture.length}, firepits ${firepits.length}`,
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

  const sculptStats = sculptTerrain(grid, {
    roads,
    rails,
    waters,
    waterLines,
    x0,
    z0,
    stepX,
    stepZ,
  });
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
  const terrainBuffer = Buffer.from(
    ints.buffer,
    ints.byteOffset,
    ints.byteLength,
  );

  // ---- full city dataset: meta (projection, terrain grid, class tables) plus
  // every feature layer, so the runtime needs nothing but these static files.
  const spawnHint = SPAWN_HINT
    ? project(SPAWN_HINT.lat, SPAWN_HINT.lon)
    : densestCluster(buildings);
  const lookAt = spawnHint.map(round1);
  const spawn = pickSpawn(roads, buildings, spawnHint);
  const inB = (x, z) => x >= T_X0 && x <= T_X1 && z >= T_Z0 && z <= T_Z1;
  const polyIn = (p) => {
    for (let i = 0; i + 1 < p.length; i += 2)
      if (inB(p[i], p[i + 1])) return true;
    return false;
  };
  const filt = (arr, getP) =>
    arr.filter((it) => {
      const p = getP(it);
      return Array.isArray(p) ? polyIn(p) : inB(it.x, it.z);
    });
  // Drop every feature lying entirely outside the terrain bounds, in
  // every layer: ways touching the extract bbox can sit kilometres past
  // the textured edge. Node layers are already bounds-checked and line
  // layers clipped in the pipeline; the polygon/centroid layers were
  // not, so parkings, roofs, platforms, pools, marketplaces, paved and
  // urban ground, way chimneys/fountains/shrines still rendered out
  // there. Features touching the bounds stay whole.
  const buildingsF = filt(buildings, (b) => b.p);
  const roadsF = filt(roads, (r) => r.p);
  const greensF = filt(greens, (g) => g.p);
  const watersF = filt(waters, (w) => w.p || w);
  const waterLinesF = filt(waterLines, (w) => w.p);
  const railsF = filt(rails, (r) => r.p);
  const parkingsF = filt(parkings, (p) => p.p);
  const pavedF = filt(paved, (p) => p.p);
  const urbanF = filt(urban, (p) => p);
  const treeRowsF = filt(treeRows, (r) => r.p);
  const stadiumAreasF = filt(stadiumAreas, (s) => s.p);
  const runningTracksF = filt(runningTracks, (r) => r.p);
  const swimmingPoolsF = filt(swimmingPools, (p) => p.p);
  const platformsF = filt(platforms, (p) => p.p || p.line);
  const roofOnlyF = filt(roofOnly, (r) => r.p);
  const busStationAreasF = filt(busStationAreas, (p) => p);
  const marketplacesF = filt(marketplaces, (p) => p);
  const fencesF = filt(fences, (f) => f.p);
  const powerLinesF = filt(powerLines, (p) => p.p);
  const chimneysF = filt(chimneys, () => null);
  const fountainsF = filt(fountains, () => null);
  const shrinesF = filt(allShrines, () => null);
  const furnitureF = filt(furniture, () => null);
  const treePointsF = treePoints.filter(([x, z]) => inB(x, z));
  const generated = new Date().toISOString();
  const cityData = {
    meta: {
      name: CITY_NAME,
      generated,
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
    buildings: buildingsF,
    roads: roadsF,
    greens: greensF,
    waters: watersF,
    waterLines: waterLinesF,
    rails: railsF,
    parkings: parkingsF,
    paved: pavedF,
    urban: urbanF,
    treePoints: treePointsF,
    treeRows: treeRowsF,
    fuelStations,
    trafficSignals,
    busStops,
    fountains: fountainsF,
    crossings,
    shelters,
    platforms: platformsF,
    roofOnly: roofOnlyF,
    busStationAreas: busStationAreasF,
    marketplaces: marketplacesF,
    fences: fencesF,
    stadiumAreas: stadiumAreasF,
    runningTracks: runningTracksF,
    swimmingPools: swimmingPoolsF,
    memorials,
    powerPoles,
    powerLines: powerLinesF,
    chimneys: chimneysF,
    commTowers,
    observationTowers,
    huntingStands,
    waysideCrosses,
    waysideShrines: shrinesF,
    furniture: furnitureF,
    firepits,
    cadastrals,
  };
  log(
    `city.json: ${buildingsF.length} buildings, ${roadsF.length} roads, ${railsF.length} rails, ` +
      `${greensF.length} greens, ${watersF.length}+${waterLinesF.length} water, ${parkingsF.length} parkings, ` +
      `${marketplacesF.length} marketplaces, ${treePointsF.length} tree points, ${fencesF.length} fences, ` +
      `${cadastrals.length} cadastral areas; spawn ${spawn.join(", ")}`,
  );

  // Stage the whole dataset, then commit it file by file with the manifest
  // LAST. The manifest is the commit marker: it versions every generated
  // file (runtime cache-busting) and carries byte lengths + SHA-256 hashes
  // the loader verifies, so a partial/interrupted bake or deploy can never
  // silently mix city/terrain/raster generations. Optional rasters that
  // were not produced this run are removed, not left stale.
  const staging = path.join(OUT_DIR, `.staging-${process.pid}-${Date.now()}`);
  fs.mkdirSync(staging, { recursive: true });
  try {
    fs.writeFileSync(path.join(staging, "terrain.bin"), terrainBuffer);
    writeCityJson(staging, cityData);
    const present = {
      "city.json": true,
      "terrain.bin": true,
      "chm.bin": await writeChm(grid, { x0, z0, stepX, stepZ }, staging),
      "lcm.bin": await writeLcm({ x0, z0, stepX, stepZ }, staging),
    };
    const files = {};
    for (const [name, isPresent] of Object.entries(present)) {
      if (!isPresent) continue;
      const data = fs.readFileSync(path.join(staging, name));
      files[name] = {
        bytes: data.byteLength,
        sha256: crypto.createHash("sha256").update(data).digest("hex"),
      };
    }
    const datasetId =
      generated.replace(/[^0-9A-Za-z]+/g, "-") +
      "-" +
      files["city.json"].sha256.slice(0, 12);
    fs.writeFileSync(
      path.join(staging, "data-manifest.json"),
      JSON.stringify({ schema: 1, datasetId, generated, files }, null, 2) +
        "\n",
    );
    for (const [name, isPresent] of Object.entries(present)) {
      const dest = path.join(OUT_DIR, name);
      if (isPresent) fs.renameSync(path.join(staging, name), dest);
      else fs.rmSync(dest, { force: true });
    }
    fs.renameSync(
      path.join(staging, "data-manifest.json"),
      path.join(OUT_DIR, "data-manifest.json"),
    );
    log(`dataset ${datasetId}: ${Object.keys(files).join(", ")}`);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }

  log(`wrote terrain outputs in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
