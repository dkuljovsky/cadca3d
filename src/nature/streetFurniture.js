// Street furniture and small structures: gas stations, memorials, fountains
// and fences. Small structures are chunked with distance LOD tiers
// (see lod.js); orientation faces the nearest road where it matters.

import * as THREE from "three";
import { hash01 } from "../geo.js";
import { createTimeSlicer } from "../coop.js";
import { insideBuildingFootprint } from "./util.js";
import { makeLodGroup, chunkItems, chunkKey, chunkCentre, LOD } from "./lod.js";
import { getRoadOrienter, roadsidePoint } from "./transport.js";

const BRAND_COLORS = [
  [/slovnaft/i, 0x009444],
  [/omv/i, 0x009b77],
  [/shell/i, 0xdd1d21],
  [/mol/i, 0x7ab929],
  [/orlen|benzina/i, 0xd22630],
  [/jurki/i, 0xf39200],
  [/dalioil/i, 0x005ca9],
  [/\btam\b/i, 0xe30613],
];

export async function buildGasStations(city, terrain, opts = {}) {
  const { collision = null } = opts;
  const stations = city.fuelStations || [];
  if (!stations.length) return null;
  const slice = createTimeSlicer();
  const orient = await getRoadOrienter(city, false, slice);
  const group = makeLodGroup("gas-stations");

  const bGrid = collision?.grid || new Map();
  const shapes = collision?.shapes || [];
  const bCell = collision?.cell || 32;
  const insideBuilding = (x, z) => {
    const cx = Math.floor(x / bCell), cz = Math.floor(z / bCell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = bGrid.get(cx + dx + "," + (cz + dz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const s = shapes[arr[i]];
          if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
          if (insideBuildingFootprint(x, z, s)) return true;
        }
      }
    }
    return false;
  };

  const matConcrete = new THREE.MeshStandardMaterial({ color: 0xd8d8d4, roughness: 0.95 });
  const matCanopy = new THREE.MeshStandardMaterial({ color: 0xe8e8e6, roughness: 0.7, metalness: 0.1 });
  const matPillar = new THREE.MeshStandardMaterial({ color: 0xcfcfcb, roughness: 0.8 });
  const matPump = new THREE.MeshStandardMaterial({ color: 0xdfe3e6, roughness: 0.5, metalness: 0.2 });
  const matDark = new THREE.MeshStandardMaterial({ color: 0x444444, roughness: 0.9 });
  const matShop = new THREE.MeshStandardMaterial({ color: 0xf2f2ef, roughness: 0.85 });
  const pillarGeo = new THREE.CylinderGeometry(0.22, 0.24, 4.1, 8);
  const pumpGeo = new THREE.BoxGeometry(0.8, 1.4, 0.45);
  const pumpHeadGeo = new THREE.BoxGeometry(0.85, 0.25, 0.5);

  let placed = 0;
  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    let x = st.x, z = st.z;
    // if node sits inside an existing building footprint, nudge to nearest clear spot
    if (insideBuilding(x, z)) {
      let found = false;
      for (let r = 6; r <= 18 && !found; r += 4) {
        for (let a = 0; a < 8 && !found; a++) {
          const ang = (a / 8) * Math.PI * 2;
          const nx = st.x + Math.cos(ang) * r;
          const nz = st.z + Math.sin(ang) * r;
          if (!insideBuilding(nx, nz)) { x = nx; z = nz; found = true; }
        }
      }
      if (!found) continue; // can't place without overlapping badly
    }
    const y = terrain.heightAt(x, z);
    // Canopy long axis parallel to the nearest road, front (+Z) to it.
    const rot = orient(x, z, { maxDist: 60, seed: i }).rot;
    const brand = BRAND_COLORS.find(([re]) => re.test(st.brand || st.n || ""));
    const accent = brand ? brand[1] : 0xc62828;
    const matAccent = new THREE.MeshStandardMaterial({ color: accent, roughness: 0.6, metalness: 0.15 });

    const far = new THREE.Group();
    far.position.set(x, y, z);
    far.rotation.y = rot;
    const near = new THREE.Group();
    near.position.set(x, y, z);
    near.rotation.y = rot;

    const pad = new THREE.Mesh(new THREE.BoxGeometry(18, 0.12, 12), matConcrete);
    pad.position.set(0, 0.06, 0);
    pad.receiveShadow = true;
    far.add(pad);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(14, 0.35, 8), matCanopy);
    roof.position.set(0, 4.2, 0);
    roof.castShadow = true; roof.receiveShadow = true;
    far.add(roof);
    const edgeF = new THREE.Mesh(new THREE.BoxGeometry(14.1, 0.5, 0.25), matAccent);
    edgeF.position.set(0, 4.15, 4.0);
    far.add(edgeF);
    const edgeB = edgeF.clone(); edgeB.position.z = -4.0; far.add(edgeB);
    const edgeL = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.5, 8.1), matAccent);
    edgeL.position.set(-7.0, 4.15, 0); far.add(edgeL);
    const edgeR = edgeL.clone(); edgeR.position.x = 7.0; far.add(edgeR);

    for (const [px, pz] of [[-5.5, -2.8], [5.5, -2.8], [-5.5, 2.8], [5.5, 2.8]]) {
      const p = new THREE.Mesh(pillarGeo, matPillar);
      p.position.set(px, 2.05, pz);
      p.castShadow = true; p.receiveShadow = true;
      far.add(p);
    }

    // Price totem at the road-side corner.
    const totemPole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 4.6, 8), matPillar);
    totemPole.position.set(-8.2, 2.3, 4.6);
    totemPole.castShadow = true;
    far.add(totemPole);
    const totem = new THREE.Mesh(new THREE.BoxGeometry(1.15, 2.1, 0.18), matAccent);
    totem.position.set(-8.2, 4.4, 4.6);
    totem.castShadow = true;
    far.add(totem);
    const totemFace = new THREE.Mesh(
      new THREE.BoxGeometry(0.95, 1.5, 0.05),
      new THREE.MeshStandardMaterial({ color: 0xf4f2ea, roughness: 0.8 }),
    );
    totemFace.position.set(-8.2, 4.15, 4.72);
    near.add(totemFace);

    for (const [px, pz] of [[-2.2, 0], [2.2, 0]]) {
      const pump = new THREE.Mesh(pumpGeo, matPump);
      pump.position.set(px, 0.82, pz);
      pump.castShadow = true; pump.receiveShadow = true;
      near.add(pump);
      const head = new THREE.Mesh(pumpHeadGeo, matAccent);
      head.position.set(px, 1.62, pz);
      near.add(head);
      const hose = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.5, 0.2), matDark);
      hose.position.set(px + 0.5, 0.8, pz);
      near.add(hose);
    }

    const shop = new THREE.Mesh(new THREE.BoxGeometry(4.5, 2.8, 4.0), matShop);
    shop.position.set(6.2, 1.52, -2.8);
    shop.castShadow = true; shop.receiveShadow = true;
    far.add(shop);
    const shopRoof = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.2, 4.3), matDark);
    shopRoof.position.set(6.2, 2.98, -2.8);
    far.add(shopRoof);

    group.userData.addChunk(x, z, [
      { dist: LOD.structure, object: far },
      { dist: LOD.detail + 150, object: near },
    ]);
    placed++;
  }

  group.userData.count = placed;
  return placed ? group : null;
}

