// Material system: glTF materials are replaced BY NAME (og_clay, og_water, og_glass, og_metal,
// og_emissive, og_foliage, og_snow, og_stone) with three's physical lighting extended by a clay model:
// wrap diffuse, a warm subsurface-like terminator, object-space "fingerprint" micro-normals, restrained
// specular, emission gated by night, snow cover and wetness from the snapshot, height/distance fog,
// vertex-shader sway for foliage. Alpha of the HDR target carries the emissive mask for bloom.
import * as THREE from 'three';

// Shared uniforms (one object; every material references the same uniform values).
export const U = {
  uTime: { value: 0 },
  uWind: { value: new THREE.Vector2(1, 0) },
  uNight: { value: 0 },
  uLights: { value: 0 },
  uWet: { value: 0 },
  uSnowCover: { value: 0 },
  uFogColor: { value: new THREE.Color(0.6, 0.6, 0.65) },
  uFogDensity: { value: 0.004 },
  uFogHeight: { value: 2.0 },
  uFogFalloff: { value: 0.18 },
  uFogStart: { value: 40 },
  uFogMax: { value: 0.4 },
  uSkyColor: { value: new THREE.Color(0.5, 0.6, 0.7) },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunColor: { value: new THREE.Color(1, 1, 1) },
  uWaterTex: { value: null },
  uGridMin: { value: new THREE.Vector2(-48, -48) },
  uGridSize: { value: 96 },
  uRain: { value: 0 },
  uDetail: { value: 1 },
};

const NOISE = /* glsl */`
float ogHash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float ogNoise(vec3 x){ vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(ogHash(i), ogHash(i + vec3(1,0,0)), f.x), mix(ogHash(i + vec3(0,1,0)), ogHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(ogHash(i + vec3(0,0,1)), ogHash(i + vec3(1,0,1)), f.x), mix(ogHash(i + vec3(0,1,1)), ogHash(i + vec3(1,1,1)), f.x), f.y), f.z); }
`;

const COMMON_VERT_PARS = /* glsl */`
attribute vec2 _og_aux;
#ifdef OG_INST
attribute float aSway;
attribute float aPhase;
attribute float aGlow;
#endif
#ifdef OG_PUP
attribute float aPart;
uniform sampler2D uPupTex;
mat4 ogPartMatrix() {
  int c = int(aPart + 0.5) * 4, r = gl_InstanceID;
  return mat4(texelFetch(uPupTex, ivec2(c, r), 0), texelFetch(uPupTex, ivec2(c + 1, r), 0), texelFetch(uPupTex, ivec2(c + 2, r), 0), texelFetch(uPupTex, ivec2(c + 3, r), 0));
}
#endif
#ifdef OG_FAR
attribute vec3 aFar;
attribute float aLocalY;
uniform sampler2D uFarVis;
#endif
uniform float uTime; uniform vec2 uWind;
varying vec2 vAux; varying vec3 vObjPos; varying vec3 vWPos; varying vec3 vWNrm; varying float vGlow;
`;
const COMMON_VERT_BEGIN = /* glsl */`
vAux = _og_aux;
vObjPos = position;
vGlow = 1.0;
#ifdef OG_FAR
  vec4 ogFv = texelFetch(uFarVis, ivec2(int(aFar.x) % 1024, int(aFar.x) / 1024), 0);
  vGlow = ogFv.g;
  if (aFar.y > 0.0) {
    float hgt = aLocalY;
    float g = 0.65 + 0.35 * sin(uTime * 1.9 + aFar.z + hgt * 0.7);
    transformed += vec3(uWind.x, 0.0, uWind.y) * (aFar.y * hgt * hgt * 0.012 * g);
  }
#endif
#ifdef OG_INST
  vGlow = aGlow;
  #ifdef OG_SWAY
  {
    float sw = aSway;
    float hgt = max(position.y, 0.0);
    float g = 0.65 + 0.35 * sin(uTime * 1.9 + aPhase + position.y * 0.7) + 0.2 * sin(uTime * 3.7 + aPhase * 1.7 + position.x);
    float wm = min(length(uWind), 16.0);
    vec3 wl = inverse(mat3(instanceMatrix)) * vec3(uWind.x, 0.0, uWind.y);
    transformed += wl * (sw * hgt * hgt * 0.012 * g) + vec3(0.0, 0.0, 0.0);
    transformed.x += sw * hgt * 0.01 * sin(uTime * 2.3 + aPhase + position.z * 3.0) * (0.3 + wm * 0.05);
  }
  #endif
#endif
`;
const COMMON_VERT_END = /* glsl */`
{
  vec4 wp = vec4(transformed, 1.0);
  vec3 wn = objectNormal;
  #ifdef USE_INSTANCING
    wp = instanceMatrix * wp;
    wn = mat3(instanceMatrix) * wn;
  #endif
  wp = modelMatrix * wp;
  vWPos = wp.xyz;
  vWNrm = normalize(mat3(modelMatrix) * wn);
  #ifdef OG_FAR
  if (ogFv.r < 0.5) gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
  #endif
}
`;

