// Assembles the road, path, rail, bridge, embankment, and tunnel meshes for the city.

import * as THREE from "three";
import { makeRoadTexture, makeRoadBump, makePathTexture, makePathBump, makeBallastMaps } from "../textures.js";
import { PATH_CLASSES, MAJOR_CLASSES, subdivideFlat, addSteps, addRibbon, ribbonGeometry } from "./ribbons.js";
import { computeElevatedLevels } from "./corridor.js";
import { bridgeDecks, addBridgeStructure } from "./bridges.js";
import { addDeckSegments, makeRoadSurfaceAt } from "./decks.js";
import { buildTunnels } from "./tunnels.js";

// ------------------------------------------------------------------ assembly

export function buildRoads(city, terrain, anisotropy = 8) {
  const vehicle = { pos: [], uv: [], idx: [] };
  const paths = { pos: [], uv: [], idx: [] };
  const ballast = { pos: [], uv: [], idx: [] };
  const steel = { pos: [], uv: [], idx: [] };
  const concrete = { pos: [], idx: [] };
  const skirt = { pos: [], uv: [], idx: [], col: [] };
  const deckSegs = [];
  const groundSegs = [];
  const classes = city.meta.roadClasses;

  // Subdivide long segments so ground ribbons follow the terrain closely.
  // (Endpoints stay bit-identical, so bridge chain detection still matches.)
  const roadWays = city.roads.map((r) => ({ ...r, p: subdivideFlat(r.p, 5) }));
  const railWays = city.rails.map((r) => ({ ...r, p: subdivideFlat(r.p, 6) }));

  // ---- vehicle roads & paths
  const roadKind = (r) => {
    const n = classes[r.k].name;
    return PATH_CLASSES.has(n)
      ? "path"
      : MAJOR_CLASSES.has(n)
        ? "major"
        : "minor";
  };
  // Uniform base heights so connecting roads/paths don't "jump" at class boundaries.
  const roadBaseY = (r) => (PATH_CLASSES.has(classes[r.k].name) ? 0.16 : 0.2);
  // One vertical solve for roads AND rails together, so decks over/under each other separate properly.
  const nRoad = roadWays.length;
  const decks = bridgeDecks(
    roadWays.concat(railWays),
    (i) => (i < nRoad ? roadKind(roadWays[i]) : "rail"),
    (i) => (i < nRoad ? roadBaseY(roadWays[i]) : 0.17),
    terrain,
  );
  const vehicleOneWay = { pos: [], uv: [], idx: [] };
  const service = { pos: [], uv: [], idx: [] };
  const serviceOneWay = { pos: [], uv: [], idx: [] };

  // ---- corridor levels for elevated roads (see corridor.js)
  const elevatedLevel = computeElevatedLevels(roadWays, classes, decks, terrain);

  roadWays.forEach((r, idx) => {
    const cls = classes[r.k];
    if (!cls) return;
    if (r.tu) return; // tunnels are underground: don't draw road surface on terrain
    const isPath = PATH_CLASSES.has(cls.name);
    const isSteps = cls.name === "steps";
    const isService = cls.name === "service";
    const width = r.w || cls.width;
    const oneWay = !!r.ow;
    const out = isPath
      ? paths
      : isService
        ? oneWay
          ? serviceOneWay
          : service
        : oneWay
          ? vehicleOneWay
          : vehicle;
    const bd = decks.get(idx);
    if (bd) {
      addRibbon(
        out,
        r.p,
        width,
        0,
        isPath ? 3 : 12,
        terrain,
        0,
        (i) => bd.deck[i],
      );
      // Small stream crossings get parapets + underside but no piers; only tiny culverts stay a bare deck.
      if (bd.len >= 3.5)
        addBridgeStructure(
          concrete,
          r.p,
          bd.deck,
          width,
          roadKind(r),
          { capStart: bd.first, capEnd: bd.last, noPiers: bd.small },
          terrain,
        );
      addDeckSegments(
        deckSegs,
        r.p,
        bd.deck,
        width / 2 + (isPath ? 0.05 : 0.35),
      );
    } else if (isSteps) {
      const stepYOff = 0.16;
      addSteps(out, r.p, Math.max(1.2, width), stepYOff, terrain);
      for (let i = 0; i < r.p.length / 2 - 1; i++) {
        const ax = r.p[i * 2],
          az = r.p[i * 2 + 1],
          bx = r.p[(i + 1) * 2],
          bz = r.p[(i + 1) * 2 + 1];
        groundSegs.push({
          ax,
          az,
          bx,
          bz,
          ya: terrain.heightAt(ax, az) + stepYOff,
          yb: terrain.heightAt(bx, bz) + stepYOff,
          hw: Math.max(1.2, width) / 2,
        });
      }
    } else {
      // Smooth the height profile so roads/paths follow the grade, not terrain bumps.
      const isMotorway =
        cls.name === "motorway" || cls.name === "motorway_link";
      const smooth = isPath ? 3 : isMotorway ? 10 : 5;
      const yOff = isPath ? 0.16 : isService ? 0.22 : 0.2;
      const lvl = elevatedLevel.get(idx) || null;
      const drawGround = (pp, lv = null) =>
        addRibbon(
          out,
          pp,
          width,
          yOff,
          isPath ? 3 : 12,
          terrain,
          0,
          null,
          smooth,
          isMotorway,
          groundSegs,
          width / 2,
          skirt,
          lv,
        );
      const rp = decks.ramps.get(idx);
      if (rp) {
        // approach road climbing an embankment to a lifted bridge head; the rest stays on the ground
        const m = r.p.length / 2;
        const a = rp.from === 0 ? 0 : rp.cut;
        const b = rp.from === 0 ? rp.cut : m - 1;
        if (b > a) {
          addRibbon(
            out,
            r.p.slice(a * 2, b * 2 + 2),
            width,
            0,
            12,
            terrain,
            0,
            (i) => rp.y[a + i],
            0,
            true, // taller embankment skirts on the approach to a lifted deck
            groundSegs,
            width / 2,
            skirt,
          );
        }
        const [g0, g1] = rp.from === 0 ? [b, m - 1] : [0, a];
        if (g1 > g0) drawGround(r.p.slice(g0 * 2, g1 * 2 + 2), lvl ? lvl.slice(g0, g1 + 1) : null);
      } else drawGround(r.p, lvl);
    }
  });

  // ---- railways (ballast bed + two steel rails, elevated on bridges)
  railWays.forEach((r, idx) => {
    if (r.tu) return; // tunnels are underground
    const bd = decks.get(nRoad + idx);
    if (bd) {
      addRibbon(ballast, r.p, 2.8, 0, 3, terrain, 0, (i) => bd.deck[i]);
      addRibbon(steel, r.p, 0.14, 0, 8, terrain, 0.72, (i) => bd.deck[i] + 0.1);
      addRibbon(
        steel,
        r.p,
        0.14,
        0,
        8,
        terrain,
        -0.72,
        (i) => bd.deck[i] + 0.1,
      );
      if (!bd.small && bd.len >= 3.5)
        addBridgeStructure(
          concrete,
          r.p,
          bd.deck,
          4.2,
          "rail",
          { capStart: bd.first, capEnd: bd.last },
          terrain,
        );
    } else {
      const drawRailGround = (pp) => {
        addRibbon(ballast, pp, 2.8, 0.17, 3, terrain, 0, null, 4);
        addRibbon(steel, pp, 0.14, 0.27, 8, terrain, 0.72, null, 4);
        addRibbon(steel, pp, 0.14, 0.27, 8, terrain, -0.72, null, 4);
      };
      const rp = decks.ramps.get(nRoad + idx);
      if (rp) {
        // track climbing an embankment to a lifted bridge head
        const m = r.p.length / 2;
        const a = rp.from === 0 ? 0 : rp.cut;
        const b = rp.from === 0 ? rp.cut : m - 1;
        if (b > a) {
          const pp = r.p.slice(a * 2, b * 2 + 2);
          addRibbon(
            ballast,
            pp,
            2.8,
            0,
            3,
            terrain,
            0,
            (i) => rp.y[a + i],
            0,
            true, // taller embankment skirts on the approach to a lifted deck
            null,
            0,
            skirt,
          );
          addRibbon(
            steel,
            pp,
            0.14,
            0,
            8,
            terrain,
            0.72,
            (i) => rp.y[a + i] + 0.1,
          );
          addRibbon(
            steel,
            pp,
            0.14,
            0,
            8,
            terrain,
            -0.72,
            (i) => rp.y[a + i] + 0.1,
          );
        }
        const [g0, g1] = rp.from === 0 ? [b, m - 1] : [0, a];
        if (g1 > g0) drawRailGround(r.p.slice(g0 * 2, g1 * 2 + 2));
      } else drawRailGround(r.p);
    }
  });

  const group = new THREE.Group();
  group.name = "roads";

  const roadMat = new THREE.MeshStandardMaterial({
    map: makeRoadTexture(anisotropy),
    bumpMap: makeRoadBump(anisotropy),
    bumpScale: 0.9,
    roughness: 0.93,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const roadMesh = new THREE.Mesh(ribbonGeometry(vehicle), roadMat);
  roadMesh.receiveShadow = true;
  roadMesh.name = "roads-vehicle";
  group.add(roadMesh);

  const oneWayMat = new THREE.MeshStandardMaterial({
    map: makeRoadTexture(anisotropy, { centerLine: false }),
    bumpMap: makeRoadBump(anisotropy),
    bumpScale: 0.9,
    roughness: 0.93,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const oneWayMesh = new THREE.Mesh(ribbonGeometry(vehicleOneWay), oneWayMat);
  oneWayMesh.receiveShadow = true;
  oneWayMesh.name = "roads-vehicle-oneway";
  group.add(oneWayMesh);

  const pathMat = new THREE.MeshStandardMaterial({
    map: makePathTexture(anisotropy),
    bumpMap: makePathBump(anisotropy),
    bumpScale: 0.7,
    roughness: 0.97,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const pathMesh = new THREE.Mesh(ribbonGeometry(paths), pathMat);
  pathMesh.receiveShadow = true;
  pathMesh.name = "roads-paths";
  group.add(pathMesh);

  const serviceMat = new THREE.MeshStandardMaterial({
    map: makeRoadTexture(anisotropy),
    bumpMap: makeRoadBump(anisotropy),
    bumpScale: 0.9,
    roughness: 0.92,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -8,
  });
  const serviceMesh = new THREE.Mesh(ribbonGeometry(service), serviceMat);
  serviceMesh.receiveShadow = true;
  serviceMesh.renderOrder = 3;
  serviceMesh.name = "roads-service";
  group.add(serviceMesh);

  const serviceOneWayMat = new THREE.MeshStandardMaterial({
    map: makeRoadTexture(anisotropy, { centerLine: false }),
    bumpMap: makeRoadBump(anisotropy),
    bumpScale: 0.9,
    roughness: 0.92,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -8,
  });
  const serviceOneWayMesh = new THREE.Mesh(
    ribbonGeometry(serviceOneWay),
    serviceOneWayMat,
  );
  serviceOneWayMesh.receiveShadow = true;
  serviceOneWayMesh.renderOrder = 3;
  serviceOneWayMesh.name = "roads-service-oneway";
  group.add(serviceOneWayMesh);

  if (ballast.idx.length) {
    const railGroup = new THREE.Group();
    railGroup.name = "rails";
    const ballastMaps = makeBallastMaps(anisotropy);
    const ballastMat = new THREE.MeshStandardMaterial({
      map: ballastMaps.map,
      bumpMap: ballastMaps.bumpMap,
      bumpScale: 1.35,
      color: 0xffffff,
      roughness: 1.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0xa9aeb5,
      roughness: 0.42,
      metalness: 0.55,
      side: THREE.DoubleSide,
    });
    const bm = new THREE.Mesh(ribbonGeometry(ballast), ballastMat);
    bm.receiveShadow = true;
    const sm = new THREE.Mesh(ribbonGeometry(steel), steelMat);
    railGroup.add(bm, sm);
    group.add(railGroup);
  }

  if (concrete.idx.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(concrete.pos, 3),
    );
    geo.setIndex(concrete.idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xc7c1b4,
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const bridgeMesh = new THREE.Mesh(geo, mat);
    bridgeMesh.castShadow = true;
    bridgeMesh.receiveShadow = true;
    bridgeMesh.name = "bridges";
    group.add(bridgeMesh);
  }

  if (skirt.idx.length) {
    const skirtGeo = ribbonGeometry(skirt);
    const skirtMat = new THREE.MeshStandardMaterial({
      vertexColors: skirt.col.length > 0,
      color: 0xffffff,
      roughness: 1.0,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
    skirtMesh.receiveShadow = true;
    skirtMesh.name = "road-skirts";
    group.add(skirtMesh);
  }

  const tunnels = buildTunnels(city, terrain, classes);
  group.add(tunnels.group);

  const surfaceAt = makeRoadSurfaceAt(deckSegs, groundSegs);
  return {
    group,
    roadMat,
    pathMat,
    bridgeAt: surfaceAt,
    roadAt: surfaceAt,
    tunnelAt: tunnels.queryTunnelAt,
    tunnelExclusion: tunnels.isNearTunnel,
    tunnels,
    stats: {
      roadTriangles: vehicle.idx.length / 3,
      pathTriangles: paths.idx.length / 3,
      bridgeWays: decks.size,
      bridgeTriangles: concrete.idx.length / 3,
      tunnelRecords: tunnels.records.length,
    },
  };
}
