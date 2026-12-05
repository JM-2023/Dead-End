import * as THREE from 'three';
import { WORLD } from '../config';
import { isPhotoreal } from '../render/surface';
import type { Lamp } from './props';

/**
 * Light fittings. Every fitting is built from real parts (housing, tubes or bulb, cage, chains),
 * and only ever gives off plain warm or neutral white: the colour of old tungsten bulbs and
 * tired fluorescent tubes. No coloured glows.
 */

const H = WORLD.height;

/** Warm tungsten and neutral fluorescent white. */
export const LIGHT = {
  bulb: 0xffc58a,
  bulbGlass: 0xffd6a8,
  tube: 0xfff0dc,
  tubeGlass: 0xf6f2ea,
};

let geos: ReturnType<typeof makeGeos> | null = null;
let mats: ReturnType<typeof makeMats> | null = null;

function shared<T extends THREE.BufferGeometry>(g: T): T {
  g.userData.shared = true;
  return g;
}

function makeGeos() {
  const box = shared(new THREE.BoxGeometry(1, 1, 1));
  const cyl = shared(new THREE.CylinderGeometry(1, 1, 1, 12));
  const tube = shared(new THREE.CylinderGeometry(0.0135, 0.0135, 1.12, 12).rotateZ(Math.PI / 2));
  const tubeCap = shared(new THREE.CylinderGeometry(0.015, 0.015, 0.025, 12).rotateZ(Math.PI / 2));
  // Pear-shaped bulb.
  const bulbPts: THREE.Vector2[] = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const y = -t * 0.12;
    const r = t < 0.25 ? 0.016 + t * 0.06 : Math.sin(Math.min(1, (t - 0.1) / 0.9) * Math.PI) * 0.045 + 0.006 * (1 - t);
    bulbPts.push(new THREE.Vector2(Math.max(0.0005, r), y));
  }
  const bulb = shared(new THREE.LatheGeometry(bulbPts, 16));
  // Wire cage: two crossed hoops under the bulb and one ring around it.
  const hoop = shared(new THREE.TorusGeometry(0.068, 0.0032, 4, 18, Math.PI));
  hoop.rotateX(Math.PI); // open end up, the arc hangs below
  const ring = shared(new THREE.TorusGeometry(0.068, 0.0035, 4, 24).rotateX(Math.PI / 2));
  const cup = shared(new THREE.CylinderGeometry(0.035, 0.075, 0.06, 18, 1, true));
  const plate = shared(new THREE.CylinderGeometry(0.08, 0.08, 0.02, 18));
  return { box, cyl, tube, tubeCap, bulb, hoop, ring, cup, plate };
}

function makeMats() {
  return {
    housing: new THREE.MeshStandardMaterial({ color: 0x6b6860, roughness: 0.6, metalness: 0.35 }),
    reflector: new THREE.MeshStandardMaterial({ color: 0xa29e94, roughness: 0.35, metalness: 0.2 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x3a3936, roughness: 0.5, metalness: 0.8 }),
    cage: new THREE.MeshStandardMaterial({ color: 0x1e1d1b, roughness: 0.55, metalness: 0.7 }),
    dead: new THREE.MeshStandardMaterial({ color: 0x8d8a82, roughness: 0.25, metalness: 0.1 }),
  };
}

function kit() {
  geos ??= makeGeos();
  mats ??= makeMats();
  return { G: geos, M: mats };
}

function part(geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.scale.set(sx, sy, sz);
  return m;
}

/** Switch these opaque parts with the quality setting, including fittings built after a mode switch. */
export function photoOccluder(mesh: THREE.Mesh) {
  mesh.userData.photoOccluder = true;
  mesh.castShadow = mesh.receiveShadow = isPhotoreal();
  return mesh;
}

function glassMat(color: number, on: boolean): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: 0x2a2724, roughness: 0.2, emissive: color, emissiveIntensity: on ? 2.5 : 0 });
}

/**
 * Twin-tube fluorescent fitting with a louvre grille. Some hang on chains, some have a dead tube,
 * one tube hanging loose, or the grille gone.
 */