const FRAG_PARS = /* glsl */`
uniform float uTime; uniform float uNight; uniform float uWet; uniform float uSnowCover;
uniform vec3 uFogColor; uniform float uFogDensity; uniform float uFogHeight; uniform float uFogFalloff; uniform float uFogStart; uniform float uFogMax;
uniform vec3 uSkyColor; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform float uRain; uniform float uDetail;
uniform float uWrap; uniform float uSSS; uniform vec3 uSSSColor; uniform float uEmissive; uniform float uBump; uniform float uBumpFreq;
uniform float uRoughMul; uniform float uSnowAffinity; uniform float uWetAffinity; uniform float uAlbedo;
varying vec2 vAux; varying vec3 vObjPos; varying vec3 vWPos; varying vec3 vWNrm; varying float vGlow;
uniform float uLights;
${NOISE}
vec3 ogPerturb(vec3 surf_pos, vec3 surf_norm, vec2 dHdxy, float faceDirection) {
  vec3 vSigmaX = normalize(dFdx(surf_pos)); vec3 vSigmaY = normalize(dFdy(surf_pos)); vec3 vN = surf_norm;
  vec3 R1 = cross(vSigmaY, vN); vec3 R2 = cross(vN, vSigmaX);
  float fDet = dot(vSigmaX, R1) * faceDirection;
  vec3 vGrad = sign(fDet) * (dHdxy.x * R1 + dHdxy.y * R2);
  return normalize(abs(fDet) * surf_norm - vGrad);
}
float ogFinger(vec3 p) {
  // pressed-clay micro relief: soft lumps + faint thumbprint ridges
  float n = ogNoise(p * 1.0) * 0.55 + ogNoise(p * 2.3 + 7.1) * 0.3;
  float ridges = sin((ogNoise(p * 0.45 + 3.0) * 9.0 + p.y * 0.6) * 6.2831);
  return n + ridges * 0.12;
}
`;

function patchLights(src) {
  const a = 'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );';
  const b = 'vec3 irradiance = dotNL * directLight.color;';
  if (!src.includes(a) || !src.includes(b)) { console.warn('[omni] three lighting chunk changed; clay wrap lighting disabled'); return src; }
  return src.replace(b, `float ogNdl = dot( geometryNormal, directLight.direction );
	vec3 irradiance = saturate( ( ogNdl + uWrap ) / ( 1.0 + uWrap ) ) * directLight.color;
	reflectedLight.directDiffuse += directLight.color * uSSS * uSSSColor * material.diffuseColor * smoothstep( -0.45, 0.0, ogNdl ) * ( 1.0 - smoothstep( 0.0, 0.55, ogNdl ) );`)
    .replace('reflectedLight.directSpecular += irradiance * specularBRDF', 'reflectedLight.directSpecular += dotNL * directLight.color * specularBRDF');
}
let LIGHTS_CHUNK = null;

