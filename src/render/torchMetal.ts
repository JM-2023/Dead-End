import * as THREE from 'three';
import { applyFixtureLights } from './fixtureLight';

const radius = 0.0165;
const smooth = THREE.MathUtils.smoothstep;
const clamp = THREE.MathUtils.clamp;

/** Axial position in metres and radius in grip radii, from the rubber tail switch to the lens. */
const profile = [
  [-0.0980, 0.001], [-0.0980, 0.52], [-0.0972, 0.58], [-0.0972, 0.65],
  [-0.0994, 0.68], [-0.1000, 0.74], [-0.1000, 0.94], [-0.0994, 1.01], [-0.0985, 1.045],
  [-0.0940, 1.045], [-0.0935, 1.01], [-0.0925, 1.01], [-0.0920, 1.045],
  [-0.0830, 1.045], [-0.0818, 1.02], [-0.0812, 0.94], [-0.0799, 0.94],
  [-0.0792, 1.00], [-0.0750, 1.00], [-0.0738, 0.98], [0.0370, 0.98],
  [0.0383, 1.02], [0.0440, 1.02], [0.0446, 0.94], [0.0462, 0.94], [0.0470, 1.05],
  [0.0510, 1.05], [0.0580, 1.25], [0.0595, 1.25], [0.0600, 1.16], [0.0617, 1.16],
  [0.0622, 1.32], [0.0650, 1.40], [0.0656, 1.27], [0.0675, 1.27], [0.0681, 1.45],
  [0.0730, 1.55], [0.0780, 1.60], [0.0790, 1.55], [0.0800, 1.55], [0.0807, 1.62],
  [0.0874, 1.62], [0.0885, 1.57], [0.0890, 1.44], [0.0878, 1.35], [0.086, 0.001],
];

/** Use physical distance down the turned profile for UVs. The end faces have radial UVs in V. */
function housingGeometry() {
  const path = profile.map(([z, r]) => new THREE.Vector2(radius * r, z));
  const distances = [0];
  for (let i = 1; i < path.length; i++) distances.push(distances[i - 1] + path[i].distanceTo(path[i - 1]));
  const total = distances[distances.length - 1];
  const geometry = new THREE.LatheGeometry(path, 72);
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setY(i, distances[i % path.length] / total);
  geometry.rotateX(-Math.PI / 2);
  geometry.computeTangents();
  return { geometry, distances, total };
}