export async function buildMemorials(city, terrain) {
  const items = city.memorials || [];
  if (!items.length) return null;
  const slice = createTimeSlicer();
  const orient = await getRoadOrienter(city, true, slice);
  const roadOrient = await getRoadOrienter(city, false, slice);
  const group = makeLodGroup("memorials");

  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x9a9893, roughness: 0.96, metalness: 0.02 });
  const stoneDarkMat = new THREE.MeshStandardMaterial({ color: 0x84837f, roughness: 0.96, metalness: 0.02 });
  const baseGeo = new THREE.BoxGeometry(1.6, 0.28, 1.1);
  const plinthGeo = new THREE.BoxGeometry(1.1, 0.55, 0.75);
  const steleGeo = new THREE.BoxGeometry(0.9, 1.4, 0.18);
  const capGeo = new THREE.BoxGeometry(1.0, 0.1, 0.28);
  const dummy = new THREE.Object3D();

  for (const chunk of chunkItems(items, (it) => it).values()) {
    const list = chunk.items;
    const n = list.length;
    const base = new THREE.InstancedMesh(baseGeo, stoneMat, n);
    const plinth = new THREE.InstancedMesh(plinthGeo, stoneMat, n);
    const stele = new THREE.InstancedMesh(steleGeo, stoneDarkMat, n);
    const cap = new THREE.InstancedMesh(capGeo, stoneMat, n);
    for (const m of [base, plinth, stele, cap]) { m.castShadow = true; m.receiveShadow = true; }

    list.forEach((it, i) => {
      // Monuments are taller/narrower, plaques lower than steles.
      const kind = String(it.m || it.k || "").toLowerCase();
      const isMonument = it.k === "monument" || kind === "obelisk" || kind === "statue";
      const isPlaque = kind === "plaque" || kind === "stone";
      let s = 0.85 + hash01(i * 5.7 + it.x * 0.03) * 0.35;
      if (isMonument) s *= 1.7;
      if (isPlaque) s *= 0.62;
      // Face the nearest road/path.
      const rot = orient(it.x, it.z, { maxDist: 45, seed: i }).rot;
      const rp = roadsidePoint(roadOrient(it.x, it.z, { maxDist: 25, seed: i }), it.x, it.z, 0.65 * s);
      const y = terrain.heightAt(rp.x, rp.z);
      const place = (mesh, py, sx = 1, sy = 1, sz = 1) => {
        dummy.position.set(rp.x, py, rp.z);
        dummy.rotation.set(0, rot, 0);
        dummy.scale.set(sx * s, sy * s, sz * s);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      };
      place(base, y + 0.14 * s);
      place(plinth, y + 0.55 * s);
      place(stele, y + 1.45 * s, isMonument ? 0.62 : 1, isMonument ? 1.5 : 1, 1);
      place(cap, y + (isMonument ? 2.55 : 2.18) * s, isMonument ? 0.7 : 1, 1, 1);
    });

    const tier = new THREE.Group();
    for (const m of [base, plinth, stele, cap]) {
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
      tier.add(m);
    }
    group.userData.addChunk(chunk.cx, chunk.cz, [
      { dist: LOD.furniture + 150, object: tier },
    ]);
  }
  group.userData.count = items.length;
  return group;
}

