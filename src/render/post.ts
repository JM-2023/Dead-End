import * as THREE from 'three';
import { FLOOR_REFLECTION_FRAG } from './floorReflection';

/**
 * The camera. The scene is rendered into an HDR buffer with a depth texture, then:
 *
 * 1. Ambient occlusion (scalable ambient obscurance) is worked out from depth at half
 *    resolution and blurred without bleeding across edges, so corners, contact points and
 *    creases darken the way real ones do.
 * 2. Bright light (bulbs, tubes, a torch lens) blooms through a chain of blurred mips, the
 *    way a real lens scatters it.
 * 3. The hand holding the torch, drawn into its own buffer, goes on top.
 * 4. A last pass applies lens effects (chromatic fringing, a blink warp, a fear wobble),
 *    grading, vignette, ACES tone mapping and film grain.
 */

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// ---------------------------------------------------------------- ambient occlusion

const AO_SAMPLES = 14;

const AO_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tDepth;
uniform mat4 projInv;
uniform vec2 texel;
uniform float radius;
uniform float projScale;
uniform float intensity;
varying vec2 vUv;

vec3 viewPos(vec2 uv) {
  float d = texture2D(tDepth, uv).r;
  vec4 v = projInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return v.xyz / v.w;
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

void main() {
  float d = texture2D(tDepth, vUv).r;
  if (d >= 0.99999) { gl_FragColor = vec4(1.0, 1000.0, 0.0, 1.0); return; }
  vec3 P = viewPos(vUv);
  // Normal from the nearer neighbour on each axis, so it does not smear across edges.
  vec3 pr = viewPos(vUv + vec2(texel.x, 0.0)) - P;
  vec3 pl = P - viewPos(vUv - vec2(texel.x, 0.0));
  vec3 pu = viewPos(vUv + vec2(0.0, texel.y)) - P;
  vec3 pd = P - viewPos(vUv - vec2(0.0, texel.y));
  vec3 n = normalize(cross(abs(pr.z) < abs(pl.z) ? pr : pl, abs(pu.z) < abs(pd.z) ? pu : pd));
  float ssR = min(radius * projScale / -P.z, 90.0);
  float spin = hash(gl_FragCoord.xy) * 6.2831853;
  float r2 = radius * radius;
  float sum = 0.0;
  for (int i = 0; i < ${AO_SAMPLES}; i++) {
    float a = (float(i) + 0.5) / float(${AO_SAMPLES});
    float ang = float(i) * 2.399963 + spin; // golden angle: cover the hemisphere at every radius
    vec2 off = vec2(cos(ang), sin(ang)) * a * ssR * texel;
    vec3 v = viewPos(vUv + off) - P;
    float vv = dot(v, v);
    float vn = dot(v, n);
    float f = max(r2 - vv, 0.0);
    sum += f * f * f * max((vn + P.z * 0.002) / (0.01 + vv), 0.0);
  }
  float ao = max(0.0, 1.0 - sum * intensity * 5.0 / (r2 * r2 * r2 * float(${AO_SAMPLES})));
  // Soften the falloff a touch and keep the linear depth for the edge-aware blur.
  gl_FragColor = vec4(pow(ao, 1.3), -P.z, 0.0, 1.0);
}`;

const BLUR_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tAO;
uniform vec2 dir;
varying vec2 vUv;
void main() {
  vec2 c = texture2D(tAO, vUv).rg;
  float sum = c.r * 0.2;
  float wsum = 0.2;
  for (int i = 1; i <= 4; i++) {
    float g = exp(-float(i * i) / 8.0) * 0.2;
    for (int s = -1; s <= 1; s += 2) {
      vec2 t = texture2D(tAO, vUv + dir * float(i * s)).rg;
      float w = g * max(0.0, 1.0 - abs(t.g - c.g) / (c.g * 0.06 + 0.02));
      sum += t.r * w;
      wsum += w;
    }
  }
  gl_FragColor = vec4(sum / wsum, c.g, 0.0, 1.0);
}`;

// ---------------------------------------------------------------- bloom

const PREFILTER_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tSrc;
uniform vec2 texel;
uniform float threshold;
varying vec2 vUv;
vec3 pick(vec2 uv) {
  vec3 c = texture2D(tSrc, uv).rgb;
  float l = max(c.r, max(c.g, c.b));
  float soft = clamp(l - threshold * 0.6, 0.0, threshold * 0.8);
  soft = soft * soft / (threshold * 3.2 + 1e-4);
  return c * max(soft, l - threshold) / max(l, 1e-4);
}
void main() {
  vec3 c = pick(vUv + texel * vec2(-1.0, -1.0)) + pick(vUv + texel * vec2(1.0, -1.0))
         + pick(vUv + texel * vec2(-1.0, 1.0)) + pick(vUv + texel * vec2(1.0, 1.0));
  gl_FragColor = vec4(min(c * 0.25, vec3(40.0)), 1.0);
}`;

const DOWN_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tSrc;
uniform vec2 texel;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
  c += texture2D(tSrc, vUv + texel * vec2(-1.0, -1.0)).rgb;
  c += texture2D(tSrc, vUv + texel * vec2(1.0, -1.0)).rgb;
  c += texture2D(tSrc, vUv + texel * vec2(-1.0, 1.0)).rgb;
  c += texture2D(tSrc, vUv + texel * vec2(1.0, 1.0)).rgb;
  gl_FragColor = vec4(c / 8.0, 1.0);
}`;

const UP_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tSrc;
uniform vec2 texel;
uniform float weight;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSrc, vUv + texel * vec2(-1.0, 0.0)).rgb * 2.0;
  c += texture2D(tSrc, vUv + texel * vec2(1.0, 0.0)).rgb * 2.0;
  c += texture2D(tSrc, vUv + texel * vec2(0.0, -1.0)).rgb * 2.0;
  c += texture2D(tSrc, vUv + texel * vec2(0.0, 1.0)).rgb * 2.0;
  c += texture2D(tSrc, vUv + texel * vec2(-1.0, -1.0)).rgb;
  c += texture2D(tSrc, vUv + texel * vec2(1.0, -1.0)).rgb;
  c += texture2D(tSrc, vUv + texel * vec2(-1.0, 1.0)).rgb;
  c += texture2D(tSrc, vUv + texel * vec2(1.0, 1.0)).rgb;
  gl_FragColor = vec4(c / 12.0 * weight, 1.0);
}`;

// ---------------------------------------------------------------- final

const FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tScene;
uniform sampler2D tHand;
uniform sampler2D tAO;
uniform sampler2D tBloom;
uniform sampler2D tReflection;
uniform bool photo;
uniform float aoStrength;
uniform float bloomStrength;
uniform vec2 res;
uniform float time;
uniform float exposure;
uniform float fear;
uniform float warp;
uniform float grain;
uniform float desat;
uniform float flash;
uniform float hurt;
varying vec2 vUv;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

vec3 RRTAndODTFit(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 aces(vec3 c) {
  const mat3 IN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 OUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  c *= exposure / 0.6;
  c = OUT * RRTAndODTFit(IN * c);
  return clamp(c, 0.0, 1.0);
}
vec3 toSRGB(vec3 c) {
  return mix(c * 12.92, pow(c, vec3(1.0 / 2.4)) * 1.055 - 0.055, step(0.0031308, c));
}
vec3 sceneAt(vec2 uv) {
  vec4 scene = texture2D(tScene, uv);
  vec3 c = scene.rgb;
  if (photo) {
    // Contact shade matters most where indirect light supplies much of the illumination.
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float occlusion = texture2D(tAO, uv).r;
    c *= mix(1.0, occlusion, aoStrength / (1.0 + 2.5 * luma));
    float water = clamp(1.0 - scene.a, 0.0, 1.0);
    if (water > 0.0) {
      vec4 reflected = texture2D(tReflection, uv);
      c = c * (1.0 - water * reflected.a) + water * reflected.rgb;
    }
  }
  vec4 h = texture2D(tHand, uv);
  // MSAA resolves hand coverage against transparent black, so the edge colour is premultiplied.
  return photo ? c * (1.0 - h.a) + h.rgb : mix(c, h.rgb, clamp(h.a, 0.0, 1.0));
}

void main() {
  vec2 c = vUv - 0.5;
  float r2 = dot(c, c);
  // Blink: the image is sucked toward the centre and springs back. Fear: a slow, sick breathing.
  float k = warp * 0.9 + fear * 0.035 * sin(time * 1.9);
  vec2 uv = 0.5 + c * (1.0 - k * r2 * 2.0);
  uv.x += sin(uv.y * 22.0 + time * 2.7) * 0.0018 * fear;
  uv.y += sin(uv.x * 17.0 - time * 2.1) * 0.0012 * fear;
  float ab = ((photo ? 0.22 / res.x : 0.0007) + fear * 0.004 + warp * 0.03 + hurt * 0.006) * (0.25 + r2 * 3.5);
  vec2 dir = normalize(c + 1e-5) * ab;
  vec3 col;
  col.r = sceneAt(uv + dir).r;
  col.g = sceneAt(uv).g;
  col.b = sceneAt(uv - dir).b;
  col += texture2D(tBloom, uv).rgb * bloomStrength;

  // Grade: drain colour as health and nerve go, push shadows toward a cold blue-grey.
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l), col, clamp(1.0 - desat, 0.0, 1.0));
  col *= mix(vec3(0.93, 0.98, 1.05), vec3(1.0), smoothstep(0.0, 0.35, l));
  col = mix(col, col * vec3(1.25, 0.55, 0.5), hurt * 0.6);

  // Lens falloff: a real lens darkens toward the corners.
  float vig = smoothstep(0.15, 0.95, length(c * vec2(1.0, 0.82)) * (1.0 + fear * 0.45));
  col *= mix(1.0, photo ? 0.62 : 0.16, vig);

  col = toSRGB(aces(col));
  // Sensor noise: stronger in the shadows, the way a camera pushed in the dark looks.
  float n = hash(vUv * res + fract(time * 13.7) * 91.0) - 0.5;
  float n2 = hash(vUv * res * 0.5 + fract(time * 7.3) * 37.0) - 0.5;
  col += (n * 0.8 + n2 * 0.4) * grain * (1.15 - col * 0.8);
  col += flash;
  gl_FragColor = vec4(col, 1.0);
}`;