const PRESETS = {
  og_clay: { wrap: 0.42, sss: 0.32, sssColor: [1.0, 0.42, 0.26], spec: 0.35, bump: 0.55, bumpFreq: 9, rough: 1.0, emissive: 1, snow: 1, wet: 1 },
  og_stone: { albedo: 0.95, wrap: 0.25, sss: 0.08, sssColor: [0.9, 0.6, 0.5], spec: 0.3, bump: 1.0, bumpFreq: 6, rough: 1.0, emissive: 1, snow: 1, wet: 1 },
  og_foliage: { wrap: 0.6, sss: 0.45, sssColor: [0.75, 0.9, 0.25], spec: 0.2, bump: 0.8, bumpFreq: 5, rough: 1.0, emissive: 1, snow: 0.85, wet: 0.7, sway: true },
  og_metal: { wrap: 0.25, sss: 0.05, sssColor: [1, 0.8, 0.6], spec: 0.8, bump: 0.2, bumpFreq: 12, rough: 0.9, emissive: 1, metal: 0.3, snow: 0.6, wet: 0.5 },
  og_glass: { wrap: 0.2, sss: 0.1, sssColor: [0.6, 0.8, 1.0], spec: 1.0, bump: 0.0, bumpFreq: 1, rough: 0.6, emissive: 1, snow: 0.3, wet: 0.2 },
  og_emissive: { wrap: 0.5, sss: 0.2, sssColor: [1.0, 0.7, 0.4], spec: 0.2, bump: 0.15, bumpFreq: 8, rough: 1.0, emissive: 1, snow: 0, wet: 0 },
  og_snow: { wrap: 0.35, sss: 0.3, sssColor: [0.55, 0.7, 1.0], spec: 0.4, bump: 1.2, bumpFreq: 3, albedo: 0.8, rough: 1.0, emissive: 0, snow: 0, wet: 0 },
};

export function makeMaterial(name, { instanced = false, sway = false, far = false, farTex = null, puppet = false, pupTex = null } = {}) {
  if (name === 'og_water') return makeWater();
  const P = PRESETS[name] || PRESETS.og_clay;
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: P.metal || 0 });
  m.name = name;
  m.userData.og = name;
  const local = {
    uWrap: { value: P.wrap }, uSSS: { value: P.sss }, uSSSColor: { value: new THREE.Color(...P.sssColor) },
    uEmissive: { value: P.emissive }, uBump: { value: P.bump }, uBumpFreq: { value: P.bumpFreq }, uRoughMul: { value: P.rough },
    uSnowAffinity: { value: P.snow }, uWetAffinity: { value: P.wet }, uAlbedo: { value: P.albedo || 1 },
  };
  m.defines = {};
  if (far) { m.defines.OG_FAR = ''; local.uFarVis = { value: farTex }; }
  if (puppet) { m.defines.OG_PUP = ''; local.uPupTex = { value: pupTex }; }
  if (instanced) m.defines.OG_INST = '';
  if (instanced && (sway || P.sway)) m.defines.OG_SWAY = '';
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U, local);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + COMMON_VERT_PARS)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n#ifdef OG_PUP\n mat4 ogPM = ogPartMatrix(); objectNormal = mat3(ogPM) * objectNormal;\n#endif')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n#ifdef OG_PUP\n transformed = (ogPM * vec4(transformed, 1.0)).xyz;\n#endif')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + COMMON_VERT_BEGIN)
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n' + COMMON_VERT_END);
    if (!LIGHTS_CHUNK) LIGHTS_CHUNK = patchLights(THREE.ShaderChunk.lights_physical_pars_fragment);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + FRAG_PARS)
      .replace('#include <lights_physical_pars_fragment>', LIGHTS_CHUNK)
      .replace('#include <color_fragment>', /* glsl */`
        vec3 ogBase = vColor.rgb * uAlbedo;
        float ogUp = smoothstep(0.35, 0.8, vWNrm.y);
        float ogSnow = uSnowCover * uSnowAffinity * ogUp * smoothstep(0.25, 0.6, ogNoise(vWPos * 0.9) + uSnowCover * 0.6);
        float ogWet = uWet * uWetAffinity;
        ogBase *= 1.0 - 0.32 * ogWet;
        diffuseColor.rgb *= mix(ogBase, vec3(0.92, 0.94, 0.98), ogSnow);`)
      .replace('#include <roughnessmap_fragment>', /* glsl */`
        float roughnessFactor = clamp(vAux.x * uRoughMul, 0.06, 1.0);
        roughnessFactor = mix(roughnessFactor, 0.28, ogWet * (1.0 - ogSnow));
        roughnessFactor = mix(roughnessFactor, 0.75, ogSnow);`)
      .replace('#include <normal_fragment_maps>', /* glsl */`
        {
          float ogDist = length(vViewPosition);
          float ogAmp = uBump * uDetail * 0.0045 * (1.0 - smoothstep(8.0, 45.0, ogDist));
          if (ogAmp > 0.0) {
            float h = ogFinger(vObjPos * uBumpFreq) * ogAmp;
            normal = ogPerturb(-vViewPosition, normal, vec2(dFdx(h), dFdy(h)) * 60.0, faceDirection);
          }
        }`)
      .replace('#include <emissivemap_fragment>', /* glsl */`
        totalEmissiveRadiance = vColor.rgb * smoothstep(0.04, 0.5, vAux.y) * uEmissive * vGlow * mix(0.05, 3.2, uLights * uLights);`)
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\n gl_FragColor.a = clamp(dot(totalEmissiveRadiance, vec3(0.3, 0.59, 0.11)) * 0.5, 0.0, 1.0);')
      .replace('#include <fog_fragment>', FOG);
  };
  m.customProgramCacheKey = () => `${name}|${instanced}|${sway || P.sway}|${far}|${puppet}`;
  m.specularIntensity = P.spec;
  return m;
}

