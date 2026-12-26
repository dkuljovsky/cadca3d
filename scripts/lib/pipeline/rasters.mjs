// Optional auxiliary rasters: canopy height (CHM) and land-cover (LCM) grids.

import fs from "node:fs";
import path from "node:path";
import { fromArrayBuffer } from "geotiff";
import {
  NX,
  NZ,
  CACHE_DIR,
  OUT_DIR,
  lat0,
  lon0,
  M_PER_DEG_LAT,
  M_PER_DEG_LON,
  log,
} from "../config.mjs";
import {
  latLonToUTM,
  makeLidarSampler,
  sampleGeoTiffToGrid,
} from "../lidar.mjs";

// Copernicus green cover is conservative around built-up areas. Grow every
// green cell outward by 1.5 grid cells (~20 m) into non-green cells, keeping
// the nearest green cell's class. Existing green cells are left untouched.
function growGreen(lcm, nx, nz, stepX, stepZ) {
  const GROW_CELLS = 1.1;
  const src = lcm.slice();
  const reach = GROW_CELLS * Math.max(stepX, stepZ);
  const reach2 = reach * reach;
  const r = Math.ceil(GROW_CELLS);
  let added = 0;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (src[k]) continue;
      let best = 0;
      let bestD = reach2 + 1;
      for (let dj = -r; dj <= r; dj++) {
        const jj = j + dj;
        if (jj < 0 || jj >= nz) continue;
        for (let di = -r; di <= r; di++) {
          const ii = i + di;
          if (ii < 0 || ii >= nx) continue;
          const c = src[jj * nx + ii];
          if (!c) continue;
          const dx = di * stepX;
          const dz = dj * stepZ;
          const d = dx * dx + dz * dz;
          if (d < bestD || (d === bestD && c < best)) {
            bestD = d;
            best = c;
          }
        }
      }
      if (best) {
        lcm[k] = best;
        added++;
      }
    }
  }
  return added;
}

export async function writeChm(
  grid,
  { x0, z0, stepX, stepZ },
  outDir = OUT_DIR,
) {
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
      path.join(outDir, "chm.bin"),
      Buffer.from(chm.buffer, chm.byteOffset, chm.byteLength),
    );
    log(
      `chm: wrote ${NX}×${NZ} canopy-height grid (${chmFilled} cells > 0.5m) -> chm.bin`,
    );
    return true;
  }
  log(
    "chm: no DSM source found (.cache/dsm.tif or .cache/dsm-mosaic.bin+json). Trees will use procedural heights until a DSM/DMP source is provided.",
  );
  return false;
}

export async function writeLcm({ x0, z0, stepX, stepZ }, outDir = OUT_DIR) {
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
      const grown = growGreen(lcm, NX, NZ, stepX, stepZ);
      if (grown) {
        filled = 0;
        classCounts.fill(0);
        for (let k = 0; k < lcm.length; k++) {
          const c = lcm[k];
          if (c) {
            filled++;
            classCounts[c]++;
          }
        }
      }
      fs.writeFileSync(
        path.join(outDir, "lcm.bin"),
        Buffer.from(lcm.buffer, lcm.byteOffset, lcm.byteLength),
      );
      log(
        `lcm: wrote ${NX}×${NZ} land-cover grid (${filled} green cells, +${grown} grown; forest=${classCounts[1]} grass=${classCounts[2]} scrub=${classCounts[3]} farmland=${classCounts[4]}) -> lcm.bin`,
      );
      return true;
    } catch (e) {
      log(`lcm: failed: ${e.message}`);
      return false;
    }
  }
  log("lcm: no land-cover GeoTIFF found in .cache (coverage.tiff/lcm.tif).");
  return false;
}