export interface PostParams {
  fear: number;
  warp: number;
  desat: number;
  flash: number;
  hurt: number;
}

const BLOOM_LEVELS = 5;

function target(w: number, h: number, opts: THREE.RenderTargetOptions = {}): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false, ...opts });
}

function pass(frag: string, uniforms: Record<string, THREE.IUniform>, blending: THREE.Blending = THREE.NoBlending): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false, toneMapped: false, blending });
}

export class Post {
  private rt: THREE.WebGLRenderTarget;
  /** Resolved linear room colour, available while the foreground is being drawn. */
  get roomColour() { return this.rt.texture; }
  private hand: THREE.WebGLRenderTarget;
  private nothing = new THREE.Scene();
  private aoA = target(4, 4);
  private aoB = target(4, 4);
  private reflection = target(1, 1);
  private bloom: THREE.WebGLRenderTarget[] = [];
  private quad: THREE.Mesh;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private mat: THREE.ShaderMaterial;
  private aoMat: THREE.ShaderMaterial;
  private reflectionMat: THREE.ShaderMaterial;
  private blurMat: THREE.ShaderMaterial;
  private preMat: THREE.ShaderMaterial;
  private downMat: THREE.ShaderMaterial;
  private upMat: THREE.ShaderMaterial;
  private projInv = new THREE.Matrix4();
  private clear = new THREE.Color();
  /** Photoreal passes and lens settings. */
  effects = true;
  readonly params: PostParams = { fear: 0, warp: 0, desat: 0, flash: 0, hurt: 0 };

