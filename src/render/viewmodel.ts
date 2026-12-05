import * as THREE from 'three';
import { ellipsoid, meshSDF, noise3, roundCone, type Prim, type V3 } from './sdf';
import { handSkinMaterial, photoHandGeometry } from './handSkin';
import { heldMetal, photorealTorch } from './torchMetal';
import { GripShadows } from './gripShadows';

/**
 * The player's own hand holding the flashlight, as seen at the bottom right of the screen.
 *
 * It lives in its own little scene that is drawn after the world with a cleared depth buffer,
 * so it never pokes into walls. It is not lit by the flashlight (the light starts behind it);
 * instead it picks up light bouncing back from wherever the beam lands, which is what really
 * lights your hand when you hold a torch.
 */

const VERT = /* glsl */ `
attribute vec3 color;
varying vec3 vN;
varying vec3 vV;
varying vec3 vC;
uniform vec3 base;
uniform float useColor;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = -mv.xyz;
  vC = useColor > 0.5 ? color : base;
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
varying vec3 vN;
varying vec3 vV;
varying vec3 vC;
uniform float bounce;
uniform float ambient;
uniform float spec;
uniform float shine;
void main() {
  vec3 n = normalize(vN);
  vec3 v = normalize(vV);
  // Light comes back from the lit area ahead (view-space -z), plus a little from the lamps above.
  vec3 L = normalize(vec3(-0.15, 0.25, -1.0));
  float wrap = clamp(dot(n, L) * 0.5 + 0.5, 0.0, 1.0);
  wrap = wrap * wrap * 0.8 + 0.2; // light scattered off the walls around the spot reaches every side a little
  float top = (clamp(n.y, 0.0, 1.0) * 0.6 + 0.4) * ambient;
  vec3 h = normalize(L + v);
  float s = pow(clamp(dot(n, h), 0.0, 1.0), shine) * spec;
  vec3 col = vC * (wrap * bounce + top) + vec3(s * bounce);
  gl_FragColor = vec4(col, 1.0);
}`;

function vmMaterial(base: number | null, spec: number, shine: number, bounce: { value: number }, ambient: { value: number }) {
  return new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: {
      bounce,
      ambient,
      base: { value: new THREE.Color(base ?? 0xffffff) },
      useColor: { value: base === null ? 1 : 0 },
      spec: { value: spec },
      shine: { value: shine },
    },
  });
}

const fingers: [number, number][] = [[0.004, 1], [0.023, 1], [0.041, 0.92], [0.057, 0.78]];

