import * as THREE from 'three';
import { WORLD } from '../config';
import * as DC from './decals';
import type { Maze } from './maze';
import { glowTexture, type Lamp } from './props';
import { bodyBagShape, contactShadow, lathes, rbox, sheetOnBody, tarpCorpse } from './propkit';
import { torchGeometry } from '../render/viewmodel';
import type { TexSet } from './textures';
import { ZONE_KINDS, ZONE_SIGNS, type ZoneKind } from './zones';

/**
 * Set dressing: furniture, debris, bodies, writing and blood. Static parts are merged per
 * material (a handful of draw calls per level); a few things move (chains, a swinging lamp,
 * candles, sparks, CRT static). Large props register collision circles on the maze.
 */

export interface DressTextures {
  wood: TexSet;
  cloth: TexSet;
  rust: TexSet;
  ceiling: TexSet;
  crt: DC.CrtStatic;
}

export interface Animated {
  update(t: number, dt: number): void;
}

export interface DressOptions {
  rnd: () => number;
  seed: number;
  density: number;
  /** Cells kept clear of floor props (keys, supplies, start, exit). */
  skip: Set<number>;
  /** Wall sides kept clear of everything: "cx,cy,dx,dy". */
  reserved?: Set<string>;
  /** Ceiling lamps already placed, so swinging lamps keep their distance. */
  lampsAt: { x: number; z: number }[];
  corpses: number;
  nests: number;
  writings: number;
  onSpark?: (x: number, y: number, z: number) => void;
}

export interface Dressing {
  group: THREE.Group;
  lamps: Lamp[];
  animated: Animated[];
  textures: THREE.Texture[];
}

const C = WORLD.cell;
const H = WORLD.height;
const DIRS: [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const sideKey = (cx: number, cy: number, dx: number, dy: number) => `${cx},${cy},${dx},${dy}`;

// ---------------------------------------------------------------- geometry merging

function mergeGeometries(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let verts = 0;
  let inds = 0;
  for (const g of list) {
    verts += g.getAttribute('position').count;
    inds += g.index ? g.index.count : g.getAttribute('position').count;
  }
  const pos = new Float32Array(verts * 3);
  const nrm = new Float32Array(verts * 3);
  const uv = new Float32Array(verts * 2);
  const index = new Uint32Array(inds);
  let vo = 0;
  let io = 0;
  for (const g of list) {
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const t = g.getAttribute('uv');
    for (let i = 0; i < p.count; i++) {
      pos[(vo + i) * 3] = p.getX(i);
      pos[(vo + i) * 3 + 1] = p.getY(i);
      pos[(vo + i) * 3 + 2] = p.getZ(i);
      nrm[(vo + i) * 3] = n.getX(i);
      nrm[(vo + i) * 3 + 1] = n.getY(i);
      nrm[(vo + i) * 3 + 2] = n.getZ(i);
      uv[(vo + i) * 2] = t ? t.getX(i) : 0;
      uv[(vo + i) * 2 + 1] = t ? t.getY(i) : 0;
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) index[io++] = g.index.getX(i) + vo;
    else for (let i = 0; i < p.count; i++) index[io++] = vo + i;
    vo += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(index, 1));
  out.computeBoundingSphere();
  return out;
}

/** Collects transformed copies of primitive parts, bucketed by material, in a movable local frame. */
class Kit {
  private buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private frame = new THREE.Matrix4();
  private stack: THREE.Matrix4[] = [];
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3();
  private fx = 0;
  private fz = 0;
  private fr = 0;
  readonly extras: THREE.Object3D[] = [];

  constructor(private maze: Maze) {}

  /** Local frame for the next prop: origin on the floor, +z pointing away from the wall. */
  at(x: number, z: number, rotY: number) {
    this.fx = x;
    this.fz = z;
    this.fr = rotY;
    this.frame.makeRotationY(rotY).setPosition(x, 0, z);
  }

  /** Nest a further offset and rotation for the parts added inside fn. */
  sub(x: number, y: number, z: number, rx: number, ry: number, rz: number, fn: () => void) {
    this.stack.push(this.frame.clone());
    this.e.set(rx, ry, rz);
    this.m.compose(this.v.set(x, y, z), this.q.setFromEuler(this.e), this.s.set(1, 1, 1));
    this.frame.multiply(this.m);
    fn();
    this.frame.copy(this.stack.pop()!);
  }

  add(geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    this.e.set(rx, ry, rz);
    this.m.compose(this.v.set(x, y, z), this.q.setFromEuler(this.e), this.s.set(sx, sy, sz));
    this.m.premultiply(this.frame);
    const g = geo.clone().applyMatrix4(this.m);
    const list = this.buckets.get(mat);
    if (list) list.push(g);
    else this.buckets.set(mat, [g]);
  }

  /** Put a separate (animated or uniquely textured) object into the current frame. */
  place(obj: THREE.Object3D, x: number, y: number, z: number, ry = 0) {
    this.e.set(0, ry, 0);
    this.m.compose(this.v.set(x, y, z), this.q.setFromEuler(this.e), this.s.set(1, 1, 1));
    this.m.premultiply(this.frame);
    this.m.decompose(obj.position, obj.quaternion, obj.scale);
    this.extras.push(obj);
  }

  world(lx: number, lz: number): { x: number; z: number } {
    const c = Math.cos(this.fr);
    const s = Math.sin(this.fr);
    return { x: this.fx + lx * c + lz * s, z: this.fz - lx * s + lz * c };
  }

  worldPoint(x: number, y: number, z: number): THREE.Vector3 {
    return new THREE.Vector3(x, y, z).applyMatrix4(this.frame);
  }

  /** Collision circle in frame coordinates. */
  block(lx: number, lz: number, r: number) {
    const p = this.world(lx, lz);
    this.maze.addObstacle(p.x, p.z, r);
  }

  build(parent: THREE.Object3D) {
    for (const [mat, list] of this.buckets) {
      const mesh = new THREE.Mesh(mergeGeometries(list), mat);
      mesh.castShadow = !mat.userData.noShadow;
      mesh.receiveShadow = !mat.userData.noShadow;
      parent.add(mesh);
      for (const g of list) g.dispose();
    }
    for (const o of this.extras) parent.add(o);
  }
}

// ---------------------------------------------------------------- shared parts

function makeGeos() {
  const curtain = new THREE.PlaneGeometry(1.5, 2.3, 30, 1);
  const cp = curtain.getAttribute('position');
  for (let i = 0; i < cp.count; i++) cp.setZ(i, Math.sin(cp.getX(i) * 14) * 0.05 + Math.sin(cp.getX(i) * 5.3) * 0.03);
  curtain.computeVertexNormals();
  const paper = new THREE.PlaneGeometry(0.21, 0.297);
  const flamePts: THREE.Vector2[] = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    flamePts.push(new THREE.Vector2(Math.max(0.0003, Math.sin(Math.pow(t, 0.6) * Math.PI) * 0.0065 * (1 - t * 0.35)), t * 0.032));
  }
  return {
    flame: new THREE.LatheGeometry(flamePts, 10),
    box: new THREE.BoxGeometry(1, 1, 1),
    cyl: new THREE.CylinderGeometry(1, 1, 1, 14, 1),
    cylLo: new THREE.CylinderGeometry(1, 1, 1, 7, 1),
    sphere: new THREE.SphereGeometry(1, 14, 10),
    capsule: new THREE.CapsuleGeometry(1, 2, 4, 12),
    torus: new THREE.TorusGeometry(1, 0.08, 6, 20),
    plane: new THREE.PlaneGeometry(1, 1),
    shade: new THREE.CylinderGeometry(0.05, 0.24, 0.18, 16, 1, true),
    link: new THREE.TorusGeometry(0.03, 0.008, 4, 10),
    hook: new THREE.TorusGeometry(0.06, 0.012, 4, 12, Math.PI * 1.35),
    curtain,
    paper,
  };
}
type Geos = ReturnType<typeof makeGeos>;

