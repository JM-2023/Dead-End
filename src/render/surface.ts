import * as THREE from 'three';

/**
 * Photoreal surface detail, patched into the standard materials. Every material can take:
 * - parallax relief: walls and floors read their height from the normal map's alpha and are
 *   ray-marched, so mortar joints and grout lines have real depth as you walk past;
 * - micro detail: a fine bump and roughness variation from 3D noise, in world space for the
 *   level and in the mesh's own space for things that move (the creature's skin);
 * - wet patches: darker, glossy, flattened areas on the floor that catch the light.
 * In other quality modes the materials compile exactly as before, at no cost.
 */
export interface SurfaceOpts {
  /** Relief depth in metres (0 = no parallax). Needs a normal map with height in alpha. */
  pomDepth?: number;
  /** Texture repeats per metre along the denser UV axis (for the relief scale). */
  uvPerM?: number;
  /** Micro-bump height in metres. */
  detail?: number;
  /** Micro-bump features per metre. */
  freq?: number;
  /** Use the mesh's own coordinates (for moving or skinned meshes) instead of world space. */
  object?: boolean;
  /** Share of the surface covered in wet patches, 0..1. */
  wet?: number;
  /** Damp streaks running down a wall, 0..1. */
  streak?: number;
  /** Ridged, wrinkled noise (skin) instead of soft pitting. */
  wrinkle?: boolean;
  /** Material properties to set in Photoreal, and the values to restore otherwise. */
  photo?: Record<string, number>;
  base?: Record<string, number>;
}

let photoreal = false;

export function isPhotoreal(): boolean {
  return photoreal;
}

/** Switch the mode. Materials pick it up when they next compile (set needsUpdate on them). */
export function setPhotoreal(on: boolean) {
  photoreal = on;
}

const COMMON = /* glsl */ `
varying vec3 vSurfPos;
uniform float surfPom;
uniform float surfDetail;
uniform float surfFreq;
uniform float surfWet;

float sHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float sNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(sHash(i), sHash(i + vec3(1, 0, 0)), f.x), mix(sHash(i + vec3(0, 1, 0)), sHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(sHash(i + vec3(0, 0, 1)), sHash(i + vec3(1, 0, 1)), f.x), mix(sHash(i + vec3(0, 1, 1)), sHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
vec3 surfPerturb(vec3 surf_pos, vec3 surf_norm, vec2 dHdxy, float faceDir) {
  vec3 sx = normalize(dFdx(surf_pos));
  vec3 sy = normalize(dFdy(surf_pos));
  vec3 r1 = cross(sy, surf_norm);
  vec3 r2 = cross(surf_norm, sx);
  float det = dot(sx, r1) * faceDir;
  vec3 grad = sign(det) * (dHdxy.x * r1 + dHdxy.y * r2);
  return normalize(abs(det) * surf_norm - grad);
}
`;

const POM = /* glsl */ `
  vec2 pomUv = vNormalMapUv;
  float pomH = 1.0;
  {
    float dist = length(vViewPosition);
    if (dist < 14.0) {
      vec3 n0 = normalize(vNormal);
      mat3 ptbn = getTangentFrame(-vViewPosition, n0, vNormalMapUv);
      vec3 v = normalize(vViewPosition);
      vec3 vt = vec3(dot(v, ptbn[0]), dot(v, ptbn[1]), max(dot(v, n0), 0.12));
      float layers = floor(mix(22.0, 6.0, vt.z) * mix(1.0, 0.45, smoothstep(5.0, 14.0, dist)));
      float stepD = 1.0 / layers;
      vec2 delta = vt.xy / vt.z * surfPom / layers;
      vec2 gx = dFdx(vNormalMapUv);
      vec2 gy = dFdy(vNormalMapUv);
      vec2 uv = vNormalMapUv;
      float depth = 0.0;
      float h = 1.0 - textureGrad(normalMap, uv, gx, gy).a;
      float hPrev = h;
      for (int i = 0; i < 24; i++) {
        if (depth >= h || float(i) >= layers) break;
        hPrev = h;
        uv -= delta;
        depth += stepD;
        h = 1.0 - textureGrad(normalMap, uv, gx, gy).a;
      }
      float after = h - depth;
      float before = hPrev - (depth - stepD);
      float w = after / (after - before + 1e-5);
      pomUv = mix(uv, uv + delta, clamp(w, 0.0, 1.0));
      pomH = 1.0 - h;
    }
  }
`;

const DETAIL = /* glsl */ `
  float surfFade = 1.0 - smoothstep(2.5, 9.0, length(vViewPosition));
  vec3 sp = vSurfPos * surfFreq;
  #ifdef SURF_WRINKLE
    float n1 = 1.0 - abs(sNoise(sp * vec3(1.0, 2.6, 1.0)) * 2.0 - 1.0);
    float n2 = sNoise(sp * 3.1 + 7.0);
    float surfN = n1 * n1 * 0.7 + n2 * 0.3;
  #else
    float surfN = sNoise(sp) * 0.6 + sNoise(sp * 2.7 + 3.0) * 0.4;
  #endif
  float surfWetK = 0.0;
  #ifdef SURF_STREAK
    float along = vSurfPos.x + vSurfPos.z;
    float run = sNoise(vec3(along * 7.0, vSurfPos.y * 0.35, 2.0)) * 0.7 + sNoise(vec3(along * 19.0, vSurfPos.y * 0.9, 5.0)) * 0.3;
    float fromTop = smoothstep(0.6, 2.6, vSurfPos.y) * 0.5 + 0.5;
    surfWetK = smoothstep(1.0 - surfWet, 1.0 - surfWet + 0.1, run * fromTop + 0.18) * 0.85;
  #endif
  #ifdef SURF_WET
    vec2 wp = vSurfPos.xz;
    float wetPatch = sNoise(vec3(wp * 0.45, 1.3)) * 0.65 + sNoise(vec3(wp * 1.3, 4.1)) * 0.35;
    float lowGround = 1.0;
    #ifdef SURF_POM
      lowGround = 1.0 - pomH;
    #endif
    surfWetK = smoothstep(1.0 - surfWet, 1.0 - surfWet + 0.12, wetPatch + lowGround * 0.18);
  #endif
`;