export function fluorescentFixture(parent: THREE.Object3D, x: number, z: number, mode: Lamp['mode'], rnd: () => number, power: number): Lamp {
  const { G, M } = kit();
  const g = new THREE.Group();
  const drop = rnd() < 0.45 ? 0.3 + rnd() * 0.25 : 0;
  g.position.set(x, H - drop, z);
  g.rotation.y = rnd() < 0.5 ? 0 : Math.PI / 2;
  g.rotation.z = drop > 0 ? (rnd() - 0.5) * 0.08 : 0; // chains never quite even
  const glass = glassMat(LIGHT.tubeGlass, mode !== 'off');
  const damage = rnd();
  // Tray, reflector and end plates.
  g.add(part(G.box, M.housing, 0, -0.035, 0, 1.26, 0.07, 0.27));
  g.add(part(G.box, M.reflector, 0, -0.072, 0, 1.2, 0.006, 0.23));
  for (const sx of [-1, 1]) {
    g.add(part(G.box, M.housing, sx * 0.6, -0.09, 0, 0.03, 0.05, 0.25));
    if (drop > 0) g.add(part(G.cyl, M.metal, sx * 0.48, drop / 2, 0, 0.005, drop, 0.005));
  }
  // Tubes: two, unless one is dead or hanging loose.
  for (const tz of [-0.055, 0.055]) {
    const dead = damage < 0.2 && tz > 0;
    const loose = damage >= 0.2 && damage < 0.32 && tz > 0;
    const t = new THREE.Mesh(G.tube, dead ? M.dead : glass);
    if (loose) {
      // Fell out of one holder; hangs from the other at an angle.
      const pivot = new THREE.Group();
      pivot.position.set(-0.575, -0.105, tz);
      t.position.set(0.56, 0, 0);
      pivot.add(t);
      pivot.rotation.z = -0.6 - rnd() * 0.3;
      g.add(pivot);
    } else {
      t.position.set(0, -0.105, tz);
      g.add(t);
      for (const sx of [-1, 1]) g.add(part(G.tubeCap, M.metal, sx * 0.565, -0.105, tz));
    }
  }
  // Louvre grille.
  if (damage < 0.85) {
    for (const sz of [-1, 1]) g.add(part(G.box, M.metal, 0, -0.13, sz * 0.125, 1.2, 0.02, 0.004));
    for (let i = 0; i < 9; i++) g.add(part(G.box, M.metal, -0.56 + i * 0.14, -0.13, 0, 0.004, 0.022, 0.25));
  }
  parent.add(g);
  return {
    x,
    y: H - drop - 0.3,
    emitterLift: 0.17,
    tubeAxis: new THREE.Vector3(0.56, 0, 0).applyQuaternion(g.quaternion),
    uplight: 0.17,
    z,
    color: new THREE.Color(LIGHT.tube),
    power,
    mode,
    level: mode === 'off' ? 0 : 1,
    bulb: glass,
    seed: rnd() * 100,
  };
}

/** A bare bulb in a wire cage on a short conduit drop (service tunnels, plant rooms). */
export function cagedBulb(parent: THREE.Object3D, x: number, z: number, mode: Lamp['mode'], rnd: () => number, power: number): Lamp {
  const { G, M } = kit();
  const g = new THREE.Group();
  const drop = 0.12 + rnd() * 0.35;
  g.position.set(x, H, z);
  g.add(part(G.box, M.metal, 0, -0.025, 0, 0.13, 0.05, 0.13)); // junction box
  g.add(part(G.cyl, M.metal, 0, -0.05 - drop / 2, 0, 0.012, drop, 0.012)); // conduit
  const head = new THREE.Group();
  head.position.y = -0.05 - drop;
  head.rotation.set((rnd() - 0.5) * 0.12, 0, (rnd() - 0.5) * 0.12);
  const glass = glassMat(LIGHT.bulbGlass, mode !== 'off');
  addCagedBulb(head, glass);
  g.add(head);
  parent.add(g);
  return {
    x,
    y: H - drop - 0.2,
    uplight: 0.45,
    z,
    color: new THREE.Color(LIGHT.bulb),
    power,
    mode,
    level: mode === 'off' ? 0 : 1,
    bulb: glass,
    seed: rnd() * 100,
  };
}

/** Cup, bulb and cage hanging down from `head`'s origin. */
export function addCagedBulb(head: THREE.Object3D, glass: THREE.Material) {
  const { G, M } = kit();
  head.add(part(G.cup, M.cage, 0, -0.03, 0));
  head.add(part(G.bulb, glass, 0, -0.04, 0));
  head.add(part(G.ring, M.cage, 0, -0.085, 0));
  for (const a of [0, Math.PI / 2]) {
    const h = new THREE.Mesh(G.hoop, M.cage);
    h.position.y = -0.085;
    h.rotation.y = a;
    head.add(h);
  }
}

/** Wall-mounted caged bulb on a bracket sticking out along +z (turned by `yaw`). Returns the glass material. */
export function wallBulb(parent: THREE.Object3D, x: number, y: number, z: number, yaw = 0): THREE.MeshStandardMaterial {
  const { G, M } = kit();
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = yaw;
  const plate = part(G.plate, M.metal, 0, 0, 0.01);
  plate.rotation.x = Math.PI / 2;
  g.add(plate);
  g.add(part(G.box, M.metal, 0, 0.0, 0.1, 0.025, 0.025, 0.2)); // arm
  const head = new THREE.Group();
  head.position.set(0, 0.0, 0.2);
  const glass = glassMat(LIGHT.bulbGlass, true);
  addCagedBulb(head, glass);
  g.add(head);
  parent.add(g);
  return glass;
}
