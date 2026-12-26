// Height fog: patches Three's fog shader chunks so fog pools in the valley
// instead of whitening distant mountains uniformly (plain FogExp2 only
// knows distance, so high ground far away fogs exactly like the town).
//
// Density falls off exponentially above FOG_BASE_Y (roughly the valley
// floor); the factor integrates that falloff along the view ray
// (trapezoid approximation between camera and fragment heights).
// It activates only when the preset's fogDensity is high (morning), so
// day/sunset/night keep the plain distance fog they were art-directed with.
import * as THREE from "three";

const FOG_BASE_Y = 425; // valley floor elevation, metres
const FOG_SCALE_H = 42; // e-folding height of the fog layer

export function installHeightFog() {
  THREE.ShaderChunk.fog_pars_vertex = /* glsl */ `
    #ifdef USE_FOG
      varying float vFogDepth;
      varying vec3 vFogWorldPos;
    #endif
  `;
  THREE.ShaderChunk.fog_vertex = /* glsl */ `
    #ifdef USE_FOG
      vFogDepth = - mvPosition.z;
      vec4 fogWorldPos = vec4( transformed, 1.0 );
      #ifdef USE_INSTANCING
        fogWorldPos = instanceMatrix * fogWorldPos;
      #endif
      vFogWorldPos = ( modelMatrix * fogWorldPos ).xyz;
    #endif
  `;
  THREE.ShaderChunk.fog_pars_fragment = /* glsl */ `
    #ifdef USE_FOG
      uniform vec3 fogColor;
      varying float vFogDepth;
      varying vec3 vFogWorldPos;
      #ifdef FOG_EXP2
        uniform float fogDensity;
      #else
        uniform float fogNear;
        uniform float fogFar;
      #endif
    #endif
  `;
  THREE.ShaderChunk.fog_fragment = /* glsl */ `
    #ifdef USE_FOG
      #ifdef FOG_EXP2
        float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
        // Height fog, faded in by preset density (morning only).
        float heightAmt = smoothstep( 0.00055, 0.00095, fogDensity );
        if ( heightAmt > 0.001 ) {
          vec3 ray = vFogWorldPos - cameraPosition;
          float dist = length( ray );
          float camH = exp( - max( cameraPosition.y - ${FOG_BASE_Y}.0, 0.0 ) / ${FOG_SCALE_H}.0 );
          float fragH = exp( - max( vFogWorldPos.y - ${FOG_BASE_Y}.0, 0.0 ) / ${FOG_SCALE_H}.0 );
          float avgH = 0.5 * ( camH + fragH );
          float heightFactor = 1.0 - exp( - 0.0016 * avgH * dist );
          fogFactor = mix( fogFactor, max( heightFactor, fogFactor * 0.3 ), heightAmt );
        }
      #elif defined( FOG_LINEAR )
        float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
      #endif
      gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
    #endif
  `;
}
