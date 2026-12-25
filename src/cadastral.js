// @ts-check
// Cadastral territory lookup over the static boundary=cadastral polygons baked
// into city.json. Used by the frame loop to detect when the player crosses into
// another cadastral community.

import { pointInPoly } from "./geo.js";

/**
 * @typedef {{
 *   id?: number,
 *   n?: string,
 *   p: number[],
 *   b?: number[],
 *   holes?: number[][],
 * }} CadastralArea
 */

/**
 * @param {CadastralArea[]} areas
 * @returns {(x: number, z: number) => { id?: number, name: string, p: number[] } | null}
 */
export function createCadastralLocator(areas) {
  const list = [];
  for (const a of areas || []) {
    const p = a?.p;
    if (!p || p.length < 8) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    if (a.b && a.b.length === 4) {
      [minX, minZ, maxX, maxZ] = a.b;
    } else {
      for (let i = 0; i < p.length; i += 2) {
        const x = p[i], z = p[i + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }
    list.push({
      id: a.id,
      name: a.n || "",
      p,
      holes: a.holes || null,
      minX,
      maxX,
      minZ,
      maxZ,
    });
  }
  return function locate(x, z) {
    for (const a of list) {
      if (x < a.minX || x > a.maxX || z < a.minZ || z > a.maxZ) continue;
      if (!pointInPoly(x, z, a.p)) continue;
      if (a.holes && a.holes.some((h) => pointInPoly(x, z, h))) continue;
      return a;
    }
    return null;
  };
}
