// Near-camera 3D grass: instanced tufts (3 crossed alpha-tested quads) scattered on a
// stable world grid around the camera. Only grass-coloured, unpaved terrain away from
// roads gets tufts; they shrink to nothing with distance, take the
// colour of the terrain under them, so the 3D grass blends into the painted ground.
//
// Cost: one draw call, <= MAX tufts, rebuilt only when the camera moved > REBUILD m.

import * as THREE from "three";
import { insideBuildingFootprint } from "./util.js";

const CELL = 0.42; // world grid cell (m): one candidate tuft per cell
const RADIUS = 42; // generation radius (m)
const FADE0 = 18, FADE1 = 38; // tufts scale down to 0 between these distances
const REBUILD = 4; // rebuild when the camera moved this far (m)
const MAX = 18000;

function hash(ix, iz, s) {
  let h = (ix * 374761393 + iz * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function makeTuftTexture(anisotropy) {
  const W = 128, H = 256;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d");
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const grad = ctx.createLinearGradient(0, H, 0, 0);
  grad.addColorStop(0, "rgb(132,147,102)");
  grad.addColorStop(0.45, "rgb(186,201,142)");
  grad.addColorStop(1, "rgb(232,236,192)");
  ctx.fillStyle = grad;
  for (let i = 0; i < 190; i++) {
    const bx = W * (0.06 + 0.88 * rnd());
    const h = H * (0.4 + 0.6 * Math.pow(rnd(), 0.7));
    const lean = (rnd() - 0.5) * W * 0.35;
    const w = 1.6 + rnd() * 1.8;
    ctx.beginPath();
    ctx.moveTo(bx - w / 2, H);
    ctx.quadraticCurveTo(bx - w * 0.3 + lean * 0.2, H - h * 0.55, bx + lean, H - h);
    ctx.quadraticCurveTo(bx + w * 0.3 + lean * 0.2, H - h * 0.55, bx + w / 2, H);
    ctx.closePath();
    ctx.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = Math.min(4, anisotropy);
  t.needsUpdate = true;
  return t;
}

function makeTuftGeometry() {
  const pos = [], uv = [], nor = [], idx = [];
  for (let q = 0; q < 3; q++) {
    const a = (q * Math.PI) / 3, cx = Math.cos(a) * 0.5, sz = Math.sin(a) * 0.5;
    const b = pos.length / 3;
    pos.push(-cx, 0, -sz, cx, 0, sz, cx, 1, sz, -cx, 1, -sz);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    for (let i = 0; i < 4; i++) nor.push(0, 1, 0); // up normals: soft, even lighting
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/**
 * @param {object} o
 * @param {object} o.terrain  createTerrain() result (heightAt, nx, nz, x0, z0, stepX, stepZ)
 * @param {Float32Array} o.colors  paintTerrain() vertex colours (linear RGB, 3 per vertex)
 * @param {Uint8Array|null} o.pave  paintTerrain() pave mask
 * @param {(x:number,z:number)=>number} o.roadAt  road surface lookup (-Infinity = none)
 */
export function createGrass({ terrain, colors, pave, roadAt, tunnelExclusion = null, collision = null, anisotropy = 8 }) {
  const { nx, nz, x0, z0, stepX, stepZ } = terrain;
  const tex = makeTuftTexture(anisotropy);
  const uniforms = {
    uCam: { value: new THREE.Vector3() },
    uFade: { value: new THREE.Vector2(FADE0, FADE1) },
  };
  const mat = new THREE.MeshLambertMaterial({
    map: tex,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
  });
  mat.alphaToCoverage = true;
  mat.onBeforeCompile = (shader) => {
    // blades are double-sided: keep the lighting of the upward ground normal on both faces
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <normal_fragment_maps>",
      "#include <normal_fragment_maps>\n  normal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);",
    );
    shader.uniforms.uCam = uniforms.uCam;
    shader.uniforms.uFade = uniforms.uFade;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform vec3 uCam;\nuniform vec2 uFade;",
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vec4 tuftBase = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float tuftFade = 1.0 - smoothstep(uFade.x, uFade.y, distance(tuftBase.xz, uCam.xz));
        transformed *= tuftFade;`,
      );
  };
  const mesh = new THREE.InstancedMesh(makeTuftGeometry(), mat, MAX);
  mesh.name = "grass";
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.count = 0;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);

  const lastX = { v: Infinity }, lastZ = { v: Infinity };
  const m = mesh.instanceMatrix.array, col = mesh.instanceColor.array;

  // bilinear terrain colour + pave test; returns false if not grassy
  const rgb = [0, 0, 0];
  function grassyAt(x, z) {
    const fx = (x - x0) / stepX, fz = (z - z0) / stepZ;
    if (fx < 0 || fz < 0 || fx >= nx - 1 || fz >= nz - 1) return false;
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz;
    const k = iz * nx + ix;
    if (pave && (pave[k] || pave[k + 1] || pave[k + nx] || pave[k + nx + 1])) return false;
    const w0 = (1 - tx) * (1 - tz), w1 = tx * (1 - tz), w2 = (1 - tx) * tz, w3 = tx * tz;
    for (let c = 0; c < 3; c++)
      rgb[c] = colors[k * 3 + c] * w0 + colors[(k + 1) * 3 + c] * w1 + colors[(k + nx) * 3 + c] * w2 + colors[(k + nx + 1) * 3 + c] * w3;
    return rgb[1] > 0.11 && rgb[1] > rgb[0] * 1.08 && rgb[1] > rgb[2] * 1.35;
  }

  // no tufts through house walls / yards: skip building footprints (+1 m)
  const bGrid = collision?.grid, bShapes = collision?.shapes, bCell = collision?.cell || 32;
  function nearBuilding(x, z) {
    if (!bGrid) return false;
    const cx = Math.floor(x / bCell), cz = Math.floor(z / bCell), m = 1.0;
    const arr = bGrid.get(cx + "," + cz);
    if (!arr) return false;
    for (let i = 0; i < arr.length; i++) {
      const s = bShapes[arr[i]];
      if (x < s.minX - m || x > s.maxX + m || z < s.minZ - m || z > s.maxZ + m) continue;
      if (insideBuildingFootprint(x, z, s) || insideBuildingFootprint(x + m, z, s) || insideBuildingFootprint(x - m, z, s) ||
          insideBuildingFootprint(x, z + m, s) || insideBuildingFootprint(x, z - m, s)) return true;
    }
    return false;
  }

  function nearRoad(x, z) {
    const d = 1.1;
    return (
      roadAt(x, z) > -Infinity ||
      roadAt(x + d, z) > -Infinity || roadAt(x - d, z) > -Infinity ||
      roadAt(x, z + d) > -Infinity || roadAt(x, z - d) > -Infinity
    );
  }

  function rebuild(cx, cz) {
    let n = 0;
    const i0 = Math.floor((cx - RADIUS) / CELL), i1 = Math.floor((cx + RADIUS) / CELL);
    const j0 = Math.floor((cz - RADIUS) / CELL), j1 = Math.floor((cz + RADIUS) / CELL);
    const R2 = RADIUS * RADIUS;
    for (let j = j0; j <= j1 && n < MAX; j++) {
      for (let i = i0; i <= i1 && n < MAX; i++) {
        const x = (i + hash(i, j, 1)) * CELL, z = (j + hash(i, j, 2)) * CELL;
        const dx = x - cx, dz = z - cz, d2 = dx * dx + dz * dz;
        if (d2 > R2) continue;
        // thin out with distance (stable per cell, so no flicker while moving)
        const keep = (1 - 0.55 * (d2 / R2)) * 0.55;
        if (hash(i, j, 3) > keep) continue;
        if (!grassyAt(x, z)) continue;
        if (nearRoad(x, z) || nearBuilding(x, z) || tunnelExclusion?.(x, z, 3.0)) continue;
        const y = terrain.heightAt(x, z) - 0.04;
        const ang = hash(i, j, 4) * Math.PI * 2, c = Math.cos(ang), s = Math.sin(ang);
        const w = 0.55 + hash(i, j, 5) * 0.4, h = 0.22 + Math.pow(hash(i, j, 6), 1.5) * 0.32;
        const o = n * 16;
        m[o] = c * w; m[o + 1] = 0; m[o + 2] = -s * w; m[o + 3] = 0;
        m[o + 4] = 0; m[o + 5] = h; m[o + 6] = 0; m[o + 7] = 0;
        m[o + 8] = s * w; m[o + 9] = 0; m[o + 10] = c * w; m[o + 11] = 0;
        m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
        const v = 1.05 + hash(i, j, 7) * 0.55; // brightness variation per tuft
        const dry = hash(i, j, 8) * 0.18;     // a few drier tufts
        col[n * 3] = rgb[0] * v * (1 + dry * 1.6);
        col[n * 3 + 1] = rgb[1] * v * (1 + dry * 0.4);
        col[n * 3 + 2] = rgb[2] * v;
        n++;
      }
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
    lastX.v = cx; lastZ.v = cz;
  }

  return {
    mesh,
    /** call every frame */
    update(camPos, timeSec) {
      void timeSec;
      uniforms.uCam.value.copy(camPos);
      const dx = camPos.x - lastX.v, dz = camPos.z - lastZ.v;
      if (!(dx * dx + dz * dz < REBUILD * REBUILD)) rebuild(camPos.x, camPos.z);
    },
    setVisible(v) { mesh.visible = v; },
    get count() { return mesh.count; },
  };
}
