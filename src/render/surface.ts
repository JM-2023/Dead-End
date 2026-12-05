import * as THREE from 'three';
import { applyFixtureLights } from './fixtureLight';
import type { TexSet } from '../world/textures';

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
  /** Texture repeats per metre on each UV axis. */
  uvPerM?: [number, number];
  /** Reorder complete blocks/slabs at their joints while preserving the bond or checker pattern. */
  tiling?: 'blocks' | 'slabs' | 'checker';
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
  /** Maps that include a Photoreal replacement. */
  maps?: TexSet;
  /** Material properties to set in Photoreal, and the values to restore otherwise. */
  photo?: Record<string, number | null>;
  base?: Record<string, number | null>;
}

let photoreal = false;

export function isPhotoreal(): boolean {
  return photoreal;
}

/** Switch the mode. Materials pick it up when they next compile (set needsUpdate on them). */
export function setPhotoreal(on: boolean) {
  photoreal = on;
}

/** Store the mean horizon and its two directional components in the unused roughness channels.
 * The green roughness channel stays intact for all quality levels. Each texture is baked once. */
function prepareHorizon(material: THREE.MeshStandardMaterial, opts: SurfaceOpts) {
  const heightMap = material.normalMap as THREE.DataTexture;
  const packedMap = material.roughnessMap as THREE.DataTexture;
  if (packedMap.userData.horizon) return;
  const { width, height: rows } = heightMap.image;
  const heights = heightMap.image.data!;
  const packed = packedMap.image.data!;
  const [repeatU, repeatV] = opts.uvPerM!;
  const depth = opts.pomDepth! / 255;
  const slopeU = depth * width * repeatU;
  const slopeV = depth * rows * repeatV;
  const steps = [1, 3, 8];
  const elevation = (slope: number) => slope / Math.sqrt(1 + slope * slope);
  // These elevation values interpolate under bilinear and mip filtering, including at wrap boundaries.
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const h = heights[i + 3];
      let east = 0, west = 0, north = 0, south = 0;
      for (const step of steps) {
        east = Math.max(east, (heights[(y * width + (x + step) % width) * 4 + 3] - h) / step);
        west = Math.max(west, (heights[(y * width + (x - step + width) % width) * 4 + 3] - h) / step);
        north = Math.max(north, (heights[(((y + step) % rows) * width + x) * 4 + 3] - h) / step);
        south = Math.max(south, (heights[(((y - step + rows) % rows) * width + x) * 4 + 3] - h) / step);
      }
      east = elevation(east * slopeU);
      west = elevation(west * slopeU);
      north = elevation(north * slopeV);
      south = elevation(south * slopeV);
      packed[i] = Math.round(127.5 + 127.5 * (east - west));
      packed[i + 2] = Math.round(127.5 + 127.5 * (north - south));
      packed[i + 3] = Math.round(63.75 * (east + west + north + south));
    }
  }
  packedMap.userData.horizon = true;
  packedMap.needsUpdate = true;
}

const COMMON = /* glsl */ `
#if defined(SURF_BLOCKS) && defined(SURF_STREAK) && defined(USE_MAP)
  #define SURF_ABSORBENT_BLOCKS
#endif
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
  // Height and position are in metres; retain the pixel footprint in the surface gradient.
  vec3 sx = dFdx(surf_pos);
  vec3 sy = dFdy(surf_pos);
  vec3 r1 = cross(sy, surf_norm);
  vec3 r2 = cross(surf_norm, sx);
  float det = dot(sx, r1) * faceDir;
  vec3 grad = sign(det) * (dHdxy.x * r1 + dHdxy.y * r2);
  return normalize(max(abs(det), 1e-12) * surf_norm - grad);
}
`;

