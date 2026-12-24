// One place that decides how wide a road renders (used by the mesh builder and by the terrain grading).
import { MAJOR_CLASSES } from "./ribbons.js";

export const narrowRoadClass = (cls) =>
  cls.name === "residential" || cls.name === "unclassified" || cls.name === "service";

export const roadLanesOf = (r, cls) => r.ln || (narrowRoadClass(cls) ? 1 : 0);

/**
 * Two-way roads of a class (motorway, trunk, primary, secondary, tertiary and their links) have ONE width, so a
 * road does not change width where OSM's lane count changes (2 -> 3 lanes). Only a one-way carriageway is sized
 * from its lanes; residential/unclassified/service streets keep the lane based width (they default to one lane).
 */
export function roadWidthOf(r, cls) {
  if (r.w) return r.w;
  if (!r.ow && !narrowRoadClass(cls)) return cls.width;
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
