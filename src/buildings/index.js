// Assembles the baked city buildings into spatially chunked wall/roof
// meshes (distance-culled in main.js) plus the walking-collision hash.

import * as THREE from "three";
import { makeFacadeSet, facadeStyleForBuilding, makeRoofMaps } from "../textures/index.js";
import { hash01 } from "../geo.js";
import { FLOORS_PER_TILE, FLOOR, U_TILE, FASCIA_COLS } from "./shared.js";
import { makeBuf, appendBuf } from "./geometry.js";
import {
  roofMetrics, emitRoofSurfaces, addChimney, addSkylight, addFlatRoof, addParapet,
  addRooftopClutter, pickRoofShape, roofHeightFor, roofRectFitsFootprint, emitFootprintRoof,
} from "./roofs.js";
import { addBalconies, addAwnings } from "./details.js";
import { addLandmarkDeco } from "./landmarks.js";
import { createTimeSlicer } from "../coop.js";
import { isGrandstand } from "../nature/stadiums.js";
import { isObservationTower } from "../nature/observationTowers.js";

const COLLISION_CELL = 32;
const DETAIL_CHUNK = 192;   // metres per spatial bucket of roof/facade detail
const METAL_ROOF_MATS = new Set(["metal", "metal_sheet", "sheet_metal", "tin", "zinc", "copper"]);