const FOG = /* glsl */`
{
  float d = max(length(vViewPosition) - uFogStart, 0.0);
  float hf = exp(-max(vWPos.y - uFogHeight, 0.0) * uFogFalloff);
  float f = 1.0 - exp(-uFogDensity * d * (0.35 + 0.65 * hf));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, uFogColor, clamp(f, 0.0, uFogMax));
}`;

function makeWater() {
  // Tinted resin: vertex colours are depth tinted by og-world; the grid depth raster decides how much
  // of the bed shows through (shallows are clear, pools are deep). Flat surfaces get layered ripples
  // (and rain rings); steep interior faces are the waterfall ribbon, whose normals and foam streaks
  // scroll downward (geometry never moves). Blending keeps the HDR alpha (the bloom mask) intact.
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.06, metalness: 0, transparent: true });
  m.name = 'og_water';
  m.userData.og = 'og_water';
  m.blending = THREE.CustomBlending;
  m.blendSrc = THREE.SrcAlphaFactor; m.blendDst = THREE.OneMinusSrcAlphaFactor;
  m.blendSrcAlpha = THREE.ZeroFactor; m.blendDstAlpha = THREE.OneFactor;
  m.depthWrite = true;
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U, { uWrap: { value: 0.1 }, uSSS: { value: 0 }, uSSSColor: { value: new THREE.Color() } });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWNrm;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vWNrm = normalize(mat3(modelMatrix) * objectNormal);');
    if (!LIGHTS_CHUNK) LIGHTS_CHUNK = patchLights(THREE.ShaderChunk.lights_physical_pars_fragment);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uTime; uniform vec3 uFogColor; uniform float uFogDensity; uniform float uFogHeight; uniform float uFogFalloff; uniform float uFogStart; uniform float uFogMax;
