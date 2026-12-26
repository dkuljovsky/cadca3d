// Time-of-day presets.
//
// Sun positions are derived from real solar geometry for Čadca on a single
// representative clear day (15 May 2026, CEST = UTC+2), so sunrise is in the
// north-east, noon high in the south and sunset low in the west-north-west.
// Day is art-directed to 16:30 CEST; other presets use the times below.
// Local times (real sunrise 05:07, solar noon 12:41, sunset 20:16):
// Day 14:00, Sunset 19:45 (golden hour, 31 min before sunset),
// Night 23:30, Sunrise 05:38 (golden hour, 31 min after sunrise).
// `stars` is the star-field visibility for each preset (0 = hidden).

export const TIMES = [
  {
    name: "Deň",
    at: "2026-05-15T14:30:00Z", // 16:30 CEST, warm late afternoon
    sun: 2.25,
    sunCol: 0xffe1b8,
    hemi: 1.35,
    hemiSky: 0xc5daf5,
    hemiGround: 0x9c9184,
    amb: 0.2,
    ambCol: 0xc9d6e8,
    fog: 0xd6dce5,
    fogD: 0.00036,
    emissive: 0,
    treeEmissive: 0.24,
    exposure: 0.82,
    rayleigh: 1.65,
    turbidity: 4.8,
    lamp: 0,
    stars: 0,
  },
  {
    name: "Západ slnka",
    at: "2026-05-15T17:45:00Z", // 19:45 CEST, sun 4.5° up in the WNW
    sun: 2.3,
    sunCol: 0xffb07a,
    hemi: 1.05,
    hemiSky: 0xffc39c,
    hemiGround: 0x6b5c50,
    amb: 0.16,
    ambCol: 0xffc8a6,
    fog: 0x8f7268,
    fogD: 0.00031,
    emissive: 0.55,
    treeEmissive: 0.18,
    exposure: 0.9,
    rayleigh: 2.2,
    turbidity: 8,
    lamp: 0.6,
    stars: 0.42, // faint dusk: only the brighter stars, away from the sun
  },
  {
    name: "Noc",
    at: "2026-05-15T21:30:00Z", // 23:30 CEST, sun 19.7° below the horizon
    sun: 0.06,
    sunCol: 0x9fb6ff,
    hemi: 0.22,
    hemiSky: 0x2c3d66,
    hemiGround: 0x0f1520,
    amb: 0.13,
    ambCol: 0x8ea4d8,
    fog: 0x0b1220,
    fogD: 0.00034,
    emissive: 0.9,
    treeEmissive: 0.025,
    exposure: 1.0,
    rayleigh: 0.9,
    turbidity: 2,
    lamp: 1,
    stars: 1,
  },
  {
    name: "Východ slnka",
    at: "2026-05-15T03:38:00Z", // 05:38 CEST, sun 4.5° up in the ENE
    sun: 2.15,
    sunCol: 0xffd3ab,
    hemi: 1.1,
    hemiSky: 0xd9d7ec,
    hemiGround: 0x736d66,
    amb: 0.18,
    ambCol: 0xd9d5ec,
    // Morning valley fog: much denser than the other presets, pale and
    // slightly warm where the low sun catches it. Nearby streets stay
    // clear, hills across the valley fade into layers.
    fog: 0xe8e2da,
    fogD: 0.00105,
    emissive: 0.3,
    treeEmissive: 0.18,
    exposure: 0.88,
    rayleigh: 1.8,
    turbidity: 11,
    lamp: 0.5,
    stars: 0,
  },
];
