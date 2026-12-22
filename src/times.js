// Time-of-day presets.
//
// Sun positions are derived from real solar geometry for Čadca on a single
// representative clear day (15 May 2026, CEST = UTC+2), so sunrise is in the
// north-east, noon high in the south and sunset low in the west-north-west.
// Day is art-directed to 16:30 CEST; other presets use the times below.
// Local times (real sunrise 05:07, solar noon 12:41, sunset 20:16):
// Day 14:00, Sunset 19:45 (golden hour, 31 min before sunset),
// Night 23:30, Sunrise 05:38 (golden hour, 31 min after sunrise).

export const TIMES = [
  {
    name: "Day",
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
  },
  {
    name: "Sunset",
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
  },
  {
    name: "Night",
    at: "2026-05-15T21:30:00Z", // 23:30 CEST, sun 19.7° below the horizon
    sun: 0.1,
    sunCol: 0x9fb6ff,
    hemi: 0.5,
    hemiSky: 0x3a5188,
    hemiGround: 0x1a2233,
    amb: 0.32,
    ambCol: 0x8ea4d8,
    fog: 0x101827,
    fogD: 0.00034,
    emissive: 0.85,
    treeEmissive: 0.04,
    exposure: 1.0,
    rayleigh: 0.9,
    turbidity: 2,
    lamp: 1,
  },
  {
    name: "Sunrise",
    at: "2026-05-15T03:38:00Z", // 05:38 CEST, sun 4.5° up in the ENE
    sun: 2.15,
    sunCol: 0xffd3ab,
    hemi: 1.1,
    hemiSky: 0xd9d7ec,
    hemiGround: 0x736d66,
    amb: 0.18,
    ambCol: 0xd9d5ec,
    fog: 0xdfdbe2,
    fogD: 0.00032,
    emissive: 0.3,
    treeEmissive: 0.18,
    exposure: 0.88,
    rayleigh: 1.8,
    turbidity: 7.5,
    lamp: 0.5,
  },
];