export function buildFountains(city, terrain) {
  const items = city.fountains || [];
  if (!items.length) return null;
  const group = makeLodGroup("fountains");

  const stoneMat = new THREE.MeshStandardMaterial({
    color: 0xb8b2a8, roughness: 0.92, metalness: 0.02, side: THREE.DoubleSide,
  });
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x5fa8c8, roughness: 0.12, metalness: 0.1, transparent: true, opacity: 0.82,
  });
  const jetMat = new THREE.MeshStandardMaterial({
    color: 0xcfe6f2, roughness: 0.15, metalness: 0.0, transparent: true, opacity: 0.55,
  });
  const basinGeo = new THREE.CylinderGeometry(1.5, 1.7, 0.55, 14, 1, true);
  const rimGeo = new THREE.TorusGeometry(1.5, 0.12, 8, 18);
  const baseGeo = new THREE.CylinderGeometry(1.8, 1.9, 0.2, 14);
  const waterGeo = new THREE.CylinderGeometry(1.35, 1.35, 0.08, 14);
  const pillarGeo = new THREE.CylinderGeometry(0.16, 0.22, 1.1, 8);
  const bowlGeo = new THREE.CylinderGeometry(0.45, 0.18, 0.22, 10);
  const jetGeo = new THREE.CylinderGeometry(0.035, 0.09, 1.15, 7, 1, true);
  jetGeo.translate(0, 0.575, 0);
  const dummy = new THREE.Object3D();
  dummy.rotation.order = "YXZ";

  for (const chunk of chunkItems(items, (it) => it).values()) {
    const list = chunk.items;
    const n = list.length;
    const basin = new THREE.InstancedMesh(basinGeo, stoneMat, n);
    const rim = new THREE.InstancedMesh(rimGeo, stoneMat, n);
    const base = new THREE.InstancedMesh(baseGeo, stoneMat, n);
    const water = new THREE.InstancedMesh(waterGeo, waterMat, n);
    const pillar = new THREE.InstancedMesh(pillarGeo, stoneMat, n);
    const bowl = new THREE.InstancedMesh(bowlGeo, stoneMat, n);
    const jets = new THREE.InstancedMesh(jetGeo, jetMat, n * 5);
    for (const m of [basin, rim, base, water, pillar, bowl]) { m.castShadow = true; m.receiveShadow = true; }
    water.castShadow = false;
    jets.castShadow = false;
    jets.receiveShadow = false;

    list.forEach((f, i) => {
      const y = terrain.heightAt(f.x, f.z);
      const s = 0.9 + hash01(i * 4.7 + f.x * 0.01) * 0.3;
      const rot = hash01(i * 9.1 + f.z * 0.01) * Math.PI * 2;
      const place = (mesh, py, rx = 0) => {
        dummy.position.set(f.x, py, f.z);
        dummy.rotation.set(rx, rot, 0);
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      };
      place(base, y + 0.1 * s);
      place(basin, y + 0.42 * s);
      place(rim, y + 0.66 * s, Math.PI / 2);
      place(water, y + 0.56 * s);
      place(pillar, y + 0.95 * s);
      place(bowl, y + 1.45 * s);
      // Centre jet + four arcing side jets (near tier).
      for (let j = 0; j < 5; j++) {
        const a = rot + (j / 5) * Math.PI * 2;
        dummy.position.set(f.x, y + 1.5 * s, f.z);
        dummy.rotation.set(j === 0 ? 0 : 0.62, a, 0);
        dummy.scale.set(s, s * (j === 0 ? 0.85 : 1), s);
        dummy.updateMatrix();
        jets.setMatrixAt(i * 5 + j, dummy.matrix);
      }
    });

    const mid = new THREE.Group();
    for (const m of [basin, rim, base, water, pillar, bowl]) {
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
      mid.add(m);
    }
    const near = new THREE.Group();
    jets.instanceMatrix.needsUpdate = true;
    jets.computeBoundingSphere();
    near.add(jets);
    group.userData.addChunk(chunk.cx, chunk.cz, [
      { dist: LOD.furniture, object: mid },
      { dist: LOD.detail + 60, object: near },
    ]);
  }
  group.userData.count = items.length;
  return group;
}