function makeMats(t: DressTextures) {
  const std = (o: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0, ...o });
  const tex = (s: TexSet) => ({ map: s.map, normalMap: s.normalMap, roughnessMap: s.roughnessMap, roughness: 1 });
  return {
    wood: std({ ...tex(t.wood) }),
    rust: std({ ...tex(t.rust), metalness: 0.55 }),
    rustBlue: std({ ...tex(t.rust), metalness: 0.45, color: 0x7d9ab8 }),
    rustYellow: std({ ...tex(t.rust), metalness: 0.45, color: 0xc9ad55 }),
    locker: std({ ...tex(t.rust), metalness: 0.45, color: 0x8fb0a2 }),
    metal: std({ color: 0x3d403f, roughness: 0.5, metalness: 0.7 }),
    dark: std({ color: 0x060606, roughness: 0.9 }),
    cloth: std({ map: t.cloth.map, normalMap: t.cloth.normalMap, color: 0xb9b4a6, roughness: 1 }),
    sheet: std({ map: t.cloth.map, normalMap: t.cloth.normalMap, color: 0xd9d5c8, roughness: 1 }),
    curtain: std({ map: t.cloth.map, color: 0x6c8c85, roughness: 1, side: THREE.DoubleSide }),
    clothes: std({ map: t.cloth.map, color: 0x403b35, roughness: 1 }),
    jeans: std({ map: t.cloth.map, color: 0x2b3240, roughness: 1 }),
    skin: std({ color: 0x6f695e, roughness: 0.75 }),
    leather: std({ color: 0x1a1715, roughness: 0.55 }),
    rubber: std({ color: 0x0d0d0d, roughness: 0.7 }),
    bag: std({ color: 0x050506, roughness: 0.28, metalness: 0.1 }),
    ivbag: std({ color: 0xd8d4b0, roughness: 0.25, transparent: true, opacity: 0.7 }),
    cardboard: std({ color: 0x6d5838, roughness: 0.95 }),
    bone: std({ color: 0xb2a487, roughness: 0.6 }),
    wax: std({ color: 0xd8cdb0, roughness: 0.5, emissive: 0x2a1404 }),
    flame: new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 2.6, 0.9), transparent: true, opacity: 0.92, depthWrite: false }),
    paper: std({ color: 0xcbc4ae, roughness: 0.9, side: THREE.DoubleSide }),
    plastic: std({ color: 0x1d1d1b, roughness: 0.45 }),
    rubble: std({ color: 0x55534d, roughness: 1 }),
    ceilTile: std({ ...tex(t.ceiling), color: 0xbdbdbd }),
    wire: std({ color: 0x0a0a0a, roughness: 0.4 }),
    frame: std({ ...tex(t.rust), metalness: 0.6, color: 0x9a9a9a }),
    woodDark: std({ ...tex(t.wood), color: 0x8a7a66 }),
    tape: std({ color: 0x8a7650, roughness: 0.45 }),
    glass: std({ color: 0x55605a, roughness: 0.06, metalness: 0.1, transparent: true, opacity: 0.45 }),
    chrome: std({ color: 0x9a9c9a, roughness: 0.32, metalness: 0.9 }),
    enamel: std({ ...tex(t.rust), color: 0xc8c5b8, metalness: 0.25 }),
    mattress: std({ map: t.cloth.map, normalMap: t.cloth.normalMap, color: 0x7d8077, roughness: 1 }),
    stainedSheet: std({ color: 0x3a1410, roughness: 0.6, transparent: true, opacity: 0.8 }),
    sculpt: std({ vertexColors: true, roughness: 0.92 }),
    bagSculpt: std({ vertexColors: true, roughness: 0.42, metalness: 0.05 }),
  };
}
type Mats = ReturnType<typeof makeMats>;

interface Ctx {
  k: Kit;
  G: Geos;
  M: Mats;
  r: () => number;
  lamps: Lamp[];
  animated: Animated[];
  crt: DC.CrtStatic;
}

// ---------------------------------------------------------------- props

let torchGeo: THREE.BufferGeometry | null = null;
function deadTorch(): THREE.BufferGeometry {
  if (!torchGeo) {
    torchGeo = torchGeometry(0.0165);
    torchGeo.userData.shared = true;
  }
  return torchGeo;
}
// Every prop is built in a frame whose origin is on the floor at the wall, +x along the wall, +z into the room.

const shadow = (k: Kit, x: number, z: number, w: number, d: number, ry = 0) => {
  const s = contactShadow();
  k.add(s.geo, s.mat, x, 0.004, z, 0, ry, 0, w, 1, d);
};

/** A slatted packing crate: planks with gaps, framed edges and a diagonal brace on each face. */
function crate(k: Kit, M: Mats, x: number, y: number, z: number, s: number, rot: number) {
  k.sub(x, y, z, 0, rot, 0, () => {
    const t = 0.02;
    const b = 0.05;
    const n = 3;
    const gap = 0.014;
    const ph = (s - gap * (n - 1)) / n;
    for (let i = 0; i < n; i++) {
      const py = ph / 2 + i * (ph + gap);
      for (const sz of [-1, 1]) k.add(rbox(s - 0.01, ph, t, 0.004), M.wood, 0, py, sz * (s / 2 - t / 2));
      for (const sx of [-1, 1]) k.add(rbox(t, ph, s - 2 * t, 0.004), M.wood, sx * (s / 2 - t / 2), py, 0);
    }
    for (let i = 0; i < 4; i++) k.add(rbox(s / 4 - 0.01, t, s - 0.01, 0.004), M.wood, -s / 2 + s / 8 + (i * s) / 4, s - t / 2, 0);
    const o = s / 2 + t / 2;
    for (const yy of [b / 2, s - b / 2]) {
      for (const sz of [-1, 1]) k.add(rbox(s + 2 * t, b, t, 0.005), M.woodDark, 0, yy, sz * o);
      for (const sx of [-1, 1]) k.add(rbox(t, b, s, 0.005), M.woodDark, sx * o, yy, 0);
    }
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.add(rbox(b, s - 2 * b, t, 0.005), M.woodDark, sx * (s / 2 - b / 2), s / 2, sz * o);
    const span = s - 2 * b;
    const diag = Math.hypot(span, span) - b * 0.6;
    for (const sz of [-1, 1]) k.add(rbox(diag, b * 0.85, t, 0.005), M.woodDark, 0, s / 2, sz * (o + 0.002), 0, 0, (Math.PI / 4) * sz);
    for (const sx of [-1, 1]) k.add(rbox(t, b * 0.85, diag, 0.005), M.woodDark, sx * o, s / 2, 0, (Math.PI / 4) * sx, 0, 0);
  });
}

function crateStack({ k, M, r }: Ctx) {
  const s = 0.62 + r() * 0.18;
  const ry = (r() - 0.5) * 0.35;
  crate(k, M, -0.2, 0, s / 2 + 0.06, s, ry);
  shadow(k, -0.2, s / 2 + 0.06, s * 1.35, s * 1.35, ry);
  k.block(-0.2, s / 2 + 0.06, s * 0.72);
  if (r() < 0.6) crate(k, M, -0.2 + (r() - 0.5) * 0.1, s + 0.002, s / 2 + 0.06, s * 0.8, ry + (r() - 0.5) * 0.5);
  if (r() < 0.5) {
    const s2 = 0.46 + r() * 0.14;
    const r2 = (r() - 0.5) * 0.7;
    crate(k, M, 0.42, 0, s2 / 2 + 0.1, s2, r2);
    shadow(k, 0.42, s2 / 2 + 0.1, s2 * 1.35, s2 * 1.35, r2);
    k.block(0.42, s2 / 2 + 0.1, s2 * 0.72);
  }
}

function drum(k: Kit, G: Geos, M: Mats, mat: THREE.Material, x: number, y: number, z: number, rx: number, ry: number, rz: number) {
  const L = lathes();
  k.sub(x, y, z, rx, ry, rz, () => {
    k.add(L.drum, mat, 0, 0, 0);
    // Bungs on the lid.
    k.add(G.cyl, M.metal, 0.17, 0.874, 0.05, 0, 0, 0, 0.03, 0.012, 0.03);
    k.add(G.cyl, M.metal, -0.19, 0.874, -0.02, 0, 0, 0, 0.018, 0.012, 0.018);
  });
}

function barrels({ k, G, M, r }: Ctx) {
  const pickMat = () => (r() < 0.6 ? M.rust : r() < 0.5 ? M.rustBlue : M.rustYellow);
  if (r() < 0.2) {
    // Gas cylinders chained to the wall.
    const L = lathes();
    for (const x of [-0.16, 0.12]) {
      k.add(L.gas, M.rustBlue, x, 0, 0.16, 0, r() * 6, (r() - 0.5) * 0.04);
      shadow(k, x, 0.16, 0.34, 0.34);
    }
    k.add(G.cyl, M.metal, 0, 1.0, 0.03, 0, 0, Math.PI / 2, 0.006, 0.62, 0.006);
    k.block(0, 0.16, 0.3);
    return;
  }
  if (r() < 0.25) {
    const z = 0.48;
    const ry = (r() - 0.5) * 0.4;
    drum(k, G, M, pickMat(), -0.44, 0.29, z, 0, ry, -Math.PI / 2);
    shadow(k, 0, z, 1.1, 0.72, ry);
    k.block(-0.25, z, 0.32);
    k.block(0.25, z, 0.32);
    return;
  }
  const n = r() < 0.45 ? 2 : 1;
  for (let i = 0; i < n; i++) {
    const x = n === 2 ? (i ? 0.33 : -0.33) : 0;
    const z = 0.36;
    drum(k, G, M, pickMat(), x, 0, z, (r() - 0.5) * 0.03, r() * 6, (r() - 0.5) * 0.03);
    shadow(k, x, z, 0.78, 0.78);
    k.block(x, z, 0.34);
  }
}

