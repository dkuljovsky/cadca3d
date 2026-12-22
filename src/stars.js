// Procedural night-sky stars: a camera-following dome of additive point
// sprites rendered behind the terrain and buildings.
//
// The field is deterministic (fixed seed) and combines a brightness-class
// star field (skewed toward faint stars) with a faint, tilted Milky Way band.
// The shader handles horizon extinction, sun-proximity and twilight fading,
// plus a subtle scintillation that grows toward the horizon.

import * as THREE from "three";

const TAU = Math.PI * 2;
const RADIUS = 15000;

// Approximate naked-eye colour temperatures, from cool red-orange through
// white to hot blue-white. Weights keep most stars white/pale blue.
const PALETTE = [
  { hex: 0xf7f8ff, w: 26 }, // cool white
  { hex: 0xe3ecff, w: 22 }, // blue-white
  { hex: 0xc8dbff, w: 11 }, // pale blue
  { hex: 0xfff5e4, w: 20 }, // warm white
  { hex: 0xffe2b8, w: 12 }, // pale gold
  { hex: 0xffc28f, w: 7 }, // orange
  { hex: 0xffa07a, w: 2 }, // red-orange
];
const PALETTE_COLORS = PALETTE.map(({ hex, w }) => ({
  color: new THREE.Color(hex),
  w,
}));
const PALETTE_WEIGHT = PALETTE.reduce((sum, p) => sum + p.w, 0);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng) {
  const u = Math.max(rng(), 1e-7);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * rng());
}

// Brightness class from 0 (faintest) to 1 (brightest), skewed toward faint
// stars like a real magnitude-count distribution while keeping enough
// mid-bright stars to read clearly on screen.
function sampleProminence(rng) {
  return Math.pow(rng(), 1.75);
}

function writeColor(out, index, rng, saturation) {
  let pick = rng() * PALETTE_WEIGHT;
  let chosen = PALETTE_COLORS[0].color;
  for (const entry of PALETTE_COLORS) {
    pick -= entry.w;
    if (pick <= 0) {
      chosen = entry.color;
      break;
    }
  }
  // Desaturate toward white in linear space; faint stars look less coloured.
  const keep = saturation;
  out[index * 3] = 1 + (chosen.r - 1) * keep;
  out[index * 3 + 1] = 1 + (chosen.g - 1) * keep;
  out[index * 3 + 2] = 1 + (chosen.b - 1) * keep;
}

const vertexShader = /* glsl */ `
  uniform float uVisibility;
  uniform vec3 uSunDir;
  uniform float uTime;
  uniform float uScale;
  uniform float uTwinkle;

  attribute vec3 aColor;
  attribute float aSize;
  attribute float aIntensity;
  attribute float aProminence;
  attribute float aPhase;

  varying vec3 vColor;
  varying float vMask;

  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;

    // The dome is centred on the camera and never rotated, so the local
    // position direction is also the world-space viewing direction.
    vec3 dir = normalize(position);
    float alt = dir.y;
    float dusk = clamp(1.0 - uVisibility, 0.0, 1.0);

    // Fade below the horizon and near it; twilight pushes the visible stars
    // higher into the sky.
    float horizonLo = mix(-0.015, 0.08, dusk);
    float horizonHi = mix(0.11, 0.30, dusk);
    float horizon = smoothstep(horizonLo, horizonHi, alt);

    // Atmospheric extinction: stars near the horizon are dimmer (the simple
    // airmass term does the dimming; colour stays subtle).
    float airmass = 1.0 / max(alt + 0.055, 0.04);
    float extinction = exp(-mix(0.17, 0.11, dusk) * max(airmass - 1.0, 0.0));

    // Twilight hides stars close to the sun first, leaving the anti-solar
    // side and zenith dotted with the brightest ones.
    float awayFromSun = 1.0 - dot(dir, normalize(uSunDir));
    float sunMask = smoothstep(0.01, 0.30, awayFromSun);
    float sunFade = mix(1.0, sunMask, clamp(dusk * 1.8, 0.0, 1.0));

    // In twilight only the more prominent stars survive.
    float gateLo = mix(-0.12, 0.50, dusk);
    float gateHi = mix(0.02, 0.72, dusk);
    float gate = smoothstep(gateLo, gateHi, aProminence);

    // Subtle scintillation, stronger toward the horizon.
    float lowSky = 1.0 - smoothstep(0.0, 0.5, alt);
    float amp = uTwinkle * mix(0.07, 0.22, lowSky);
    float tw =
      0.62 * sin(uTime * (1.3 + fract(aPhase * 5.17) * 2.2) + aPhase) +
      0.38 * sin(uTime * (2.9 + fract(aPhase * 7.31) * 2.5) + aPhase * 1.7);
    float twinkle = clamp(1.0 + amp * tw, 0.65, 1.35);

    vColor = aColor * aIntensity * twinkle;
    vMask = horizon * extinction * sunFade * gate * uVisibility;

    gl_PointSize = max(1.0, aSize * uScale * mix(1.0, twinkle, 0.35));
  }
`;

