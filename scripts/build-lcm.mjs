// Rebuilds public/data/lcm.bin from the cached Copernicus GeoTIFF plus the
// manual overlays in data/ (green-overlay.png / green-overlay.geojson).
// Faster than a full `npm run fetch` while iterating on green corrections.
// Pass --template to export a pixel-aligned reference PNG of the current lcm.

import { NX, NZ, T_X0, T_Z0, T_X1, T_Z1 } from "./lib/config.mjs";
import { writeLcm, writeLcmTemplate } from "./lib/pipeline/rasters.mjs";

if (process.argv.includes("--template")) {
  writeLcmTemplate();
} else {
  const x0 = T_X0,
    x1 = T_X1,
    z0 = T_Z0,
    z1 = T_Z1;
  const stepX = (x1 - x0) / (NX - 1);
  const stepZ = (z1 - z0) / (NZ - 1);
  await writeLcm({ x0, z0, stepX, stepZ });
}