/** Steel shelving with angle-iron posts, lipped shelves and whatever was left on them. */
function shelf({ k, M, r }: Ctx) {
  const W = 1.6;
  const D = 0.45;
  const L = lathes();
  for (const x of [-W / 2 + 0.02, W / 2 - 0.02])
    for (const z of [0.05, D]) {
      k.add(rbox(0.04, 2.0, 0.004, 0.001), M.metal, x, 1, z - 0.018);
      k.add(rbox(0.004, 2.0, 0.04, 0.001), M.metal, x - Math.sign(x) * 0.018, 1, z);
    }
  const levels = [0.12, 0.62, 1.12, 1.62, 1.98];
  for (const y of levels) {
    k.add(rbox(W, 0.02, D, 0.004), M.rust, 0, y, D / 2 + 0.03);
    k.add(rbox(W, 0.05, 0.012, 0.004), M.rust, 0, y - 0.02, D + 0.03);
  }
  for (const y of levels.slice(0, 4)) {
    let x = -W / 2 + 0.1;
    while (x < W / 2 - 0.25) {
      const roll = r();
      if (roll < 0.25) {
        x += 0.22;
        continue;
      }
      if (roll < 0.6) {
        const w = 0.22 + r() * 0.2;
        const h = 0.14 + r() * 0.2;
        const d = 0.28 + r() * 0.08;
        const rot = (r() - 0.5) * 0.25;
        k.sub(x + w / 2, y + 0.01, D / 2 + 0.04, 0, rot, 0, () => {
          k.add(rbox(w, h, d, 0.008), M.cardboard, 0, h / 2, 0);
          k.add(rbox(0.05, 0.002, d + 0.004, 0.001), M.tape, 0, h + 0.001, 0);
        });
        x += w + 0.04;
      } else if (roll < 0.8) {
        const z = 0.12 + r() * 0.28;
        k.add(L.tin, r() < 0.5 ? M.metal : M.rust, x + 0.09, y + 0.01, z, 0, r() * 6, 0);
        if (r() < 0.5) k.add(L.tin, M.rust, x + 0.09, y + 0.2, z, 0, r() * 6, 0);
        x += 0.2;
      } else {
        for (let j = 0; j < 3; j++) k.add(L.jar, M.glass, x + 0.06 + j * 0.12, y + 0.01, 0.15 + r() * 0.2);
        x += 0.38;
      }
    }
  }
  shadow(k, 0, D / 2 + 0.03, W + 0.25, D + 0.3);
  k.block(-0.42, 0.27, 0.34);
  k.block(0.42, 0.27, 0.34);
}

function lockers({ k, M, r }: Ctx) {
  const w = 0.46;
  const D = 0.5;
  const open = r() < 0.55 ? Math.floor(r() * 3) : -1;
  k.add(rbox(3 * w + 0.06, 0.08, D - 0.04, 0.004), M.dark, 0, 0.04, D / 2 + 0.02);
  for (let i = 0; i < 3; i++) {
    const x = (i - 1) * (w + 0.02);
    k.add(rbox(w, 1.86, D, 0.012), M.locker, x, 1.01, D / 2 + 0.02);
    if (i === open) continue;
    const fz = D + 0.022;
    k.add(rbox(w - 0.04, 1.78, 0.014, 0.006), M.locker, x, 1.01, fz);
    for (const vy of [1.66, 0.36])
      for (let v = 0; v < 5; v++) k.add(rbox(w * 0.5, 0.012, 0.012, 0.003), M.dark, x, vy + v * 0.03, fz + 0.004);
    k.add(rbox(0.024, 0.14, 0.03, 0.006), M.metal, x + w * 0.32, 1.0, fz + 0.02);
    k.add(rbox(0.07, 0.035, 0.004, 0.001), M.paper, x, 1.82, fz + 0.008);
  }
  if (open >= 0) {
    const x = (open - 1) * (w + 0.02);
    const a = 0.6 + r() * 0.9;
    k.add(rbox(w - 0.03, 1.8, 0.004, 0.001), M.dark, x, 1.01, D + 0.021);
    k.add(rbox(w - 0.06, 0.015, D - 0.06, 0.003), M.locker, x, 1.6, D / 2 + 0.03);
    k.sub(x - w / 2, 0, D + 0.03, 0, -a, 0, () => {
      k.add(rbox(w - 0.02, 1.78, 0.016, 0.006), M.locker, w / 2, 1.01, 0);
      for (const vy of [1.66, 0.36]) for (let v = 0; v < 5; v++) k.add(rbox(w * 0.5, 0.012, 0.012, 0.003), M.dark, w / 2, vy + v * 0.03, 0.008);
    });
  }
  shadow(k, 0, D / 2 + 0.02, 3 * w + 0.3, D + 0.3);
  k.block(-0.47, 0.27, 0.3);
  k.block(0, 0.27, 0.3);
  k.block(0.47, 0.27, 0.3);
}

/** A tubular hospital bed with a thin mattress, sometimes with someone under the sheet. */
function bed(c: Ctx, body: boolean) {
  const { k, G, M, r } = c;
  const L = 2.0;
  const D = 0.9;
  const tube = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, rad = 0.016) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dy, dz);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
    const e = new THREE.Euler().setFromQuaternion(q);
    k.add(G.cyl, M.chrome, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, e.x, e.y, e.z, rad, len, rad);
  };
  const z0 = 0.08;
  const z1 = D - 0.02;
  // Legs on casters, side rails, the spring base.
  for (const x of [-L / 2 + 0.04, L / 2 - 0.04])
    for (const z of [z0, z1]) {
      tube(x, 0.08, z, x, 0.5, z, 0.018);
      k.add(G.sphere, M.rubber, x, 0.045, z, 0, 0, 0, 0.04, 0.04, 0.03);
    }
  for (const z of [z0, z1]) tube(-L / 2 + 0.04, 0.49, z, L / 2 - 0.04, 0.49, z, 0.016);
  k.add(rbox(L - 0.1, 0.03, D - 0.1, 0.005), M.metal, 0, 0.49, D / 2);
  // Head and foot frames: posts, bars, an enamel panel.
  for (const [x, hgt] of [
    [-L / 2 + 0.04, 1.05],
    [L / 2 - 0.04, 0.82],
  ] as const) {
    for (const z of [z0, z1]) tube(x, 0.5, z, x, hgt, z, 0.02);
    tube(x, hgt, z0, x, hgt, z1, 0.02);
    k.add(rbox(0.025, hgt - 0.62, D - 0.18, 0.01), M.enamel, x, (hgt + 0.6) / 2, D / 2);
  }
  // Mattress and pillow.
  k.add(rbox(L - 0.14, 0.15, D - 0.12, 0.05), M.mattress, 0, 0.58, D / 2);
  if (body) {
    const sheet = new THREE.Mesh(sheetOnBody(Math.floor(r() * 3)), M.sculpt);
    sheet.castShadow = sheet.receiveShadow = true;
    k.place(sheet, 0, 0.655, D / 2);
  } else {
    k.add(G.sphere, M.sheet, -L / 2 + 0.28, 0.69, D / 2, 0, 0, 0.1, 0.22, 0.055, 0.3);
    // The sheet thrown back in a heap at the foot.
    k.add(rbox(0.5, 0.05, D - 0.1, 0.025), M.sheet, 0.55, 0.68, D / 2, 0, 0, 0.06);
    k.add(rbox(0.34, 0.06, D - 0.16, 0.03), M.sheet, 0.6, 0.72, D / 2 + 0.02, 0, 0.1, -0.1);
    if (r() < 0.5) k.add(rbox(0.6, 0.004, D * 0.7, 0.002), M.stainedSheet, -0.35, 0.657, D / 2);
  }
  shadow(k, 0, D / 2, L + 0.2, D + 0.25);
  for (const x of [-0.6, 0, 0.6]) k.block(x, 0.45, 0.45);
}

function curtain({ k, G, M }: Ctx) {
  k.add(G.cyl, M.chrome, 0, 2.75, 1.15, 0, 0, Math.PI / 2, 0.015, 1.7, 0.015);
  for (const x of [-0.8, 0.8]) k.add(G.cyl, M.chrome, x, 2.88, 1.15, 0, 0, 0, 0.008, 0.25, 0.008);
  k.add(G.curtain, M.curtain, 0, 2.75 - 1.15, 1.15);
}

