// Quality presets for the L toggle: every performance knob in one place.

export function qualityPreset(low, maxDpr) {
  return low
    ? {
        dpr: 1,
        detail: 150,
        buildingNear: 350,
        buildings: 1800,
        trees: 900,
        shadowStep: 8,
      }
    : {
        dpr: maxDpr,
        detail: 300,
        buildingNear: 650,
        buildings: 4200,
        trees: 1400,
        shadowStep: 2.5,
      };
}