uniform vec3 uSkyColor; uniform sampler2D uWaterTex; uniform vec2 uGridMin; uniform float uGridSize; uniform float uRain; uniform float uNight; uniform float uLights;
uniform float uWrap; uniform float uSSS; uniform vec3 uSSSColor; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec2 uWind;
varying vec3 vWPos; varying vec3 vWNrm;
${NOISE}
vec2 ogWaveGrad(vec2 p, float t) {
  vec2 g = vec2(0.0);
  g += vec2(0.9, 0.4) * cos(dot(p, vec2(0.9, 0.4)) * 2.1 + t * 1.6) * 0.035;
  g += vec2(-0.3, 1.0) * cos(dot(p, vec2(-0.3, 1.0)) * 3.7 + t * 2.1) * 0.025;
  g += vec2(0.7, -0.7) * cos(dot(p, vec2(0.7, -0.7)) * 7.3 + t * 2.9) * 0.015;
  float n1 = ogNoise(vec3(p * 2.2, t * 0.4)), n2 = ogNoise(vec3(p * 2.2 + 0.37, t * 0.4));
  g += (vec2(n1, n2) - 0.5) * 0.07;
  return g;
}
float ogRipples(vec2 p, float t) {
  vec2 cell = floor(p * 1.6); vec2 f = fract(p * 1.6) - 0.5;
  float h = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
  float ph = fract(t * 0.9 + h);
  vec2 o = vec2(fract(h * 7.3), fract(h * 3.1)) - 0.5;
  float r = length(f - o * 0.6);
  return sin((r - ph * 0.6) * 40.0) * (1.0 - ph) * smoothstep(0.6 * ph + 0.06, 0.6 * ph, r) * smoothstep(0.0, 0.05, r);
}
float ogFallMask() {
  vec3 n = normalize(vWNrm);
  float edge = step(max(abs(vWPos.x), abs(vWPos.z)), uGridSize * 0.5 - 0.6);
  return (1.0 - smoothstep(0.35, 0.7, abs(n.y))) * edge;
}`)
      .replace('#include <lights_physical_pars_fragment>', LIGHTS_CHUNK)
      .replace('#include <color_fragment>', `#include <color_fragment>
  vec2 ogUv = (vWPos.xz - uGridMin) / uGridSize;
  float ogDepth = texture2D(uWaterTex, ogUv).r * 2.55;
  float ogFall = ogFallMask();
  float ogDeep = 1.0 - exp(-ogDepth * 2.2);
  // resin body: the baked depth tint, a touch cleaner in the shallows
  diffuseColor.rgb = mix(vColor.rgb * vec3(0.9, 1.05, 1.05), vColor.rgb * 0.8, ogDeep);
  float ogFoam = (1.0 - smoothstep(0.0, 0.07, ogDepth)) * (0.45 + 0.55 * ogNoise(vec3(vWPos.xz * 4.0, uTime * 0.7))) * (1.0 - ogFall);
  // waterfall: foam streaks that scroll down the ribbon
  vec3 ogN0 = normalize(vWNrm);
  vec3 ogTan = normalize(cross(vec3(0.0, 1.0, 0.0), ogN0 + vec3(1e-4)));
  float ogS = (vWPos.x + vWPos.z) * 0.7071;
  float ogStreak = ogNoise(vec3(ogS * 5.0, (vWPos.y + uTime * 2.6) * 0.45, 0.0)) * 0.65 + ogNoise(vec3(ogS * 13.0, (vWPos.y + uTime * 3.4) * 0.9, 3.0)) * 0.35;
  diffuseColor.rgb *= 1.0 - 0.35 * ogFall;
  ogFoam = max(ogFoam, ogFall * smoothstep(0.56, 0.74, ogStreak) * 0.9);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.82, 0.86, 0.84), ogFoam * 0.85);
  float ogAlpha = mix(mix(0.38, 0.9, ogDeep), 0.72, ogFall);
  ogAlpha = max(ogAlpha, ogFoam * 0.95);`)
      .replace('#include <normal_fragment_maps>', `{
    vec3 wn;
    if (ogFall > 0.01) {
      float e = 0.05;
      float h0 = ogNoise(vec3(ogS * 5.0, (vWPos.y + uTime * 2.6) * 0.45, 0.0));
      float hs = ogNoise(vec3((ogS + e) * 5.0, (vWPos.y + uTime * 2.6) * 0.45, 0.0));
      vec3 fn = normalize(ogN0 - ogTan * (hs - h0) / e * 0.05);
      vec2 g = ogWaveGrad(vWPos.xz, uTime) * (1.0 + 0.06 * length(uWind));
      float rr = uRain > 0.01 ? ogRipples(vWPos.xz, uTime) * uRain : 0.0;
      vec3 tn = normalize(vec3(-g.x + rr * 0.12, 1.0, -g.y + rr * 0.09));
      wn = normalize(mix(tn, fn, ogFall));
    } else {
      vec2 g = ogWaveGrad(vWPos.xz, uTime) * (1.0 + 0.06 * length(uWind));
      float rr = uRain > 0.01 ? ogRipples(vWPos.xz, uTime) * uRain : 0.0;
      wn = ogN0.y > 0.7 ? normalize(vec3(-g.x + rr * 0.12, 1.0, -g.y + rr * 0.09)) : ogN0;
    }
    normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
  }`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>
  {
    vec3 V = normalize(cameraPosition - vWPos);
    vec3 N = normalize(inverseTransformDirection(normal, viewMatrix));
    float fr = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
    vec3 R = reflect(-V, N);
    vec3 sky = uSkyColor * (0.55 + 0.45 * smoothstep(-0.1, 0.6, R.y));
    gl_FragColor.rgb = mix(gl_FragColor.rgb, sky, fr * 0.8 * (1.0 - ogFoam) * (1.0 - 0.65 * ogFall));
    float sp = pow(max(dot(R, normalize(uSunDir)), 0.0), 300.0) * step(0.0, uSunDir.y) * (1.0 - ogFoam);
    gl_FragColor.rgb += uSunColor * sp * 5.0;
    gl_FragColor.a = clamp(ogAlpha + fr * 0.5 * (1.0 - ogFall) + sp, 0.0, 1.0);
  }`)
      .replace('#include <fog_fragment>', FOG);
  };
  m.customProgramCacheKey = () => 'og_water2';
  return m;
}

