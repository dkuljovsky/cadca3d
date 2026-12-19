// LiDAR terrain: the �GKK SR DMR 5.0 WCS download (cached as a raw mosaic),
// NoData filling, GeoTIFF sampling and the bilinear height sampler.

import fs from "node:fs";
import path from "node:path";
import { fromArrayBuffer } from "geotiff";
import { lat0, lon0, M_PER_DEG_LAT, M_PER_DEG_LON, CACHE_DIR, log, sleep } from "./config.mjs";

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
const LIDAR_MIN = -200,
  LIDAR_MAX = 4000; // plausible ellipsoidal heights (m)
// ETRS89 ellipsoidal heights → Bpv normal heights: subtract the quasigeoid
// height (~EGM2008) at the map centre (49.44°N, 18.80°E). Local agreement is
// sub-decimetre across the bbox and reproduces the 373–910 m altitude range.
const QUASIGEOID_M = 42.64;

// Transverse Mercator on GRS80 / ETRS89-TM34 (UTM zone 34N, central meridian 21°E).
export function latLonToUTM(latDeg, lonDeg) {
  const a = 6378137,
    f = 1 / 298.257223563,
    k0 = 0.9996,
    cm = (21 * Math.PI) / 180;
  const e2 = f * (2 - f),
    ep2 = e2 / (1 - e2);
  const phi = (latDeg * Math.PI) / 180,
    dl = (lonDeg * Math.PI) / 180 - cm;
  const sp = Math.sin(phi),
    cp = Math.cos(phi),
    tp = Math.tan(phi);
  const Nrad = a / Math.sqrt(1 - e2 * sp * sp);
  const T = tp * tp,
    C = ep2 * cp * cp,
    A = cp * dl;
  const e4 = e2 * e2,
    e6 = e4 * e2;
  const M =
    a *
    ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * phi -
      ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * phi) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * phi) -
      ((35 * e6) / 3072) * Math.sin(6 * phi));
  const E =
    500000 +
    k0 *
      Nrad *
      (A +
        ((1 - T + C) * A ** 3) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120);
  const N =
    k0 *
    (M +
      Nrad *
        tp *
        ((A * A) / 2 +
          ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720));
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
    else {
      data[i] = 0;
      filled++;
    }
  }
  if (!filled) return;

  const levels = [{ w, h, v: data, k: known }];
  for (;;) {
    const L = levels[levels.length - 1];
    if (L.w <= 4 || L.h <= 4) break;
    const cw = (L.w + 1) >> 1,
      ch = (L.h + 1) >> 1;
    const v = new Float32Array(cw * ch),
      k = new Uint8Array(cw * ch);
    for (let y = 0; y < ch; y++)
      for (let x = 0; x < cw; x++) {
        let sum = 0,
          cnt = 0;
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) {
            const fx = x * 2 + dx,
              fy = y * 2 + dy;
            if (fx >= L.w || fy >= L.h) continue;
            const j = fy * L.w + fx;
            if (L.k[j]) {
              sum += L.v[j];
              cnt++;
            }
          }
        const i = y * cw + x;
        if (cnt) {
          v[i] = sum / cnt;
          k[i] = 1;
        }
      }
    levels.push({ w: cw, h: ch, v, k });
  }

  // In-place Gauss–Seidel relaxation of unknown cells toward the average of
  // their four neighbours; known cells never move.
  const relax = (L, passes) => {
    const { w: lw, h: lh, v, k } = L;
    for (let p = 0; p < passes; p++) {
      for (let y = 0; y < lh; y++)
        for (let x = 0; x < lw; x++) {
          const i = y * lw + x;
          if (k[i]) continue;
          let sum = 0,
            cnt = 0;
          if (x > 0) {
            sum += v[i - 1];
            cnt++;
          }
          if (x < lw - 1) {
            sum += v[i + 1];
            cnt++;
          }
          if (y > 0) {
            sum += v[i - lw];
            cnt++;
          }
          if (y < lh - 1) {
            sum += v[i + lw];
            cnt++;
          }
          if (cnt) v[i] = sum / cnt;
        }
    }
  };
  const upsample = (C, x, y) => {
    const cx = Math.min(C.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5));
    const cy = Math.min(C.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
    const x0 = Math.floor(cx),
      y0 = Math.floor(cy);
    const x1 = Math.min(C.w - 1, x0 + 1),
      y1 = Math.min(C.h - 1, y0 + 1);
    const fx = cx - x0,
      fy = cy - y0;
    return (
      (C.v[y0 * C.w + x0] * (1 - fx) + C.v[y0 * C.w + x1] * fx) * (1 - fy) +
      (C.v[y1 * C.w + x0] * (1 - fx) + C.v[y1 * C.w + x1] * fx) * fy
    );
  };

  const top = levels.length - 1;
  relax(levels[top], 200);
  for (let l = top - 1; l >= 0; l--) {
    const L = levels[l],
      C = levels[l + 1];
    for (let y = 0; y < L.h; y++)
      for (let x = 0; x < L.w; x++) {
        const i = y * L.w + x;
        if (!L.k[i]) L.v[i] = upsample(C, x, y);
      }
    relax(L, l === 0 ? 80 : 12);
  }
  log(`  lidar: filled ${filled} nodata pixels (outside Slovak territory)`);
}