  constructor(private renderer: THREE.WebGLRenderer) {
    this.rt = target(4, 4, { samples: 4, depthBuffer: true, depthTexture: new THREE.DepthTexture(4, 4) });
    this.hand = target(4, 4, { samples: 4, depthBuffer: true });
    for (let i = 0; i < BLOOM_LEVELS; i++) this.bloom.push(target(4, 4));
    this.aoMat = pass(AO_FRAG, {
      tDepth: { value: this.rt.depthTexture },
      projInv: { value: this.projInv },
      texel: { value: new THREE.Vector2() },
      radius: { value: 0.45 },
      projScale: { value: 1 },
      intensity: { value: 0.9 },
    });
    this.blurMat = pass(BLUR_FRAG, { tAO: { value: null }, dir: { value: new THREE.Vector2() } });
    this.reflectionMat = pass(FLOOR_REFLECTION_FRAG, {
      tScene: { value: this.rt.texture },
      tDepth: { value: this.rt.depthTexture },
      proj: { value: null },
      projInv: { value: this.projInv },
      floorNormal: { value: new THREE.Vector3() },
    });
    this.preMat = pass(PREFILTER_FRAG, { tSrc: { value: this.rt.texture }, texel: { value: new THREE.Vector2() }, threshold: { value: 1.6 } });
    this.downMat = pass(DOWN_FRAG, { tSrc: { value: null }, texel: { value: new THREE.Vector2() } });
    this.upMat = pass(UP_FRAG, { tSrc: { value: null }, texel: { value: new THREE.Vector2() }, weight: { value: 1 } }, THREE.AdditiveBlending);
    this.mat = pass(FRAG, {
      tScene: { value: this.rt.texture },
      tHand: { value: this.hand.texture },
      tAO: { value: this.aoB.texture },
      tBloom: { value: this.bloom[0].texture },
      tReflection: { value: this.reflection.texture },
      photo: { value: false },
      aoStrength: { value: 0.85 },
      bloomStrength: { value: 0.07 },
      res: { value: new THREE.Vector2(1, 1) },
      time: { value: 0 },
      exposure: { value: 1.15 },
      fear: { value: 0 },
      warp: { value: 0 },
      grain: { value: 0.055 },
      desat: { value: 0 },
      flash: { value: 0 },
      hurt: { value: 0 },
    });
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(tri, this.mat);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  /** Size in device pixels; samples = 0 turns multisampling off (low quality). */
  setSize(w: number, h: number, samples: number) {
    for (const t of [this.rt, this.hand]) {
      t.setSize(w, h);
      if (t.samples !== samples) {
        t.samples = samples;
        t.dispose();
      }
    }
    const aw = Math.max(1, Math.floor(w / 2));
    const ah = Math.max(1, Math.floor(h / 2));
    this.aoA.setSize(aw, ah);
    this.aoB.setSize(aw, ah);
    this.reflection.setSize(this.effects ? aw : 1, this.effects ? ah : 1);
    let bw = w;
    let bh = h;
    for (const b of this.bloom) {
      bw = Math.max(1, Math.floor(bw / 2));
      bh = Math.max(1, Math.floor(bh / 2));
      b.setSize(bw, bh);
    }
    (this.mat.uniforms.res.value as THREE.Vector2).set(w, h);
  }

  private draw(mat: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.scene, this.cam);
  }