// Choose existing texture cells without interpolating across unrelated tiles. Gradients for
// all texture lookups still come from the continuous UVs, so joint edges keep their mip level.
const PATTERN = /* glsl */ `
vec2 surfCellOffset(vec2 uv) {
  #ifdef SURF_BLOCKS
    vec2 grid = vec2(5.0, 10.0);
    vec2 cell = floor(vec2(uv.x * grid.x + 0.5 * mod(floor(uv.y * grid.y), 2.0), uv.y * grid.y));
  #elif defined(SURF_CHECKER)
    vec2 grid = vec2(8.0);
    vec2 cell = floor(uv * grid);
  #elif defined(SURF_SLABS)
    vec2 grid = vec2(4.0);
    vec2 cell = floor(uv * grid);
  #else
    return vec2(0.0);
  #endif
  #if defined(SURF_BLOCKS) || defined(SURF_CHECKER) || defined(SURF_SLABS)
    vec2 variant = vec2(sHash(vec3(cell, 9.7)), sHash(vec3(cell, 31.6)));
    #ifdef SURF_BLOCKS
      return vec2(floor(variant.x * grid.x), 2.0 * floor(variant.y * grid.y * 0.5)) / grid;
    #elif defined(SURF_CHECKER)
      return 2.0 * floor(variant * grid * 0.5) / grid;
    #else
      return floor(variant * grid) / grid;
    #endif
  #endif
}
float reliefVisibility(vec3 lightDir, vec3 horizon) {
  vec2 bearing = lightDir.xy / max(length(lightDir.xy), 0.001);
  float rim = max(0.0, horizon.z + dot(horizon.xy, bearing));
  return mix(1.0, smoothstep(rim - 0.08, rim + 0.12, lightDir.z), 0.85 * smoothstep(0.02, 0.15, rim));
}
`;

const POM = /* glsl */ `
  vec2 gx = dFdx(vNormalMapUv);
  vec2 gy = dFdy(vNormalMapUv);
  vec2 pomUv = vNormalMapUv + surfCellOffset(vNormalMapUv);
  {
    float dist = length(vViewPosition);
    vec3 n0 = normalize(vNormal);
    mat3 ptbn = getTangentFrame(-vViewPosition, n0, vNormalMapUv);
    if (dist < 14.0) {
      vec3 v = normalize(vViewPosition);
      vec3 vt = vec3(dot(v, ptbn[0]), dot(v, ptbn[1]), max(dot(v, n0), 0.12));
      float layers = floor(mix(22.0, 6.0, vt.z) * mix(1.0, 0.45, smoothstep(5.0, 14.0, dist)));
      float stepD = 1.0 / layers;
      vec2 delta = vt.xy / vt.z * surfPom * (1.0 - smoothstep(9.0, 14.0, dist)) / layers;
      vec2 uv = pomUv;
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
    }
  }
`;

const DETAIL = /* glsl */ `
  vec3 footprint = fwidth(vSurfPos) * surfFreq;
  float surfFade = (1.0 - smoothstep(2.5, 9.0, length(vViewPosition)))
                 * (1.0 - smoothstep(0.18, 0.8, max(max(footprint.x, footprint.y), footprint.z)));
  vec3 sp = vSurfPos * surfFreq;
  #ifdef SURF_WRINKLE
    float n1 = 1.0 - abs(sNoise(sp * vec3(1.0, 2.6, 1.0)) * 2.0 - 1.0);
    float n2 = sNoise(sp * 3.1 + 7.0);
    float surfN = n1 * n1 * 0.7 + n2 * 0.3;
  #else
    float surfN = sNoise(sp) * 0.6 + sNoise(sp * 2.7 + 3.0) * 0.4;
  #endif
  float surfWetK = 0.0;
  #ifdef SURF_POM
    vec4 surfNormalHeight = textureGrad(normalMap, pomUv, gx, gy);
    // Mineral deposits and dampness extend over several texture repeats.
    float weather = sNoise(vSurfPos * vec3(0.56, 0.88, 0.56) + 13.0);
  #elif defined(SURF_WET)
    float weather = 0.5;
  #endif
  #ifdef SURF_STREAK
    float along = vSurfPos.x + vSurfPos.z;
    float run = sNoise(vec3(along * 7.0, vSurfPos.y * 0.35, 2.0)) * 0.7 + sNoise(vec3(along * 19.0, vSurfPos.y * 0.9, 5.0)) * 0.3;
    float fromTop = smoothstep(0.6, 2.6, vSurfPos.y) * 0.5 + 0.5;
    float runoff = run * fromTop + 0.18;
    surfWetK = smoothstep(1.0 - surfWet, 1.0 - surfWet + 0.1, runoff) * 0.85;
  #endif
  #ifdef SURF_WET
    vec2 wp = vSurfPos.xz;
    float wetPatch = sNoise(vec3(wp * 0.45, 1.3)) * 0.65 + sNoise(vec3(wp * 1.3, 4.1)) * 0.35;
    // A damp fringe surrounds standing water. Raised tread stays exposed until the water rises.
    float waterLevel = wetPatch + 0.10 * (weather - 0.5);
    #ifdef SURF_POM
      waterLevel += (0.5 - surfNormalHeight.a) * 0.12;
    #endif
    float shore = 0.83 - surfWet * 0.75;
    surfWetK = smoothstep(shore - 0.13, shore + 0.045, waterLevel);
    float surfFilm = smoothstep(shore, shore + 0.055, waterLevel);
  #endif
`;

