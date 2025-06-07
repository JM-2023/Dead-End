import * as THREE from 'three';

/**
 * Final screen pass. The scene is rendered into an HDR buffer, then this pass applies
 * lens effects (chromatic fringing, a blink warp, a fear wobble), grading, vignette,
 * ACES tone mapping and film grain in one full-screen triangle.
 */

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tScene;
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

void main() {
  vec2 c = vUv - 0.5;
  float r2 = dot(c, c);
  // Blink: the image is sucked toward the centre and springs back. Fear: a slow, sick breathing.
  float k = warp * 0.9 + fear * 0.035 * sin(time * 1.9);
  vec2 uv = 0.5 + c * (1.0 - k * r2 * 2.0);
  uv.x += sin(uv.y * 22.0 + time * 2.7) * 0.0018 * fear;
  uv.y += sin(uv.x * 17.0 - time * 2.1) * 0.0012 * fear;
  float ab = (0.0009 + fear * 0.004 + warp * 0.03 + hurt * 0.006) * (0.25 + r2 * 3.5);
  vec2 dir = normalize(c + 1e-5) * ab;
  vec3 col;
  col.r = texture2D(tScene, uv + dir).r;
  col.g = texture2D(tScene, uv).g;
  col.b = texture2D(tScene, uv - dir).b;

  // Grade: drain colour as health and nerve go, push shadows toward a cold green-blue.
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l), col, clamp(1.0 - desat, 0.0, 1.0));
  col *= mix(vec3(0.92, 1.0, 1.06), vec3(1.0), smoothstep(0.0, 0.35, l));
  col = mix(col, col * vec3(1.25, 0.55, 0.5), hurt * 0.6);

  float vig = smoothstep(0.92, 0.18, length(c * vec2(1.0, 0.82)) * (1.0 + fear * 0.45));
  col *= mix(0.18, 1.0, vig);

  col = toSRGB(aces(col));
  float n = hash(vUv * res + fract(time * 13.7) * 91.0) - 0.5;
  col += n * grain * (1.0 - col * 0.5);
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

export class Post {
  private rt: THREE.WebGLRenderTarget;
  private quad: THREE.Mesh;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private mat: THREE.ShaderMaterial;
  readonly params: PostParams = { fear: 0, warp: 0, desat: 0, flash: 0, hurt: 0 };

  constructor(private renderer: THREE.WebGLRenderer) {
    this.rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        tScene: { value: this.rt.texture },
        res: { value: new THREE.Vector2(1, 1) },
        time: { value: 0 },
        exposure: { value: 1.15 },
        fear: { value: 0 },
        warp: { value: 0 },
        grain: { value: 0.06 },
        desat: { value: 0 },
        flash: { value: 0 },
        hurt: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(tri, this.mat);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  /** Size in device pixels; samples = 0 turns multisampling off (low quality). */
  setSize(w: number, h: number, samples: number) {
    this.rt.setSize(w, h);
    if (this.rt.samples !== samples) {
      this.rt.samples = samples;
      this.rt.dispose();
    }
    (this.mat.uniforms.res.value as THREE.Vector2).set(w, h);
  }

  /** `overlay` is drawn over the scene with a fresh depth buffer (the hand and torch in view). */
  render(scene: THREE.Scene, camera: THREE.Camera, time: number, overlay?: THREE.Scene) {
    const u = this.mat.uniforms;
    u.time.value = time % 1000;
    u.fear.value = this.params.fear;
    u.warp.value = this.params.warp;
    u.desat.value = this.params.desat;
    u.flash.value = this.params.flash;
    u.hurt.value = this.params.hurt;
    this.renderer.setRenderTarget(this.rt);
    this.renderer.render(scene, camera);
    if (overlay) {
      const auto = this.renderer.autoClear;
      this.renderer.autoClear = false;
      this.renderer.clearDepth();
      this.renderer.render(overlay, camera);
      this.renderer.autoClear = auto;
    }
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene, this.cam);
  }
}