  /** `overlay` is drawn over the scene with its own depth (the hand and torch in view). */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, time: number, overlay?: THREE.Scene) {
    const r = this.renderer;
    const u = this.mat.uniforms;
    u.time.value = time % 1000;
    u.fear.value = this.params.fear;
    u.warp.value = this.params.warp;
    u.desat.value = this.params.desat;
    u.flash.value = this.params.flash;
    u.hurt.value = this.params.hurt;

    r.setRenderTarget(this.rt);
    r.render(scene, camera);

    // The hand, into its own buffer with a transparent background.
    r.getClearColor(this.clear);
    const alpha = r.getClearAlpha();
    r.setRenderTarget(this.hand);
    r.setClearColor(0x000000, 0);
    r.clear();
    // Always render something: a multisampled target only shows what was cleared once a render
    // resolves it, so with no hand (dead, title) the last hand would otherwise stay on screen.
    // Foreground lamps reuse the world's freshly rendered depth maps, including prop shadows.
    const updateShadows = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;
    try {
      r.render(overlay ?? this.nothing, camera);
    } finally {
      r.shadowMap.autoUpdate = updateShadows;
    }
    r.setClearColor(this.clear, alpha);

    u.photo.value = this.effects;
    u.grain.value = this.effects ? 0.018 : 0.055;
    u.bloomStrength.value = this.effects ? 0.07 : 0;
    if (this.effects) {
      // Ambient occlusion from depth, then an edge-aware blur both ways.
      const aw = this.aoA.width;
      const ah = this.aoA.height;
      this.projInv.copy(camera.projectionMatrixInverse);
      this.reflectionMat.uniforms.proj.value = camera.projectionMatrix;
      (this.reflectionMat.uniforms.floorNormal.value as THREE.Vector3).setFromMatrixColumn(camera.matrixWorldInverse, 1).normalize();
      this.draw(this.reflectionMat, this.reflection);
      (this.aoMat.uniforms.texel.value as THREE.Vector2).set(1 / aw, 1 / ah);
      this.aoMat.uniforms.projScale.value = ah / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
      this.draw(this.aoMat, this.aoA);
      this.blurMat.uniforms.tAO.value = this.aoA.texture;
      (this.blurMat.uniforms.dir.value as THREE.Vector2).set(1.5 / aw, 0);
      this.draw(this.blurMat, this.aoB);
      this.blurMat.uniforms.tAO.value = this.aoB.texture;
      (this.blurMat.uniforms.dir.value as THREE.Vector2).set(0, 1.5 / ah);
      this.draw(this.blurMat, this.aoA);
      this.blurMat.uniforms.tAO.value = this.aoA.texture;
      (this.blurMat.uniforms.dir.value as THREE.Vector2).set(1.5 / aw, 1.5 / ah).multiplyScalar(0.7);
      this.draw(this.blurMat, this.aoB);

      // Bloom: keep only the bright light, blur it down a mip chain and back up.
      (this.preMat.uniforms.texel.value as THREE.Vector2).set(1 / this.rt.width, 1 / this.rt.height);
      this.draw(this.preMat, this.bloom[0]);
      for (let i = 1; i < BLOOM_LEVELS; i++) {
        const src = this.bloom[i - 1];
        this.downMat.uniforms.tSrc.value = src.texture;
        (this.downMat.uniforms.texel.value as THREE.Vector2).set(1 / src.width, 1 / src.height);
        this.draw(this.downMat, this.bloom[i]);
      }
      for (let i = BLOOM_LEVELS - 1; i > 0; i--) {
        const src = this.bloom[i];
        this.upMat.uniforms.tSrc.value = src.texture;
        (this.upMat.uniforms.texel.value as THREE.Vector2).set(1 / src.width, 1 / src.height);
        this.upMat.uniforms.weight.value = 1;
        const auto = r.autoClear;
        r.autoClear = false;
        this.draw(this.upMat, this.bloom[i - 1]);
        r.autoClear = auto;
      }
    }

    this.draw(this.mat, null);
  }
}