// Shadow depth for the merged far layer: same visibility collapse and sway as the colour pass.
export function makeFarDepthMaterial(farTex) {
  const m = new THREE.MeshDepthMaterial();
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uFarVis = { value: farTex }; sh.uniforms.uTime = U.uTime; sh.uniforms.uWind = U.uWind;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aFar; attribute float aLocalY; uniform sampler2D uFarVis; uniform float uTime; uniform vec2 uWind;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 ogFv = texelFetch(uFarVis, ivec2(int(aFar.x) % 1024, int(aFar.x) / 1024), 0);
        if (aFar.y > 0.0) { float g = 0.65 + 0.35 * sin(uTime * 1.9 + aFar.z + aLocalY * 0.7); transformed += vec3(uWind.x, 0.0, uWind.y) * (aFar.y * aLocalY * aLocalY * 0.012 * g); }`)
      .replace('#include <project_vertex>', '#include <project_vertex>\n if (ogFv.r < 0.5) gl_Position = vec4(0.0, 0.0, -2.0, 1.0);');
  };
  m.customProgramCacheKey = () => 'og_far_depth';
  return m;
}

export function makePuppetDepthMaterial(pupTex) {
  const m = new THREE.MeshDepthMaterial();
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uPupTex = { value: pupTex };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute float aPart; uniform sampler2D uPupTex;
mat4 ogPartMatrix() { int c = int(aPart + 0.5) * 4, r = gl_InstanceID;
  return mat4(texelFetch(uPupTex, ivec2(c, r), 0), texelFetch(uPupTex, ivec2(c + 1, r), 0), texelFetch(uPupTex, ivec2(c + 2, r), 0), texelFetch(uPupTex, ivec2(c + 3, r), 0)); }`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n transformed = (ogPartMatrix() * vec4(transformed, 1.0)).xyz;');
  };
  m.customProgramCacheKey = () => 'og_pup_depth';
  return m;
}

// Simple unlit-ish markers (selection ring, call target) that still fog and bloom a little.
export function makeMarkerMaterial(color) {
  return new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false });
}