// Oren-Nayar diffuse response for the dry, granular face. The existing GGX interface still
// supplies its reflection; the return towards a grazing torch comes from the rough diffuse layer.
const MASONRY_DIRECT = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
  'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution )',
  `float nv = saturate(dot(geometryNormal, geometryViewDir));
  float s = dot(directLight.direction, geometryViewDir) - dotNL * nv;
  float sigma2 = 0.30 * material.roughness * material.roughness;
  float a = 1.0 - 0.5 * sigma2 / (sigma2 + 0.33);
  float b = 0.45 * sigma2 / (sigma2 + 0.09);
  float diffuseSlope = a + b * max(0.0, s) / max(0.06, max(dotNL, nv));
  reflectedLight.directDiffuse += irradiance * diffuseSlope * BRDF_Lambert( material.diffuseContribution )`,
);

/** Patch a standard or physical material. Safe to call more than once. */
export function enhance<M extends THREE.MeshStandardMaterial>(mat: M, opts: SurfaceOpts): M {
  mat.userData.surf = opts;
  const pom = !!(opts.pomDepth && opts.uvPerM && mat.normalMap && mat.roughnessMap);
  const key = `surf-${opts.tiling ?? 'plain'}-${pom ? 'P' : ''}${opts.object ? 'O' : ''}${opts.wet ? 'W' : ''}${opts.streak ? 'S' : ''}${opts.wrinkle ? 'K' : ''}`;
  mat.customProgramCacheKey = () => (photoreal ? key : 'surf-off');
  mat.onBeforeCompile = (shader) => {
    if (!photoreal) return;
    if (pom) prepareHorizon(mat, opts);
    shader.uniforms.surfPom = { value: pom ? opts.pomDepth! * Math.max(...opts.uvPerM!) : 0 };
    shader.uniforms.surfDetail = { value: opts.detail ?? 0 };
    shader.uniforms.surfFreq = { value: opts.freq ?? 20 };
    shader.uniforms.surfWet = { value: opts.wet ?? opts.streak ?? 0 };
    const defs = `#define PHOTOREAL\n${opts.tiling ? `#define SURF_${opts.tiling.toUpperCase()}\n` : ''}${pom ? '#define SURF_POM\n' : ''}${opts.wet ? '#define SURF_WET\n' : ''}${opts.streak ? '#define SURF_STREAK\n' : ''}${opts.wrinkle ? '#define SURF_WRINKLE\n' : ''}`;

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
    const normals = pom
      ? THREE.ShaderChunk.normal_fragment_maps.replaceAll('texture2D( normalMap, vNormalMapUv )', 'surfNormalHeight')
      : THREE.ShaderChunk.normal_fragment_maps;
    // Apply each relief horizon to the corresponding direct light, after its regular shadow map.
    const direct = 'RE_Direct( directLight,';
    const lights = pom ? THREE.ShaderChunk.lights_fragment_begin.replaceAll(direct, `
      directLight.color *= reliefVisibility(vec3(dot(normalize(tbn[0]), directLight.direction),
          dot(normalize(tbn[1]), directLight.direction), dot(nonPerturbedNormal, directLight.direction)), surfHorizon);
      ${direct}`) : '#include <lights_fragment_begin>';
    shader.fragmentShader =
      defs +
      shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${COMMON}\n${pom ? PATTERN : ''}`)
        .replace('#include <map_fragment>', `${pom ? POM : ''}${DETAIL}\n${tex(THREE.ShaderChunk.map_fragment, 'map', 'vMapUv')}
#ifdef SURF_ABSORBENT_BLOCKS
// Open mortar and the exposed core take up water before a film forms on the intact cast face.
float retention = sampledDiffuseColor.a;
float absorption = 1.0 - retention;
float moisture = smoothstep(0.57, 0.85, runoff + absorption * 0.075);
float masonryFilm = retention * smoothstep(0.73, 0.91, runoff);
diffuseColor.rgb *= mix(1.0, 0.73 - 0.19 * absorption, moisture);
diffuseColor.a = opacity;
#elif defined( SURF_WET ) || defined( SURF_STREAK )
diffuseColor.rgb *= mix(1.0, 0.61, surfWetK);
#endif
#ifdef SURF_POM
diffuseColor.rgb *= mix(vec3(0.70, 0.71, 0.66), vec3(1.23, 1.16, 1.08), smoothstep(0.14, 0.87, weather));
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
#ifdef SURF_POM
vec3 surfHorizon = vec3(texelRoughness.rb - 0.5, texelRoughness.a);
#ifdef SURF_WET
surfHorizon *= 1.0 - surfFilm;
#endif
#endif
roughnessFactor *= mix(1.0, 0.82 + 0.3 * surfN, surfFade);
#ifdef SURF_WET
roughnessFactor *= 1.0 - 0.28 * surfWetK;
roughnessFactor = mix(roughnessFactor, 0.095 + 0.045 * weather, surfFilm);
#endif
#ifdef SURF_ABSORBENT_BLOCKS
roughnessFactor = mix(roughnessFactor * (1.0 - 0.08 * moisture), 0.24, masonryFilm);
#elif defined(SURF_STREAK)
roughnessFactor = mix(roughnessFactor, 0.22, surfWetK);
#endif`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `${normals}
{
  vec2 dH = vec2(dFdx(surfN), dFdy(surfN)) * surfDetail * surfFade;
  normal = surfPerturb(-vViewPosition, normal, dH, faceDirection);
  #ifdef SURF_WET
  normal = normalize(mix(normal, nonPerturbedNormal, 0.97 * surfFilm));
  #elif defined(SURF_ABSORBENT_BLOCKS)
  normal = normalize(mix(normal, nonPerturbedNormal, 0.34 * masonryFilm));
  #endif
}`,
        )
        .replace('#include <lights_fragment_begin>', lights);
    if (opts.tiling === 'blocks') {
      shader.fragmentShader = shader.fragmentShader.replace('#include <lights_physical_pars_fragment>', MASONRY_DIRECT);
    }
    if (opts.wet) {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - surfFilm;')
        .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
          // Water has a refractive index of 1.33, giving about 2% reflectance at normal incidence.
          material.specularColor = mix(material.specularColor, vec3(0.0204), surfFilm);
          material.specularColorBlended = mix(material.specularColor, diffuseColor.rgb, metalnessFactor);`)
        .replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a = 1.0 - surfFilm;');
    }
    applyFixtureLights(shader);
  };
  applyProps(mat);
  mat.needsUpdate = true;
  return mat;
}

/** Set the Photoreal-only material properties (or restore them) to match the current mode. */
export function applyProps(mat: THREE.Material) {
  const opts = mat.userData.surf as SurfaceOpts | undefined;
  if (!opts) return;
  if (opts.maps?.photoreal) {
    const maps = photoreal ? opts.maps.photoreal() : opts.maps;
    const standard = mat as THREE.MeshStandardMaterial;
    standard.map = maps.map;
    standard.normalMap = maps.normalMap;
    standard.roughnessMap = maps.roughnessMap;
  }
  if (!opts.photo) return;
  const src = photoreal ? opts.photo : opts.base;
  if (!src) return;
  const m = mat as unknown as Record<string, number | null>;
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