function texture(data: Uint8Array, w: number, h: number, srgb = false) {
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Cut the grip and bake its slopes in metres. Colour, roughness and exposed alloy use the same wear mask. */
function machinedHousing() {
  const { geometry, distances, total } = housingGeometry();
  const w = 384, h = 768;
  const colour = new Uint8Array(w * h * 4);
  const finish = new Uint8Array(w * h * 4);
  const normals = new Uint8Array(w * h * 4);
  const height = new Float32Array(w * h);
  const radii = new Float32Array(h);
  let segment = 0;
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) * total / h;
    while (segment < distances.length - 2 && distances[segment + 1] < v) segment++;
    const fraction = (v - distances[segment]) / (distances[segment + 1] - distances[segment]);
    const z = THREE.MathUtils.lerp(profile[segment][0], profile[segment + 1][0], fraction);
    const r = THREE.MathUtils.lerp(profile[segment][1], profile[segment + 1][1], fraction);
    radii[y] = Math.max(0.0015, r * radius);
    const grip = smooth(z, -0.074, -0.072) * (1 - smooth(z, 0.0355, 0.037));
    const rubber = segment <= 2;
    const rim = Math.max(1 - smooth(Math.abs(z + 0.09955), 0.00026, 0.0012),
                         1 - smooth(Math.abs(z - 0.08855), 0.00025, 0.00095));
    const groove = (r < 0.96 && z > -0.095) || (z > 0.060 && z < 0.069 && r < 1.29);
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const angle = u * 2 * Math.PI;
      const grain = (Math.imul(x + 37, 73856093) ^ Math.imul(y + 71, 19349663)) >>> 0;
      const grit = ((grain ^ (grain >>> 16)) & 255) / 255;
      // Two V cutters travelling in opposite directions leave small, flat diamond lands.
      const a = Math.abs(((u * 28 + v / 0.0042) % 1) * 2 - 1);
      const b = Math.abs(THREE.MathUtils.euclideanModulo(u * 28 - v / 0.0042, 1) * 2 - 1);
      const flank = clamp((Math.min(a, b) - 0.06) / 0.67, 0, 1);
      const land = THREE.MathUtils.lerp(flank, flank * flank * (3 - 2 * flank), 0.30);
      const lathe = Math.sin(v * 46500 + 0.18 * Math.sin(angle * 3));
      const abrasion = 0.5 + 0.27 * Math.sin(angle * 7 + 0.7 * Math.sin(angle * 3) + z * 115) + 0.23 * Math.sin(angle * 17 - z * 244);
      const bare = rubber ? 0 : clamp(rim * smooth(abrasion + grit * 0.12, 0.23, 0.85)
        + grip * smooth(land * abrasion, 0.73, 0.97) * 0.40, 0, 1);
      const crown = grip * land;
      height[y * w + x] = grip * (land - 0.5) * 0.00046 + (rubber ? 0.000014 : 0.000002) * grit;
      const body = rubber ? 37 + 6 * grit : (groove ? 34 : 59) + 15 * crown + 3 * lathe + 5 * grit;
      const k = (y * w + x) * 4;
      colour[k] = body + (211 - body) * bare;
      colour[k + 1] = body + (rubber ? 0 : 2) + (211 - body) * bare;
      colour[k + 2] = body + (rubber ? 0 : 4) + (211 - body) * bare;
      colour[k + 3] = 255;
      const rough = rubber ? 0.81 : (groove ? 0.55 : 0.36) + grip * (0.16 - land * 0.10) + grit * 0.044;
      finish[k] = 255;
      finish[k + 1] = 255 * THREE.MathUtils.lerp(rough, 0.27 + 0.035 * lathe, bare);
      finish[k + 2] = 255 * (rubber ? 0.0 : 0.63 + 0.37 * bare);
      // Turning leaves directional tool marks on the collars, interrupted where the alloy is scuffed.
      finish[k + 3] = rubber ? 0 : 255 * (1 - grip) * (1 - 0.45 * bare);
    }
  }
  for (let y = 0; y < h; y++) {
    const arc = 2 * Math.PI * radii[y] / w;
    for (let x = 0; x < w; x++) {
      const dx = (height[y * w + (x + 1) % w] - height[y * w + (x + w - 1) % w]) / (2 * arc);
      const dy = (height[Math.min(h - 1, y + 1) * w + x] - height[Math.max(0, y - 1) * w + x]) / (2 * total / h);
      const nz = 1 / Math.hypot(dx, dy, 1);
      const k = (y * w + x) * 4;
      normals[k] = 127.5 * (1 - dx * nz);
      normals[k + 1] = 127.5 * (1 - dy * nz);
      normals[k + 2] = 127.5 * (1 + nz);
      normals[k + 3] = 255;
    }
  }
  const coating = texture(finish, w, h);
  const material = new THREE.MeshPhysicalMaterial({
    map: texture(colour, w, h, true), normalMap: texture(normals, w, h),
    metalnessMap: coating, roughnessMap: coating, metalness: 1, roughness: 1,
    anisotropy: 0.44, anisotropyRotation: Math.PI / 2,
  });
  material.onBeforeCompile = shadeMetal;
  return { geometry, material };
}

function shadeMetal(shader: THREE.WebGLProgramParametersWithUniforms) {
  applyFixtureLights(shader);
  const physical = THREE.ShaderChunk.lights_physical_fragment.replace(
    'vec2 anisotropyV = anisotropyVector;', 'vec2 anisotropyV = anisotropyVector * texelRoughness.a;',
  );
  shader.fragmentShader = shader.fragmentShader.replace('#include <lights_physical_fragment>', physical);
}

let housing: ReturnType<typeof machinedHousing> | undefined;
/** Share the machined geometry and texture data between the held and dropped torch. */
export function photorealTorch() {
  return housing ??= machinedHousing();
}

/** The foreground is drawn after the room. Its bare metal can reflect the lit room in front of the eye. */
export function heldMetal(room: THREE.Texture, projection: THREE.Vector2) {
  const mat = photorealTorch().material.clone();
  mat.customProgramCacheKey = () => 'held-aluminium';
  mat.onBeforeCompile = shader => {
    shadeMetal(shader);
    shader.uniforms.roomColour = { value: room };
    shader.uniforms.cameraScale = { value: projection };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D roomColour; uniform vec2 cameraScale;')
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        vec3 ray = reflect(-geometryViewDir, geometryNormal);
        if (ray.z < -0.05) {
          vec2 uv = 0.5 - 0.5 * cameraScale * ray.xy / ray.z;
          vec2 edge = min(uv, 1.0 - uv);
          float visible = smoothstep(0.0, 0.09, min(edge.x, edge.y));
          if (visible > 0.0) {
            vec2 cone = cameraScale * (0.05 * material.roughness * material.roughness);
            vec3 light = texture2D(roomColour, uv).rgb * 2.0;
            light += texture2D(roomColour, uv + cone).rgb + texture2D(roomColour, uv - cone).rgb;
            light += texture2D(roomColour, uv + vec2(cone.x,-cone.y)).rgb + texture2D(roomColour, uv - vec2(cone.x,-cone.y)).rgb;
            // Direct highlights already include the luminous tubes and bulbs.
            radiance += min(light / 6.0, vec3(1.5)) * visible;
          }
        }`);
  };
  return mat;
}