/** Hand and sleeve sculpted around a torch whose axis runs along z (head toward -z), radius R. */
function sculptHand(R: number): THREE.BufferGeometry {
  const prims: Prim[] = [];
  const HAND = 0;
  const SLEEVE = 1;
  const ring = (a: number, z: number, out = R + 0.0085): V3 => [Math.cos(a) * out, Math.sin(a) * out, z];
  const deg = Math.PI / 180;
  // Palm on the right of the grip, fingers wrapped underneath and around to the left.
  prims.push(ellipsoid([0.026, -0.016, 0.03], [0.015, 0.03, 0.044], HAND, 0.012, [0, 0, 0.5]));
  for (const [z, len] of fingers) {
    const angles = [-30, -80, -130, -175].map((a, i) => (i === 0 ? a : -30 + (a + 30) * len));
    const r = z > 0.05 ? 0.0072 : 0.0082;
    for (let i = 0; i < angles.length - 1; i++) {
      const a = ring(angles[i] * deg, z, R + r);
      const b = ring(angles[i + 1] * deg, z + 0.002, R + r);
      prims.push(roundCone(a, b, r * (1 - i * 0.06), r * (1 - (i + 1) * 0.06), HAND, 0.004));
    }
    // A knuckle bump where each finger leaves the palm.
    prims.push(ellipsoid(ring(-28 * deg, z, R + r + 0.002), [0.009, 0.0085, 0.009], HAND, 0.006));
  }
  // Thumb along the top-left of the body, pressing toward the head.
  prims.push(roundCone([0.03, 0.002, 0.062], [0.012, R + 0.006, 0.032], 0.011, 0.0095, HAND, 0.01));
  prims.push(roundCone([0.012, R + 0.006, 0.032], [-0.002, R + 0.007, 0.006], 0.0095, 0.008, HAND, 0.006));
  // Wrist, forearm, and the sleeve over it.
  prims.push(roundCone([0.03, -0.022, 0.07], [0.05, -0.045, 0.14], 0.022, 0.025, HAND, 0.015));
  prims.push(roundCone([0.052, -0.048, 0.15], [0.095, -0.11, 0.42], 0.041, 0.05, SLEEVE, 0.008));
  prims.push(ellipsoid([0.052, -0.048, 0.152], [0.043, 0.043, 0.014], SLEEVE, 0.01, [0.35, -0.12, 0]));
  const skin = new THREE.Color();
  return meshSDF(prims, {
    cell: 0.0024,
    detail: (x, y, z) => noise3(x * 260, y * 260, z * 260) * 0.0004 + noise3(x * 70, y * 70, z * 70) * 0.0007,
    color: (x, y, z, bone, ao, out) => {
      if (bone === SLEEVE) {
        // Waxed canvas, darker in the folds.
        const n = noise3(x * 120, y * 40, z * 40) * 0.5 + 0.5;
        out.setRGB(0.045 + n * 0.012, 0.047 + n * 0.012, 0.04 + n * 0.01).multiplyScalar(0.5 + 0.5 * ao);
        return;
      }
      const g = noise3(x * 90, y * 90, z * 90) * 0.5 + 0.5;
      skin.setRGB(0.36, 0.25, 0.2).multiplyScalar(0.82 + g * 0.18);
      // Grime on the knuckles and in the creases.
      skin.lerp(new THREE.Color(0.1, 0.075, 0.06), (1 - ao) * 0.7 + g * 0.15);
      out.copy(skin).multiplyScalar(0.45 + 0.55 * ao);
    },
  });
}

/** Torch body as a lathe: tail cap, knurled grip, body, flared head and bezel. Axis along z. */
export function torchGeometry(R: number): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  const add = (r: number, y: number) => pts.push(new THREE.Vector2(r, y));
  add(0.0001, -0.1);
  add(R * 0.8, -0.1);
  add(R * 1.02, -0.097);
  add(R * 1.02, -0.082);
  add(R * 0.96, -0.08);
  for (let i = 0; i < 16; i++) {
    const y = -0.078 + i * 0.0075;
    add(R, y);
    add(R * 0.95, y + 0.0037);
  }
  add(R, 0.042);
  add(R * 1.0, 0.05);
  add(R * 1.55, 0.075);
  add(R * 1.62, 0.078);
  add(R * 1.62, 0.088);
  add(R * 1.4, 0.089);
  add(0.0001, 0.086);
  const g = new THREE.LatheGeometry(pts, 36);
  g.rotateX(-Math.PI / 2); // +y (head) now points along -z
  return g;
}

export class ViewModel {
  readonly scene = new THREE.Scene();
  private rig = new THREE.Group();
  private hold = new THREE.Group();
  private lensMat = new THREE.MeshBasicMaterial({ color: 0xfff3dc });
  private bounce = { value: 0.1 };
  private ambient = { value: 0.01 };
  private sway = new THREE.Vector2();
  private torch: THREE.Mesh;
  private hand: THREE.Mesh;
  private metal = vmMaterial(0x16171a, 0.5, 40, this.bounce, this.ambient);
  private flesh = vmMaterial(null, 0.08, 14, this.bounce, this.ambient);
  private baseTorch = torchGeometry(0.0165);
  private anodized?: THREE.MeshStandardMaterial;
  private projection = new THREE.Vector2();
  private skin = handSkinMaterial();
  private baseHand: THREE.BufferGeometry;
  private photoHand?: THREE.BufferGeometry;
  private worldLights = new THREE.Group();