const fragmentShader = /* glsl */ `
  varying vec3 vColor;
  varying float vMask;

  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;

    // Tight core plus a soft halo for the brighter stars.
    float core = exp(-r2 * 5.5);
    float halo = exp(-r2 * 2.0) * 0.22;
    float edge = 1.0 - smoothstep(0.72, 1.0, r2);
    float shape = (core + halo) * edge / 1.22;

    gl_FragColor = vec4(vColor * (shape * vMask), 1.0);

    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createStars({ fieldCount = 4200, bandCount = 4200 } = {}) {
  const rng = mulberry32(0x5cadca ^ 0x57a45);
  const total = fieldCount + bandCount;

  const positions = new Float32Array(total * 3);
  const colors = new Float32Array(total * 3);
  const sizes = new Float32Array(total);
  const intensities = new Float32Array(total);
  const prominences = new Float32Array(total);
  const phases = new Float32Array(total);

  let index = 0;
  const dir = new THREE.Vector3();

  function writeStar(size, intensity, prominence, saturation) {
    positions[index * 3] = dir.x * RADIUS;
    positions[index * 3 + 1] = dir.y * RADIUS;
    positions[index * 3 + 2] = dir.z * RADIUS;
    writeColor(colors, index, rng, saturation);
    sizes[index] = size;
    intensities[index] = intensity;
    prominences[index] = prominence;
    phases[index] = rng() * TAU;
    index++;
  }

  // --- Field stars: uniform over the visible sky cap.
  while (index < fieldCount) {
    const y = rng() * 2 - 1;
    if (y < -0.06) continue;
    const phi = rng() * TAU;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    dir.set(Math.cos(phi) * r, y, Math.sin(phi) * r);

    const t = sampleProminence(rng);
    const size = 1.15 + 2.4 * Math.pow(t, 1.7);
    const intensity = 0.32 + 1.35 * Math.pow(t, 1.35);
    const saturation = 0.42 + 0.58 * Math.sqrt(t);
    writeStar(size, intensity, t, saturation);
  }

  // --- Milky Way: a tilted great circle with a brighter galactic-centre
  // stretch low in the south and a fainter Cygnus-like stretch toward the
  // zenith / north-east.
  const gc = new THREE.Vector3(0.16, 0.26, 0.95).normalize();
  const zenithBias = new THREE.Vector3(0.34, 0.9, -0.22).normalize();
  const normal = new THREE.Vector3().crossVectors(gc, zenithBias).normalize();
  const along = gc.clone();
  const across = new THREE.Vector3().crossVectors(normal, along).normalize();

  const bandCountEnd = fieldCount + bandCount;
  while (index < bandCountEnd) {
    const theta = rng() * TAU;
    const centerLobe = Math.exp(-Math.pow(theta / 0.85, 2));
    const cygnusLobe = Math.exp(-Math.pow((theta - 2.15) / 0.6, 2));
    const density = 0.22 + 0.68 * centerLobe + 0.28 * cygnusLobe;
    if (rng() * 1.18 > density) continue;

    // Mostly a narrow band with a sparse wider halo.
    const sigma = 0.045 + 0.105 * Math.pow(rng(), 2.2);
    const offset = gaussian(rng) * sigma;
    dir
      .set(0, 0, 0)
      .addScaledVector(along, Math.cos(theta))
      .addScaledVector(across, Math.sin(theta))
      .addScaledVector(normal, offset)
      .normalize();
    // Band stars below the horizon can never be seen; skip them.
    if (dir.y < -0.06) continue;

    const bright = Math.pow(rng(), 2.0);
    const boost = 0.75 + 0.5 * Math.min(1, density);
    const size = 0.9 + 0.5 * rng() + 0.25 * bright * centerLobe;
    const intensity = (0.11 + 0.22 * bright) * boost;
    const prominence = 0.015 + 0.035 * rng();
    writeStar(size, intensity, prominence, 0.35 + 0.3 * rng());
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
  geometry.setAttribute("aIntensity", new THREE.BufferAttribute(intensities, 1));
  geometry.setAttribute("aProminence", new THREE.BufferAttribute(prominences, 1));
  geometry.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), RADIUS * 1.01);

  const uniforms = {
    uVisibility: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.4, 0.3, -0.8).normalize() },
    uTime: { value: 0 },
    uScale: { value: 1 },
    uTwinkle: { value: 1 },
  };

  const material = new THREE.ShaderMaterial({
    name: "StarDomeShader",
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    toneMapped: true,
    fog: false,
  });

  const points = new THREE.Points(geometry, material);
  points.name = "stars";
  points.frustumCulled = false;
  points.renderOrder = -1;
  points.visible = false;

  return {
    points,
    material,
    uniforms,
    setVisibility(visibility) {
      const v = Math.max(0, Math.min(1, visibility || 0));
      uniforms.uVisibility.value = v;
      points.visible = v > 0.001;
    },
    setSunDirection(sunDir) {
      uniforms.uSunDir.value.copy(sunDir).normalize();
    },
    update(time, scale) {
      uniforms.uTime.value = time;
      uniforms.uScale.value = scale;
    },
  };
}
