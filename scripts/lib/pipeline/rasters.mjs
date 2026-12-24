// Optional auxiliary rasters: canopy height (CHM) and land-cover (LCM) grids.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fromArrayBuffer } from "geotiff";
import {
  NX, NZ, CACHE_DIR, OUT_DIR, OVERLAY_DIR, lat0, lon0, M_PER_DEG_LAT, M_PER_DEG_LON, project, log,
} from "../config.mjs";
import { latLonToUTM, makeLidarSampler, sampleGeoTiffToGrid } from "../lidar.mjs";
import { pointInPolyFlat } from "../geo.mjs";

export async function writeChm(grid, { x0, z0, stepX, stepZ }) {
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
}

// ---- manual green overlay (data/green-overlay.png + green-overlay.geojson)
// Applied on top of the Copernicus base so local fixes don't require editing
// the cached GeoTIFF. Classes: 0 none/built-up, 1 forest, 2 grass, 3 scrub, 4 farmland.
const LCM_COLORS = [
  { cls: 0, name: "none", rgb: [250, 0, 0] },
  { cls: 1, name: "forest", rgb: [0, 100, 0] },
  { cls: 2, name: "grass", rgb: [255, 255, 76] },
  { cls: 3, name: "scrub", rgb: [255, 187, 34] },
  { cls: 4, name: "farmland", rgb: [240, 150, 255] },
];
const LCM_CLASS_NAMES = {
  none: 0, clear: 0, clear_green: 0, built: 0, builtup: 0, "built-up": 0,
  forest: 1, tree: 1, trees: 1, tree_cover: 1, wood: 1,
  grass: 2, grassland: 2, meadow: 2, lawn: 2,
  scrub: 3, shrub: 3, shrubland: 3, bush: 3,
  farmland: 4, cropland: 4, crop: 4, field: 4, farm: 4,
};

function lcmClassFromValue(v) {
  if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 4) return v;
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  if (/^[0-4]$/.test(s)) return Number(s);
  return LCM_CLASS_NAMES[s] ?? null;
}

function lcmClassFromRgb(r, g, b) {
  let best = 0,
    bestD = Infinity;
  for (const c of LCM_COLORS) {
    const dr = r - c.rgb[0],
      dg = g - c.rgb[1],
      db = b - c.rgb[2];
    const d = dr * dr + dg * dg + db * db;
    if (d < bestD) {
      bestD = d;
      best = c.cls;
    }
  }
  return best;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a),
    pb = Math.abs(p - b),
    pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// Minimal non-interlaced 8-bit PNG reader (colour types 0/2/3/4/6) so the
// overlay mask can be painted in any image editor without a new dependency.
function decodePng(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++)
    if (buf[i] !== sig[i]) throw new Error("not a PNG");
  let pos = 8;
  let width = 0,
    height = 0,
    bitDepth = 0,
    colorType = 0,
    interlace = 0;
  let palette = null,
    trns = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "PLTE") palette = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
  }
  if (bitDepth !== 8)
    throw new Error(`unsupported PNG bit depth ${bitDepth} (expected 8-bit)`);
  if (interlace !== 0)
    throw new Error("interlaced PNGs are not supported");
  const channels =
    colorType === 0 ? 1
    : colorType === 2 ? 3
    : colorType === 3 ? 1
    : colorType === 4 ? 2
    : colorType === 6 ? 4
    : 0;
  if (!channels || !width || !height)
    throw new Error(`unsupported PNG format (colour type ${colorType})`);
  if (colorType === 3 && !palette) throw new Error("indexed PNG missing palette");
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(stride * height);
  let rp = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[rp++];
    const row = y * stride,
      prev = row - stride;
    for (let x = 0; x < stride; x++) {
      const cur = raw[rp++];
      const a = x >= channels ? out[row + x - channels] : 0;
      const b = y > 0 ? out[prev + x] : 0;
      const c = x >= channels && y > 0 ? out[prev + x - channels] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) pred = paethPredictor(a, b, c);
      else if (filter !== 0) throw new Error(`unsupported PNG filter ${filter}`);
      out[row + x] = (cur + pred) & 255;
    }
  }
  return { width, height, channels, colorType, palette, trns, data: out };
}