  constructor() {
    const R = 0.0165;
    this.torch = new THREE.Mesh(this.baseTorch, this.metal);
    this.baseHand = sculptHand(R);
    this.hand = new THREE.Mesh(this.baseHand, this.flesh);
    this.torch.receiveShadow = this.hand.receiveShadow = true;
    const lens = new THREE.Mesh(new THREE.CircleGeometry(R * 1.38, 24), this.lensMat);
    lens.position.z = -0.0875;
    lens.rotation.y = Math.PI;
    this.hold.add(this.torch, this.hand, lens);
    this.hold.position.set(0.14, -0.15, -0.34);
    this.hold.rotation.set(0.1, 0.12, 0.25);
    this.hold.scale.setScalar(1.15);
    this.rig.add(this.hold);
    this.scene.add(this.rig, this.worldLights);
  }

  /** Light the foreground with the same incident light and world-space shadows as the corridor. */
  setPhotoreal(on: boolean, lamps: THREE.PointLight[], bounce: THREE.SpotLight, hemi: THREE.HemisphereLight, room: THREE.Texture) {
    this.hand.geometry = on ? (this.photoHand ??= photoHandGeometry(this.baseHand, 0.0165, fingers)) : this.baseHand;
    this.hand.material = on ? this.skin : this.flesh;
    this.torch.geometry = on ? photorealTorch().geometry : this.baseTorch;
    this.torch.material = on ? (this.anodized ??= heldMetal(room, this.projection)) : this.metal;
    this.worldLights.visible = on;
    if (!on || this.worldLights.children.length) return;

    // The overlay has its own depth buffer. Its lamps borrow the shadow maps rendered by the
    // world immediately before it. The torch's outgoing beam never illuminates its own hand.
    const sources = [...lamps, bounce, hemi];
    const gripShadows = new GripShadows(this.hand, this.torch, [...lamps, bounce]);
    const copies = sources.map(source => {
      const copy = source.clone(false);
      copy.matrixWorldAutoUpdate = false;
      copy.color = source.color;
      if (source instanceof THREE.PointLight && copy instanceof THREE.PointLight) copy.shadow = source.shadow;
      if (source instanceof THREE.SpotLight && copy instanceof THREE.SpotLight) {
        copy.shadow = source.shadow;
        copy.target = source.target;
      }
      this.worldLights.add(copy);
      return copy;
    });
    this.scene.onBeforeRender = (renderer, _scene, camera) => {
      if (!this.worldLights.visible) return;
      this.projection.set(camera.projectionMatrix.elements[0], camera.projectionMatrix.elements[5]);
      gripShadows.update(renderer, this.hold);
      sources.forEach((light, i) => {
        const copy = copies[i];
        copy.matrixWorld.copy(light.matrixWorld);
        copy.intensity = light.visible ? light.intensity : 0;
        copy.castShadow = light.castShadow;
        if ('distance' in light && 'distance' in copy) copy.distance = light.distance;
      });
    };
  }

  get visible(): boolean {
    return this.rig.visible;
  }
  set visible(v: boolean) {
    this.rig.visible = v;
  }

  /**
   * Follow the camera. `bounce` is how much light comes back from where the beam lands,
   * `ambient` the light from lamps nearby, `lens` the brightness of the bulb,
   * `kick` the swing after a hit, `bob` walking motion.
   */
  update(camera: THREE.Camera, bounce: number, ambient: number, lens: number, kick: THREE.Vector2, bob: THREE.Vector2, t: number, dt: number) {
    this.rig.position.copy(camera.position);
    this.rig.quaternion.copy(camera.quaternion);
    this.bounce.value = bounce;
    this.ambient.value = ambient;
    this.lensMat.color.setRGB(1, 0.95, 0.86).multiplyScalar(lens);
    // A little lag behind fast turns, a breathing drift, and the walking bob.
    this.sway.multiplyScalar(Math.exp(-8 * dt));
    this.hold.position.set(0.14 + this.sway.x + bob.x, -0.15 + Math.sin(t * 1.3) * 0.002 + bob.y + this.sway.y, -0.34);
    this.hold.rotation.set(0.1 + kick.y * 0.12, 0.12 - kick.x * 0.12, 0.25 + kick.x * 0.2);
  }

  /** Nudge the hand when the view turns quickly. */
  turn(dYaw: number, dPitch: number) {
    this.sway.x = THREE.MathUtils.clamp(this.sway.x + dYaw * 0.02, -0.02, 0.02);
    this.sway.y = THREE.MathUtils.clamp(this.sway.y - dPitch * 0.02, -0.02, 0.02);
  }
}
