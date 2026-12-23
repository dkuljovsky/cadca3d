// OSM tag classification: road/green/water tables and building kind, height
// and roof inference used when baking the city dataset.

export const ROAD_CLASSES = [
  // name, width (m), y offset
  ["motorway", 13, 0.34],
  ["trunk", 12, 0.32],
  ["primary", 10.5, 0.3],
  ["secondary", 9, 0.28],
  ["tertiary", 8, 0.26],
  ["unclassified", 6.5, 0.24],
  ["residential", 7, 0.24],
  ["living_street", 5.5, 0.22],
  ["service", 4.5, 0.2],
  ["pedestrian", 5, 0.22],
  ["footway", 2.2, 0.16],
  ["path", 1.8, 0.16],
  ["cycleway", 2.2, 0.16],
  ["steps", 2.0, 0.16],
  ["track", 3, 0.18],
  ["motorway_link", 7, 0.33],
  ["trunk_link", 7, 0.31],
  ["primary_link", 6, 0.29],
  ["secondary_link", 5.5, 0.27],
  ["tertiary_link", 5, 0.25],
];
export const ROAD_INDEX = new Map(ROAD_CLASSES.map(([n], i) => [n, i]));
// OSM tracktype -> numeric grade (1 = paved, 5 = soft ground). Tracks without
// the tag stay 0 and render like grade1.
export const TRACK_GRADES = { grade1: 1, grade2: 2, grade3: 3, grade4: 4, grade5: 5 };
// OSM surface -> rendered road surface: 0 asphalt/paved, 1 cobblestone/setts,
// 2 gravel/compacted, 3 dirt/earth/grass. Unknown or untagged roads are 0.
export const SURFACE_CODES = {
  asphalt: 0, paved: 0, chipseal: 0, concrete: 4, concrete_lanes: 4, wood: 0,
  cobblestone: 1, unhewn_cobblestone: 1, sett: 1, paving_stones: 1, stone: 1, bricks: 1,
  gravel: 2, fine_gravel: 2, compacted: 2, pebblestone: 2,
  dirt: 3, earth: 3, ground: 3, mud: 3, grass: 3, unpaved: 3,
};
export const LINK_MAP = {
  motorway_link: "motorway",
  trunk_link: "trunk",
  primary_link: "primary",
  secondary_link: "secondary",
  tertiary_link: "tertiary",
};

export const GREEN_TYPES = [
  "forest",
  "grass",
  "meadow",
  "park",
  "pitch",
  "cemetery",
  "orchard",
  "farmland",
  "scrub",
  "garden",
  "stadium",
  "landfill",
  "allotments",
  "quarry",
];
export const GREEN_INDEX = new Map(GREEN_TYPES.map((n, i) => [n, i]));

export const WATERWAY_WIDTH = {
  river: 13,
  canal: 8,
  stream: 3,
  ditch: 1.6,
  drain: 1.4,
};

const BUILDING_COLORS = {
  residential: [0xf5f4f1, 0xefeeeb, 0xe8e7e4, 0xe1e0dd, 0xf0efed, 0xdbdad8],
  apartments: [0xf2f2f0, 0xeaeae8, 0xe2e2e0, 0xdadad8, 0xe8e7e4],
  house: [0xf6f5f2, 0xf0efec, 0xeae9e6, 0xe3e2df, 0xf2f1ee, 0xdcdbd8],
  church: [0xf3f2ef, 0xeae9e6, 0xe0dfdc],
  school: [0xf0efec, 0xe6e5e2, 0xdcdbd8],
  hospital: [0xf7f4f2, 0xf2efed, 0xeceae8, 0xf4f1ee],
  industrial: [0xd6d7d8, 0xcdcecf, 0xc4c5c7, 0xdcdcdc],
  retail: [0xf0efed, 0xe7e6e3, 0xdddcda],
  mall: [0xdde6ee, 0xd4e0ea, 0xcfdbe6, 0xe3ebf2],
  garage: [0xd2d2d0, 0xc8c8c6, 0xbfc0c0],
  shelter: [0xd8d2c8, 0xcfc8bc, 0xbeb7a9, 0xded8ce],
  default: [0xf1f0ee, 0xe9e8e5, 0xe1e0de, 0xd9d8d6, 0xededeb],
};