export async function fetchLidar(x0, z0, x1, z1) {
  // WCS request extent = UTM bounding box of the four terrain-grid corners + pad
  let eMin = Infinity,
    eMax = -Infinity,
    nMin = Infinity,
    nMax = -Infinity;
  for (const [x, z] of [
    [x0, z0],
    [x1, z0],
    [x0, z1],
    [x1, z1],
  ]) {
    const lat = lat0 - z / M_PER_DEG_LAT,
      lon = lon0 + x / M_PER_DEG_LON;
    const [E, N] = latLonToUTM(lat, lon);
    if (E < eMin) eMin = E;
    if (E > eMax) eMax = E;
    if (N < nMin) nMin = N;
    if (N > nMax) nMax = N;
  }
  const PAD = 60;
  const E0 = Math.floor((eMin - PAD) / 10) * 10,
    E1 = Math.ceil((eMax + PAD) / 10) * 10;
  const N0 = Math.floor((nMin - PAD) / 10) * 10,
    N1 = Math.ceil((nMax + PAD) / 10) * 10;

  let meta = null;
  if (fs.existsSync(LIDAR_META) && fs.existsSync(LIDAR_BIN)) {
    try {
      const m = JSON.parse(fs.readFileSync(LIDAR_META, "utf8"));
      if (
        m.w > 0 &&
        m.h > 0 &&
        m.source === LIDAR_SRC &&
        m.scaleFactor === LIDAR_SF &&
        m.req &&
        m.req.E0 === E0 &&
        m.req.E1 === E1 &&
        m.req.N0 === N0 &&
        m.req.N1 === N1 &&
        fs.statSync(LIDAR_BIN).size === m.w * m.h * 4
      )
        meta = m;
    } catch {
      meta = null;
    }
  }
  if (meta) {
    log(
      `lidar: using cached DMR 5.0 mosaic ${meta.w}×${meta.h} @ ${(1 / LIDAR_SF).toFixed(0)} m`,
    );
    const raw = fs.readFileSync(LIDAR_BIN);
    let data;
    if (raw.byteOffset % 4 === 0)
      data = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
    else {
      data = new Float32Array(raw.byteLength / 4);
      Buffer.from(data.buffer).set(raw);
    }
    return { data, w: meta.w, h: meta.h, bbox: meta.bbox };
  }

  const url = `${WCS_URL}&subset=E(${E0},${E1})&subset=N(${N0},${N1})&scaleFactor=${LIDAR_SF}`;
  log(
    `lidar: requesting DMR 5.0 (${E1 - E0}×${N1 - N0} m @ ${(1 / LIDAR_SF).toFixed(0)} m, ~30 MB) …`,
  );
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const t0 = Date.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(480_000) });
      const buf = Buffer.from(await res.arrayBuffer());
      if (!res.ok)
        throw new Error(
          `HTTP ${res.status} ${buf.toString("utf8").replace(/\s+/g, " ").slice(0, 120)}`,
        );
      if (buf.length < 1000 || buf[0] !== 0x4d || buf[1] !== 0x4d)
        throw new Error(`not a TIFF (${buf.length} bytes)`);
      const tiff = await fromArrayBuffer(
        buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      );
      const img = await tiff.getImage();
      const w = img.getWidth(),
        h = img.getHeight();
      const bbox = (await img.getBoundingBox()).map(Number);
      const raster = await img.readRasters();
      const src = raster[0];
      const data = new Float32Array(w * h);
      for (let i = 0; i < data.length; i++) data[i] = src[i];
      fillLidarNoData(data, w, h);
      meta = {
        source: LIDAR_SRC,
        scaleFactor: LIDAR_SF,
        w,
        h,
        bbox,
        req: { E0, E1, N0, N1 },
        vertical:
          "ellipsoidal ETRS89 heights (m); subtract QUASIGEOID_M for Bpv",
        fetched: new Date().toISOString(),
      };
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(
        LIDAR_BIN,
        Buffer.from(data.buffer, data.byteOffset, data.byteLength),
      );
      fs.writeFileSync(LIDAR_META, JSON.stringify(meta));
      log(
        `lidar: got ${w}×${h} mosaic (${(buf.length / 1e6).toFixed(1)} MB) in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
      );
      return { data, w, h, bbox };
    } catch (e) {
      lastErr = e;
      log(
        `  lidar attempt ${attempt} failed: ${e.message} (${((Date.now() - t0) / 1000).toFixed(1)}s)`,
      );
      if (attempt < 4) await sleep(4000 * attempt);
    }
  }
  throw new Error(
    `LiDAR (DMR 5.0) download failed: ${lastErr && lastErr.message}`,
  );
}

export function makeLidarSampler(lidar) {
  const { data, w, h, bbox } = lidar;
  const px = (bbox[2] - bbox[0]) / w,
    py = (bbox[3] - bbox[1]) / h;
  const maxX = w - 1,
    maxY = h - 1;
  return (lat, lon) => {
    const [E, N] = latLonToUTM(lat, lon);
    let cx = (E - bbox[0]) / px - 0.5;
    let cy = (bbox[3] - N) / py - 0.5;
    if (cx < 0) cx = 0;
    else if (cx > maxX) cx = maxX;
    if (cy < 0) cy = 0;
    else if (cy > maxY) cy = maxY;
    const ix = Math.floor(cx),
      iy = Math.floor(cy);
    const jx = ix < maxX ? ix + 1 : ix,
      jy = iy < maxY ? iy + 1 : iy;
    const fx = cx - ix,
      fy = cy - iy;
    const r0 = iy * w,
      r1 = jy * w;
    const a = data[r0 + ix],
      b = data[r0 + jx],
      c = data[r1 + ix],
      d = data[r1 + jx];
    return (
      (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy - QUASIGEOID_M
    );
  };
}

export async function sampleGeoTiffToGrid(
  filePath,
  gridW,
  gridH,
  x0,
  z0,
  stepX,
  stepZ,
) {
  const raw = fs.readFileSync(filePath);
  const tiff = await fromArrayBuffer(
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
  );
  const image = await tiff.getImage();
  const width = image.getWidth();
  const height = image.getHeight();
  const bbox = image.getBoundingBox(); // [minX,minY,maxX,maxY]
  const noData = image.getGDALNoData();
  log(
    `dsm: GeoTIFF ${width}×${height}, bbox=[${bbox.map((v) => v.toFixed(1)).join(", ")}], nodata=${noData}`,
  );
  const [raster] = await image.readRasters({ interleave: true });
  const isProjected = Math.abs(bbox[0]) > 1000 || Math.abs(bbox[2]) > 1000; // meters (e.g. EPSG:3046)
  const isLonLat =
    !isProjected && Math.abs(bbox[0]) <= 180 && Math.abs(bbox[2]) <= 180;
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
        sx = ((E - bbox[0]) / (bbox[2] - bbox[0])) * width;
        sy = ((bbox[3] - N) / (bbox[3] - bbox[1])) * height;
      } else if (isLonLat) {
        sx = ((lon - bbox[0]) / (bbox[2] - bbox[0])) * width;
        sy = ((bbox[3] - lat) / (bbox[3] - bbox[1])) * height;
      } else {
        continue;
      }
      if (sx < 0 || sy < 0 || sx > width - 1 || sy > height - 1) continue;
      const ix = Math.floor(sx),
        iy = Math.floor(sy);
      const jx = Math.min(width - 1, ix + 1),
        jy = Math.min(height - 1, iy + 1);
      const fx = sx - ix,
        fy = sy - iy;
      const v00 = raster[iy * width + ix];
      const v10 = raster[iy * width + jx];
      const v01 = raster[jy * width + ix];
      const v11 = raster[jy * width + jx];
      const vals = [v00, v10, v01, v11];
      if (
        vals.some(
          (v) =>
            v == null ||
            !Number.isFinite(v) ||
            (noData != null && Math.abs(v - noData) < 0.01) ||
            v < LIDAR_MIN ||
            v > LIDAR_MAX,
        )
      )
        continue;
      const v =
        (v00 + (v10 - v00) * fx) * (1 - fy) + (v01 + (v11 - v01) * fx) * fy;
      // DMR/DSM products from ÚGKK are ellipsoidal heights; convert to quasigeoid like DMR sampler.
      const h = isProjected && v > 100 ? v - QUASIGEOID_M : v;
      if (Number.isFinite(h)) {
        out[j * gridW + i] = h;
        filled++;
      }
    }
  }
  log(`dsm: sampled ${filled}/${gridW * gridH} grid points`);
  return out;
}