function ivStand({ k, G, M }: Ctx) {
  const z = 0.35;
  k.add(G.cyl, M.chrome, 0, 0.95, z, 0, 0, 0, 0.012, 1.85, 0.012);
  for (let a = 0; a < 5; a++) {
    const ang = (a / 5) * Math.PI * 2 + 0.3;
    const cx = Math.cos(ang) * 0.13;
    const cz = Math.sin(ang) * 0.13;
    k.add(rbox(0.28, 0.018, 0.022, 0.006), M.chrome, cx, 0.07, z + cz, 0, -ang, 0.08);
    k.add(G.sphere, M.rubber, cx * 2, 0.025, z + cz * 2, 0, 0, 0, 0.025, 0.025, 0.02);
  }
  for (let a = 0; a < 4; a++) k.add(G.hook, M.chrome, Math.cos(a * 1.57) * 0.08, 1.86, z + Math.sin(a * 1.57) * 0.08, 0, a * 1.57, Math.PI, 0.6, 0.6, 0.6);
  k.add(rbox(0.1, 0.18, 0.03, 0.014), M.ivbag, 0.1, 1.7, z);
  k.add(G.cyl, M.ivbag, 0.1, 1.57, z, 0, 0, 0, 0.012, 0.05, 0.012);
  k.add(G.cyl, M.plastic, 0.1, 1.2, z, 0, 0, 0.05, 0.003, 0.7, 0.003);
  shadow(k, 0, z, 0.6, 0.6);
  k.block(0, z, 0.16);
}

function wheelchair({ k, G, M, r }: Ctx) {
  const z = 0.7;
  const ry = (r() - 0.5) * 2.4;
  k.sub(0, 0, z, 0, ry, 0, () => {
    k.add(rbox(0.44, 0.02, 0.42, 0.008), M.leather, 0, 0.5, 0, 0.04, 0, 0);
    k.add(rbox(0.44, 0.42, 0.02, 0.008), M.leather, 0, 0.78, -0.22, -0.12, 0, 0);
    for (const s of [-1, 1]) {
      // Big wheel: tyre, push rim, hub and spokes.
      k.sub(s * 0.29, 0.3, -0.05, 0, Math.PI / 2, 0, () => {
        k.add(G.torus, M.rubber, 0, 0, 0, 0, 0, 0, 0.29, 0.29, 0.29);
        k.add(G.torus, M.chrome, 0, 0, s * 0.03, 0, 0, 0, 0.255, 0.255, 0.12);
        k.add(G.cyl, M.chrome, 0, 0, 0, Math.PI / 2, 0, 0, 0.035, 0.06, 0.035);
        for (let i = 0; i < 12; i++) k.add(G.cylLo, M.chrome, 0, 0, 0, 0, 0, (i / 12) * Math.PI * 2, 0.0025, 0.55, 0.0025);
      });
      k.add(G.cyl, M.chrome, s * 0.23, 0.44, 0, Math.PI / 2, 0, 0, 0.012, 0.48, 0.012);
      k.add(G.cyl, M.chrome, s * 0.23, 0.72, -0.235, -0.12, 0, 0, 0.012, 0.6, 0.012);
      k.add(G.cyl, M.chrome, s * 0.23, 0.6, 0.02, 0, 0, 0, 0.012, 0.22, 0.012);
      k.add(G.cyl, M.chrome, s * 0.2, 0.24, 0.2, 0.35, 0, 0, 0.01, 0.42, 0.01);
      k.add(G.cyl, M.rubber, s * 0.2, 0.06, 0.24, 0, 0, Math.PI / 2, 0.06, 0.03, 0.06);
      k.add(G.cyl, M.rubber, s * 0.23, 1.02, -0.3, Math.PI / 2 - 0.12, 0, 0, 0.018, 0.12, 0.018);
      k.add(rbox(0.05, 0.025, 0.3, 0.01), M.leather, s * 0.23, 0.72, 0.0);
    }
    k.add(rbox(0.16, 0.012, 0.12, 0.004), M.metal, -0.1, 0.13, 0.3, 0.3, 0, 0);
    k.add(rbox(0.16, 0.012, 0.12, 0.004), M.metal, 0.1, 0.15, 0.31, 0.5, 0, 0);
  });
  shadow(k, 0, z, 0.9, 0.95, ry);
  k.block(0, z, 0.42);
}

/** A four-drawer filing cabinet, one drawer sometimes pulled out with its files. */
function cabinet({ k, M, r }: Ctx) {
  const z = 0.32;
  k.add(rbox(0.5, 1.32, 0.6, 0.012), M.locker, 0, 0.66, z);
  const open = r() < 0.5 ? Math.floor(r() * 4) : -1;
  for (let i = 0; i < 4; i++) {
    const y = 0.17 + i * 0.32;
    const pull = i === open ? 0.36 + r() * 0.1 : 0;
    k.add(rbox(0.46, 0.29, 0.02, 0.008), M.locker, 0, y, 0.625 + pull);
    k.add(rbox(0.14, 0.02, 0.03, 0.008), M.metal, 0, y + 0.03, 0.645 + pull);
    k.add(rbox(0.08, 0.035, 0.004, 0.001), M.paper, 0, y + 0.09, 0.637 + pull);
    if (pull > 0) {
      k.add(rbox(0.42, 0.24, pull, 0.004), M.locker, 0, y - 0.01, 0.615 + pull / 2);
      for (let f = 0; f < 7; f++) {
        const fz = 0.64 + 0.02 + (f / 7) * (pull - 0.05);
        k.add(rbox(0.38, 0.22 + r() * 0.03, 0.006, 0.002), r() < 0.5 ? M.paper : M.cardboard, 0, y + 0.1, fz, (r() - 0.5) * 0.25, 0, 0);
      }
    }
  }
  shadow(k, 0, z, 0.75, 0.9);
  k.block(0, z, 0.36);
  if (open >= 0) k.block(0, 0.78, 0.22);
}

function bodyBag({ k, M, r }: Ctx) {
  const ry = (r() - 0.5) * 0.3;
  const bag = new THREE.Mesh(bodyBagShape(Math.floor(r() * 2)), M.bagSculpt);
  bag.castShadow = bag.receiveShadow = true;
  k.place(bag, 0, 0, 0.55, ry);
  k.sub(0, 0, 0.55, 0, ry, 0, () => k.add(rbox(0.03, 0.006, 0.014, 0.002), M.metal, -0.55, 0.205, 0.012));
  shadow(k, 0, 0.55, 2.2, 0.85, ry);
  k.block(-0.4, 0.55, 0.3);
  k.block(0.4, 0.55, 0.3);
}

function cardboardBox(k: Kit, M: Mats, r: () => number, x: number, y: number, z: number, w: number, h: number, d: number, ry: number) {
  const openTop = r() < 0.35;
  k.sub(x, y, z, (r() - 0.5) * 0.04, ry, (r() - 0.5) * 0.04, () => {
    k.add(rbox(w, h, d, 0.01), M.cardboard, 0, h / 2, 0);
    if (openTop) {
      k.add(rbox(w - 0.02, 0.004, d - 0.02, 0.001), M.dark, 0, h + 0.001, 0);
      for (const s of [-1, 1]) {
        k.add(rbox(w, 0.004, d / 2, 0.001), M.cardboard, 0, h + Math.sin(0.5) * d * 0.25, s * (d / 2 + Math.cos(0.5) * d * 0.25), s * 0.5 + (r() - 0.5) * 0.3, 0, 0);
      }
    } else {
      k.add(rbox(0.05, 0.002, d + 0.004, 0.001), M.tape, 0, h + 0.001, 0);
      k.add(rbox(0.05, h * 0.3, 0.002, 0.001), M.tape, 0, h * 0.85, d / 2 + 0.001);
    }
  });
}

function boxes({ k, M, r }: Ctx) {
  const n = 3 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const w = 0.3 + r() * 0.24;
    const h = 0.22 + r() * 0.24;
    const x = (r() - 0.5) * 0.9;
    const z = 0.24 + r() * 0.38;
    const y = i > 2 && r() < 0.6 ? 0.42 : 0;
    cardboardBox(k, M, r, x, y, z, w, h, w * (0.8 + r() * 0.3), r() * 3);
  }
  shadow(k, 0, 0.45, 1.5, 1.0);
  k.block(0, 0.42, 0.5);
}