export function buildingKind(tags) {
  const b = (tags.building || "").toLowerCase();
  if (b === "church" || b === "cathedral") return "church";
  if (b === "chapel") return "chapel";
  if (tags.shop === "mall" || b === "mall") return "mall";
  if (
    /hospital/.test(b) ||
    tags.amenity === "hospital" ||
    tags.healthcare === "hospital"
  )
    return "hospital";
  if (
    /school|university|college|kindergarten/.test(b) ||
    /school|university|college/.test(tags.amenity || "")
  )
    return "school";
  if (/industrial|warehouse|factory|hangar|manufacture/.test(b))
    return "industrial";
  if (/retail|commercial|office|supermarket|kiosk/.test(b) || tags.shop)
    return "retail";
  if (/shelter|hut/.test(b) || tags.amenity === "shelter") return "shelter";
  if (/garage|garages|carport|shed/.test(b)) return "garage";
  if (/apartments|residential|dormitory|hotel/.test(b)) return "apartments";
  if (/house|detached|terrace|semidetached|bungalow|villa|farm/.test(b))
    return "house";
  return "default";
}

export function pickColor(kind, seed) {
  const list = BUILDING_COLORS[kind] || BUILDING_COLORS.default;
  return list[seed % list.length];
}

export function parseLen(v) {
  if (!v) return null;
  const m = String(v).match(/([\d.]+)\s*(m|ft|'|")?/i);
  if (!m) return null;
  let n = parseFloat(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (/ft|'/.test(m[2] || "")) n *= 0.3048;
  return n;
}

export function buildingHeight(tags, kind) {
  const explicit = parseLen(tags.height);
  if (explicit && explicit > 2 && explicit < 400) return explicit;

  const lv = parseFloat(tags["building:levels"]);
  if (Number.isFinite(lv) && lv > 0) return Math.min(lv, 40) * 3.1 + 0.6;

  switch (kind) {
    case "church":
      return 16;
    case "chapel":
      return 9;
    case "hospital":
      return 14;
    case "school":
      return 11;
    case "industrial":
      return 8;
    case "retail":
      return 7;
    case "shelter":
      return 2.6;
    case "garage":
      return 3;
    case "apartments":
      return 14;
    case "house":
      return 7;
    default:
      return 8.5;
  }
}

const ROOF_SHAPE = {
  gabled: "gabled",
  gabled_height_moved: "gabled",
  gambrel: "gabled",
  mansard: "gabled",
  hipped: "hipped",
  "half-hipped": "hipped",
  side_hipped: "hipped",
  "hipped-and-gabled": "hipped",
  pyramidal: "pyramidal",
  skillion: "skillion",
  saltbox: "skillion",
  double_saltbox: "skillion",
  quadruple_saltbox: "skillion",
  flat: "flat",
  dome: "dome",
  onion: "dome",
  round: "dome",
};

export function roofInfo(tags) {
  const raw = (tags["roof:shape"] || "").toLowerCase().trim();
  const shape = ROOF_SHAPE[raw] || null;
  const mat = (tags["roof:material"] || "").toLowerCase().trim();
  const col = (tags["roof:colour"] || tags["roof:color"] || "")
    .toLowerCase()
    .trim();
  if (!shape && !mat && !col) return null;
  const out = {};
  if (shape) out.s = shape;
  const h = parseLen(tags["roof:height"]);
  if (h && h > 0.2 && h < 60) out.h = Math.round(h * 10) / 10;
  const lv = parseFloat(tags["roof:levels"]);
  if (!out.h && Number.isFinite(lv) && lv > 0 && lv < 20)
    out.h = Math.round(lv * 2.8 * 10) / 10;
  const dir = tags["roof:direction"] || tags["roof:orientation"] || "";
  if (dir) out.d = String(dir).toLowerCase().trim();
  if (col) out.c = String(col).slice(0, 32);
  if (mat) out.m = String(mat).slice(0, 24);
  return out;
}

// Bridge layer (≥ 1) when the way is a bridge, 0 otherwise.
export function bridgeLayer(t) {
  const l = parseFloat(t.layer);
  // layer>=2 without bridge=yes is still a bridge (footbridges over
  // station tracks are often tagged layer=2 only); layer=1 alone can
  // be an embankment, so it still needs the bridge tag.
  if ((!t.bridge || t.bridge === "no") && !(Number.isFinite(l) && l >= 2)) return 0;
  return Number.isFinite(l) && l > 0 ? Math.min(3, l) : 1;
}

export const PARKING_IGNORED =
  /^(underground|roof|multi-storey|garage_boxes|carports)$/;