export async function buildBuildings(city, terrain, anisotropy = 8) {
  const slice = createTimeSlicer();
  const WALL_STYLES = ["default", "residential", "apartment", "commercial", "industrial", "historic", "church", "retail", "garage", "mall", "government", "office"];
  // Walls and roofs are bucketed into spatial chunks instead of a few
  // city-wide meshes: merged geometry can never be culled, so the whole town
  // used to be vertex-processed (and re-drawn into the shadow map) every
  // time. Per-chunk meshes make frustum + distance culling effective.
  const CHUNK = 1024; // metres per spatial bucket
  const chunkKeyAt = (x, z) => Math.floor(x / CHUNK) + "," + Math.floor(z / CHUNK);
  const walls = {}; // style -> Map(chunkKey -> buf)
  for (const st of WALL_STYLES) walls[st] = new Map();
  const roofs = { tile: new Map(), metal: new Map(), flat: new Map() }; // kind -> Map(chunkKey -> buf)
  const bufIn = (map, key) => {
    let b = map.get(key);
    if (!b) map.set(key, (b = makeBuf()));
    return b;
  };
  const deco = { pos: [], nor: [], uv: [], col: [], idx: [] };
  const detail = makeBuf();       // structural pieces, always drawn
  const detailChunks = new Map(); // ornamental pieces, bucketed by location for distance culling
  // Far building silhouettes: one low-poly, texture-free mesh per spatial chunk.
  const buildingLod = new Map();
  const lodBufIn = (key) => {
    let b = buildingLod.get(key);
    if (!b) buildingLod.set(key, (b = makeBuf()));
    return b;
  };
  const shapes = [];
  const grid = new Map();
  const col = new THREE.Color();
  const v2 = new THREE.Vector2();

  for (let bi = 0; bi < city.buildings.length; bi++) {
    if ((bi & 15) === 0) await slice();
    const b = city.buildings[bi];
    const p = b.p;
    const n = p.length / 2 - 1; // last point repeats the first
    if (n < 3) continue;

    if (isGrandstand(b, city) || isObservationTower(b)) {
      // Grandstand tiers / observation tower built separately; keep only collision.
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      let maxH = -Infinity;
      const fp = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        fp[i * 2] = p[i * 2]; fp[i * 2 + 1] = p[i * 2 + 1];
        minX = Math.min(minX, p[i * 2]); maxX = Math.max(maxX, p[i * 2]);
        minZ = Math.min(minZ, p[i * 2 + 1]); maxZ = Math.max(maxZ, p[i * 2 + 1]);
        maxH = Math.max(maxH, terrain.heightAt(p[i * 2], p[i * 2 + 1]));
      }
      const si = shapes.length;
      shapes.push({ p: fp, minX, maxX, minZ, maxZ, topY: maxH + b.h, baseY: maxH });
      const cx0 = Math.floor(minX / COLLISION_CELL), cx1 = Math.floor(maxX / COLLISION_CELL);
      const cz0 = Math.floor(minZ / COLLISION_CELL), cz1 = Math.floor(maxZ / COLLISION_CELL);
      for (let cz = cz0; cz <= cz1; cz++)
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cx + "," + cz;
          let arr = grid.get(key);
          if (!arr) grid.set(key, (arr = []));
          arr.push(si);
        }
      continue;
    }

    // signed area: > 0 means counter-clockwise in (x, z)
    let area2 = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      area2 += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1];
    }
    if (Math.abs(area2) < 2) continue;
    const m = roofMetrics(p, n);
    const ccw = area2 > 0;
    const vx = (i) => p[(ccw ? i : n - 1 - i) * 2];
    const vz = (i) => p[(ccw ? i : n - 1 - i) * 2 + 1];

    // ground-following base, flat roof above the highest corner
    let minH = Infinity, maxH = -Infinity;
    for (let i = 0; i < n; i++) {
      const hh = terrain.heightAt(p[i * 2], p[i * 2 + 1]);
      if (hh < minH) minH = hh;
      if (hh > maxH) maxH = hh;
    }
    const baseY = minH - 2.5;
    const topY = maxH + b.h;
    const wallH = topY - baseY;
    if (wallH < 0.5) continue;

    // Facade rows are anchored to the real ground level (not the buried wall
    // base) so doors, shopfronts and plinths sit at street level.
    const groundY = (minH + maxH) * 0.5 + 0.03;
    const shownFloors = Math.max(1, Math.min(FLOORS_PER_TILE, Math.round((topY - groundY) / FLOOR)));
    const floorH = Math.max(2.0, (topY - groundY) / shownFloors);
    const tileH = floorH * FLOORS_PER_TILE;
    const vBase = (baseY - groundY) / tileH;
    const vTop = shownFloors / FLOORS_PER_TILE;

    col.setHex(b.c);
    if (b.lm && (b.lm.t === "church" || b.lm.t === "historic" || b.lm.t === "townhall")) {
      // stone / plaster look for notable masonry landmarks
      col.lerp(new THREE.Color(0xd8d2c6), b.lm.t === "townhall" ? 0.25 : 0.45);
    } else if (b.lm && b.lm.t === "chapel") {
      // chapels: lighter warm plaster, distinct from large stone churches
      col.lerp(new THREE.Color(0xf2ead8), 0.55);
    } else if (b.lm && b.lm.t === "cultural") {
      // signature civic/cultural building: clean light plaster with slight warmth
      col.lerp(new THREE.Color(0xf0ebe2), 0.55);
    }
    const shade = 0.9 + hash01(bi * 1.37 + 3) * 0.18;
    let cr = col.r * shade, cg = col.g * shade, cb = col.b * shade;
    const facadeStyle = facadeStyleForBuilding(b);
    // Retail texture: white/metallic base with a few light lower-half shades.
    if (facadeStyle === "retail") {
      const retailTints = [
        [1.00, 1.00, 1.00], // white
        [0.96, 0.96, 0.94], // off-white
        [0.93, 0.94, 0.96], // cool light gray
        [0.98, 0.96, 0.92], // warm cream
        [0.90, 0.92, 0.93], // light steel
      ];
      const t = retailTints[Math.abs((((b.p?.[0] || 0) * 10) | 0) + (((b.p?.[1] || 0) * 10) | 0) * 7) % retailTints.length];
      cr = t[0]; cg = t[1]; cb = t[2];
    } else if (facadeStyle === "mall") {
      // Keep glass texture's blue-gray tone.
      cr = 1; cg = 1; cb = 1;
    } else if (facadeStyle === "garage") {
      const garageTints = [
        [0.92, 0.93, 0.94], // light metallic
        [0.86, 0.87, 0.88], // steel
        [0.95, 0.94, 0.90], // light cream
        [0.82, 0.83, 0.84], // darker metal
        [0.88, 0.90, 0.86], // pale green-gray
      ];
      const t = garageTints[Math.abs((((b.p?.[0] || 0) * 10) | 0) + (((b.p?.[1] || 0) * 10) | 0) * 5) % garageTints.length];
      cr = t[0]; cg = t[1]; cb = t[2];
    }
    // Per-building bay offset so identical styles don't repeat the same
    // window/curtain/door pattern in lockstep down a street. Quarter-tile
    // steps keep windows on the bay grid; v stays ground-anchored.
    const uOff = Math.floor(hash01(bi * 3.71 + p[0] * 0.013) * 4) * 0.25;
    const lodKey = chunkKeyAt(p[0], p[1]);
    const L = lodBufIn(lodKey);
    // The distant proxy is an oriented four-sided footprint: enough to retain
    // the street-block silhouette, without facade rows, roof details or textures.
    const ca = (m.minA + m.maxA) * 0.5;
    const cp = (m.minP + m.maxP) * 0.5;
    const ox = m.cx + m.ax * ca + m.px * cp;
    const oz = m.cz + m.az * ca + m.pz * cp;
    const hl = Math.max(1.2, (m.maxA - m.minA) * 0.5);
    const hw = Math.max(1.2, (m.maxP - m.minP) * 0.5);
    const P = (da, dp) => [
      ox + m.ax * da + m.px * dp,
      oz + m.az * da + m.pz * dp,
    ];
    const lodContour = [P(-hl, -hw), P(hl, -hw), P(hl, hw), P(-hl, hw)];
    const lodWallColor = [cr, cg, cb];
    const lodRoofColor = [cr * 0.84, cg * 0.84, cb * 0.84];
    const lodBase = L.pos.length / 3;
    // 4 bottom + 4 wall-top + 4 roof-top vertices. Shared vertices keep the
    // far mesh compact; flatShading preserves the simple low-poly silhouette.
    for (const [x, z] of lodContour) {
      L.pos.push(x, baseY, z);
      L.col.push(...lodWallColor);
    }
    for (const [x, z] of lodContour) {
      L.pos.push(x, topY, z);
      L.col.push(...lodWallColor);
    }
    for (const [x, z] of lodContour) {
      L.pos.push(x, topY + 0.08, z);
      L.col.push(...lodRoofColor);
    }
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      L.idx.push(
        lodBase + i, lodBase + 4 + j, lodBase + j,
        lodBase + i, lodBase + 4 + i, lodBase + 4 + j,
      );
    }
    // Top cap, wound upward.
    L.idx.push(
      lodBase + 8, lodBase + 10, lodBase + 9,
      lodBase + 8, lodBase + 11, lodBase + 10,
    );

    const W = bufIn(walls[facadeStyle] || walls.default, lodKey);

    // ---- walls
    const wallEdges = [];
    let cum = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = vx(i), az = vz(i), bx = vx(j), bz = vz(j);
      const dx = bx - ax, dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const nx = dz / len, nz = -dx / len; // outward normal for CCW ring
      const u0 = uOff + cum / U_TILE, u1 = uOff + (cum + len) / U_TILE;
      cum += len;
      if (facadeStyle === "apartment" || facadeStyle === "retail" || facadeStyle === "commercial" || facadeStyle === "office") {
        wallEdges.push({ ax, az, bx, bz, len, nx, nz });
      }

      // Two-row wall quad: the bottom ~1.4 m darkens toward the ground
      // (baked AO / splash-zone grime) instead of meeting the pavement
      // at full brightness.
      const midY = Math.min(topY - 0.05, groundY + 1.4);
      const vMid = vBase + ((midY - baseY) / (topY - baseY)) * (vTop - vBase);
      const o = W.pos.length / 3;
      W.pos.push(
        ax, baseY, az, bx, baseY, bz,
        bx, midY, bz, ax, midY, az,
        bx, topY, bz, ax, topY, az,
      );
      for (let k = 0; k < 6; k++) W.nor.push(nx, 0, nz);
      W.uv.push(u0, vBase, u1, vBase, u1, vMid, u0, vMid, u1, vTop, u0, vTop);
      const ao = 0.76;
      W.col.push(
        cr * ao, cg * ao, cb * ao, cr * ao, cg * ao, cb * ao,
        cr, cg, cb, cr, cg, cb,
        cr, cg, cb, cr, cg, cb,
      );
      // counter-clockwise seen from outside so the geometric normal matches (nx, nz)
      W.idx.push(o, o + 2, o + 1, o, o + 3, o + 2, o + 3, o + 4, o + 2, o + 3, o + 5, o + 4);
    }

    // inner courtyard walls (holes)
    const holeContours = [];
    if (b.holes && b.holes.length) {
      for (const hp of b.holes) {
        const hn = hp.length / 2 - 1;
        if (hn < 3) continue;
        // ensure CW winding for hole (opposite of outer) so normals face into courtyard
        let ha2 = 0;
        for (let i = 0; i < hn; i++) {
          const j = (i + 1) % hn;
          ha2 += hp[i * 2] * hp[j * 2 + 1] - hp[j * 2] * hp[i * 2 + 1];
        }
        if (Math.abs(ha2) < 1) continue;
        const hCw = ha2 < 0; // CW in (x,z)
        const hvx = (i) => hp[(hCw ? i : hn - 1 - i) * 2];
        const hvz = (i) => hp[(hCw ? i : hn - 1 - i) * 2 + 1];
        const hContour = [];
        for (let i = 0; i < hn; i++) hContour.push(new THREE.Vector2(hvx(i), hvz(i)));
        holeContours.push(hContour);

        let hcum = 0;
        for (let i = 0; i < hn; i++) {
          const j = (i + 1) % hn;
          const ax = hvx(i), az = hvz(i), bx = hvx(j), bz = hvz(j);
          const dx = bx - ax, dz = bz - az;
          const len = Math.hypot(dx, dz);
          if (len < 0.05) continue;
          const nx = dz / len, nz = -dx / len; // outward from building mass = into courtyard for CW hole
          const u0 = uOff + hcum / U_TILE, u1 = uOff + (hcum + len) / U_TILE;
          hcum += len;

          const o = W.pos.length / 3;
          W.pos.push(ax, baseY, az, bx, baseY, bz, bx, topY, bz, ax, topY, az);
          W.nor.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
          W.uv.push(u0, vBase, u1, vBase, u1, vTop, u0, vTop);
          W.col.push(cr, cg, cb, cr, cg, cb, cr, cg, cb, cr, cg, cb);
          W.idx.push(o, o + 2, o + 1, o, o + 3, o + 2);
        }
      }
    }

    // ---- roof
    const contour = [];
    for (let i = 0; i < n; i++) contour.push(v2.clone().set(vx(i), vz(i)));
    // Determine roof shape. Landmarks keep a flat base (their deco sits on top).
    const fpArea = Math.abs(area2) / 2;
    let shape = pickRoofShape(b, m.rectangularity, fpArea);
    if (b.lm) shape = "flat";
    if (b.k === "shelter") shape = "flat";
    // complex/non-rectangular footprints: pitched bbox roof would bleed
    // past walls, so those get a footprint-following pitched roof instead
    let footprintRoof = false;
    if (shape !== "flat" && (n > 8 || m.rectangularity < 0.82)) footprintRoof = true;
    // bbox-rectangle roof must actually sit on the walls (see roofs.js)
    if (shape !== "flat" && !footprintRoof && !roofRectFitsFootprint(m, p, n))
      footprintRoof = true;
    // very small or very large buildings: keep flat (avoids odd blobs)
    if (shape !== "flat" && (fpArea < 35 || fpArea > 450)) shape = "flat";
    // holed footprints need a proper flat cap with holes
    if (holeContours.length) shape = "flat";

    // Roof color: explicit OSM roof:colour > roof:material > heuristic.
    const roofColArr = [cr * 0.92, cg * 0.92, cb * 0.92];
    // Soft, dusty roof colours (muted terracotta/slate) instead of saturated primaries.
    const roofNamed = { red:0xc27a6a,brown:0x9c8371,green:0x8a9d83,grey:0xa5a39e,gray:0xa5a39e,blue:0x8b9cb3,black:0x70706e,white:0xe2e0da,orange:0xcb9370,darkgrey:0x80807d,darkgray:0x80807d,lightgrey:0xc4c3bd,lightgray:0xc4c3bd,maroon:0x93695f,silver:0xc9ccd0,teal:0x88a3a0,olive:0x94987b,navy:0x66758d};
    const roofMatColor = { roof_tiles:0xc27d6a, tile:0xc27d6a, tiles:0xc27d6a, slate:0x7b8087, metal:0x9ea3aa, metal_sheet:0x9ea3aa, sheet_metal:0x9ea3aa, copper:0x90a99a, tin:0xacb1b7, zinc:0xacb1b7, wood:0x9f8772, thatch:0xaa9c76, concrete:0xacaba6, eternit:0xa0a29d, asbestos:0xa0a29d, glass:0xafc2d2, tar_paper:0x787876, asphalt_shingle:0x80807d, gravel:0x9d9d98, plastic:0xadb5b9, grass:0x91a47b };
    const setRoofHex = (hex) => { const rc = new THREE.Color(hex); roofColArr[0]=rc.r; roofColArr[1]=rc.g; roofColArr[2]=rc.b; };
    let roofColorSet = false;
    if (b.roof && b.roof.c) {
      const hex = String(b.roof.c).toLowerCase().trim();
      const mhex = hex.match(/^#([0-9a-f]{6})$/i);
      if (roofNamed[hex] !== undefined) { setRoofHex(roofNamed[hex]); roofColorSet = true; }
      else if (mhex) { setRoofHex(parseInt(mhex[1], 16)); roofColorSet = true; }
    }
    if (!roofColorSet && b.roof && b.roof.m) {
      const mat = String(b.roof.m).toLowerCase().trim();
      if (roofMatColor[mat] !== undefined) { setRoofHex(roofMatColor[mat]); roofColorSet = true; }
    }
    if (!roofColorSet) {
      // Heuristic by kind/shape for the common untagged case.
      const k = b.k || "default";
      let base = 0x9fa09d; // neutral flat
      if (shape === "gabled" || shape === "hipped" || shape === "pyramidal") {
        const pick = [0xc47f6d, 0xbd7a6b, 0xb47b6b, 0xa18877, 0x998c82, 0xc28a73][(Math.abs(((b.p?.[0]||0)*10)|0) + ((b.h*10)|0)) % 6];
        base = pick;
        if (k === "industrial" || k === "warehouse") base = 0xa3a8ab;
      } else if (shape === "skillion") {
        base = (k === "industrial" || k === "warehouse") ? 0x9fa4a9 : 0xb48c7b;
      } else {
        // flat
        if (k === "apartments" || k === "commercial" || k === "office" || k === "civic" || k === "hospital" || k === "school" || k === "retail" || k === "mall") base = 0xa7a9a8;
        else if (k === "industrial" || k === "warehouse" || k === "garage") base = 0x999ea1;
        else if (k === "shelter") base = 0xb0ada3;
        else base = 0xb0a59b;
      }
      if (b.lm && b.lm.t === "church") base = 0xb77b68;
      if (b.lm && b.lm.t === "chapel") base = 0x9a8a7a;
      if (b.lm && b.lm.t === "cultural") base = 0xa3a4a5;
      setRoofHex(base);
    }
    const rsShade = 0.94 + hash01(bi * 2.11) * 0.14;
    roofColArr[0] *= rsShade; roofColArr[1] *= rsShade; roofColArr[2] *= rsShade;

    const roofH = roofHeightFor(shape, b, m.halfW);
    const roofLift = 0.12;
    const bDetail = makeBuf();
    const roofOverhang = 0.35;
    const wallColArr = [cr, cg, cb];
    const fasciaBase = FASCIA_COLS[Math.floor(hash01(bi * 7.7 + 1.3) * 2.99) % FASCIA_COLS.length];
    const fasciaCol = [fasciaBase[0] * shade, fasciaBase[1] * shade, fasciaBase[2] * shade];
    const roofMatName = b.roof && b.roof.m ? String(b.roof.m).toLowerCase().trim() : "";
    const roofKind = shape === "flat"
      ? "flat"
      : (METAL_ROOF_MATS.has(roofMatName) || ["industrial", "warehouse", "garage"].includes(b.k || ""))
        ? "metal" : "tile";
    const roofOut = bufIn(roofs[roofKind], chunkKeyAt(p[0], p[1]));
    const flatTopY = topY + roofLift;
    const kind = b.k || "default";
    let fr = null;
    if (shape !== "flat" && roofH > 0.3 && footprintRoof) {
      const uvScale = roofKind === "metal" ? 4.0 : 2.6;
      const ok = emitFootprintRoof(roofOut, bDetail, p, n, topY + roofLift, roofH, roofColArr, fasciaCol, roofOverhang, uvScale);
      if (!ok) addFlatRoof(roofOut, contour, flatTopY, roofColArr, holeContours.length ? holeContours : null);
    } else if (shape !== "flat" && roofH > 0.3) {
      const dir = (hash01(bi * 9.7) < 0.5) ? 1 : -1;
      const effShape = ["gabled", "hipped", "pyramidal", "skillion"].includes(shape) ? shape : "gabled";
      const uvScale = roofKind === "metal" ? 4.0 : 2.6;
      // gables render in the untextured detail mesh while walls are multiplied
      // by the facade texture, so darken the wall colour to match visually
      const gableCol = [cr * 0.90, cg * 0.86, cb * 0.78]; // x facade plaster tint
      fr = emitRoofSurfaces(roofOut, bDetail, p, n, effShape, topY + roofLift, roofH, roofColArr, gableCol, fasciaCol, roofOverhang, dir, uvScale, detail);
      const pitched = fpArea >= 40 && fr.hw >= 1.9 && fr.hl >= 1.9;
      if (pitched && effShape !== "skillion" && kind !== "garage" && kind !== "shelter" &&
          kind !== "industrial" && kind !== "warehouse" && kind !== "retail" && kind !== "mall" &&
          hash01(bi * 2.37 + 0.5) < 0.62) {
        addChimney(bDetail, fr, bi, roofH, 0.9 + hash01(bi * 3.3) * 0.16);
      }
      if (pitched && effShape !== "skillion" && roofH >= 0.9 && !b.lm &&
          (facadeStyle === "residential" || facadeStyle === "apartment" || facadeStyle === "default") &&
          hash01(bi * 4.91 + 2.37) < 0.34) {
        addSkylight(bDetail, fr, roofH, topY + roofLift, bi);
        if (fr.hl - fr.inset > 4.5 && hash01(bi * 9.13 + 1.2) < 0.5) addSkylight(bDetail, fr, roofH, topY + roofLift, bi + 17.3);
      }
    } else {
      addFlatRoof(roofOut, contour, flatTopY, roofColArr, holeContours.length ? holeContours : null);
      const wantParapet = fpArea >= 60 && !b.lm && kind !== "shelter" && kind !== "church" &&
        kind !== "chapel" && !(kind === "garage" && fpArea < 120);
      if (wantParapet) addParapet(bDetail, contour, topY, flatTopY, wallColArr);
      const clutterKinds = ["apartments", "commercial", "office", "civic", "hospital", "school", "retail", "mall", "industrial", "warehouse"];
      if (!holeContours.length && fpArea >= 80 && !b.lm &&
          (clutterKinds.includes(kind) || (kind === "default" && fpArea >= 200))) {
        const ca = (m.minA + m.maxA) / 2, cp = (m.minP + m.maxP) / 2;
        const fox = m.cx + m.ax * ca + m.px * cp, foz = m.cz + m.az * ca + m.pz * cp;
        const flatFr = {
          m, ox: fox, oz: foz, hl: m.halfL, hw: m.halfW, ridgeY: flatTopY, inset: 0,
          P: (da, dp, y) => [fox + m.ax * da + m.px * dp, y, foz + m.az * da + m.pz * dp],
        };
        addRooftopClutter(bDetail, flatFr, bi, fpArea, wallColArr, flatTopY, b.p);
      }
    }

    // ---- facade extras: apartment balconies / shop awnings on the longest street-facing wall
    if (wallEdges.length && (facadeStyle === "apartment" || facadeStyle === "retail" || facadeStyle === "commercial" || facadeStyle === "office")) {
      let best = wallEdges[0];
      for (const e of wallEdges) if (e.len > best.len) best = e;
      if (best.len >= 5.5) {
        if (facadeStyle === "apartment") addBalconies(bDetail, best, shownFloors, floorH, groundY, wallColArr, shade, bi);
        else addAwnings(bDetail, best, floorH, groundY, facadeStyle, bi);
      }
    }

    // Bucket this building's ornamental detail by location so it can be
    // hidden as a whole once the camera is far away.
    if (bDetail.idx.length) {
      const key = Math.floor(m.cx / DETAIL_CHUNK) + "," + Math.floor(m.cz / DETAIL_CHUNK);
      let buf = detailChunks.get(key);
      if (!buf) detailChunks.set(key, (buf = makeBuf()));
      appendBuf(buf, bDetail);
    }

    // ---- collision footprint
    const fp = new Float32Array(n * 2);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = p[i * 2], z = p[i * 2 + 1];
      fp[i * 2] = x;
      fp[i * 2 + 1] = z;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const si = shapes.length;
    const shapeRec = { p: fp, minX, maxX, minZ, maxZ, topY: maxH + b.h, baseY: maxH };
    if (b.holes && b.holes.length) {
      shapeRec.holes = b.holes.map((hp) => {
        const a = new Float32Array(hp.length - 2); // drop duplicate closing point
        for (let i = 0; i < a.length; i++) a[i] = hp[i];
        return a;
      });
    }
    shapes.push(shapeRec);
    if (b.h > 1.4) { // low kerbs/garages still block, everything collides
      const cx0 = Math.floor(minX / COLLISION_CELL), cx1 = Math.floor(maxX / COLLISION_CELL);
      const cz0 = Math.floor(minZ / COLLISION_CELL), cz1 = Math.floor(maxZ / COLLISION_CELL);
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cx + "," + cz;
          let arr = grid.get(key);
          if (!arr) grid.set(key, (arr = []));
          arr.push(si);
        }
      }
    }

    // landmark silhouette extras (spire/tower/cupola)
    if (b.lm) addLandmarkDeco(deco, b.lm, p, n, baseY, topY, minX, maxX, minZ, maxZ);
  }

  const makeGeo = (buf) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(buf.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(buf.nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(buf.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(buf.col, 3));
    g.setIndex(buf.idx);
    g.computeBoundingSphere();
    return g;
  };
  // Per-chunk meshes are static and distance-culled: keep their bounds handy
  // and skip the per-frame matrix compose.
  const setCullBounds = (mesh, geo) => {
    mesh.userData.center = geo.boundingSphere.center.clone();
    mesh.userData.radius = geo.boundingSphere.radius;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
  };

  await slice();
  const facadeSet = makeFacadeSet(anisotropy);
  const lodChunkMap = new Map();
  const lodChunkFor = (key) => {
    let chunk = lodChunkMap.get(key);
    if (!chunk) lodChunkMap.set(key, (chunk = { key, nearMeshes: [], farMesh: null }));
    return chunk;
  };
  const wallMeshes = [];
  const wallMats = [];
  let totalWallVerts = 0;
  let totalWallTris = 0;
  for (const st of WALL_STYLES) {
    await slice();
    const tex = facadeSet[st] || facadeSet.default;
    const wallMat = new THREE.MeshStandardMaterial({
      map: tex.map,
      bumpMap: tex.bumpMap,
      bumpScale: st === "historic" || st === "church" ? 1.05 : st === "garage" ? 0.9 : 0.8,
      emissiveMap: tex.emissiveMap,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0,
      vertexColors: true,
      roughness: st === "mall" ? 0.18 : st === "industrial" ? 0.96 : st === "historic" || st === "church" ? 0.94 : 0.9,
      metalness: st === "mall" ? 0.28 : st === "commercial" ? 0.04 : 0.0,
      side: THREE.DoubleSide,
    });
    wallMat.onBeforeCompile = (shader) => {
      shader.uniforms.glassMap = { value: tex.glassMap };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vBldWorldPos;")
        .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvBldWorldPos = worldPosition.xyz;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vBldWorldPos;\nuniform sampler2D glassMap;")
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
           // window glass is smooth even though the wall around it is not
           roughnessFactor = mix(roughnessFactor, 0.12, texture2D(glassMap, vMapUv).r);`
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
           float litHash = fract(sin(dot(floor(vBldWorldPos.xz / 10.0), vec2(12.9898, 78.233))) * 43758.5453);
           totalEmissiveRadiance *= step(0.38, litHash);
           // Glossy window glass up close: cheap sky reflection with fresnel,
           // faded out past ~70 m so it costs nothing at city scale.
           float camDist = distance(cameraPosition, vBldWorldPos);
           float nearFade = 1.0 - smoothstep(45.0, 70.0, camDist);
           if (nearFade > 0.0) {
             float glassMask = texture2D(glassMap, vMapUv).r;
             if (glassMask > 0.05) {
               vec3 Vw = normalize(cameraPosition - vBldWorldPos);
               vec3 Nw = normalize((vec4(normalize(vNormal), 0.0) * viewMatrix).xyz);
               if (dot(Nw, Vw) < 0.0) Nw = -Nw;
               float fres = pow(1.0 - clamp(dot(Nw, Vw), 0.0, 1.0), 3.0);
               vec3 R = reflect(-Vw, Nw);
               vec3 sky = mix(vec3(0.28, 0.34, 0.42), vec3(0.72, 0.82, 0.95), clamp(R.y * 1.6 + 0.25, 0.0, 1.0));
               vec3 gloss = sky * (0.45 + 0.55 * fres);
               gloss += vec3(0.95, 0.88, 0.72) * pow(max(R.y, 0.0), 16.0) * 0.25;
               diffuseColor.rgb = mix(diffuseColor.rgb, gloss, glassMask * nearFade * 0.75);
             }
           }`
        );
    };
    wallMat.customProgramCacheKey = () => "bld-night-lit";
    wallMats.push(wallMat);
    for (const [key, W] of walls[st]) {
      if (!W.idx.length) continue;
      await slice();
      const wallGeo = makeGeo(W);
      const wallMesh = new THREE.Mesh(wallGeo, wallMat);
      wallMesh.castShadow = true;
      wallMesh.receiveShadow = true;
      wallMesh.name = "building-walls-" + st + "-" + key;
      setCullBounds(wallMesh, wallGeo);
      lodChunkFor(key).nearMeshes.push(wallMesh);
      wallMeshes.push(wallMesh);
      totalWallVerts += W.pos.length / 3;
      totalWallTris += W.idx.length / 3;
    }
  }
  const wallMesh = wallMeshes[0] || null;
  const wallMat = wallMats[0] || null;

  await slice();
  const roofSet = makeRoofMaps(anisotropy);
  const roofMeshes = [];
  let roofMesh = null;
  let roofTriangles = 0;
  for (const kind of ["tile", "metal", "flat"]) {
    await slice();
    const tex = roofSet[kind] || roofSet.tile;
    const roofMat = new THREE.MeshStandardMaterial({
      map: tex.map,
      bumpMap: tex.bumpMap,
      bumpScale: kind === "tile" ? 1.15 : kind === "metal" ? 0.95 : 1.0,
      vertexColors: true,
      roughness: kind === "metal" ? 0.55 : kind === "flat" ? 0.97 : 0.93,
      metalness: kind === "metal" ? 0.22 : 0.0,
      side: THREE.DoubleSide,
    });
    for (const [key, R] of roofs[kind]) {
      if (!R.idx.length) continue;
      await slice();
      const roofGeo = makeGeo(R);
      const mesh = new THREE.Mesh(roofGeo, roofMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = "building-roofs-" + kind + "-" + key;
      setCullBounds(mesh, roofGeo);
      lodChunkFor(key).nearMeshes.push(mesh);
      roofMeshes.push(mesh);
      if (!roofMesh) roofMesh = mesh;
      roofTriangles += R.idx.length / 3;
    }
  }

  await slice();
  const farMeshes = [];
  const farMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
    side: THREE.DoubleSide,
  });
  for (const [key, buf] of buildingLod) {
    if (!buf.idx.length) continue;
    await slice();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(buf.pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(buf.col, 3));
    geo.setIndex(buf.idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, farMat);
    mesh.name = "building-far-silhouette-" + key;
    mesh.visible = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.userData.center = geo.boundingSphere.center.clone();
    mesh.userData.radius = geo.boundingSphere.radius;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    const chunk = lodChunkFor(key);
    chunk.farMesh = mesh;
    chunk.center = mesh.userData.center;
    chunk.radius = mesh.userData.radius;
    farMeshes.push(mesh);
  }

  let detailMesh = null;
  const detailChunkMeshes = [];
  let detailTriangles = detail.idx.length / 3;
  if (detail.idx.length || detailChunks.size) {
    await slice();
    const dMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    const makeDetailGeo = makeGeo;
    if (detail.idx.length) {
      detailMesh = new THREE.Mesh(makeDetailGeo(detail), dMat);
      detailMesh.castShadow = true;
      detailMesh.receiveShadow = true;
      detailMesh.name = "building-details-structural";
    }
    for (const [key, buf] of detailChunks) {
      await slice();
      const g = makeDetailGeo(buf);
      const mesh = new THREE.Mesh(g, dMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = "building-details-" + key;
      mesh.userData.center = g.boundingSphere.center.clone();
      mesh.userData.radius = g.boundingSphere.radius;
      // Static world-space geometry: skip the per-frame matrix compose.
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      detailChunkMeshes.push(mesh);
      detailTriangles += buf.idx.length / 3;
    }
  }

  let landmarkMesh = null;
  if (deco.idx.length) {
    await slice();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(deco.pos, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(deco.nor, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(deco.uv, 2));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(deco.col, 3));
    geo.setIndex(deco.idx);
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.08,
    });
    landmarkMesh = new THREE.Mesh(geo, mat);
    landmarkMesh.castShadow = true;
    landmarkMesh.receiveShadow = true;
    landmarkMesh.name = "landmarks";
  }

  return {
    wallMesh,
    wallMeshes,
    wallMat,
    wallMats,
    roofMesh,
    roofMeshes,
    // every spatially chunked static mesh (distance-culled in main.js)
    chunkMeshes: [...wallMeshes, ...roofMeshes],
    // Switch each spatial chunk between full detail and one cheap silhouette.
    lodChunks: [...lodChunkMap.values()].filter((chunk) => chunk.farMesh),
    farMeshes,
    detailMesh,
    detailChunkMeshes,
    landmarkMesh,
    collision: { shapes, grid, cell: COLLISION_CELL },
    stats: {
      buildings: shapes.length,
      wallVertices: totalWallVerts,
      wallTriangles: totalWallTris,
      roofTriangles,
      detailTriangles,
      landmarks: deco.idx.length / 3,
    },
  };
}
