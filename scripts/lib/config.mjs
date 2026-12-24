// Shared configuration for the Cadca data pipeline: filesystem paths, the city
// bounding box, the local-metre projection and the terrain grid geometry.

import path from "node:path";
import { fileURLToPath } from "node:url";

// scripts/ directory (this file lives in scripts/lib/).
export const SCRIPTS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
// CITY_OUT_DIR lets a bake write somewhere other than public/data (e.g. a test run).
export const OUT_DIR = process.env.CITY_OUT_DIR
  ? path.resolve(process.env.CITY_OUT_DIR)
  : path.resolve(SCRIPTS_DIR, "../public/data");
export const CACHE_DIR = path.resolve(SCRIPTS_DIR, "../.cache");
// Hand-maintained data sources (green-overlay.geojson / .png), tracked in git.
export const OVERLAY_DIR = path.resolve(SCRIPTS_DIR, "../data");
export const PBF_FILE = path.join(CACHE_DIR, "zilinsky.osm.pbf");

export const PBF_URL =
  "https://download.openstreetmap.fr/extracts/europe/slovakia/zilinsky-latest.osm.pbf";

// Čadca, Slovakia — administrative bounds from Nominatim (~13.4 × 12.3 km).
export const BBOX = {
  minLat: 49.3807,
  maxLat: 49.5016,
  minLon: 18.713,
  maxLon: 18.8833,
};
export const CITY_NAME = "Čadca";
// Where the player starts (Námestie slobody, the main square). If null, the
// densest cluster of buildings is used instead.
export const SPAWN_HINT = { lat: 49.4383, lon: 18.7895 };

const R_EARTH = 6378137;
export const lat0 = (BBOX.minLat + BBOX.maxLat) / 2;
export const lon0 = (BBOX.minLon + BBOX.maxLon) / 2;
export const M_PER_DEG_LAT = (Math.PI / 180) * R_EARTH;
export const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((lat0 * Math.PI) / 180);

export const project = (lat, lon) => [
  (lon - lon0) * M_PER_DEG_LON,
  -(lat - lat0) * M_PER_DEG_LAT,
];

// Terrain grid: bbox + 300 m margin, sampled on a 1024² grid (~12.6 × 13.7 m).
// The margin keeps the horizon filled out around the playable bbox.
const MARGIN = 300;
export const NX = 1024,
  NZ = 1024;
export const T_X0 = (BBOX.minLon - lon0) * M_PER_DEG_LON - MARGIN;
export const T_X1 = (BBOX.maxLon - lon0) * M_PER_DEG_LON + MARGIN;
export const T_Z0 = -(BBOX.maxLat - lat0) * M_PER_DEG_LAT - MARGIN;
export const T_Z1 = -(BBOX.minLat - lat0) * M_PER_DEG_LAT + MARGIN;

export const log = (...a) => console.log(`[fetch]`, ...a);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