function desk(c: Ctx) {
  const { k, G, M, r } = c;
  const L = 1.3;
  const D = 0.7;
  const z = D / 2 + 0.03;
  k.add(rbox(L, 0.035, D, 0.008), M.wood, 0, 0.74, z);
  for (const x of [-L / 2 + 0.04, L / 2 - 0.04]) for (const zz of [0.08, D - 0.02]) k.add(rbox(0.035, 0.72, 0.035, 0.006), M.metal, x, 0.36, zz);
  // Drawer pedestal.
  k.add(rbox(0.4, 0.62, D - 0.06, 0.008), M.locker, L / 2 - 0.22, 0.4, z);
  for (let i = 0; i < 3; i++) {
    k.add(rbox(0.37, 0.18, 0.015, 0.006), M.locker, L / 2 - 0.22, 0.2 + i * 0.2, D + 0.005);
    k.add(rbox(0.1, 0.015, 0.02, 0.005), M.metal, L / 2 - 0.22, 0.25 + i * 0.2, D + 0.02);
  }
  // A CRT monitor still showing static.
  const rot = 0.2;
  k.sub(-0.2, 0.76, 0.34, 0, rot, 0, () => {
    k.add(rbox(0.42, 0.36, 0.06, 0.02), M.plastic, 0, 0.22, 0.17);
    k.add(rbox(0.36, 0.3, 0.26, 0.04), M.plastic, 0, 0.22, 0.02);
    k.add(rbox(0.24, 0.2, 0.12, 0.03), M.plastic, 0, 0.21, -0.15);
    k.add(rbox(0.2, 0.03, 0.18, 0.01), M.plastic, 0, 0.015, 0.02);
  });
  const screen = new THREE.Mesh(
    G.plane,
    new THREE.MeshStandardMaterial({ color: 0x050607, emissive: 0xffffff, emissiveMap: c.crt.tex, emissiveIntensity: 1.6, roughness: 0.2 }),
  );
  screen.scale.set(0.32, 0.25, 1);
  k.place(screen, -0.2 + Math.sin(rot) * 0.202, 0.98, 0.34 + Math.cos(rot) * 0.202, rot);
  const lp = k.worldPoint(-0.2 + Math.sin(rot) * 0.6, 1.0, 0.34 + Math.cos(rot) * 0.6);
  c.lamps.push({ x: lp.x, y: lp.y, z: lp.z, color: new THREE.Color(0x9fc4ff), power: 1.8, mode: 'crt', level: 1, bulb: null, seed: r() * 100 });
  for (let i = 0; i < 4; i++) k.add(G.paper, M.paper, (r() - 0.5) * 1.0, 0.759 + i * 0.002, z + (r() - 0.5) * 0.4, -Math.PI / 2, 0, r() * 6);
  // The chair, knocked over.
  k.sub(0.35, 0.22, 1.05, 0, r() * 6, Math.PI / 2, () => {
    k.add(rbox(0.44, 0.06, 0.42, 0.025), M.leather, 0, 0.23, 0);
    k.add(rbox(0.42, 0.48, 0.05, 0.025), M.leather, 0, 0.52, -0.2, -0.08, 0, 0);
    k.add(G.cyl, M.metal, 0, 0.0, 0, 0, 0, 0, 0.025, 0.42, 0.025);
    for (let a = 0; a < 5; a++) k.add(rbox(0.3, 0.025, 0.035, 0.008), M.metal, Math.cos(a * 1.257) * 0.15, -0.21, Math.sin(a * 1.257) * 0.15, 0, -a * 1.257, 0);
  });
  for (let i = 0; i < 5; i++) k.add(G.paper, M.paper, (r() - 0.5) * 1.6, 0.004 + i * 0.0006, 0.9 + r() * 0.6, -Math.PI / 2, 0, r() * 6);
  shadow(k, 0, z, L + 0.3, D + 0.3);
  k.block(-0.35, z, 0.38);
  k.block(0.35, z, 0.38);
}

/** Someone who sat down against the wall and never got up, under a tarp. */
function corpse({ k, M, r }: Ctx) {
  const tarp = new THREE.Mesh(tarpCorpse(Math.floor(r() * 2)), M.sculpt);
  tarp.castShadow = tarp.receiveShadow = true;
  k.place(tarp, 0, 0, 0.02);
  // The torch that ran out, still in reach.
  k.add(deadTorch(), M.metal, 0.45, 0.027, 0.7, 0, 0.6 + r(), 0);
  shadow(k, 0, 0.5, 1.1, 1.3);
  k.block(0, 0.55, 0.45);
}

function hangingChain(c: Ctx, x: number, z: number, len: number): THREE.Object3D {
  const { G, M, r } = c;
  const parts: THREE.BufferGeometry[] = [];
  const m = new THREE.Matrix4();
  const n = Math.floor(len / 0.045);
  for (let i = 0; i < n; i++) {
    // Links hang as vertical rings, each turned a quarter from the one above.
    m.makeRotationY(i % 2 ? Math.PI / 2 : 0).setPosition(0, -i * 0.045 - 0.03, 0);
    parts.push(G.link.clone().applyMatrix4(m));
  }
  parts.push(G.hook.clone().applyMatrix4(new THREE.Matrix4().makeRotationZ(Math.PI * 0.85).setPosition(0, -n * 0.045 - 0.07, 0)));
  const mesh = new THREE.Mesh(mergeGeometries(parts), M.metal);
  mesh.castShadow = true;
  for (const g of parts) g.dispose();
  const pivot = new THREE.Group();
  pivot.position.set(x, H, z);
  pivot.add(mesh);
  const ph = r() * 10;
  const amp = 0.02 + r() * 0.04;
  c.animated.push({
    update(t) {
      pivot.rotation.x = Math.sin(t * 0.8 + ph) * amp;
      pivot.rotation.z = Math.sin(t * 0.63 + ph * 2) * amp * 0.7;
    },
  });
  return pivot;
}

// ---------------------------------------------------------------- the dresser

interface PropDef {
  half: number; // half width along the wall
  depth: number; // how far it reaches into the corridor
  tall?: boolean;
  build: (c: Ctx) => void;
}

const PROPS: Record<string, PropDef> = {
  crates: { half: 0.75, depth: 0.95, build: crateStack },
  barrels: { half: 0.7, depth: 0.85, build: barrels },
  shelf: { half: 0.82, depth: 0.55, tall: true, build: shelf },
  lockers: { half: 0.72, depth: 0.6, tall: true, build: lockers },
  bed: { half: 1.02, depth: 0.95, build: (c) => bed(c, c.r() < 0.4) },
  wardBed: { half: 1.02, depth: 1.25, tall: true, build: (c) => (bed(c, c.r() < 0.45), curtain(c)) },
  wheelchair: { half: 0.5, depth: 1.15, build: wheelchair },
  iv: { half: 0.2, depth: 0.5, build: ivStand },
  cabinet: { half: 0.3, depth: 0.7, tall: true, build: cabinet },
  bodyBag: { half: 0.82, depth: 0.85, build: bodyBag },
  boxes: { half: 0.6, depth: 0.85, build: boxes },
  desk: { half: 0.8, depth: 1.25, build: desk },
};

const CORRIDOR: Record<ZoneKind, [string, number][]> = {
  brick: [['crates', 3], ['barrels', 3], ['shelf', 2], ['lockers', 1], ['boxes', 2], ['cabinet', 1]],
  tile: [['bed', 2], ['wheelchair', 2], ['iv', 1.5], ['cabinet', 1.5], ['bodyBag', 1.2], ['boxes', 0.8]],
  concrete: [['barrels', 3], ['lockers', 2], ['crates', 1.2], ['boxes', 1], ['desk', 0.6], ['cabinet', 0.6]],
};
const ROOM: Record<ZoneKind, [string, number][]> = {
  brick: [['shelf', 3], ['crates', 3], ['barrels', 2], ['boxes', 2]],
  tile: [['wardBed', 5], ['iv', 2], ['wheelchair', 1], ['cabinet', 1]],
  concrete: [['desk', 2.5], ['lockers', 2], ['cabinet', 2], ['barrels', 1]],
};

function pick(list: [string, number][], r: () => number): string {
  let total = 0;
  for (const [, w] of list) total += w;
  let v = r() * total;
  for (const [n, w] of list) {
    v -= w;
    if (v <= 0) return n;
  }
  return list[0][0];
}

