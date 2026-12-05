import * as THREE from 'three';
import { applyFixtureLights } from './fixtureLight';
import { noise3 } from './sdf';

const smooth = THREE.MathUtils.smoothstep;
const gaussian = (x: number) => Math.exp(-x * x);

/** Local frames for the nail plate and the skin folds over the last joint. */
function digit(tip: THREE.Vector3, joint: THREE.Vector3, outward: THREE.Vector3, width: number, length: number, radius: number) {
  const along = joint.clone().sub(tip).normalize();
  const normal = outward.addScaledVector(along, -outward.dot(along)).normalize();
  const across = new THREE.Vector3().crossVectors(along, normal);
  return { tip, joint, normal, along, across, width, length, radius };
}

export function photoHandGeometry(base: THREE.BufferGeometry, gripRadius: number, fingers: [number, number][]) {
  const digits = [digit(new THREE.Vector3(0.0002, gripRadius + 0.007, 0.010),
    new THREE.Vector3(0.012, gripRadius + 0.006, 0.032), new THREE.Vector3(-0.60, 0.74, 0.30), 0.0051, 0.0067, 0.0085)];
  for (const [z, reach] of fingers) {
    const r = z > 0.05 ? 0.0072 : 0.0082;
    const onFinger = (bend: number) => {
      const a = THREE.MathUtils.degToRad(-30 - bend * reach);
      return new THREE.Vector3(Math.cos(a) * (gripRadius + r), Math.sin(a) * (gripRadius + r), z + 0.0018);
    };
    const tip = onFinger(138);
    digits.push(digit(tip, onFinger(96), new THREE.Vector3(tip.x, tip.y, 0), r * 0.70, r * 0.89, r * 0.85));
  }
  // Reuse topology. Positions, vertex colour and normals belong to the Photoreal mesh.
  const geometry = new THREE.BufferGeometry();
  const positions = base.getAttribute('position').clone() as THREE.BufferAttribute;
  const normals = base.getAttribute('normal');
  const colours = base.getAttribute('color').clone() as THREE.BufferAttribute;
  const regions = base.getAttribute('skinIndex');
  const nailUV = new Float32Array(positions.count * 4);
  const foldUV = new Float32Array(positions.count * 4);
  const region = new Float32Array(positions.count * 2);
  const p = new THREE.Vector3();
  const delta = new THREE.Vector3();
  for (let i = 0; i < positions.count; i++) {
    if (regions.getX(i) !== 0) continue; // the sleeve shares this mesh
    p.fromBufferAttribute(positions, i);
    let finger = digits[0];
    let nearest = Infinity;
    for (const d of digits) {
      const dist = Math.min(p.distanceToSquared(d.tip), p.distanceToSquared(d.joint) * 1.05);
      if (dist < nearest) { nearest = dist; finger = d; }
    }
    const { tip, joint, normal, across, along, width, length, radius } = finger;
    delta.copy(p).sub(tip);
    const lateralTip = delta.dot(across);
    const axialTip = delta.dot(along);
    const u = lateralTip / width;
    const v = axialTip / length;
    const height = delta.dot(normal);
    const dorsal = smooth(height / radius, 0.30, 0.68);
    const nailDistance = Math.pow(Math.abs(u), 3) + Math.pow(Math.abs(v), 3);
    const nail = dorsal * (1 - smooth(nailDistance, 0.65, 1.3));
    // Flatten the dorsal pad under the plate and slightly widen the contact area at the tip.
    const arch = 0.94 - 0.16 * Math.min(1, u * u) - 0.15 * Math.min(1, v * v);
    const plateOffset = THREE.MathUtils.clamp(radius * arch - height, -0.001, 0.001) * nail * 0.35;
    delta.copy(p).sub(joint);
    const side = delta.dot(across);
    const axial = delta.dot(along);
    const knuckle = Math.exp(-((side / (width * 1.55)) ** 2 + (axial / (length * 1.10)) ** 2));
    const outerJoint = smooth(delta.dot(normal) / radius, 0.1, 0.76);
    const prominence = knuckle * outerJoint;
    const thumb = finger === digits[0];
    const tendon = thumb
      ? Math.exp(-(((side - 0.0015) / 0.003) ** 2)) * smooth(axial, 0.003, 0.012) * (1 - smooth(axial, 0.035, 0.050)) * outerJoint
      : 0;
    const offset = plateOffset + prominence * 0.0017 + tendon * 0.00095;
    // Pressure spreads the fingertip pad laterally and flattens the last few millimetres.
    // Preserve the rounded transition on the side that does not bear against the grip.
    const fingertip = (1 - smooth(Math.hypot(lateralTip, height), radius * 1.2, radius * 2)) *
      smooth(-axialTip, -0.002, radius * 0.9) * (1 - smooth(-axialTip, radius * 1.5, radius * 3));
    const pad = thumb ? fingertip * 0.25 : fingertip;
    const compression = pad * Math.max(0, -axialTip - radius * 0.16) * 0.45;
    const spread = pad * lateralTip * 0.27;
    const flatten = pad * height * 0.22;

    // The hollow between the thumb tendons ends at the bony prominence on the wrist.
    const z = p.z - 0.048;
    const saddle = (p.x - 0.016 - z * 0.45) * 0.89 + (p.y - 0.023 + z * 0.70) * 0.45;
    const dorsalHand = smooth(normals.getY(i) * 0.84 - normals.getX(i) * 0.55, 0.08, 0.68) *
      smooth(z, -0.006, 0.013) * (1 - smooth(z, 0.070, 0.090));
    const cord = gaussian((saddle + 0.0041 + z * 0.06) / 0.0038);
    const hollow = gaussian((saddle - 0.002) / 0.0058) * gaussian((z - 0.013) / 0.015);
    const wristBone = gaussian((saddle - 0.004) / 0.007) * gaussian((z - 0.035) / 0.010);
    const vein = gaussian((saddle - 0.007 - 0.0025 * Math.sin(z * 69 + 0.25)) / 0.0024) * dorsalHand;
    const relief = (0.0023 * cord - 0.0024 * hollow + 0.0020 * wristBone) * dorsalHand + 0.0008 * vein;
    p.addScaledVector(normal, offset - flatten).addScaledVector(along, compression).addScaledVector(across, spread);
    positions.setXYZ(i, p.x - 0.48 * relief, p.y + 0.84 * relief, p.z + 0.24 * relief);
    const flush = Math.exp(-nearest / (radius * radius * 4)) * (1 - nail * 0.65);
    const pigment = noise3(p.x * 115 + 8, p.y * 115, p.z * 115) * 0.045 + noise3(p.x * 43, p.y * 43, p.z * 43) * 0.070;
    const contact = 1 - smooth(Math.hypot(p.x, p.y) - gripRadius, 0.0015, 0.009);
    const spreadPressure = pad * smooth(-axialTip / radius, 0.35, 1) + contact * 0.75;
    const blood = flush * 0.60 + prominence * 0.52 + fingertip * 0.25;
    // Thin skin over a knuckle reddens. Compressed pulp blanches. Crossing the thumb
    // saddle into the wrist reveals cooler, less vascular skin over the raised tendons.
    colours.setXYZ(i, colours.getX(i) * (0.91 + pigment + blood * 0.14 - vein * 0.13 - dorsalHand * 0.045),
      colours.getY(i) * (0.99 + pigment - blood * 0.23 + spreadPressure * 0.11 + vein * 0.015),
      colours.getZ(i) * (1.01 + pigment - blood * 0.095 + spreadPressure * 0.10 + dorsalHand * 0.095));
    nailUV.set([u, v, dorsal * (1 - smooth(nailDistance, 2.0, 5.0)), 1], i * 4);
    foldUV.set([side, axial, outerJoint * (1 - smooth(Math.abs(side), width * 0.55, width * 1.65)) * (1 - smooth(Math.abs(axial), 0.007, 0.016)), flush], i * 4);
    region.set([pad, dorsalHand], i * 2);
  }
  geometry.setIndex(base.index);
  geometry.setAttribute('position', positions);
  geometry.setAttribute('color', colours);
  geometry.setAttribute('nailUV', new THREE.BufferAttribute(nailUV, 4));
  geometry.setAttribute('foldUV', new THREE.BufferAttribute(foldUV, 4));
  geometry.setAttribute('handRegion', new THREE.BufferAttribute(region, 2));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/** A tile of shallow intersecting skin furrows, filtered with mipmaps at screen distance. */
function skinGrain() {
  const size = 128;
  const cells = 13;
  const seeds = Array.from({ length: cells * cells }, (_, i) => [
    0.50 + noise3(i * 5, 4, 8) * 0.42, 0.50 + noise3(i * 11, 8, 4) * 0.42,
  ]);
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size * cells, v = y / size * cells;
    let first = 4, second = 4;
    for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      const a = Math.floor(u) + k, b = Math.floor(v) + j;
      const point = seeds[((b + cells) % cells) * cells + (a + cells) % cells];
      const sq = (u - a - point[0]) ** 2 + (v - b - point[1]) ** 2;
      if (sq < first) { second = first; first = sq; }
      else if (sq < second) second = sq;
    }
    const furrow = 1 - smooth(Math.sqrt(second) - Math.sqrt(first), 0.005, 0.16);
    const pore = 1 - smooth(first, 0.003, 0.036);
    data[y * size + x] = Math.round(255 * (0.86 - furrow * 0.47 - pore * 0.32));
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RedFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

const SKIN_DETAIL = /* glsl */ `
  vec2 cut = vNail.xy;
  cut.x *= 1.0 + 0.15 * smoothstep(0.0, 0.9, -cut.y);
  cut.y += 0.08 * cut.x * cut.x;
  float superellipse = pow(abs(cut.x), 2.5) + pow(abs(cut.y), 2.5);
  float aa = clamp(fwidth(superellipse), 0.10, 0.50);
  float plate = vNail.z * (1.0 - smoothstep(0.78 - aa, 1.07 + aa, superellipse));
  float rim = vNail.z * (1.0 - smoothstep(0.04, 0.42 + aa, abs(superellipse - 1.04)));
  float edge = 1.0 - smoothstep(-0.81, -0.67, cut.y - 0.13 * cut.x * cut.x);
  vec2 grainUV = vec2(dot(vHandPos, vec3(0.88, 0.46, 0.1)) * 59.0, dot(vHandPos, vec3(-0.33, 0.35, 0.88)) * 39.0);
  float grain = texture2D(skinGrain, grainUV).r;
  float creaseAxis = vFold.y + vFold.x * vFold.x * 23.0 + vFold.x * 0.10;
  float fold = exp(-pow2((creaseAxis + 0.0019) / 0.00068))
             + 0.65 * exp(-pow2((creaseAxis - 0.0012) / 0.00061))
             + 0.36 * exp(-pow2((creaseAxis - 0.0038) / 0.00060));
  fold *= vFold.z * (1.0 - plate) * (1.0 - smoothstep(0.0007, 0.0022, fwidth(creaseAxis)));
  // A shallow oblique compression fold forms where the wrist turns to wrap the grip.
  float wristAxis = vHandPos.z - 0.079 - 0.75 * (vHandPos.x - 0.028) + 0.32 * (vHandPos.y - 0.005);
  fold += 0.46 * exp(-pow2(wristAxis / 0.0014)) * vRegion.y;
  diffuseColor.rgb *= 1.0 - fold * 0.20 - rim * 0.035;
  diffuseColor.rgb *= 1.0 + (grain - 0.70) * 0.13 * vNail.w * (1.0 - plate);
  vec3 nailColour = diffuseColor.rgb * vec3(1.03, 0.97, 1.0) + vec3(0.008, 0.006, 0.006);
  diffuseColor.rgb = mix(diffuseColor.rgb, mix(nailColour, nailColour * 1.25 + vec3(0.016), edge), plate);
`;

export function handSkinMaterial() {
  const mat = new THREE.MeshPhysicalMaterial({ vertexColors: true, color: 0xd6d7d5, roughness: 0.59, ior: 1.39 });
  let grain: THREE.Texture | undefined;
  mat.customProgramCacheKey = () => 'photo-hand-skin';
  mat.onBeforeCompile = shader => {
    applyFixtureLights(shader);
    shader.uniforms.skinGrain = { value: grain ??= skinGrain() };
    const vars = 'varying vec4 vNail, vFold; varying vec3 vHandPos; varying vec2 vRegion;';
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${vars}\nattribute vec4 nailUV, foldUV; attribute vec2 handRegion;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vNail = nailUV; vFold = foldUV; vHandPos = position; vRegion = handRegion;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${vars}\nuniform sampler2D skinGrain;`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${SKIN_DETAIL}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        float skinRough = 0.52 + 0.20 * (1.0 - grain) + 0.13 * vRegion.x + 0.07 * vRegion.y + 0.10 * fold;
        roughnessFactor = mix(0.91, mix(skinRough, 0.40, plate), vNail.w);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        float h = vNail.w * ((grain - 0.70) * 0.00013 * (1.0 - plate) - fold * 0.00037 - rim * 0.000045);
        vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
        vec3 rx = cross(sy, normal), ry = cross(normal, sx);
        float det = dot(sx, rx);
        normal = normalize(max(abs(det), 1e-12) * normal - sign(det) * (rx * dFdx(h) + ry * dFdy(h)));`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        float gripProximity = (1.0 - smoothstep(0.017, 0.030, length(vHandPos.xy))) * (1.0 - smoothstep(0.078, 0.091, abs(vHandPos.z)));
        reflectedLight.indirectDiffuse *= 1.0 - 0.48 * gripProximity;`)
      .replaceAll('RE_Direct( directLight,', `
        {
          // Broaden the diffuse terminator, especially in red light on the thin fingertips.
          float cosine = dot(geometryNormal, directLight.direction);
          vec3 width = vec3(0.29, 0.13, 0.065) * (0.40 + 0.60 * vFold.w);
          vec3 scatter = max(vec3(cosine) + width, 0.0) / ((1.0 + width) * (1.0 + width));
          reflectedLight.directDiffuse += (scatter - max(cosine, 0.0)) * directLight.color *
            material.diffuseContribution * RECIPROCAL_PI * 0.64 * vNail.w * (1.0 - plate);
        }
        RE_Direct( directLight,`);
  };
  return mat;
}
