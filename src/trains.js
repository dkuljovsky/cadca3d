// Moving trains on the real rail network.
//
// Route finding: rail ways in city.json are short OSM segments. We build a
// graph from shared endpoints and, from every terminal (degree-1) node,
// greedily walk choosing the straightest continuation at each junction
// (that is how a train traverses points). The longest such walk is the
// main line through Čadca station (~19 km, Krásno nad Kysucou to the
// Czech border direction). No hardcoded coordinates, so it keeps working
// if the map grows.
//
// Heights come from the terrain (the rail-bed pass already smoothed it
// under the tracks), then a grade limiter irons out bridge dips.
import * as THREE from "three";

function buildRoute(rails) {
  const ways = (rails || [])
    .map((r) => {
      const p = [];
      for (let i = 0; i + 1 < r.p.length; i += 2) p.push([r.p[i], r.p[i + 1]]);
      return p;
    })
    .filter((p) => p.length >= 2);
  const key = (p) => `${Math.round(p[0])},${Math.round(p[1])}`;
  const adj = new Map();
  ways.forEach((p, i) => {
    for (const end of [p[0], p[p.length - 1]]) {
      const k = key(end);
      if (!adj.has(k)) adj.set(k, []);
      adj.get(k).push(i);
    }
  });

  function walk(startKey) {
    const visited = new Set();
    const route = [];
    let node = startKey;
    let prevDir = null;
    for (;;) {
      const cands = (adj.get(node) || []).filter((i) => !visited.has(i));
      if (!cands.length) break;
      let best = null;
      let bestScore = Infinity;
      for (const i of cands) {
        let p = ways[i];
        if (key(p[0]) !== node) p = [...p].reverse();
        const dx = p[1][0] - p[0][0];
        const dz = p[1][1] - p[0][1];
        const n = Math.hypot(dx, dz) || 1;
        const score = prevDir
          ? -(prevDir[0] * (dx / n) + prevDir[1] * (dz / n))
          : 0;
        if (score < bestScore) {
          bestScore = score;
          best = { i, p };
        }
      }
      visited.add(best.i);
      const p = best.p;
      route.push(...(route.length ? p.slice(1) : p));
      const dx = p[p.length - 1][0] - p[p.length - 2][0];
      const dz = p[p.length - 1][1] - p[p.length - 2][1];
      const n = Math.hypot(dx, dz) || 1;
      prevDir = [dx / n, dz / n];
      node = key(p[p.length - 1]);
    }
    let len = 0;
    for (let i = 1; i < route.length; i++)
      len += Math.hypot(route[i][0] - route[i - 1][0], route[i][1] - route[i - 1][1]);
    return { route, len };
  }

  let best = null;
  for (const [k, v] of adj)
    if (v.length === 1) {
      const r = walk(k);
      if (!best || r.len > best.len) best = r;
    }
  return best;
}

// Resample to even spacing, sample terrain height, limit the grade so the
// train glides over bridge decks instead of dipping into the valley.
function profileRoute(route, terrain, step = 10) {
  const pts = [];
  let acc = 0;
  let prev = route[0];
  pts.push(prev);
  for (let i = 1; i < route.length; i++) {
    let [x, z] = route[i];
    let seg = Math.hypot(x - prev[0], z - prev[1]);
    while (acc + seg >= step) {
      const t = (step - acc) / (seg || 1);
      const nx = prev[0] + (x - prev[0]) * t;
      const nz = prev[1] + (z - prev[1]) * t;
      pts.push([nx, nz]);
      prev = [nx, nz];
      seg = Math.hypot(x - prev[0], z - prev[1]);
      acc = 0;
    }
    acc += seg;
    prev = [x, z];
  }
  const ys = pts.map(([x, z]) => terrain.heightAt(x, z) + 0.4);
  // grade limiter, a few forward/backward passes (max ~2.5% like real rail)
  const maxRise = step * 0.025;
  for (let pass = 0; pass < 6; pass++) {
    for (let i = 1; i < ys.length; i++)
      ys[i] = Math.min(ys[i], ys[i - 1] + maxRise);
    for (let i = ys.length - 2; i >= 0; i--)
      ys[i] = Math.min(ys[i], ys[i + 1] + maxRise);
  }
  return { pts, ys, step, length: (pts.length - 1) * step };
}

