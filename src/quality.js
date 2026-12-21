// Quality presets for the L toggle: every perf knob in one place.

export function qualityPreset(low, maxDpr) {
  return low
    ? { dpr: 1, detail: 150, buildings: 1500, trees: 900, shadowStep: 24 }
    : { dpr: maxDpr, detail: 300, buildings: 4000, trees: 1400, shadowStep: 5 };
}