/** Patch a standard or physical material. Safe to call more than once. */
export function enhance<M extends THREE.MeshStandardMaterial>(mat: M, opts: SurfaceOpts): M {
  mat.userData.surf = opts;
  const pom = !!(opts.pomDepth && opts.uvPerM && mat.normalMap);
  const key = `surf${pom ? 'P' : ''}${opts.object ? 'O' : ''}${opts.wet ? 'W' : ''}${opts.streak ? 'S' : ''}${opts.wrinkle ? 'K' : ''}`;
  mat.customProgramCacheKey = () => (photoreal ? key : 'surf-off');
  mat.onBeforeCompile = (shader) => {
    if (!photoreal) return;
    shader.uniforms.surfPom = { value: pom ? (opts.pomDepth ?? 0) * (opts.uvPerM ?? 1) : 0 };
    shader.uniforms.surfDetail = { value: opts.detail ?? 0 };
    shader.uniforms.surfFreq = { value: opts.freq ?? 20 };
    shader.uniforms.surfWet = { value: opts.wet ?? opts.streak ?? 0 };
    const defs = `#define PHOTOREAL\n${pom ? '#define SURF_POM\n' : ''}${opts.wet ? '#define SURF_WET\n' : ''}${opts.streak ? '#define SURF_STREAK\n' : ''}${opts.wrinkle ? '#define SURF_WRINKLE\n' : ''}`;

    // Vertex: pass the surface position (world, or the mesh's own rest pose).
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSurfPos;`)
      .replace(
        '#include <begin_vertex>',
        opts.object
          ? `#include <begin_vertex>\nvSurfPos = position;`
          : `#include <begin_vertex>
vec4 surfW = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
surfW = instanceMatrix * surfW;
#endif
vSurfPos = (modelMatrix * surfW).xyz;`,
      );

    // Fragment: sample every map at the parallax-shifted coordinate.
    const tex = (chunk: string, sampler: string, uv: string) =>
      pom ? chunk.replace(`texture2D( ${sampler}, ${uv} )`, `textureGrad( ${sampler}, pomUv, dFdx( ${uv} ), dFdy( ${uv} ) )`) : chunk;
    shader.fragmentShader =
      defs +
      shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${COMMON}`)
        .replace('#include <map_fragment>', `${pom ? POM : ''}${DETAIL}\n${tex(THREE.ShaderChunk.map_fragment, 'map', 'vMapUv')}
#if defined( SURF_WET ) || defined( SURF_STREAK )
diffuseColor.rgb *= mix(1.0, 0.7, surfWetK);
#endif
diffuseColor.rgb *= mix(1.0, 0.86 + 0.22 * surfN, surfFade);
#ifdef SURF_WRINKLE
{
  float blotch = sNoise(vSurfPos * 7.0) * 0.65 + sNoise(vSurfPos * 19.0 + 4.0) * 0.35;
  diffuseColor.rgb *= mix(vec3(1.0), vec3(0.74, 0.58, 0.55), smoothstep(0.48, 0.78, blotch) * 0.7);
}
#endif`)
        .replace(
          '#include <roughnessmap_fragment>',
          `${tex(THREE.ShaderChunk.roughnessmap_fragment, 'roughnessMap', 'vRoughnessMapUv')}
roughnessFactor *= mix(1.0, 0.82 + 0.3 * surfN, surfFade);
#ifdef SURF_WET
roughnessFactor = mix(roughnessFactor, 0.06, surfWetK);
#endif
#ifdef SURF_STREAK
roughnessFactor = mix(roughnessFactor, 0.22, surfWetK);
#endif`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `${tex(THREE.ShaderChunk.normal_fragment_maps, 'normalMap', 'vNormalMapUv')}
{
  vec2 dH = vec2(dFdx(surfN), dFdy(surfN)) * surfDetail * surfFade;
  normal = surfPerturb(-vViewPosition, normal, dH, faceDirection);
  #ifdef SURF_WET
  normal = normalize(mix(normal, nonPerturbedNormal, surfWetK * 0.9));
  #endif
}`,
        );
  };
  applyProps(mat);
  mat.needsUpdate = true;
  return mat;
}

/** Set the Photoreal-only material properties (or restore them) to match the current mode. */
export function applyProps(mat: THREE.Material) {
  const opts = mat.userData.surf as SurfaceOpts | undefined;
  if (!opts?.photo) return;
  const src = photoreal ? opts.photo : opts.base;
  if (!src) return;
  const m = mat as unknown as Record<string, number>;
  for (const k of Object.keys(src)) m[k] = src[k];
}

/**
 * Give every standard material under `root` the default micro detail, unless it already has
 * its own settings. Used for props after a level is built.
 */
export function enhanceTree(root: THREE.Object3D, opts: SurfaceOpts) {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of list) {
      const std = m as THREE.MeshStandardMaterial;
      if (!std.isMeshStandardMaterial || std.userData.surf || std.transparent) continue;
      enhance(std, opts);
    }
  });
}