function makeCar({ loco = false, cab = false } = {}) {
  const g = new THREE.Group();
  const red = new THREE.MeshStandardMaterial({ color: 0xa81c22, roughness: 0.5 });
  const white = new THREE.MeshStandardMaterial({ color: 0xe9e7e1, roughness: 0.55 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x23272d, roughness: 0.85 });
  const grey = new THREE.MeshStandardMaterial({ color: 0x8b9096, roughness: 0.7 });
  const glass = new THREE.MeshStandardMaterial({
    color: 0x16222e, roughness: 0.2, metalness: 0.45,
    emissive: 0xffd9a0, emissiveIntensity: 0.22,
  });
  const L = loco ? 17.5 : 24.5;
  const W = 2.85;
  const box = (w, h, l, mat, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), mat);
    m.position.set(x, y, z);
    g.add(m);
    return m;
  };

  // body shell with a slightly inset lower half (tumblehome-ish)
  box(W, 1.9, L, loco ? red : white, 0, 2.35, 0);
  box(W - 0.18, 0.85, L - 0.3, loco ? red : white, 0, 1.05, 0);
  // curved roof: squashed half-cylinder
  const roofGeo = new THREE.CylinderGeometry(
    W / 2, W / 2, L - 0.4, 16, 1, false, 0, Math.PI,
  );
  roofGeo.rotateZ(Math.PI / 2); // half-cylinder opening downward, axis along X
  roofGeo.rotateY(Math.PI / 2); // axis along the car (Z)
  const roof = new THREE.Mesh(roofGeo, grey);
  roof.scale.set(1, 0.34, 1); // flatten the arc
  roof.position.y = 3.3;
  g.add(roof);
  // window band with pillars: dark band + body-colour mullions over it
  box(W + 0.04, 0.85, L - 3.2, glass, 0, 2.72, loco ? -0.8 : 0);
  const mullionMat = loco ? red : white;
  for (let z = -L / 2 + 2.2; z < L / 2 - 1.6; z += 1.9)
    box(W + 0.06, 0.87, 0.32, mullionMat, 0, 2.72, z);
  // red stripe + skirt + bogies with wheels
  box(W + 0.03, 0.42, L - 0.5, red, 0, 1.62, 0);
  box(W - 0.5, 0.55, L - 2.5, dark, 0, 0.55, 0);
  const wheelGeo = new THREE.CylinderGeometry(0.46, 0.46, 0.18, 14);
  for (const bz of [-L / 2 + 3.1, L / 2 - 3.1]) {
    box(2.2, 0.5, 3.0, dark, 0, 0.52, bz);
    for (const dz of [-1.05, 1.05])
      for (const dx of [-0.78, 0.78]) {
        const wheel = new THREE.Mesh(wheelGeo, dark);
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(dx, 0.46, bz + dz);
        g.add(wheel);
      }
  }
  // end gangways / buffers
  for (const ez of [-L / 2, L / 2]) {
    box(1.15, 1.95, 0.16, dark, 0, 2.15, ez);
    box(0.7, 0.6, 0.18, glass, 0, 2.75, ez);
    for (const dx of [-0.85, 0.85]) {
      const buf = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.4, 10), dark);
      buf.rotation.x = Math.PI / 2;
      buf.position.set(dx, 1.15, ez + Math.sign(ez) * 0.2);
      g.add(buf);
    }
  }
  if (cab) {
    // driving cab at the trailing end (-Z): sloped front, windshield,
    // headlights and red warning panel, so push-pull running looks right
    const front = box(W, 2.6, 2.6, white, 0, 2.45, -L / 2 + 1.3);
    front.rotation.x = 0.1;
    const shield = box(W - 0.55, 0.95, 0.12, glass, 0, 3.1, -L / 2 - 0.02);
    shield.rotation.x = 0.28;
    box(W - 0.3, 0.55, 0.1, red, 0, 1.85, -L / 2 - 0.06);
    for (const dx of [-0.95, 0.95]) {
      const lamp = new THREE.Mesh(
        new THREE.CylinderGeometry(0.19, 0.19, 0.12, 12),
        new THREE.MeshStandardMaterial({
          color: 0xfff2cc, emissive: 0xffe9b0, emissiveIntensity: 2.4,
        }),
      );
      lamp.rotation.x = Math.PI / 2;
      lamp.position.set(dx, 2.35, -L / 2 - 0.08);
      g.add(lamp);
    }
  }
  if (!loco) {
    // plug doors near each end
    for (const dz of [-L / 2 + 1.6, L / 2 - 1.6]) {
      box(W + 0.05, 2.0, 1.25, grey, 0, 2.15, dz);
      box(W + 0.07, 0.7, 0.95, glass, 0, 2.72, dz);
    }
    // roof AC pods
    for (const dz of [-6, 0, 6]) box(1.7, 0.28, 3.4, grey, 0, 3.62, dz);
  } else {
    // sloped cab front + windshield + headlights + pantograph
    const cab = box(W, 2.5, 2.8, red, 0, 2.5, L / 2 - 1.4);
    cab.rotation.x = -0.1;
    const shield = box(W - 0.5, 0.95, 0.12, glass, 0, 3.15, L / 2 + 0.02);
    shield.rotation.x = -0.28;
    box(W - 0.3, 0.5, 0.1, white, 0, 1.95, L / 2 + 0.06);
    for (const dx of [-0.95, 0.95]) {
      const lamp = new THREE.Mesh(
        new THREE.CylinderGeometry(0.19, 0.19, 0.12, 12),
        new THREE.MeshStandardMaterial({
          color: 0xfff2cc, emissive: 0xffe9b0, emissiveIntensity: 2.4,
        }),
      );
      lamp.rotation.x = Math.PI / 2;
      lamp.position.set(dx, 2.35, L / 2 + 0.08);
      g.add(lamp);
    }
    const panto = new THREE.Group();
    const armMat = dark;
    for (const sgn of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 2.6, 6), armMat);
      arm.position.set(0, 0.75, sgn * 0.75);
      arm.rotation.x = sgn * 0.62;
      panto.add(arm);
    }
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.08, 0.5), armMat);
    shoe.position.y = 1.55;
    panto.add(shoe);
    panto.position.set(0, 3.75, -2.5);
    g.add(panto);
    for (const dz of [-6.5, 2.5]) box(1.8, 0.3, 3.2, grey, 0, 3.6, dz);
  }
  g.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  g.userData.length = L;
  return g;
}