export async function buildFences(city, terrain, opts = {}) {
  const slice = createTimeSlicer();
  const items = city.fences || [];
  if (!items.length) return null;
  const roadAt = opts.roadAt || null;
  const deckYAt = opts.deckYAt || null;
  const groundYAt = opts.groundYAt || null;
  const tunnelExclusion = opts.tunnelExclusion || null;
  const deckAt = opts.deckAt || null;
  const deckEdgeAt = opts.deckEdgeAt || null;
  // Sample a surface query at the point, then in rings around it:
  // barriers along a bridge/road are often just outside its width.
  const sampleRing = (fn, x, z, maxLayer = Infinity) => {
    if (!fn) return -Infinity;
    let best = fn(x, z, 9999, maxLayer);
    if (best > -Infinity) return best;
    for (let rad = 2.5; rad <= 5; rad += 2.5) {
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const v = fn(x + Math.cos(a) * rad, z + Math.sin(a) * rad, 9999, maxLayer);
        if (v > best) best = v;
      }
      if (best > -Infinity) break;
    }
    return best;
  };
  const blendTo = (gy, ry) => {
    if (!(ry > -Infinity)) return gy;
    // Blend toward the surface instead of snapping: a hard threshold
    // makes the line jump between ground and deck level.
    const t = Math.min(1, Math.max(0, (ry - gy - 0.3) / 1.2));
    return gy + (ry - gy) * t;
  };
  // Heights + level classification for one fence polyline.
  //
  // The old code took the highest surface within 5 m, so at a bridge
  // crossing BOTH fences broke: the ground fence alongside the road
  // below got dragged up to deck height (the contaminated stretch is
  // wider than the median filter), and the deck fence could be pulled
  // toward the road below. Now deck and ground surfaces are queried
  // separately. A point only counts as deck-following when an elevated
  // deck is near AND the point is not over the deck roadway interior
  // (a fence under the bridge passes through the interior; a parapet
  // runs along the edge). Short candidate runs are the edge band of a
  // bridge crossing over a ground fence, not a parapet, so they are
  // dropped unless they cover most of the fence.
  const fenceLevels = (pts, allowDeck = true, type = 'fence', layered = false, fenceLayer = 0) => {
    const n = pts.length;
    const gy = pts.map(([x, z]) => terrain.heightAt(x, z));
    if (!deckYAt) {
      return {
        hs: pts.map(([x, z], i) => blendTo(gy[i], sampleRing(roadAt, x, z))),
        onDeck: new Array(n).fill(false),
      };
    }
    const deckY = pts.map(([x, z]) => sampleRing(deckYAt, x, z, layered ? fenceLayer : Infinity));
    const groundY = pts.map(([x, z]) => sampleRing(groundYAt, x, z));
    const cand = pts.map(([x, z], i) => {
      if (!allowDeck || deckY[i] === -Infinity || deckY[i] - gy[i] <= 0.8)
        return false;
      if (allowDeck === 'edge') {
        // untagged noise wall: on the deck only if it runs along the
        // deck edge itself, not merely near/under the bridge
        const e = deckEdgeAt && deckEdgeAt(x, z, layered ? fenceLayer : Infinity);
        return !!e && e.edge > -2.0 && e.edge < 2.5 && e.y - gy[i] > 0.8;
      }
      if (!(deckAt && deckAt(x, z, deckY[i]))) return true;
      // A fence explicitly tagged layer>=1 that runs along the deck edge IS the parapet / guard rail of that
      // bridge: its line lies inside the deck's outline, so the interior test above must not reject it.
      const e = layered && deckEdgeAt && deckEdgeAt(x, z);
      return !!e && e.edge > -2.0 && e.edge < 2.5 && e.y - gy[i] > 0.8;
    });
    // Drop short candidate runs; fill short gaps between candidates.
    for (let i = 0; i < n;) {
      if (!cand[i]) { i++; continue; }
      let j = i;
      while (j < n && cand[j]) j++;
      if (j - i < 4 && j - i < n * 0.6) for (let q = i; q < j; q++) cand[q] = false;
      i = j;
    }
    for (let i = 0; i < n;) {
      if (cand[i]) { i++; continue; }
      let j = i;
      while (j < n && !cand[j]) j++;
      if (i > 0 && j < n && j - i <= 6) for (let q = i; q < j; q++) cand[q] = true;
      i = j;
    }
    if (allowDeck === 'edge') {
      // Whole-fence vote: a noise wall is either a deck wall or a ground
      // wall, never both. Per-point classification flickered and broke
      // the wall into floating/descended stretches.
      const elevated = pts.filter((_, i) => deckY[i] > gy[i] + 0.8).length;
      const votes = cand.filter(Boolean).length;
      const deckWall = elevated > 0 && votes / elevated > 0.35;
      for (let i = 0; i < n; i++)
        cand[i] = deckWall && deckY[i] > gy[i] + 0.8;
    } else if (type !== 'noise_barrier') {
      // A ground fence briefly passing under/near an elevated bridge must not
      // climb onto its deck: only let a barrier follow the deck when a real
      // part of its length does. Deck-edge guard rails and small bridge
      // fences pass this; park boundary fences crossing under a footbridge
      // stay on the ground.
      const votes = cand.filter(Boolean).length;
      if (votes / n < 0.25) cand.fill(false);
    }
    const hs = pts.map((_, i) =>
      cand[i] && deckY[i] > -Infinity
        ? blendTo(gy[i], deckY[i])
        : blendTo(gy[i], groundY[i]));
    return { hs, onDeck: cand };
  };
  // Road index for pushing misplaced fences out of the carriageway.
  const roadClasses = city.meta?.roadClasses || [];
  const PATH = new Set(["footway","path","cycleway","steps","pedestrian","track"]);
  const roadGrid = new Map();
  const roadCell = 24;
  const addRoadSeg = (ax,az,bx,bz,hw) => {
    const minX=Math.min(ax,bx)-hw-4,maxX=Math.max(ax,bx)+hw+4,minZ=Math.min(az,bz)-hw-4,maxZ=Math.max(az,bz)+hw+4;
    const i0=Math.floor(minX/roadCell),i1=Math.floor(maxX/roadCell),j0=Math.floor(minZ/roadCell),j1=Math.floor(maxZ/roadCell);
    const seg={ax,az,bx,bz,hw};
    for(let j=j0;j<=j1;j++) for(let i=i0;i<=i1;i++){ const k=i+","+j; let a=roadGrid.get(k); if(!a) roadGrid.set(k,(a=[])); a.push(seg); }
  };
  let rCount = 0;
  for (const r of (city.roads || [])) {
    if ((rCount++ & 7) === 0) await slice();
    const cls = roadClasses[r.k]; if (!cls || PATH.has(cls.name)) continue;
    if (r.b > 0 || r.tu) continue;
    const hw = (r.w || cls.width) / 2;
    const rp=r.p; for(let i=0;i+3<rp.length;i+=2) addRoadSeg(rp[i],rp[i+1],rp[i+2],rp[i+3],hw);
  }
  const nearestRoad = (x,z) => {
    const arr = roadGrid.get(Math.floor(x/roadCell)+","+Math.floor(z/roadCell));
    if(!arr) return null;
    let best=null;
    for (const s of arr) {
      const dx=s.bx-s.ax,dz=s.bz-s.az,l2=dx*dx+dz*dz;
      let t=l2>0?((x-s.ax)*dx+(z-s.az)*dz)/l2:0; t=t<0?0:t>1?1:t;
      const px=s.ax+dx*t,pz=s.az+dz*t; const ex=x-px,ez=z-pz; const d2=ex*ex+ez*ez;
      if(!best||d2<best.d2) best={...s,t,d2,px,pz,dx,dz};
    }
    return best;
  };
  const pushOutOfRoad = (ax,az,bx,bz) => {
    const mx=(ax+bx)/2, mz=(az+bz)/2;
    const hit = nearestRoad(mx,mz);
    if (!hit) return [ax,az,bx,bz];
    const rlen=Math.hypot(hit.dx,hit.dz)||1;
    const rtx=hit.dx/rlen, rtz=hit.dz/rlen;
    const fdx=bx-ax, fdz=bz-az; const flen=Math.hypot(fdx,fdz)||1;
    const ftx=fdx/flen, ftz=fdz/flen;
    const parallel = Math.abs(ftx*rtx + ftz*rtz) > 0.7;
    const dist = Math.sqrt(hit.d2);
    // Only when the fence runs along the road and is inside the carriageway.
    if (!parallel || dist >= hit.hw - 0.2) return [ax,az,bx,bz];
    let nx=-rtz, nz=rtx;
    const sideVal = (mx - hit.px)*nx + (mz - hit.pz)*nz;
    const side = Math.abs(sideVal) < 0.3 ? 1 : (sideVal >= 0 ? 1 : -1); // stable side
    nx*=side; nz*=side;
    const pushPoint = (px,pz) => {
      const h2 = nearestRoad(px,pz);
      if (!h2) {
        const shift = (hit.hw + 0.8) - dist;
        return [px + nx*shift, pz + nz*shift];
      }
      const d2 = Math.sqrt(h2.d2);
      if (d2 >= h2.hw - 0.2) return [px,pz];
      const rl=Math.hypot(h2.dx,h2.dz)||1;
      let nx2=-h2.dz/rl, nz2=h2.dx/rl;
      const dot = nx*nx2 + nz*nz2;
      if (dot < 0) { nx2 = -nx2; nz2 = -nz2; }
      const shift = (h2.hw + 0.8) - d2;
      return [px + nx2*shift, pz + nz2*shift];
    };
    const a2 = pushPoint(ax,az); const b2 = pushPoint(bx,bz);
    return [a2[0],a2[1],b2[0],b2[1]];
  };
  // Merged geometry per LOD chunk and tier: walls/hedges/rails read at
  // distance (mid), fence posts/rails/mesh are near detail.
  const makeCollector = () => ({ pos: [], nor: [], col: [], idx: [] });
  const fenceChunks = new Map();
  const chunkFor = (x, z) => {
    const k = chunkKey(x, z);
    let ch = fenceChunks.get(k);
    if (!ch) {
      ch = { ...chunkCentre(x, z), near: makeCollector(), mid: makeCollector(), panel: makeCollector() };
      fenceChunks.set(k, ch);
    }
    return ch;
  };
  function addBox(g, x,y,z, sx,sy,sz, c){
    const { pos, nor, col, idx } = g;
    const hw=sx, hh=sy, hd=sz;
    const verts = [
      [[-hw,-hh,hd],[hw,-hh,hd],[hw,hh,hd],[-hw,hh,hd],[0,0,1]],
      [[hw,-hh,-hd],[-hw,-hh,-hd],[-hw,hh,-hd],[hw,hh,-hd],[0,0,-1]],
      [[hw,-hh,hd],[hw,-hh,-hd],[hw,hh,-hd],[hw,hh,hd],[1,0,0]],
      [[-hw,-hh,-hd],[-hw,-hh,hd],[-hw,hh,hd],[-hw,hh,-hd],[-1,0,0]],
      [[-hw,hh,hd],[hw,hh,hd],[hw,hh,-hd],[-hw,hh,-hd],[0,1,0]],
    ];
    for(const f of verts){
      const o=pos.length/3; const n=f[4];
      for(let i=0;i<4;i++){ pos.push(x+f[i][0], y+f[i][1], z+f[i][2]); nor.push(n[0],n[1],n[2]); col.push(c[0],c[1],c[2]); }
      idx.push(o,o+1,o+2,o,o+2,o+3);
    }
  }
  function addSegBox(g, ax,ay,az,bx,by,bz, t, h, c){
    const { pos, nor, col, idx } = g;
    const dx=bx-ax, dz=bz-az; const len=Math.hypot(dx,dz)||0.001;
    const nx=-dz/len, nz=dx/len;
    const px=nx*t, pz=nz*t;
    // Each corner sits at its own end with that end's height, so the box
    // slopes along with the ground instead of being a flat bar at the average.
    const corners=[
      [ax-px,ay-h,az-pz],[ax+px,ay-h,az+pz],[ax+px,ay+h,az+pz],[ax-px,ay+h,az-pz],
      [bx-px,by-h,bz-pz],[bx+px,by-h,bz+pz],[bx+px,by+h,bz+pz],[bx-px,by+h,bz-pz],
    ];
    const faces=[
      [0,4,7,3, -nx,0,-nz],[5,1,2,6, nx,0,nz],[3,7,6,2, 0,1,0],[4,0,1,5, 0,-1,0],
      [0,3,2,1, -dx/len,0,-dz/len],[4,5,6,7, dx/len,0,dz/len],
    ];
    for(const f of faces){
      const o=pos.length/3;
      for(let i=0;i<4;i++){ const p=corners[f[i]]; pos.push(p[0],p[1],p[2]); nor.push(f[4],f[5],f[6]); col.push(c[0],c[1],c[2]); }
      idx.push(o,o+1,o+2,o,o+2,o+3);
    }
  }

  const maxItems = 8000;
  const step = items.length > maxItems ? Math.ceil(items.length / maxItems) : 1;
  let drawn = 0;
  for (let fi=0; fi<items.length; fi+=step) {
    await slice();
    const f = items[fi];
    const p = f.p; if (!p || p.length < 4) continue;
    const type = f.t || 'fence';
    const h = Math.max(0.4, Math.min(type === 'noise_barrier' ? 8 : type === 'retaining_wall' ? 6 : 4, Number(f.h)||1.5));
    const isWall = (type === 'wall' || type === 'retaining_wall' || type === 'city_wall' || type === 'noise_barrier');
    const isHedge = type === 'hedge';
    const isRail = (type === 'handrail' || type === 'guard_rail' || type === 'cable_barrier' || type === 'chain');
    const isDitch = type === 'ditch';
    if (isDitch) continue; // not a visible 3D barrier

    // Subdivide the OSM polyline first: raw vertices can be dozens of metres
    // apart, far too coarse to follow a descending road.
    const MAX_SEG = 4; // m
    const pts = [];
    let subCount = 0;
    for (let i=0;i+3<p.length;i+=2){
      if ((subCount++ & 63) === 63) await slice();
      const ax=p[i], az=p[i+1], bx=p[i+2], bz=p[i+3];
      const n = Math.max(1, Math.ceil(Math.hypot(bx-ax, bz-az) / MAX_SEG));
      for (let q=0;q<n;q++) pts.push([ax+(bx-ax)*(q/n), az+(bz-az)*(q/n)]);
    }
    pts.push([p[p.length-2], p[p.length-1]]);

    // Heights along the line (level-classified, see fenceLevels), then
    // a small median + low-pass to remove the saw tooth from following
    // every terrain facet. The window stays small so a fence climbing
    // onto a deck at the abutment is not delayed by tens of metres.
    // Noise barriers exist at both levels: on the bridge deck following
    // the motorway (layer>=1 in OSM) and on the ground beside/under it.
    // The layer tag decides; without it a noise wall stays on the ground
    // rather than climbing onto a deck it merely runs alongside.
    const allowDeck = type !== 'noise_barrier' ? true
      : (f.l || 0) >= 1 ? true : 'edge';
    const layered = (f.l || 0) >= 1;
    const { hs, onDeck } = fenceLevels(pts, allowDeck, type, layered, f.l || 0);
    const MW = 2; // median window, points
    const med = hs.map((_, i) => {
      const a = hs
        .slice(Math.max(0, i - MW), Math.min(hs.length, i + MW + 1))
        .sort((u, v) => u - v);
      return a[a.length >> 1];
    });
    const win = 2; // points (4 m each) -> ~+-8 m window
    const sm = med.map((_, i) => {
      let sum = 0, w = 0;
      for (let q = Math.max(0, i - win); q <= Math.min(med.length - 1, i + win); q++) {
        const ww = 1 - Math.abs(q - i) / (win + 1);
        sum += med[q] * ww;
        w += ww;
      }
      return sum / w;
    });

    for (let i=0;i+1<pts.length;i++){
      if ((i & 31) === 31) await slice();
      let ax=pts[i][0], az=pts[i][1], bx=pts[i+1][0], bz=pts[i+1][1];
      // Deck fences are not pushed by ground roads below them: the road
      // index is plan-view only, so a parallel road under the bridge
      // would shove the parapet sideways.
      if (!onDeck[i] && !onDeck[i + 1]) {
        const pushed = pushOutOfRoad(ax,az,bx,bz);
        ax=pushed[0]; az=pushed[1]; bx=pushed[2]; bz=pushed[3];
      }
      const dx=bx-ax, dz=bz-az; const len=Math.hypot(dx,dz);
      if (len < 0.2) continue;
      if (tunnelExclusion) {
        const mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
        if (tunnelExclusion(ax, az, 2) || tunnelExclusion(bx, bz, 2) || tunnelExclusion(mx, mz, 2)) continue;
      }
      const ux=dx/len, uz=dz/len;
      const y0 = sm[i];
      const y1 = sm[i+1];
      const chunk = chunkFor((ax + bx) / 2, (az + bz) / 2);
      const gMid = chunk.mid;
      const gNear = chunk.near;

      // don't draw a parapet across another bridge's roadway at deck level
      if (!(layered && onDeck[i] && onDeck[i + 1]) && deckAt && deckAt((ax + bx) / 2, (az + bz) / 2, (y0 + y1) / 2)) continue;
      // a bridge crossing over a noise barrier interrupts it: skip the
      // stretch where the deck underside is below the wall top
      if (type === 'noise_barrier' && !onDeck[i] && deckYAt) {
        const dy = deckYAt((ax + bx) / 2, (az + bz) / 2, 9999);
        const base = (y0 + y1) / 2;
        if (dy > base + 0.8 && dy < base + h + 0.5) continue;
      }

      if (isWall) {
        if (type === 'noise_barrier') {
          // panelled acoustic wall: alternating muted panels + steel posts
          const segIdx = Math.floor((ax + az) / 4);
          const c = segIdx % 2 ? [0.52,0.58,0.54] : [0.58,0.60,0.58];
          addSegBox(gMid, ax,y0+h/2,az, bx,y1+h/2,bz, 0.14, h/2, c);
          addSegBox(gMid, ax,y0+h+0.05,az, bx,y1+h+0.05,bz, 0.2, 0.05, [0.42,0.44,0.44]);
          addBox(gMid, ax, y0+h/2, az, 0.09, h/2, 0.09, [0.40,0.42,0.43]);
        } else if (type === 'retaining_wall') {
          // Retaining wall holds back the higher side: top follows the
          // higher ground (+0.25 parapet), not a fixed low height.
          // material=concrete -> pale grey panels with vertical joints.
          const concrete = (f.m || '').includes('concrete');
          const c = concrete ? [0.72,0.72,0.70] : [0.62,0.60,0.56];
          const nx2 = -uz, nz2 = ux;
          const highAt = (x, z) => Math.max(
            terrain.heightAt(x + nx2 * 2.5, z + nz2 * 2.5),
            terrain.heightAt(x - nx2 * 2.5, z - nz2 * 2.5));
          const bot0 = Math.min(y0, highAt(ax, az)) - 0.3;
          const bot1 = Math.min(y1, highAt(bx, bz)) - 0.3;
          const top0 = Math.min(bot0 + 6, Math.max(y0 + h, highAt(ax, az) + 0.25));
          const top1 = Math.min(bot1 + 6, Math.max(y1 + h, highAt(bx, bz) + 0.25));
          addSegBox(gMid, ax,(bot0+top0)/2,az, bx,(bot1+top1)/2,bz, 0.22, Math.max(0.2,(top0-bot0)/2), c);
          addSegBox(gMid, ax,top0+0.04,az, bx,top1+0.04,bz, 0.27, 0.04,
            concrete ? [0.66,0.66,0.64] : [0.58,0.56,0.52]);
          if (concrete) {
            // panel joints every ~4 m
            const joints = Math.max(1, Math.round(len / 4));
            for (let j = 0; j <= joints; j++) {
              const t = j / joints;
              const jx = ax + dx * t, jz = az + dz * t;
              const jt = top0 + (top1 - top0) * t, jb = bot0 + (bot1 - bot0) * t;
              addBox(gMid, jx, (jt+jb)/2, jz, 0.24, Math.max(0.2,(jt-jb)/2), 0.03, [0.55,0.55,0.53]);
            }
          }
        } else {
          const c = [0.74,0.72,0.68];
          const thickness = 0.22;
          addSegBox(gMid, ax,y0+h/2,az, bx,y1+h/2,bz, thickness, h/2, c);
          addSegBox(gMid, ax,y0+h+0.04,az, bx,y1+h+0.04,bz, thickness + 0.05, 0.04, [0.70,0.68,0.64]);
        }
      } else if (isHedge) {
        const v = 0.9 + hash01(Math.round(ax * 3) + Math.round(az * 7)) * 0.25;
        const c = [0.30 * v, 0.45 * v, 0.24 * v];
        addSegBox(gMid, ax,y0+h/2,az, bx,y1+h/2,bz, 0.35, h/2, c);
      } else if (type === 'guard_rail') {
        // Crash barrier: corrugated W-beam (three steel strips) at
        // ~0.6 m on posts, red/white reflectors every ~4 m.
        const beamY = Math.min(h, 0.75);
        const steel = [0.74, 0.75, 0.77];
        const steelD = [0.62, 0.63, 0.65];
        for (const [dy, c] of [[-0.13, steelD], [0, steel], [0.13, steelD]])
          addSegBox(gMid, ax, y0 + beamY + dy, az, bx, y1 + beamY + dy, bz, 0.035, 0.055, c);
        const nPosts = Math.max(1, Math.round(len / 2.0));
        for (let k = 0; k <= nPosts; k++) {
          const t = k / nPosts;
          const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
          const yy = y0 + (y1 - y0) * t;
          addBox(gMid, x, yy + beamY / 2, z, 0.07, beamY / 2, 0.07, [0.45, 0.46, 0.47]);
          if (k % 2 === 0)
            addBox(gMid, x, yy + beamY + 0.02, z, 0.06, 0.05, 0.06,
              (Math.round(x + z) % 2) ? [0.85, 0.15, 0.12] : [0.92, 0.92, 0.90]);
        }
      } else if (isRail) {
        const postCol=[0.66,0.67,0.68];
        const railCol=[0.72,0.73,0.75];
        const nPosts = Math.max(1, Math.ceil(len/2.0));
        const stepLen = len/nPosts;
        for(let k=0;k<nPosts;k++){
          const t0=k*stepLen, t1=(k+1)*stepLen;
          const x0=ax+ux*t0, z0=az+uz*t0;
          const x1=ax+ux*t1, z1=az+uz*t1;
          const yy0=y0+(y1-y0)*(t0/len), yy1=y0+(y1-y0)*(t1/len);
          addBox(gMid, x0, yy0 + h/2, z0, 0.04, h/2, 0.04, postCol);
          if (k===nPosts-1) addBox(gMid, x1, yy1 + h/2, z1, 0.04, h/2, 0.04, postCol);
          addSegBox(gMid, x0,yy0+h*0.85,z0, x1,yy1+h*0.85,z1, 0.03, 0.03, railCol);
        }
      } else {
        // fence / chain / cable_barrier
        const postCol=[0.62,0.62,0.60];
        const railCol = type==='chain' ? [0.55,0.55,0.56] : [0.58,0.58,0.56];
        const spacing = 2.4;
        const nPosts = Math.max(1, Math.ceil(len/spacing));
        const stepLen = len/nPosts;
        for(let k=0;k<nPosts;k++){
          const t0=k*stepLen, t1=(k+1)*stepLen;
          const x0=ax+ux*t0, z0=az+uz*t0;
          const x1=ax+ux*t1, z1=az+uz*t1;
          const yy0=y0+(y1-y0)*(t0/len), yy1=y0+(y1-y0)*(t1/len);
          addBox(gNear, x0, yy0 + h/2, z0, 0.05, h/2, 0.05, postCol);
          if (k===nPosts-1) addBox(gNear, x1, yy1 + h/2, z1, 0.05, h/2, 0.05, postCol);
          addSegBox(gNear, x0,yy0+h*0.35,z0, x1,yy1+h*0.35,z1, 0.025, 0.03, railCol);
          addSegBox(gNear, x0,yy0+h*0.78,z0, x1,yy1+h*0.78,z1, 0.025, 0.03, railCol);
          // Translucent mesh panel so the fence reads as chain-link,
          // not just posts and rails.
          addSegBox(chunk.panel, x0, yy0 + h * 0.52, z0, x1, yy1 + h * 0.52, z1, 0.012, h * 0.44, [0.75, 0.77, 0.78]);
        }
      }
      drawn++;
    }
  }
  if (!drawn) return null;
  const group = makeLodGroup("barriers");
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.15 });
  const panelMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.6, metalness: 0.4,
    transparent: true, opacity: 0.26, depthWrite: false, side: THREE.DoubleSide,
  });
  const meshFrom = (g, material, name, shadow = true) => {
    if (!g.idx.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(g.pos, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(g.nor, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(g.col, 3));
    geo.setIndex(g.idx);
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    mesh.name = name;
    return mesh;
  };
  for (const chunk of fenceChunks.values()) {
    const mid = new THREE.Group();
    const near = new THREE.Group();
    const midMesh = meshFrom(chunk.mid, mat, "walls-hedges-rails");
    if (midMesh) mid.add(midMesh);
    const nearMesh = meshFrom(chunk.near, mat, "fence-posts-rails");
    if (nearMesh) near.add(nearMesh);
    const panelMesh = meshFrom(chunk.panel, panelMat, "fence-mesh", false);
    if (panelMesh) { panelMesh.receiveShadow = false; near.add(panelMesh); }
    group.userData.addChunk(chunk.cx, chunk.cz, [
      { dist: LOD.sign + 150, object: mid },
      { dist: LOD.detail + 260, object: near },
    ]);
  }
  group.userData.count = drawn;
  return group;
}
