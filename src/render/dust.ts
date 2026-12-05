import * as THREE from 'three';

/**
 * Dust hanging in the air. The motes live in a box that wraps around the camera and are only
 * visible where the flashlight cone catches them, which makes the beam feel solid.
 */

const VERT = /* glsl */ `
attribute float seed;
uniform vec3 camPos;
uniform float box;
uniform float time;
uniform vec3 lPos;
uniform vec3 lDir;
uniform float power;
uniform float pxScale;
uniform float maxSize;
varying float vA;
void main() {
  vec3 p = position + vec3(sin(time * 0.13 + seed * 6.28) * 0.35, -time * 0.025 * (0.4 + seed), cos(time * 0.11 + seed * 3.1) * 0.35);
  p = mod(p - camPos + box * 0.5, box) - box * 0.5 + camPos;
  vec3 d = p - lPos;
  float dist = length(d);
  float cone = smoothstep(0.88, 0.975, dot(d / max(dist, 0.001), lDir));
  float fall = 1.0 / (1.0 + dist * dist * 0.06);
  vA = cone * fall * power * (0.35 + 0.65 * seed) * smoothstep(0.25, 0.8, dist);
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = min(maxSize, pxScale * (0.5 + seed) / max(-mv.z, 0.1));
}`;

const FRAG = /* glsl */ `
varying float vA;
void main() {
  float r = length(gl_PointCoord - 0.5);
  float a = (1.0 - smoothstep(0.0, 0.5, r)) * vA;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vec3(1.0, 0.93, 0.82) * a * 1.6, a);
}`;

export class Dust {
  readonly points: THREE.Points;
  private mat: THREE.ShaderMaterial;

  constructor(count = 1600, box = 12) {
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = Math.random() * box;
      pos[i * 3 + 1] = Math.random() * box;
      pos[i * 3 + 2] = Math.random() * box;
      seed[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        camPos: { value: new THREE.Vector3() },
        box: { value: box },
        time: { value: 0 },
        lPos: { value: new THREE.Vector3() },
        lDir: { value: new THREE.Vector3(0, 0, -1) },
        power: { value: 1 },
        pxScale: { value: 40 },
        maxSize: { value: 1024 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  update(cam: THREE.Camera, lightPos: THREE.Vector3, lightDir: THREE.Vector3, power: number, t: number, viewportH: number, photo = false) {
    const u = this.mat.uniforms;
    (u.camPos.value as THREE.Vector3).copy(cam.position);
    (u.lPos.value as THREE.Vector3).copy(lightPos);
    (u.lDir.value as THREE.Vector3).copy(lightDir);
    u.power.value = power * (photo ? 0.3 : 1);
    u.time.value = t % 1000;
    u.pxScale.value = viewportH * (photo ? 0.006 : 0.022);
    u.maxSize.value = photo ? Math.max(2, viewportH * 0.004) : 1024;
  }
}