export function dressMaze(maze: Maze, zones: Uint8Array, tex: DressTextures, opts: DressOptions): Dressing {
  const group = new THREE.Group();
  group.name = 'dressing';
  const r = opts.rnd;
  const k = new Kit(maze);
  const G = makeGeos();
  const M = makeMats(tex);
  const lamps: Lamp[] = [];
  const animated: Animated[] = [];
  const textures: THREE.Texture[] = [];
  const c: Ctx = { k, G, M, r, lamps, animated, crt: tex.crt };
  const reserved = opts.reserved ?? new Set<string>();
  const used = new Set<string>(); // wall sides with a floor prop
  const tall = new Set<string>(); // wall sides covered higher than a metre
  const decorated = new Set<string>(); // wall sides with writing or a wall fixture
  const cellUsed = new Set<number>();
  let seed = opts.seed;
  const zoneOf = (cx: number, cy: number): ZoneKind => ZONE_KINDS[zones[cy * maze.cw + cx]];
  const closedSides = (cx: number, cy: number) => DIRS.filter(([dx, dy]) => !maze.open(cx, cy, dx, dy));

  const frameAt = (cx: number, cy: number, dx: number, dy: number, along: number) => {
    const cc = maze.cellCenter(cx, cy);
    const wx = cc.x + (dx * C) / 2;
    const wz = cc.z + (dy * C) / 2;
    const rot = Math.atan2(-dx, -dy);
    k.at(wx + Math.cos(rot) * along, wz - Math.sin(rot) * along, rot);
  };

  // Decals: flat planes laid on a wall face or the floor.
  const decalMat = (map: THREE.Texture, rough: number) => {
    textures.push(map);
    return new THREE.MeshStandardMaterial({ map, transparent: true, depthWrite: false, roughness: rough, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  };
  const wallDecal = (cx: number, cy: number, dx: number, dy: number, along: number, y: number, w: number, h: number, mat: THREE.Material, tilt = 0) => {
    const cc = maze.cellCenter(cx, cy);
    const off = C / 2 - 0.012;
    const m = new THREE.Mesh(G.plane, mat);
    const rot = Math.atan2(-dx, -dy);
    m.position.set(cc.x + dx * off + Math.cos(rot) * along, y, cc.z + dy * off - Math.sin(rot) * along);
    m.rotation.set(0, rot, tilt);
    m.scale.set(w, h, 1);
    group.add(m);
  };
  let floorLift = 0;
  const floorDecal = (x: number, z: number, w: number, h: number, yaw: number, mat: THREE.Material) => {
    const m = new THREE.Mesh(G.plane, mat);
    floorLift = (floorLift + 1) % 20;
    m.position.set(x, 0.004 + floorLift * 0.0004, z);
    m.rotation.set(-Math.PI / 2, 0, yaw);
    m.scale.set(w, h, 1);
    group.add(m);
  };

  const placeProp = (name: string, cx: number, cy: number, dx: number, dy: number, along: number) => {
    const def = PROPS[name];
    frameAt(cx, cy, dx, dy, along);
    def.build(c);
    const key = sideKey(cx, cy, dx, dy);
    used.add(key);
    if (def.tall) tall.add(key);
  };

  const dead = maze.deadEnds();
  const isDead = (cx: number, cy: number) => maze.openCount(cx, cy) === 1;

  // ---- 1. nests: candles, bones and a ritual circle at the end of a concrete dead end
  let nests = opts.nests;
  for (const d of r() < 0.5 ? dead : [...dead].reverse()) {
    if (nests <= 0) break;
    const cell = d.cy * maze.cw + d.cx;
    if (opts.skip.has(cell) || cellUsed.has(cell) || (zoneOf(d.cx, d.cy) !== 'concrete' && r() < 0.7)) continue;
    nests--;
    cellUsed.add(cell);
    const cc = maze.cellCenter(d.cx, d.cy);
    const back = closedSides(d.cx, d.cy).find(([dx, dy]) => maze.open(d.cx, d.cy, -dx, -dy)) ?? closedSides(d.cx, d.cy)[0];
    floorDecal(cc.x, cc.z, 2.3, 2.3, r() * 6, decalMat(DC.ritualTexture(seed++), 0.4));
    k.at(cc.x, cc.z, 0);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + r() * 0.3;
      const rr = 0.85 + r() * 0.15;
      const h = 0.08 + r() * 0.18;
      const cr = 0.025 + r() * 0.02;
      const x = Math.cos(a) * rr;
      const z = Math.sin(a) * rr;
      k.add(G.cylLo, M.wax, x, h / 2, z, 0, 0, 0, cr, h, cr);
      // A small teardrop flame on a black wick, not a glowing ball.
      k.add(G.cylLo, M.dark, x, h + 0.008, z, 0, 0, 0, 0.002, 0.016, 0.002);
      const flame = new THREE.Mesh(G.flame, M.flame);
      k.place(flame, x, h + 0.014, z);
      const ph = r() * 10;
      animated.push({
        update(t) {
          const f = 0.85 + Math.sin(t * 13 + ph) * 0.1 + Math.sin(t * 29 + ph * 2) * 0.08;
          flame.scale.set(1, f, 1);
          flame.rotation.z = Math.sin(t * 5 + ph) * 0.08;
        },
      });
    }
    for (let i = 0; i < 9; i++) {
      const x = (r() - 0.5) * 1.6;
      const z = (r() - 0.5) * 1.6;
      const l = 0.25 + r() * 0.2;
      const yaw = r() * 6;
      k.sub(x, 0.025, z, 0, yaw, 0, () => {
        k.add(G.cylLo, M.bone, 0, 0, 0, 0, 0, Math.PI / 2, 0.02, l, 0.02);
        k.add(G.sphere, M.bone, -l / 2, 0, 0, 0, 0, 0, 0.035, 0.03, 0.03);
        k.add(G.sphere, M.bone, l / 2, 0, 0, 0, 0, 0, 0.035, 0.03, 0.03);
      });
    }
    k.sub((r() - 0.5) * 0.4, 0.08, (r() - 0.5) * 0.4, 0, r() * 6, 0, () => {
      k.add(G.sphere, M.bone, 0, 0, 0, 0, 0, 0, 0.09, 0.08, 0.11);
      k.add(G.box, M.bone, 0, -0.06, 0.05, 0, 0, 0, 0.09, 0.03, 0.07);
      for (const s of [-1, 1]) k.add(G.sphere, M.dark, s * 0.035, 0.01, 0.085, 0, 0, 0, 0.025, 0.022, 0.02);
    });
    lamps.push({ x: cc.x, y: 0.4, z: cc.z, color: new THREE.Color(0xff8a3a), power: 2.6, mode: 'candle', level: 1, bulb: null, seed: r() * 100 });
    if (back) {
      const tex = DC.paintedText(r() < 0.5 ? 'IT LIVES HERE' : 'FEED IT', 'blood', seed++);
      wallDecal(d.cx, d.cy, back[0], back[1], 0, 1.75, 2.4, 2.4 / tex.aspect, decalMat(tex.tex, 0.35), (r() - 0.5) * 0.08);
      decorated.add(sideKey(d.cx, d.cy, back[0], back[1]));
    }
    for (let i = 0; i < 2; i++) group.add(hangingChain(c, cc.x + (r() - 0.5) * 1.6, cc.z + (r() - 0.5) * 1.6, 0.8 + r() * 0.9));
  }

  // ---- 2. bodies, with the blood that goes with them
  let corpses = opts.corpses;
  const corpseCells = [...dead, ...dead, ...Array.from({ length: 12 }, () => ({ cx: Math.floor(r() * maze.cw), cy: Math.floor(r() * maze.ch) }))];
  for (const d of corpseCells) {
    if (corpses <= 0) break;
    const cell = d.cy * maze.cw + d.cx;
    if (opts.skip.has(cell) || cellUsed.has(cell) || maze.roomAt(d.cx, d.cy)) continue;
    const sides = closedSides(d.cx, d.cy).filter(([dx, dy]) => !reserved.has(sideKey(d.cx, d.cy, dx, dy)));
    if (!sides.length) continue;
    corpses--;
    cellUsed.add(cell);
    const [dx, dy] = sides[Math.floor(r() * sides.length)];
    const along = (r() - 0.5) * 1.2;
    frameAt(d.cx, d.cy, dx, dy, along);
    corpse(c);
    used.add(sideKey(d.cx, d.cy, dx, dy));
    const p = k.world(0, 0.6);
    floorDecal(p.x, p.z, 1.6, 1.6, r() * 6, decalMat(DC.splatTexture(seed++), 0.3));
    wallDecal(d.cx, d.cy, dx, dy, along + (r() - 0.5) * 0.4, 0.75, 1.0, 1.0, decalMat(DC.handprintTexture(seed++), 0.4), (r() - 0.5) * 0.4);
    decorated.add(sideKey(d.cx, d.cy, dx, dy));
    // A drag trail out toward the corridor.
    const out = DIRS.find(([ox, oy]) => maze.open(d.cx, d.cy, ox, oy));
    if (out && r() < 0.75) {
      const cc = maze.cellCenter(d.cx, d.cy);
      const len = C * 0.9;
      floorDecal(cc.x + out[0] * len * 0.55, cc.z + out[1] * len * 0.55, len * 1.2, 0.5, Math.atan2(-out[1], out[0]) + Math.PI, decalMat(DC.smearTexture(seed++), 0.3));
    }
  }

  // ---- 3. furniture along the walls: denser in rooms, sparse in corridors
  for (let cy = 0; cy < maze.ch; cy++) {
    for (let cx = 0; cx < maze.cw; cx++) {
      const cell = cy * maze.cw + cx;
      if (opts.skip.has(cell) || cellUsed.has(cell)) continue;
      const zone = zoneOf(cx, cy);
      const room = maze.roomAt(cx, cy);
      const sides = closedSides(cx, cy).filter(([dx, dy]) => !reserved.has(sideKey(cx, cy, dx, dy)));
      if (!sides.length) continue;
      const chance = (room ? 0.6 : isDead(cx, cy) ? 0.38 : 0.17) * opts.density;
      const chosen: [number, number, string][] = [];
      for (const [dx, dy] of sides) {
        if (chosen.length >= (room ? 2 : 1) || r() > chance) continue;
        const name = pick(room ? ROOM[zone] : CORRIDOR[zone], r);
        // Never pinch a corridor: props on opposite walls must leave a clear lane.
        const opposite = chosen.find(([ox, oy]) => ox === -dx && oy === -dy);
        if (opposite && PROPS[opposite[2]].depth + PROPS[name].depth > C - 1.4) continue;
        chosen.push([dx, dy, name]);
      }
      for (let i = 0; i < chosen.length; i++) {
        const [dx, dy, name] = chosen[i];
        const range = Math.max(0, C / 2 - PROPS[name].half - 0.06);
        let along = (r() * 2 - 1) * range;
        const other = chosen[1 - i];
        if (chosen.length === 2 && other && other[0] * dx + other[1] * dy === 0) {
          // Perpendicular neighbours: keep both away from the corner they share.
          const s = Math.sign(-other[0] * dy + other[1] * dx);
          along = -s * range * (0.6 + r() * 0.4);
        }
        placeProp(name, cx, cy, dx, dy, along);
      }
      if (chosen.length) cellUsed.add(cell);
    }
  }

  // ---- 4. wall fixtures: electrical boxes, vents, corner pipes
  for (let cy = 0; cy < maze.ch; cy++) {
    for (let cx = 0; cx < maze.cw; cx++) {
      for (const [dx, dy] of closedSides(cx, cy)) {
        const key = sideKey(cx, cy, dx, dy);
        if (tall.has(key) || reserved.has(key) || r() > 0.11) continue;
        decorated.add(key);
        const along = (r() - 0.5) * 2;
        frameAt(cx, cy, dx, dy, along);
        if (r() < 0.6) {
          const y = 1.45 + r() * 0.3;
          k.add(G.box, M.locker, 0, y, 0.07, 0, 0, 0, 0.36, 0.48, 0.14);
          k.add(G.box, M.dark, 0, y, 0.142, 0, 0, 0, 0.3, 0.004, 0.004);
          k.add(G.cyl, M.metal, 0.12, (y + H) / 2 + 0.12, 0.05, 0, 0, 0, 0.02, H - y - 0.24, 0.02);
          k.add(G.box, M.rustYellow, -0.1, y + 0.16, 0.142, 0, 0, 0, 0.09, 0.06, 0.004);
          // Conduit gland and a dead pilot lamp: the power here went out a long time ago.
          k.add(G.cyl, M.metal, 0.12, y - 0.19, 0.07, 0, 0, 0, 0.03, 0.06, 0.03);
          k.add(G.cyl, M.dark, -0.1, y - 0.12, 0.142, Math.PI / 2, 0, 0, 0.018, 0.012, 0.018);
        } else {
          k.add(G.box, M.dark, 0, 2.5, 0.015, 0, 0, 0, 0.7, 0.36, 0.03);
          for (let s = 0; s < 6; s++) k.add(G.box, M.metal, 0, 2.36 + s * 0.055, 0.035, -0.6, 0, 0, 0.66, 0.012, 0.05);
        }
      }
      // Pipes down some inside corners.
      const sides = closedSides(cx, cy);
      for (let a = 0; a < sides.length; a++)
        for (let b = a + 1; b < sides.length; b++) {
          const [ax, ay] = sides[a];
          const [bx, by] = sides[b];
          if (ax === -bx && ay === -by) continue;
          if (r() > 0.1) continue;
          const cc = maze.cellCenter(cx, cy);
          const px = cc.x + (ax + bx) * (C / 2 - 0.13);
          const pz = cc.z + (ay + by) * (C / 2 - 0.13);
          k.at(px, pz, 0);
          k.add(G.cyl, M.rust, 0, H / 2, 0, 0, 0, 0, 0.075, H, 0.075);
          for (const y of [0.5, 1.6, 2.6]) k.add(G.cyl, M.metal, 0, y, 0, 0, 0, 0, 0.09, 0.05, 0.09);
          maze.addObstacle(px, pz, 0.1);
        }
    }
  }

  // ---- 5. the ceiling: collapsed panels with dangling wires, chains, a swinging lamp
  const freeCells: { cx: number; cy: number }[] = [];
  for (let cy = 0; cy < maze.ch; cy++)
    for (let cx = 0; cx < maze.cw; cx++) if (!cellUsed.has(cy * maze.cw + cx) && !opts.skip.has(cy * maze.cw + cx)) freeCells.push({ cx, cy });
  const take = () => (freeCells.length ? freeCells.splice(Math.floor(r() * freeCells.length), 1)[0] : null);
  const breaks = Math.max(1, Math.round((maze.cw * maze.ch) / 30 * opts.density));
  for (let i = 0; i < breaks; i++) {
    const cell = take();
    if (!cell) break;
    const cc = maze.cellCenter(cell.cx, cell.cy);
    const hx = cc.x + (r() - 0.5) * 1.2;
    const hz = cc.z + (r() - 0.5) * 1.2;
    const yaw = r() < 0.5 ? 0 : Math.PI / 2;
    k.at(hx, hz, yaw);
    k.add(G.plane, M.dark, 0, H - 0.004, 0, Math.PI / 2, 0, 0, 1.2, 0.6, 1);
    for (let s = 0; s < 5; s++) k.add(G.box, M.ceilTile, (r() - 0.5) * 1.1, H - 0.06, (r() > 0.5 ? 1 : -1) * 0.3, (r() - 0.5) * 0.6, 0, (r() - 0.5) * 0.6, 0.18 + r() * 0.2, 0.025, 0.12);
    k.add(G.box, M.ceilTile, 0.25, 0.14, 0.15, 0.32, r() * 0.3, 0.12, 1.2, 0.03, 0.6);
    for (let s = 0; s < 9; s++) k.add(G.box, M.rubble, (r() - 0.5) * 1.6, 0.03, (r() - 0.5) * 1.4, r(), r(), r(), 0.05 + r() * 0.14, 0.03 + r() * 0.08, 0.05 + r() * 0.12);
    // Wires hanging out of the hole; one of them still sparks.
    const ends: THREE.Vector3[] = [];
    for (let w = 0; w < 3; w++) {
      const top = new THREE.Vector3((r() - 0.5) * 0.9, H, (r() - 0.5) * 0.4);
      const endY = 1.8 + r() * 0.5;
      const sway = new THREE.Vector3((r() - 0.5) * 0.4, 0, (r() - 0.5) * 0.4);
      const curve = new THREE.CatmullRomCurve3([top, top.clone().add(new THREE.Vector3(0, -0.4, 0)).add(sway.clone().multiplyScalar(0.5)), new THREE.Vector3(top.x + sway.x, endY, top.z + sway.z)]);
      const tube = new THREE.TubeGeometry(curve, 10, 0.009, 4, false);
      k.add(tube, M.wire, 0, 0, 0);
      tube.dispose();
      ends.push(k.worldPoint(top.x + sway.x, endY, top.z + sway.z));
    }
    if (r() < 0.75) {
      const at = ends[0];
      const lamp: Lamp = { x: at.x, y: at.y, z: at.z, color: new THREE.Color(0xbfd8ff), power: 4, mode: 'spark', level: 0, bulb: null, seed: r() * 100, flash: 0 };
      lamps.push(lamp);
      animated.push(sparker(group, at, lamp, r, opts.onSpark));
    }
  }
  for (let i = 0, n = Math.round(maze.cw * maze.ch / 22 * opts.density); i < n; i++) {
    const cell = take();
    if (!cell || zoneOf(cell.cx, cell.cy) === 'tile') continue;
    const cc = maze.cellCenter(cell.cx, cell.cy);
    const side = closedSides(cell.cx, cell.cy)[0];
    const off = side ? 1.05 : 0;
    for (let j = 0; j < 1 + Math.floor(r() * 3); j++) {
      group.add(hangingChain(c, cc.x + (side ? side[0] * off : 0) + (r() - 0.5) * 0.8, cc.z + (side ? side[1] * off : 0) + (r() - 0.5) * 0.8, 0.6 + r() * 1.0));
    }
  }
  for (let i = 0, n = r() < 0.5 ? 1 : 2; i < n; i++) {
    let cell = take();
    for (let tries = 0; cell && tries < 8; tries++) {
      const cc = maze.cellCenter(cell.cx, cell.cy);
      if (opts.lampsAt.every((l) => Math.hypot(l.x - cc.x, l.z - cc.z) > 5)) break;
      cell = take();
    }
    if (!cell) break;
    swingingLamp(c, group, maze.cellCenter(cell.cx, cell.cy));
  }

  // ---- 6. where one area meets another: a steel door frame with the area's name over it
  for (let j = 1; j < maze.th - 1; j++) {
    for (let i = 1; i < maze.tw - 1; i++) {
      if (maze.isSolid(i, j) || (i & 1) === (j & 1)) continue; // connectors only
      const alongX = (i & 1) === 0; // passage runs along x
      const ax = alongX ? (i - 2) >> 1 : (i - 1) >> 1;
      const ay = alongX ? (j - 1) >> 1 : (j - 2) >> 1;
      const bx = alongX ? ax + 1 : ax;
      const by = alongX ? ay : ay + 1;
      const za = zones[ay * maze.cw + ax];
      const zb = zones[by * maze.cw + bx];
      if (za === zb) continue;
      const x = maze.tileCenter(i);
      const z = maze.tileCenter(j);
      // Local -z faces cell B, +z faces cell A.
      k.at(x, z, alongX ? -Math.PI / 2 : Math.PI);
      for (const s of [-1, 1]) {
        k.add(G.box, M.frame, s * (C / 2 - 0.06), (H - 0.42) / 2, 0, 0, 0, 0, 0.12, H - 0.42, 0.34);
        k.block(s * (C / 2 - 0.06), 0, 0.1);
      }
      k.add(G.box, M.frame, 0, H - 0.21, 0, 0, 0, 0, C, 0.42, 0.34);
      // Each face names the area that lies beyond it.
      for (const [face, zone] of [
        [-1, za],
        [1, zb],
      ] as const) {
        const names = ZONE_SIGNS[ZONE_KINDS[zone]];
        const st = DC.stencilTexture(names[Math.floor(r() * names.length)], ZONE_KINDS[zone] === 'tile' ? 'rgba(190,225,210,0.9)' : 'rgba(235,205,120,0.9)', seed++);
        const sign = new THREE.Mesh(G.plane, decalMat(st.tex, 0.7));
        sign.scale.set(1.5, 1.5 / st.aspect, 1);
        k.place(sign, 0, H - 0.21, face * 0.172, face < 0 ? Math.PI : 0);
      }
    }
  }

  // ---- 7. writing, handprints and tally marks on the walls
  const wallSpots: [number, number, number, number][] = [];
  for (let cy = 0; cy < maze.ch; cy++)
    for (let cx = 0; cx < maze.cw; cx++)
      for (const [dx, dy] of closedSides(cx, cy)) {
        const key = sideKey(cx, cy, dx, dy);
        if (tall.has(key) || decorated.has(key) || reserved.has(key)) continue;
        if (cx < 2 && cy < 2 && maze.start.cx === 0 && maze.start.cy === 0) continue;
        wallSpots.push([cx, cy, dx, dy]);
      }
  for (let i = wallSpots.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [wallSpots[i], wallSpots[j]] = [wallSpots[j], wallSpots[i]];
  }
  const messages = [...DC.MESSAGES];
  let w = 0;
  for (const [cx, cy, dx, dy] of wallSpots) {
    if (w < opts.writings) {
      const style: DC.PaintStyle = r() < 0.5 ? 'blood' : r() < 0.7 ? 'spray' : 'chalk';
      const text = messages.splice(Math.floor(r() * messages.length), 1)[0] ?? 'HELP';
      const t = DC.paintedText(text, style, seed++);
      const width = 1.5 + r() * 0.9;
      wallDecal(cx, cy, dx, dy, (r() - 0.5) * 0.6, 1.35 + r() * 0.5, width, width / t.aspect, decalMat(t.tex, style === 'blood' ? 0.35 : 0.85), (r() - 0.5) * 0.1);
    } else if (w < opts.writings + 3) {
      wallDecal(cx, cy, dx, dy, (r() - 0.5) * 1.6, 0.9 + r() * 0.8, 0.9, 0.9, decalMat(DC.handprintTexture(seed++), 0.4), (r() - 0.5) * 0.5);
    } else if (w < opts.writings + 4) {
      wallDecal(cx, cy, dx, dy, (r() - 0.5) * 0.8, 1.2, 1.4, 0.7, decalMat(DC.tallyTexture(seed++), 0.9));
    } else if (w < opts.writings + 6) {
      wallDecal(cx, cy, dx, dy, (r() - 0.5) * 1.6, 0.5 + r() * 1.2, 1.1, 1.1, decalMat(DC.splatTexture(seed++), 0.3), r() * 6);
    } else break;
    w++;
  }

  k.build(group);
  // Only parts that were copied into merged meshes can go; the rest are still drawn directly.
  for (const g of [G.box, G.cyl, G.capsule, G.torus, G.link, G.hook, G.curtain, G.paper]) g.dispose();
  return { group, lamps, animated, textures };
}

/** A lamp hanging on a cable that swings, so its shadows sweep the corridor. */
function swingingLamp(c: Ctx, group: THREE.Group, at: { x: number; z: number }) {
  const { G, M, r } = c;
  const L = 0.7 + r() * 0.3;
  const pivot = new THREE.Group();
  pivot.position.set(at.x, H, at.z);
  const cable = new THREE.Mesh(G.cylLo, M.wire);
  cable.scale.set(0.006, L, 0.006);
  cable.position.y = -L / 2;
  const shade = new THREE.Mesh(G.shade, new THREE.MeshStandardMaterial({ color: 0x2a2c2b, roughness: 0.5, metalness: 0.7, side: THREE.DoubleSide }));
  shade.position.y = -L - 0.09;
  shade.castShadow = true;
  const bulbMat = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffd9a0, emissiveIntensity: 3 });
  const bulb = new THREE.Mesh(G.sphere, bulbMat);
  bulb.scale.setScalar(0.05);
  bulb.position.y = -L - 0.15;
  pivot.add(cable, shade, bulb);
  group.add(pivot);
  const lamp: Lamp = { x: at.x, y: H - L - 0.2, z: at.z, color: new THREE.Color(0xffd9a0), power: 6.5, mode: r() < 0.4 ? 'flicker' : 'steady', level: 1, bulb: bulbMat, seed: r() * 100 };
  c.lamps.push(lamp);
  const ph = r() * 10;
  const axis = r() < 0.5;
  c.animated.push({
    update(t) {
      const a = Math.sin(t * 1.35 + ph) * (0.22 + Math.sin(t * 0.13 + ph) * 0.08);
      if (axis) pivot.rotation.x = a;
      else pivot.rotation.z = a;
      const d = L + 0.2;
      lamp.y = H - d * Math.cos(a);
      lamp.x = at.x + (axis ? 0 : d * Math.sin(a));
      lamp.z = at.z + (axis ? -d * Math.sin(a) : 0);
    },
  });
}