function applyPngOverlay(lcm, file, nx, nz) {
  const png = decodePng(fs.readFileSync(file));
  if (png.width !== nx || png.height !== nz)
    throw new Error(
      `expected ${nx}x${nz} (terrain grid), got ${png.width}x${png.height}`,
    );
  let painted = 0,
    changed = 0;
  for (let y = 0; y < nz; y++) {
    for (let x = 0; x < nx; x++) {
      let r, g, b, a = 255;
      const p = y * png.width + x;
      if (png.colorType === 3) {
        const idx = png.data[p];
        const pi = idx * 3;
        r = png.palette[pi];
        g = png.palette[pi + 1];
        b = png.palette[pi + 2];
        if (png.trns && idx < png.trns.length) a = png.trns[idx];
      } else {
        const q = p * png.channels;
        if (png.colorType === 0) {
          r = g = b = png.data[q];
        } else if (png.colorType === 4) {
          r = g = b = png.data[q];
          a = png.data[q + 1];
        } else {
          r = png.data[q];
          g = png.data[q + 1];
          b = png.data[q + 2];
          if (png.colorType === 6) a = png.data[q + 3];
        }
      }
      if (a < 128) continue;
      painted++;
      const cls = lcmClassFromRgb(r, g, b);
      const k = y * nx + x;
      if (lcm[k] !== cls) {
        lcm[k] = cls;
        changed++;
      }
    }
  }
  return { painted, changed };
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++)
    c = crcTable[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

// Writes a 1024x1024 opaque reference image of the current lcm.bin so the
// overlay mask can be painted on top of it in an image editor. Not read by
// the build; only green-overlay.png / .geojson are applied.
export function writeLcmTemplate(
  outFile = path.join(OVERLAY_DIR, "green-overlay-reference.png"),
) {
  const lcmFile = path.join(OUT_DIR, "lcm.bin");
  if (!fs.existsSync(lcmFile))
    throw new Error("missing public/data/lcm.bin; run `npm run lcm` first");
  const lcm = fs.readFileSync(lcmFile);
  if (lcm.length !== NX * NZ)
    throw new Error(`lcm.bin has ${lcm.length} bytes, expected ${NX * NZ}`);
  const stride = NX * 4;
  const raw = Buffer.alloc((stride + 1) * NZ);
  const colors = LCM_COLORS.map((c) => c.rgb);
  for (let y = 0; y < NZ; y++) {
    const row = y * (stride + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < NX; x++) {
      const rgb = colors[lcm[y * NX + x]] || [0, 0, 0];
      const q = row + 1 + x * 4;
      raw[q] = rgb[0];
      raw[q + 1] = rgb[1];
      raw[q + 2] = rgb[2];
      raw[q + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(NX, 0);
  ihdr.writeUInt32BE(NZ, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  fs.mkdirSync(OVERLAY_DIR, { recursive: true });
  fs.writeFileSync(outFile, png);
  log(
    `lcm: wrote ${NX}×${NZ} reference mask -> ${path.relative(process.cwd(), outFile)}`,
  );
}

function fillFlatRing(nx, nz, x0, z0, stepX, stepZ, p, mark) {
  const np = p.length / 2;
  let minZ = Infinity,
    maxZ = -Infinity;
  for (let i = 1; i < p.length; i += 2) {
    if (p[i] < minZ) minZ = p[i];
    if (p[i] > maxZ) maxZ = p[i];
  }
  const j0 = Math.max(0, Math.ceil((minZ - z0) / stepZ));
  const j1 = Math.min(nz - 1, Math.floor((maxZ - z0) / stepZ));
  const xs = [];
  for (let j = j0; j <= j1; j++) {
    const z = z0 + j * stepZ;
    xs.length = 0;
    for (let i = 0, q = np - 1; i < np; q = i++) {
      const zi = p[i * 2 + 1],
        zq = p[q * 2 + 1];
      if (zi > z !== zq > z) {
        const t = (z - zq) / (zi - zq);
        xs.push(p[q * 2] + (p[i * 2] - p[q * 2]) * t);
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const row = j * nx;
    for (let s = 0; s + 1 < xs.length; s += 2) {
      const i0 = Math.max(0, Math.ceil((xs[s] - x0) / stepX));
      const i1 = Math.min(nx - 1, Math.floor((xs[s + 1] - x0) / stepX));
      for (let i = i0; i <= i1; i++) mark(row + i);
    }
  }
}

function applyGeoJsonOverlay(lcm, file, nx, nz, x0, z0, stepX, stepZ) {
  const gj = JSON.parse(fs.readFileSync(file, "utf8"));
  const features =
    gj.type === "FeatureCollection" ? gj.features || []
    : gj.type === "Feature" ? [gj]
    : Array.isArray(gj) ? gj
    : [];
  let applied = 0,
    skipped = 0,
    changed = 0;
  for (const feature of features) {
    if (!feature) continue;
    const props = feature.properties || {};
    const rawClass = props.class ?? props.green ?? props.landcover ?? props.type;
    const cls = lcmClassFromValue(rawClass);
    const geom = feature.geometry;
    if (cls === null || !geom) {
      skipped++;
      continue;
    }
    const polygons =
      geom.type === "Polygon" ? [geom.coordinates]
      : geom.type === "MultiPolygon" ? geom.coordinates
      : null;
    if (!polygons) {
      skipped++;
      continue;
    }
    const toLocal = (ring) => {
      const out = new Float64Array(ring.length * 2);
      for (let i = 0; i < ring.length; i++) {
        const [lon, lat] = ring[i];
        const [x, z] = project(lat, lon);
        out[i * 2] = x;
        out[i * 2 + 1] = z;
      }
      return out;
    };
    for (const poly of polygons) {
      if (!poly?.length) continue;
      const outer = toLocal(poly[0]);
      if (outer.length < 6) continue;
      const holes = poly
        .slice(1)
        .map(toLocal)
        .filter((h) => h.length >= 6);
      const cells = [];
      fillFlatRing(nx, nz, x0, z0, stepX, stepZ, outer, (k) => {
        if (holes.length) {
          const i = k % nx,
            j = (k / nx) | 0;
          const cx = x0 + i * stepX,
            cz = z0 + j * stepZ;
          for (const h of holes)
            if (pointInPolyFlat(cx, cz, h)) return;
        }
        cells.push(k);
      });
      for (const k of cells) {
        if (lcm[k] !== cls) {
          lcm[k] = cls;
          changed++;
        }
      }
    }
    applied++;
  }
  return { applied, skipped, changed };
}

export async function writeLcm({ x0, z0, stepX, stepZ }) {
  // ---- optional land-cover import (Copernicus/WorldCover-style RGB GeoTIFF)
  // Drop a classified RGB GeoTIFF (e.g. coverage.tiff) in .cache/ to bake green coverage.
  // Manual corrections in data/green-overlay.png and data/green-overlay.geojson
  // are applied on top. Writes public/data/lcm.bin (Uint8, NX*NZ) with classes:
  // 0 none, 1 forest, 2 grass, 3 scrub, 4 farmland.
  const lcm = new Uint8Array(NX * NZ);
  const lcmPath = [
    path.join(CACHE_DIR, "coverage.tiff"),
    path.join(CACHE_DIR, "coverage.tif"),
    path.join(CACHE_DIR, "lcm.tif"),
    path.join(CACHE_DIR, "lcm.tiff"),
  ].find((p) => fs.existsSync(p));
  let baseUsed = false;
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
          lcm[j * NX + i] = classOf(raster[idx], raster[idx + 1], raster[idx + 2]);
        }
      }
      baseUsed = true;
    } catch (e) {
      log(`lcm: base import failed: ${e.message}`);
    }
  }

  let overlayUsed = false;
  const pngPath = path.join(OVERLAY_DIR, "green-overlay.png");
  if (fs.existsSync(pngPath)) {
    try {
      const st = applyPngOverlay(lcm, pngPath, NX, NZ);
      overlayUsed = true;
      log(
        `lcm: overlay green-overlay.png: ${st.painted} painted cells (${st.changed} changed)`,
      );
    } catch (e) {
      log(`lcm: overlay green-overlay.png skipped: ${e.message}`);
    }
  }
  const geoPath = [
    path.join(OVERLAY_DIR, "green-overlay.geojson"),
    path.join(OVERLAY_DIR, "green-overlay.json"),
  ].find((p) => fs.existsSync(p));
  if (geoPath) {
    try {
      const st = applyGeoJsonOverlay(lcm, geoPath, NX, NZ, x0, z0, stepX, stepZ);
      overlayUsed = true;
      log(
        `lcm: overlay ${path.basename(geoPath)}: ${st.applied} features (${st.changed} cells changed${st.skipped ? `, ${st.skipped} skipped` : ""})`,
      );
    } catch (e) {
      log(`lcm: overlay ${path.basename(geoPath)} skipped: ${e.message}`);
    }
  }

  if (!lcmPath && !overlayUsed) {
    log("lcm: no land-cover GeoTIFF found in .cache (coverage.tiff/lcm.tif).");
    return;
  }
  if (!baseUsed && !overlayUsed) return;

  const classCounts = [0, 0, 0, 0, 0];
  let filled = 0;
  for (let k = 0; k < lcm.length; k++) {
    const c = lcm[k];
    if (c) {
      filled++;
      classCounts[c]++;
    }
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(OUT_DIR, "lcm.bin"),
    Buffer.from(lcm.buffer, lcm.byteOffset, lcm.byteLength),
  );
  log(
    `lcm: wrote ${NX}×${NZ} land-cover grid (${filled} green cells; forest=${classCounts[1]} grass=${classCounts[2]} scrub=${classCounts[3]} farmland=${classCounts[4]}) -> lcm.bin`,
  );
}
