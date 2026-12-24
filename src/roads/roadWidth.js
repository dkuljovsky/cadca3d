// One place that decides how wide a road renders (used by the mesh builder and by the terrain grading).
import { MAJOR_CLASSES } from "./ribbons.js";

export const narrowRoadClass = (cls) =>
  cls.name === "residential" || cls.name === "unclassified" || cls.name === "service";

export const roadLanesOf = (r, cls) => r.ln || (narrowRoadClass(cls) ? 1 : 0);

const LINK_PARENT = {
  motorway_link: "motorway",
  trunk_link: "trunk",
  primary_link: "primary",
  secondary_link: "secondary",
  tertiary_link: "tertiary",
};

/**
 * Two-way roads of a class (motorway, trunk, primary, secondary, tertiary and their links) have ONE width, so a
 * road does not change width where OSM's lane count changes (2 -> 3 lanes). Motorways keep that single class
 * width even on one-way dual carriageways, so every motorway segment matches regardless of lane tags. A two-way
 * link that carries multiple lanes matches its parent class's width instead of the narrow ramp default (e.g. a
 * main-road bridge mapped as primary_link). Other one-way carriageways are sized from their lanes;
 * residential/unclassified/service streets keep the lane based width (they default to one lane).
 */
export function roadWidthOf(r, cls, classes = null) {
  if (r.w) return r.w;
  if (!narrowRoadClass(cls) && (!r.ow || cls.name === "motorway")) {
    const parent = LINK_PARENT[cls.name];
    if (parent && classes && roadLanesOf(r, cls) >= 2) {
      const pc = classes.find((c) => c.name === parent);
      if (pc) return pc.width;
    }
    return cls.width;
  }
  const major = MAJOR_CLASSES.has(cls.name) || cls.name.endsWith("_link");
  const lanes = roadLanesOf(r, cls);
  return lanes
    ? Math.min(
        30,
        Math.max(
          narrowRoadClass(cls) && lanes === 1 ? 5.75 : major ? 6 : 3.5,
          lanes * (major ? 3.75 : 3.2) + (major ? 4.0 : cls.name === "secondary" || cls.name === "tertiary" ? 1.2 : 0.6),
        ),
      )
    : cls.width;
}