/** Occasional bursts of sparks from a broken wire, with a flash of light. */
function sparker(group: THREE.Group, at: THREE.Vector3, lamp: Lamp, r: () => number, onSpark?: (x: number, y: number, z: number) => void): Animated {
  const N = 28;
  const pos = new Float32Array(N * 3);
  const vel = new Float32Array(N * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({ color: new THREE.Color(3, 2.4, 1.6), map: glowTexture(), size: 0.07, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.visible = false;
  group.add(pts);
  let next = 2 + r() * 6;
  let life = 0;
  return {
    update(t, dt) {
      if (t > next) {
        next = t + 3 + r() * 8;
        life = 0.9;
        lamp.flash = t + 0.18 + r() * 0.2;
        for (let i = 0; i < N; i++) {
          pos[i * 3] = at.x;
          pos[i * 3 + 1] = at.y;
          pos[i * 3 + 2] = at.z;
          vel[i * 3] = (r() - 0.5) * 2.4;
          vel[i * 3 + 1] = r() * 1.5;
          vel[i * 3 + 2] = (r() - 0.5) * 2.4;
        }
        pts.visible = true;
        onSpark?.(at.x, at.y, at.z);
      }
      if (life <= 0) return;
      life -= dt;
      for (let i = 0; i < N; i++) {
        vel[i * 3 + 1] -= 9.8 * dt;
        pos[i * 3] += vel[i * 3] * dt;
        pos[i * 3 + 1] += vel[i * 3 + 1] * dt;
        pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
        if (pos[i * 3 + 1] < 0.01) {
          pos[i * 3 + 1] = 0.01;
          vel[i * 3 + 1] *= -0.3;
        }
      }
      geo.getAttribute('position').needsUpdate = true;
      mat.opacity = Math.max(0, life / 0.9);
      if (life <= 0) pts.visible = false;
    },
  };
}

/** Paint one decal onto a wall face (used for the tutorial's hints). */
export function paintWall(maze: Maze, parent: THREE.Object3D, cx: number, cy: number, dx: number, dy: number, along: number, y: number, w: number, h: number, map: THREE.Texture, rough = 0.8): THREE.Mesh {
  const cc = maze.cellCenter(cx, cy);
  const off = C / 2 - 0.012;
  const rot = Math.atan2(-dx, -dy);
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshStandardMaterial({ map, transparent: true, depthWrite: false, roughness: rough, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
  );
  m.position.set(cc.x + dx * off + Math.cos(rot) * along, y, cc.z + dy * off - Math.sin(rot) * along);
  m.rotation.set(0, rot, 0);
  m.scale.set(w, h, 1);
  parent.add(m);
  return m;
}
