// Shared JSDoc type definitions (no runtime code). Import them in a file with
//   /** @typedef {import("./types.js").City} City */
// and turn type checking on per file with `// @ts-check` (see jsconfig.json).
//
// Coordinates: x east, z SOUTH (north is negative z), y up; metres, local to city.meta.origin.
// Polylines / rings are flat arrays [x0, z0, x1, z1, ...].

/**
 * @typedef {Object} RoadClass
 * @property {string} name  OSM highway value ("primary", "residential", "footway", ...)
 * @property {number} width default carriageway width, m
 */

/**
 * One road way as stored in city.json (`roads[]`).
 * @typedef {Object} Road
 * @property {number} k          index into city.meta.roadClasses
 * @property {number[]} p        flat polyline [x, z, ...]
 * @property {number} [b]        bridge level (> 0 = bridge)
 * @property {number} [tu]       tunnel flag
 * @property {number} [ow]       one-way flag
 * @property {number} [ln]       lane count from OSM
 * @property {number} [w]        explicit width in metres (overrides the class width)
 * @property {string} [ref]      OSM route reference (bridge pairs sharing a route)
 */

/**
 * @typedef {Object} Parking
 * @property {number[]} p ring [x, z, ...]
 */

/**
 * @typedef {Object} TerrainMeta
 * @property {number} nx @property {number} nz grid size
 * @property {number} x0 @property {number} z0 world position of grid node (0, 0)
 * @property {number} stepX @property {number} stepZ grid spacing, m
 * @property {number} base @property {number} scale  int16 -> metres: base + raw * scale
 */

/**
 * @typedef {Object} CityMeta
 * @property {string} name
 * @property {RoadClass[]} roadClasses
 * @property {TerrainMeta} terrain
 */

/**
 * @typedef {Object} City
 * @property {CityMeta} meta
 * @property {Road[]} roads
 * @property {Parking[]} [parkings]
 */

/**
 * Road-refined terrain cells: each refined coarse cell holds S x S sub-cells, (S+1)^2 heights per cell.
 * @typedef {Object} FineTerrain
 * @property {number} S
 * @property {number} n number of refined cells
 * @property {Float32Array} H heights, (S+1)^2 per refined cell
 */

/**
 * Height-field handed around the pipeline (see createTerrain in terrain.js).
 * @typedef {Object} TerrainLike
 * @property {number} nx @property {number} nz
 * @property {number} x0 @property {number} z0
 * @property {number} stepX @property {number} stepZ
 * @property {Float32Array} heights coarse grid heights, row-major (index = j * nx + i)
 * @property {(x: number, z: number) => number} heightAt height of the rendered surface
 * @property {FineTerrain | null} [fine]
 * @property {Int32Array | null} [fineRef] 1-based index into fine.H per coarse cell, 0 = not refined
 * @property {(fine: FineTerrain, ref: Int32Array) => void} [setFine]
 */

/**
 * Solved deck of a bridge way (bridges.js).
 * @typedef {Object} BridgeDeck
 * @property {Float64Array | number[]} deck deck height at every polyline vertex
 */

/**
 * Bridge decks keyed by index in roadWays; `ramps` holds the old bridge solver's approach ramps.
 * @typedef {Map<number, BridgeDeck> & { ramps: Map<number, any> }} BridgeDecks
 */

/**
 * Input of the road design solver: ground ways + solved bridge decks.
 * @typedef {Object} RoadPre
 * @property {Road[]} roadWays
 * @property {BridgeDecks} decks keyed by index in roadWays
 * @property {number} nRoad number of leading entries of roadWays that are real roads (the rest are derived)
 */

/**
 * One parking lot plane: height(x, z) = c + a * (x - cx) + b * (z - cz)
 * @typedef {[cx: number, cz: number, a: number, b: number, c: number]} LotPlane
 */

/**
 * Vertical profile of one designed way: design height at an arc length from the way's start.
 * The drawn surface is this plus the class's yOff (0.16 - 0.22 m).
 * @typedef {(arc: number) => number} RoadProfile
 */

export {};
