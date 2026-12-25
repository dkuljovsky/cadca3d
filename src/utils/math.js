// Tiny numeric helpers shared across the project (kept dependency free so Workers can import them).

/**
 * @param {number} v
 * @param {number} lo
 * @param {number} hi
 * @returns {number} v limited to [lo, hi]
 */
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Cubic smoothstep: 0 below 0, 1 above 1, S-shaped in between.
 * @param {number} t
 * @returns {number}
 */
export const smooth = (t) => {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * @param {number} a
 * @param {number} b
 * @param {number} t 0 gives a, 1 gives b
 * @returns {number}
 */
export const lerp = (a, b, t) => a + (b - a) * t;
