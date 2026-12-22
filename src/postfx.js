// Slowroads-inspired post-processing: a whisper of bloom around bright sky and
// sunlit surfaces, filmic tone-mapping output, FXAA and a soft colour grade
// (gently desaturated, cool lifted shadows, warm highlights, light vignette).
//
// `?post=0` bypasses the chain entirely and falls back to a direct render.

import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { FXAAPass } from "three/addons/postprocessing/FXAAPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";

const GradeShader = {
  name: "SlowroadsGradeShader",
  uniforms: {
    tDiffuse: { value: null },
    saturation: { value: 0.96 },
    contrast: { value: 0.98 },
    vignette: { value: 0.08 },
    // sRGB offsets: lavender-blue lift in the shadows, cream tint in highlights
    shadowTint: { value: new THREE.Vector3(-0.006, 0.003, 0.018) },
    highlightTint: { value: new THREE.Vector3(1.025, 1.006, 0.975) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float saturation;
    uniform float contrast;
    uniform float vignette;
    uniform vec3 shadowTint;
    uniform vec3 highlightTint;
    varying vec2 vUv;

    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;

      // gentle contrast around mid grey
      c = (c - 0.5) * contrast + 0.5;

      // split-tone: cool lifted shadows, warm creamy highlights
      float l = dot(clamp(c, 0.0, 1.0), vec3(0.2126, 0.7152, 0.0722));
      c += shadowTint * (1.0 - smoothstep(0.0, 0.6, l));
      c *= mix(vec3(1.0), highlightTint, smoothstep(0.45, 1.0, l));

      // desaturate toward luminance for a softer painted palette
      l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, saturation);

      // soft oval vignette
      vec2 q = (vUv - 0.5) * vec2(1.0, 0.82);
      float vig = smoothstep(0.32, 0.78, length(q));
      c *= 1.0 - vignette * vig;

      // tiny ordered-ish noise to hide banding in sky / fog gradients
      float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
      c += (n - 0.5) / 255.0;

      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }
  `,
};

export function createPostFX(renderer, scene, camera) {
  const composer = new EffectComposer(renderer);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(window.innerWidth, window.innerHeight);

  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  const bloom = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.045, // strength: subtle glow around only the brightest sky / sun highlights
    0.22, // radius
    1.35, // linear HDR luminance threshold
  );
  composer.addPass(bloom);

  // tone mapping + sRGB conversion (reads renderer.toneMapping / exposure)
  composer.addPass(new OutputPass());

  // FXAA runs after output (needs sRGB input)
  composer.addPass(new FXAAPass());

  const grade = new ShaderPass(GradeShader);
  composer.addPass(grade);

  return {
    composer,
    bloom,
    grade,
    render(dt = 0) {
      composer.render(dt);
    },
    setSize(w, h) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
    },
    dispose() {
      composer.dispose();
    },
  };
}
