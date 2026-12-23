// Landmark roof silhouettes: spires, towers, cupolas and civic volumes.

import { centroid, principalAxis, pushBox, pushPyramid, pushCone } from "./geometry.js";

export function addLandmarkDeco(out, lm, p, n, baseY, topY, minX, maxX, minZ, maxZ) {
  const [cx, cz] = centroid(p, n);
  const span = Math.max(4, Math.min(maxX - minX, maxZ - minZ));
  const stone = [0.78, 0.74, 0.68];
  const dark = [0.38, 0.34, 0.32];
  const roofRed = [0.58, 0.30, 0.24];
  const metal = [0.55, 0.58, 0.62];
  const gold = [0.82, 0.72, 0.38];

  if (lm.t === "church") {
    const tw = Math.min(span * 0.28, 3.6);
    const hw = Math.max(1.2, tw);
    const towerH = Math.max(10, (topY - baseY) * 0.75);
    const towerBase = topY - 0.2;
    const towerTop = towerBase + towerH;
    // tower body with stone banding (quoins / string courses)
    pushBox(out, cx, towerBase + towerH / 2, cz, hw, towerH / 2, hw, stone);
    for (let i = 1; i <= 3; i++) {
      const y = towerBase + (towerH * i) / 4;
      pushBox(out, cx, y, cz, hw * 1.04, 0.14, hw * 1.04, [0.68, 0.63, 0.57]);
    }
    // slit windows up the tower, clock face, arched belfry openings
    for (let i = 0; i < 3; i++) {
      const y = towerBase + towerH * (0.25 + i * 0.22);
      pushBox(out, cx, y, cz + hw + 0.03, hw * 0.16, hw * 0.3, 0.04, [0.16, 0.18, 0.22]);
      pushBox(out, cx, y, cz - hw - 0.03, hw * 0.16, hw * 0.3, 0.04, [0.16, 0.18, 0.22]);
      pushBox(out, cx + hw + 0.03, y, cz, 0.04, hw * 0.3, hw * 0.16, [0.16, 0.18, 0.22]);
      pushBox(out, cx - hw - 0.03, y, cz, 0.04, hw * 0.3, hw * 0.16, [0.16, 0.18, 0.22]);
    }
    const clockY = towerTop - hw * 1.15;
    for (const [ox, oz, sx, sz] of [[0, hw + 0.04, hw * 0.42, 0.04], [0, -hw - 0.04, hw * 0.42, 0.04],
                                    [hw + 0.04, 0, 0.04, hw * 0.42], [-hw - 0.04, 0, 0.04, hw * 0.42]]) {
      pushBox(out, cx + ox, clockY, cz + oz, sx, hw * 0.42, sz, [0.93, 0.91, 0.85]);
    }
    // belfry band with dark arched openings on each face
    pushBox(out, cx, towerTop - hw * 0.35, cz, hw * 1.05, hw * 0.35, hw * 1.05, stone);
    for (const [ox, oz, sx, sz] of [[0, hw * 1.06, hw * 0.34, 0.04], [0, -hw * 1.06, hw * 0.34, 0.04],
                                    [hw * 1.06, 0, 0.04, hw * 0.34], [-hw * 1.06, 0, 0.04, hw * 0.34]]) {
      pushBox(out, cx + ox, towerTop - hw * 0.35, cz + oz, sx, hw * 0.28, sz, [0.13, 0.13, 0.15]);
    }
    // cornice + shingled pyramidal spire (banded tiers)
    pushBox(out, cx, towerTop + 0.12, cz, hw * 1.18, 0.12, hw * 1.18, [0.62, 0.57, 0.51]);
    const spireH = hw * 2.4;
    const tiers = 5;
    for (let i = 0; i < tiers; i++) {
      const t0 = i / tiers, t1 = (i + 1) / tiers;
      const w0 = hw * 1.08 * (1 - t0 * 0.92);
      const shade = 0.9 + (i % 2) * 0.18;
      pushPyramid(out, cx, towerTop + 0.2 + spireH * t0, cz, w0, spireH / tiers + 0.06, w0,
        [roofRed[0] * shade, roofRed[1] * shade, roofRed[2] * shade]);
    }
    // cross
    const crossBase = towerTop + 0.2 + spireH;
    const crossH = 2.0;
    const crossW = crossH * 0.45;
    pushBox(out, cx, crossBase + crossH * 0.5, cz, 0.12, crossH * 0.5, 0.12, gold);
    pushBox(out, cx, crossBase + crossH * 0.68, cz, crossW * 0.5, 0.1, 0.12, gold);
  } else if (lm.t === "chapel") {
    // smaller, simpler chapel: low turret, metal cone spire, small cross (no tall church tower)
    const tw = Math.min(span * 0.18, 1.5);
    const hw = Math.max(0.75, tw);
    const base = topY - 0.1;
    const turretH = Math.max(1.8, hw * 1.6);
    pushBox(out, cx, base + turretH / 2, cz, hw, turretH / 2, hw, [0.86, 0.83, 0.78]);
    pushBox(out, cx, base + turretH * 0.72, cz, hw * 0.3, hw * 0.34, hw + 0.04, [0.16, 0.18, 0.22]);
    pushBox(out, cx, base + turretH + 0.08, cz, hw * 1.12, 0.08, hw * 1.12, [0.66, 0.61, 0.55]);
    const spireH = hw * 2.1;
    for (let i = 0; i < 4; i++) {
      const t0 = i / 4;
      const shade = 0.88 + (i % 2) * 0.2;
      pushCone(out, cx, base + turretH + 0.14 + spireH * t0, cz,
        hw * 0.98 * (1 - t0 * 0.9), spireH / 4 + 0.05, 8,
        [0.42 * shade, 0.5 * shade, 0.57 * shade]);
    }
    const crossBase = base + turretH + 0.14 + spireH;
    const crossH = 0.9;
    pushBox(out, cx, crossBase + crossH * 0.5, cz, 0.08, crossH * 0.5, 0.08, gold);
    pushBox(out, cx, crossBase + crossH * 0.68, cz, crossH * 0.22, 0.07, 0.08, gold);
  } else if (lm.t === "townhall") {
    // small cupola / lantern
    const hw = Math.min(span * 0.18, 2.2);
    const base = topY - 0.1;
    const h = Math.max(2.2, hw * 1.6);
    pushBox(out, cx, base + h / 2, cz, hw, h / 2, hw, stone);
    pushPyramid(out, cx, base + h, cz, hw * 1.15, hw * 1.4, hw * 1.15, roofRed);
    // flagpole
    pushBox(out, cx, base + h + hw * 1.4 + 1.2, cz, 0.06, 1.2, 0.06, metal);
  } else if (lm.t === "tower") {
    // slender top cap
    const r = Math.max(1.0, Math.min(span * 0.28, 2.8));
    const capH = Math.max(2.5, r * 1.8);
    pushCone(out, cx, topY - 0.1, cz, r * 1.05, capH, 10, roofRed);
    pushBox(out, cx, topY + capH + 0.8, cz, 0.08, 0.8, 0.08, metal);
  } else if (lm.t === "historic") {
    // small ornamental roof marker
    const hw = Math.min(span * 0.12, 1.2);
    const h = Math.max(1.5, hw * 1.8);
    pushPyramid(out, cx, topY - 0.1, cz, hw, h, hw, roofRed);
  } else if (lm.t === "hospital") {
    // red cross marker on roof
    const red = [0.82, 0.18, 0.16];
    const white = [0.96, 0.95, 0.93];
    const s = Math.min(2.2, Math.max(1.2, span * 0.06));
    const base = topY - 0.05;
    const arm = s * 0.32;
    // white backing slab
    pushBox(out, cx, base + s * 0.5, cz, s * 0.65, s * 0.5, s * 0.65, white);
    // cross vertical
    pushBox(out, cx, base + s * 0.55, cz, arm, s * 0.55, arm * 0.55, red);
    // cross horizontal
    pushBox(out, cx, base + s * 0.7, cz, s * 0.55, arm * 0.55, arm * 0.55, red);
  } else if (lm.t === "cultural") {
    // Signature cultural house / "Kysucká hviezda": modernist civic mass with a
    // raised central volume, bold entrance canopy and a vertical accent mast.
    const [ax, az] = principalAxis(p, n);
    const pxn = -az, pzn = ax;
    let minA = Infinity, maxA = -Infinity, minP = Infinity, maxP = -Infinity;
    for (let i = 0; i < n; i++) {
      const dx = p[i * 2] - cx, dz = p[i * 2 + 1] - cz;
      const da = dx * ax + dz * az;
      const dp = dx * pxn + dz * pzn;
      if (da < minA) minA = da; if (da > maxA) maxA = da;
      if (dp < minP) minP = dp; if (dp > maxP) maxP = dp;
    }
    const halfL = Math.max(6, (maxA - minA) / 2);
    const halfW = Math.max(5, (maxP - minP) / 2);
    const midA = (minA + maxA) / 2, midP = (minP + maxP) / 2;
    const rcx = cx + ax * midA + pxn * midP;
    const rcz = cz + az * midA + pzn * midP;
    const P = (da, dp, y) => [rcx + ax * da + pxn * dp, y, rcz + az * da + pzn * dp];
    const quad = (a, b, c, d, col) => {
      const ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2];
      const vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
      let nx = uy*vz-uz*vy, ny = uz*vx-ux*vz, nz = ux*vy-uy*vx;
      const nl = Math.hypot(nx,ny,nz)||1; nx/=nl; ny/=nl; nz/=nl;
      const o = out.pos.length/3;
      out.pos.push(...a,...b,...c,...d);
      for(let i=0;i<4;i++){ out.nor.push(nx,ny,nz); out.col.push(col[0],col[1],col[2]); }
      out.uv.push(0,0,1,0,1,1,0,1);
      out.idx.push(o,o+1,o+2,o,o+2,o+3);
    };

    const plaster = [0.90, 0.88, 0.83];
    const plasterDark = [0.74, 0.73, 0.70];
    const glass = [0.30, 0.46, 0.60];
    const accent = [0.72, 0.25, 0.22]; // subtle red accent band
    const metal = [0.45, 0.47, 0.50];

    // raised central hall / stage-house volume
    const cL = Math.min(halfL * 0.55, 9);
    const cW = Math.min(halfW * 0.55, 7);
    const cBase = topY - 0.05;
    const cH = Math.max(4.2, Math.min(7.0, halfW * 0.45));
    const cTop = cBase + cH;
    const cA = P(-cL, -cW, cBase), cB = P(cL, -cW, cBase), cC = P(cL, cW, cBase), cD = P(-cL, cW, cBase);
    const tA = P(-cL, -cW, cTop), tB = P(cL, -cW, cTop), tC = P(cL, cW, cTop), tD = P(-cL, cW, cTop);
    quad(cA,cB,tB,tA, plaster);
    quad(cB,cC,tC,tB, plasterDark);
    quad(cC,cD,tD,tC, plaster);
    quad(cD,cA,tA,tD, plasterDark);
    quad(tA,tB,tC,tD, [0.68,0.67,0.66]); // roof
    // accent band
    const bandY = cBase + cH * 0.72;
    quad(P(-cL-0.05,-cW-0.05,bandY), P(cL+0.05,-cW-0.05,bandY), P(cL+0.05,-cW-0.05,bandY+0.45), P(-cL-0.05,-cW-0.05,bandY+0.45), accent);

    // front glass foyer strip
    const fz = -halfW - 0.25;
    quad(P(-cL*0.7, fz, baseY), P(cL*0.7, fz, baseY), P(cL*0.7, fz, baseY + Math.min(4.0, cH*0.75)), P(-cL*0.7, fz, baseY + Math.min(4.0, cH*0.75)), glass);

    // entrance canopy
    const canY = baseY + 3.4;
    const canD = 3.2;
    const canL = Math.min(halfL * 0.75, 10);
    quad(P(-canL, fz-canD, canY), P(canL, fz-canD, canY), P(canL, fz+0.2, canY), P(-canL, fz+0.2, canY), [0.62,0.62,0.63]);
    quad(P(-canL, fz+0.2, canY-0.16), P(canL, fz+0.2, canY-0.16), P(canL, fz-canD, canY-0.16), P(-canL, fz-canD, canY-0.16), [0.52,0.52,0.53]);
    for (const da of [-canL+0.8, -canL*0.33, canL*0.33, canL-0.8]) {
      const sx = rcx + ax * da + pxn * (fz - canD + 0.25);
      const sz = rcz + az * da + pzn * (fz - canD + 0.25);
      pushBox(out, sx, baseY + (canY-baseY)/2, sz, 0.12, (canY-baseY)/2, 0.12, metal);
    }

    // vertical signature mast / "Hviezda" accent
    const mastX = rcx + ax * (cL + 1.8) + pxn * (-cW * 0.2);
    const mastZ = rcz + az * (cL + 1.8) + pzn * (-cW * 0.2);
    pushBox(out, mastX, cBase + cH + 3.2, mastZ, 0.16, 3.2, 0.16, metal);
    pushBox(out, mastX, cBase + cH + 6.1, mastZ, 1.2, 0.12, 0.12, metal);
    pushBox(out, mastX, cBase + cH + 5.2, mastZ, 0.9, 0.12, 0.12, metal);
  }
}
