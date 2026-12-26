// Place search over the names already present in the generated city data:
// landmarks, bus stops, platforms, fuel stations, memorials, cadastral
// areas. No extra download; the index is built once at boot.

const TYPE_LABELS = {
  church: "kostol",
  chapel: "kaplnka",
  townhall: "úrad",
  hospital: "nemocnica",
  cultural: "kultúra",
  historic: "historické miesto",
  tower: "veža",
  observation: "rozhľadňa",
  busStop: "autobusová zastávka",
  platform: "železničná zastávka",
  fuel: "čerpacia stanica",
  memorial: "pamätník",
  cadastral: "katastrálne územie",
  fountain: "fontána",
  shelter: "prístrešok",
};

export function normalizeName(s) {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

function centroid(p) {
  if (!Array.isArray(p) || p.length < 2) return null;
  let x = 0,
    z = 0,
    n = 0;
  for (let i = 0; i + 1 < p.length; i += 2) {
    x += p[i];
    z += p[i + 1];
    n++;
  }
  return n ? [x / n, z / n] : null;
}

export function buildPlaceIndex(city) {
  const places = [];
  const seen = new Set();
  const add = (name, type, x, z) => {
    const clean = String(name ?? "").trim();
    if (!clean || !Number.isFinite(x) || !Number.isFinite(z)) return;
    const key = `${normalizeName(clean)}|${type}|${Math.round(x / 150)}|${Math.round(z / 150)}`;
    if (seen.has(key)) return;
    seen.add(key);
    places.push({
      name: clean,
      type,
      label: TYPE_LABELS[type] ?? type,
      x,
      z,
      norm: normalizeName(clean),
    });
  };

  for (const b of city.buildings ?? []) {
    if (!b.lm?.n) continue;
    const c = centroid(b.p);
    if (c) add(b.lm.n, b.lm.t ?? "landmark", c[0], c[1]);
  }
  for (const s of city.busStops ?? []) add(s.n, "busStop", s.x, s.z);
  for (const p of city.platforms ?? []) {
    const c = centroid(p.p);
    if (c) add(p.n, "platform", c[0], c[1]);
  }
  for (const f of city.fuelStations ?? [])
    add(f.n || f.brand, "fuel", f.x, f.z);
  for (const m of city.memorials ?? []) add(m.n, "memorial", m.x, m.z);
  for (const c of city.cadastrals ?? []) {
    const cen = centroid(c.p);
    if (cen) add(c.n, "cadastral", cen[0], cen[1]);
  }
  for (const f of city.fountains ?? []) add(f.n, "fountain", f.x, f.z);
  for (const s of city.shelters ?? []) add(s.n, "shelter", s.x, s.z);
  return places;
}

const TYPE_PRIORITY = {
  cadastral: 0,
  townhall: 1,
  church: 2,
  hospital: 2,
  cultural: 3,
  historic: 3,
  platform: 4,
  busStop: 5,
};

export function searchPlaces(index, query, limit = 8) {
  const q = normalizeName(query);
  if (q.length < 2) return [];
  const scored = [];
  for (const p of index) {
    let score = -1;
    if (p.norm === q) score = 0;
    else if (p.norm.startsWith(q)) score = 1;
    else if (p.norm.split(/[\s,–-]+/).some((w) => w.startsWith(q))) score = 2;
    else if (p.norm.includes(q)) score = 3;
    if (score < 0) continue;
    scored.push([score, TYPE_PRIORITY[p.type] ?? 6, p.name.length, p]);
  }
  scored.sort(
    (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2],
  );
  return scored.slice(0, limit).map((s) => s[3]);
}