export function buildTrains(city, terrain, scene) {
  const found = buildRoute(city.rails);
  if (!found || found.len < 2000) return null;
  const prof = profileRoute(found.route, terrain);
  console.info(
    `[trains] main line ${(prof.length / 1000).toFixed(1)} km, ${prof.pts.length} profile points`,
  );

  // Čadca station stop: profile point nearest the named platform centroid.
  let stopS = prof.length / 2;
  const plat = (city.platforms || []).find((p) => p.n === "Čadca" && p.p);
  if (plat) {
    let cx = 0, cz = 0, n = 0;
    for (let i = 0; i + 1 < plat.p.length; i += 2) {
      cx += plat.p[i]; cz += plat.p[i + 1]; n++;
    }
    cx /= n; cz /= n;
    let bestD = Infinity;
    prof.pts.forEach(([x, z], i) => {
      const d = Math.hypot(x - cx, z - cz);
      if (d < bestD) { bestD = d; stopS = i * prof.step; }
    });
  }

  const trains = [];
  for (const [dir, s0] of [[1, prof.length * 0.08], [-1, prof.length * 0.92]]) {
    const cars = [makeCar({ loco: true }), makeCar(), makeCar(), makeCar({ cab: true })];
    const group = new THREE.Group();
    cars.forEach((c) => group.add(c));
    scene.add(group);
    trains.push({
      cars, group, dir, s: s0, speed: 0, dwell: 0,
      stoppedAtStation: false,
    });
  }

  const V = new THREE.Vector3();
  const V2 = new THREE.Vector3();
  function poseAt(s, out, outDir) {
    const f = THREE.MathUtils.clamp(s / prof.step, 0, prof.pts.length - 1.001);
    const i = Math.floor(f);
    const t = f - i;
    const a = prof.pts[i];
    const b = prof.pts[Math.min(i + 1, prof.pts.length - 1)];
    out.set(
      a[0] + (b[0] - a[0]) * t,
      prof.ys[i] + (prof.ys[Math.min(i + 1, prof.ys.length - 1)] - prof.ys[i]) * t,
      a[1] + (b[1] - a[1]) * t,
    );
    outDir.set(b[0] - a[0], 0, b[1] - a[1]).normalize();
  }

  const CRUISE = 22; // m/s, ~80 km/h
  function update(dt) {
    for (const tr of trains) {
      if (tr.dwell > 0) {
        tr.dwell -= dt;
        tr.speed = 0;
      } else {
        // next stopping point ahead: station (once per pass) or terminus
        let target = tr.dir > 0 ? prof.length - 60 : 60;
        const toStation = (stopS - tr.s) * tr.dir;
        if (!tr.stoppedAtStation && toStation > 0 && toStation < Math.abs(target - tr.s))
          target = stopS;
        const dist = Math.abs(target - tr.s);
        const brakeDist = (tr.speed * tr.speed) / (2 * 0.55) + 4;
        if (dist < 3 && tr.speed < 0.6) {
          tr.speed = 0;
          if (target === stopS) {
            tr.stoppedAtStation = true;
            tr.dwell = 14;
          } else {
            tr.dir *= -1;
            tr.stoppedAtStation = false;
            tr.dwell = 20;
          }
        } else {
          const want = dist < brakeDist ? Math.max(1.2, CRUISE * (dist / brakeDist)) : CRUISE;
          tr.speed += THREE.MathUtils.clamp(want - tr.speed, -0.55 * dt, 0.45 * dt);
          tr.s += tr.dir * tr.speed * dt;
        }
      }
      // place cars along the profile, loco leading
      let offset = 0;
      tr.cars.forEach((car, ci) => {
        const half = car.userData.length / 2;
        const cs = tr.s - tr.dir * (offset + half);
        poseAt(cs, V, V2);
        car.position.copy(V);
        car.rotation.y = Math.atan2(V2.x * tr.dir, V2.z * tr.dir);
        offset += car.userData.length + 0.8;
      });
    }
  }

  return { update, routeLength: prof.length };
}
