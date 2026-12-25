/**
 * Scale the brightness of a 0xRRGGBB colour (channels saturate at 255).
 * @param {number} hex
 * @param {number} f factor, 1 = unchanged
 * @returns {number} 0xRRGGBB
 */
export function shade(hex, f) {
  const r = Math.min(255, ((hex >> 16) & 255) * f);
  const g = Math.min(255, ((hex >> 8) & 255) * f);
  const b = Math.min(255, (hex & 255) * f);
  return (r << 16) | (g << 8) | b;
}
