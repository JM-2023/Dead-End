import * as THREE from 'three';
import { WORLD } from '../config';
import type { Maze } from './maze';
import type { TexSet } from './textures';
import { stencilTexture } from './decals';
import { LIGHT, cagedBulb, fluorescentFixture, photoOccluder, wallBulb } from './fixtures';

// ---------------------------------------------------------------- shared

let glowTex: THREE.Texture | null = null;
export function setGlowTexture(t: THREE.Texture) {
  glowTex = t;
}
export function glowTexture(): THREE.Texture | null {
  return glowTex;
}

export function glowSprite(color: number, size: number, opacity = 1): THREE.Sprite {
  const mat = new THREE.SpriteMaterial({
    map: glowTex,
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const s = new THREE.Sprite(mat);
  s.scale.setScalar(size);
  return s;
}

// ---------------------------------------------------------------- glints

let glintTex: THREE.Texture | null = null;
/** A small four-point sparkle: what a bit of metal or glass does when a torch beam crosses it. */
function glintTexture(): THREE.Texture {
  if (glintTex) return glintTex;
  const S = 64;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const core = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S * 0.18);
  core.addColorStop(0, 'rgba(255,255,255,1)');
  core.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = core;
  g.fillRect(0, 0, S, S);
  g.globalCompositeOperation = 'lighter';
  for (const [w, h] of [
    [S, 2.2],
    [2.2, S],
  ]) {
    const grad = w > h ? g.createLinearGradient(0, 0, S, 0) : g.createLinearGradient(0, 0, 0, S);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0.9)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect((S - w) / 2, (S - h) / 2, w, h);
  }
  glintTex = new THREE.CanvasTexture(c);
  glintTex.colorSpace = THREE.SRGBColorSpace;
  return glintTex;
}

class Glint {
  readonly sprite: THREE.Sprite;
  private level = 0;
  constructor(
    private size: number,
    private phase: number,
  ) {
    this.sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: glintTexture(), color: 0xfff1dc, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }),
    );
    this.sprite.scale.setScalar(0.001);
  }
  /** `beam`: 0..1, how squarely the torch beam is on the item. */
  update(t: number, beam: number) {
    this.level += (beam - this.level) * 0.25;
    const tw = 0.75 + Math.sin(t * 7 + this.phase) * 0.25;
    (this.sprite.material as THREE.SpriteMaterial).opacity = this.level * tw;
    this.sprite.scale.setScalar(Math.max(0.001, this.size * (0.6 + this.level * 0.4) * tw));
    this.sprite.material.rotation = t * 0.3 + this.phase;
  }
}

// ---------------------------------------------------------------- keys

/** An old mortice key on a split ring with a paper tag, the kind kept on a caretaker's board. */
export function makeKeyMesh(): THREE.Group {
  const g = new THREE.Group();
  const brass = new THREE.MeshStandardMaterial({ color: 0xa07a3a, metalness: 0.95, roughness: 0.38 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x8a8a86, metalness: 1, roughness: 0.35 });
  const card = new THREE.MeshStandardMaterial({ color: 0xc9bfa4, roughness: 0.9 });
  const bow = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.006, 8, 20), brass);
  bow.position.x = -0.05;
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, 0.075, 8).rotateZ(Math.PI / 2), brass);
  shaft.position.x = 0.008;
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.008, 10).rotateZ(Math.PI / 2), brass);
  collar.position.x = -0.022;
  const bit = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.022, 0.004), brass);
  bit.position.set(0.036, -0.013, 0);
  const notch = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.01, 0.0045), new THREE.MeshStandardMaterial({ color: 0x050505 }));
  notch.position.set(0.034, -0.019, 0);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.019, 0.0018, 6, 22), steel);
  ring.position.x = -0.082;
  const tag = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.038, 0.0015), card);
  tag.position.set(-0.13, 0.006, 0);
  tag.rotation.z = 0.25;
  g.add(bow, shaft, collar, bit, notch, ring, tag);
  for (const o of g.children) o.castShadow = true;
  g.scale.setScalar(1.6);
  return g;
}

export class KeyItem {
  readonly group = new THREE.Group();
  private mesh = makeKeyMesh();
  private glint: Glint;
  collected = false;
  seen = false;

  constructor(
    readonly x: number,
    readonly z: number,
  ) {
    const phase = Math.random() * 6;
    this.group.position.set(x, 0, z);
    // Lying flat on the floor where someone dropped it.
    this.mesh.rotation.set(-Math.PI / 2, 0, phase);
    this.mesh.position.y = 0.012;
    this.glint = new Glint(0.32, phase);
    this.glint.sprite.position.set(Math.cos(phase) * -0.08, 0.05, Math.sin(phase) * 0.08);
    this.group.add(this.mesh, this.glint.sprite);
  }

  /** World-space point the torch has to find. */
  get shinePoint(): THREE.Vector3 {
    return new THREE.Vector3(this.x, 0.05, this.z);
  }

  update(t: number, beam: number) {
    if (this.collected) return;
    this.glint.update(t, beam);
  }
}

// ---------------------------------------------------------------- pickups

export type PickupKind = 'battery' | 'freeze' | 'adrenaline' | 'medkit';

export const PICKUP_INFO: Record<PickupKind, { name: string; color: number }> = {
  battery: { name: 'Battery', color: 0x7dff9a },
  freeze: { name: 'Cryo charge', color: 0x7fd8ff },
  adrenaline: { name: 'Adrenaline', color: 0xff5a6e },
  medkit: { name: 'Med kit', color: 0xffffff },
};

/** Supplies modelled as real objects resting on the floor; no glowing parts. Returns the group and a shiny point. */
function pickupMesh(kind: PickupKind): { g: THREE.Group; shine: THREE.Vector3 } {
  const g = new THREE.Group();
  const M = (color: number, roughness: number, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.castShadow = true;
    g.add(m);
    return m;
  };
  if (kind === 'battery') {
    // A 6 V lantern battery: square case, worn label, two coil-spring terminals.
    const label = M(0x6b5a2e, 0.7);
    add(new THREE.BoxGeometry(0.11, 0.115, 0.11), M(0x232426, 0.55, 0.2), 0, 0.0575, 0);
    add(new THREE.BoxGeometry(0.112, 0.05, 0.112), label, 0, 0.06, 0);
    add(new THREE.BoxGeometry(0.104, 0.008, 0.104), M(0x18191a, 0.4, 0.3), 0, 0.119, 0);
    const spring = new THREE.TorusGeometry(0.008, 0.0016, 5, 12).rotateX(Math.PI / 2);
    const steel = M(0xa8a8a2, 0.3, 1);
    for (const sx of [-0.026, 0.026]) for (let i = 0; i < 6; i++) add(spring, steel, sx, 0.126 + i * 0.006, 0);
    return { g, shine: new THREE.Vector3(0.026, 0.16, 0) };
  }
  if (kind === 'freeze') {
    // A small pressurised canister with a valve, frosted and dented.
    const steel = M(0xaab2b6, 0.32, 0.9);
    add(new THREE.CylinderGeometry(0.055, 0.055, 0.24, 20), steel, 0, 0.12, 0);
    add(new THREE.SphereGeometry(0.055, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), steel, 0, 0.24, 0);
    add(new THREE.CylinderGeometry(0.0565, 0.0565, 0.08, 20), M(0x4c5a60, 0.7), 0, 0.12, 0);
    add(new THREE.CylinderGeometry(0.014, 0.018, 0.04, 10), M(0x2a2a2a, 0.5, 0.8), 0, 0.31, 0);
    add(new THREE.BoxGeometry(0.06, 0.01, 0.012), M(0x2a2a2a, 0.5, 0.8), 0.02, 0.33, 0);
    return { g, shine: new THREE.Vector3(0.03, 0.27, 0.03) };
  }
  if (kind === 'adrenaline') {
    // An auto-injector pen in a clear case, lying on the floor.
    const pen = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 0.15, 14), M(0xc9c5b8, 0.45));
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.016, 0.04, 14), M(0x7a3424, 0.5));
    cap.position.y = 0.095;
    const window = new THREE.Mesh(new THREE.CylinderGeometry(0.0172, 0.0172, 0.035, 14), new THREE.MeshStandardMaterial({ color: 0x5a1a18, roughness: 0.1, transparent: true, opacity: 0.85 }));
    window.position.y = -0.03;
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.017, 0.02, 14), M(0x3a3a3a, 0.4));
    tip.position.y = -0.085;
    pen.add(body, cap, window, tip);
    pen.rotation.z = Math.PI / 2;
    pen.position.y = 0.018;
    for (const o of pen.children) o.castShadow = true;
    g.add(pen);
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.04, 0.05), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.05, transparent: true, opacity: 0.18, depthWrite: false }));
    box.position.y = 0.02;
    g.add(box);
    return { g, shine: new THREE.Vector3(0, 0.04, 0.02) };
  }
  // First aid: a chipped white steel box with a painted cross, latches and a handle.
  const enamel = M(0xb9b5aa, 0.5, 0.2);
  const paint = M(0x7a1a14, 0.65);
  const metal = M(0x777570, 0.4, 0.9);
  add(new THREE.BoxGeometry(0.3, 0.12, 0.16), enamel, 0, 0.06, 0);
  add(new THREE.BoxGeometry(0.304, 0.035, 0.164), enamel, 0, 0.138, 0);
  add(new THREE.BoxGeometry(0.1, 0.03, 0.001), paint, 0, 0.07, 0.0805);
  add(new THREE.BoxGeometry(0.03, 0.1, 0.001), paint, 0, 0.07, 0.0805);
  add(new THREE.BoxGeometry(0.1, 0.001, 0.03), paint, 0, 0.156, 0);
  add(new THREE.BoxGeometry(0.03, 0.001, 0.1), paint, 0, 0.156, 0);
  for (const sx of [-0.1, 0.1]) add(new THREE.BoxGeometry(0.025, 0.03, 0.01), metal, sx, 0.12, 0.083);
  add(new THREE.TorusGeometry(0.035, 0.005, 6, 16, Math.PI), metal, 0, 0.157, 0, 0, 0, 0);
  return { g, shine: new THREE.Vector3(0.1, 0.13, 0.09) };
}

export class Pickup {
  readonly group = new THREE.Group();
  private glint: Glint;
  private shine: THREE.Vector3;
  taken = false;
  seen = false;

  constructor(
    readonly kind: PickupKind,
    readonly x: number,
    readonly z: number,
  ) {
    const { g, shine } = pickupMesh(kind);
    const yaw = Math.random() * Math.PI * 2;
    g.rotation.y = yaw;
    this.shine = shine.applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.glint = new Glint(0.26, yaw);
    this.glint.sprite.position.copy(this.shine);
    this.group.position.set(x, 0, z);
    this.group.add(g, this.glint.sprite);
  }

  get shinePoint(): THREE.Vector3 {
    return this.shine.clone().add(this.group.position);
  }

  update(t: number, beam: number) {
    this.glint.update(t, beam);
  }
}

// ---------------------------------------------------------------- lamps

export interface Lamp {
  x: number;
  y: number;
  z: number;
  color: THREE.Color;
  /** Height correction to put the photometric centre at the tubes under their reflector. */
  emitterLift?: number;
  tubeAxis?: THREE.Vector3;
  uplight?: number;
  power: number; // candela at full brightness
  mode: 'steady' | 'flicker' | 'dying' | 'off' | 'candle' | 'crt' | 'spark' | 'burst';
  level: number; // current 0..1 brightness, animated
  bulb: THREE.MeshStandardMaterial | null;
  seed: number;
  /** Bonus (in square metres of distance) when picking which lamps get one of the few real lights. */
  priority?: number;
  /** For 'spark' and 'burst': the lamp flashes until this time. */
  flash?: number;
  /** Extra brightness multiplier set by events (blackouts, a creature nearby). */
  dim?: number;
}

export interface LampSpot {
  cx: number;
  cy: number;
  mode: Lamp['mode'];
}

/** The fitting for a zone: tubes in the hospital, cages in the tunnels, either in plant rooms. */
function lampFixture(parent: THREE.Object3D, x: number, z: number, mode: Lamp['mode'], rnd: () => number, power: number, zone: number): Lamp {
  const tubes = zone === 1 || (zone === 2 && rnd() < 0.5);
  return tubes ? fluorescentFixture(parent, x, z, mode, rnd, power * 1.1) : cagedBulb(parent, x, z, mode, rnd, power);
}

export function buildLamps(maze: Maze, every: number, rnd: () => number, parent: THREE.Object3D, zoneAt: (cx: number, cy: number) => number = () => 0): Lamp[] {
  const lamps: Lamp[] = [];
  for (let cy = 0; cy < maze.ch; cy++) {
    for (let cx = 0; cx < maze.cw; cx++) {
      const inStart = cx < 2 && cy < 2;
      const want = inStart ? cx === 0 && cy === 0 : rnd() < 1 / every;
      if (!want) continue;
      const c = inStart ? { x: maze.tileMin(2) + maze.T / 2, z: maze.tileMin(2) + maze.T / 2 } : maze.cellCenter(cx, cy);
      const roll = rnd();
      const mode: Lamp['mode'] = inStart ? 'steady' : roll < 0.35 ? 'flicker' : roll < 0.5 ? 'dying' : roll < 0.62 ? 'off' : 'steady';
      lamps.push(lampFixture(parent, c.x, c.z, mode, rnd, inStart ? 7 : 5.5, zoneAt(inStart ? 0 : cx, inStart ? 0 : cy)));
    }
  }
  return lamps;
}

/** Lamps at chosen cells (the tutorial). */
export function buildLampsAt(maze: Maze, spots: LampSpot[], rnd: () => number, parent: THREE.Object3D, zoneAt: (cx: number, cy: number) => number = () => 0): Lamp[] {
  return spots.map((s) => {
    const c = maze.cellCenter(s.cx, s.cy);
    return lampFixture(parent, c.x, c.z, s.mode, rnd, 5.5, zoneAt(s.cx, s.cy));
  });
}

/** Brightness animation for one lamp at time t. */
export function lampLevel(l: Lamp, t: number): number {
  switch (l.mode) {
    case 'steady':
      return 0.96 + Math.sin(t * 50 + l.seed) * 0.02;
    case 'flicker': {
      const s = Math.sin(t * 7.3 + l.seed) + Math.sin(t * 13.1 + l.seed * 2) + Math.sin(t * 2.1 + l.seed * 3);
      return s > 1.2 ? 0.08 : 0.85 + Math.sin(t * 40) * 0.05;
    }
    case 'dying': {
      const cyc = (t + l.seed) % 6;
      if (cyc < 4.6) return 0.04;
      return Math.sin(cyc * 60) > 0 ? 0.9 : 0.2;
    }
    case 'candle':
      return 0.78 + Math.sin(t * 9 + l.seed) * 0.08 + Math.sin(t * 23 + l.seed * 3) * 0.06 + Math.sin(t * 2.3 + l.seed) * 0.05;
    case 'crt':
      return 0.7 + Math.sin(t * 60 + l.seed) * 0.08 + (Math.sin(t * 0.9 + l.seed) > 0.97 ? -0.5 : 0);
    case 'spark':
    case 'burst':
      return t < (l.flash ?? 0) ? (Math.sin(t * 90 + l.seed) > 0 ? 1.4 : 0.35) : 0;
    default:
      return 0;
  }
}

/** Is this lamp worth one of the few real lights right now? */
export function lampLive(l: Lamp, t: number): boolean {
  if (l.mode === 'off') return false;
  if (l.mode === 'spark' || l.mode === 'burst') return t < (l.flash ?? 0);
  return true;
}

// ---------------------------------------------------------------- exit door

export class ExitDoor {
  readonly group = new THREE.Group();
  private left = new THREE.Group();
  private right = new THREE.Group();
  private lampMat: THREE.MeshStandardMaterial;
  private tunnel: THREE.Mesh;
  readonly lamp: Lamp;
  state: 'locked' | 'unlocked' | 'opening' | 'open' = 'locked';
  private openT = 0;
  readonly x: number;
  readonly z: number;
  /** Unit vector pointing from the door into the maze. */
  readonly inX: number;
  readonly inZ: number;

  constructor(maze: Maze, rust: TexSet, wall: TexSet) {
    const e = maze.exit;
    this.x = maze.tileCenter(e.ti);
    this.z = maze.tileCenter(e.tj);
    this.inX = -e.dx;
    this.inZ = -e.dy;
    this.group.position.set(this.x, 0, this.z);
    this.group.rotation.y = Math.atan2(e.dx, e.dy); // local +z points out of the maze

    const C = WORLD.cell;
    const H = WORLD.height;
    const doorH = 2.55;
    const steel = new THREE.MeshStandardMaterial({
      map: rust.map,
      normalMap: rust.normalMap,
      roughnessMap: rust.roughnessMap,
      metalness: 0.75,
      roughness: 1,
    });
    const leafGeo = new THREE.BoxGeometry(C / 2 - 0.02, doorH, 0.1);
    const lLeaf = new THREE.Mesh(leafGeo, steel);
    lLeaf.position.set(C / 4, doorH / 2, 0);
    const rLeaf = new THREE.Mesh(leafGeo, steel);
    rLeaf.position.set(-C / 4, doorH / 2, 0);
    // Horizontal bars make the leaves read as a heavy gate.
    const barMat = new THREE.MeshStandardMaterial({ color: 0x3a3634, metalness: 0.8, roughness: 0.45 });
    for (const [leaf, sx] of [
      [lLeaf, 1],
      [rLeaf, -1],
    ] as const) {
      for (const y of [-0.8, 0, 0.8]) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(C / 2 - 0.2, 0.09, 0.05), barMat);
        bar.position.set(0, y, -0.07);
        leaf.add(bar);
      }
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.35, 0.06), barMat);
      handle.position.set((-sx * (C / 2 - 0.2)) / 2, 0, -0.1);
      leaf.add(handle);
    }
    this.left.position.set(-C / 2, 0, 0);
    this.left.add(lLeaf);
    this.right.position.set(C / 2, 0, 0);
    this.right.add(rLeaf);

    const wallMat = new THREE.MeshStandardMaterial({ map: wall.map, normalMap: wall.normalMap, roughnessMap: wall.roughnessMap, color: 0x9a9a9a });
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(C, H - doorH, WORLD.wall), wallMat);
    lintel.position.set(0, doorH + (H - doorH) / 2, 0);
    const jambGeo = new THREE.BoxGeometry(0.06, H, WORLD.wall);
    const jl = new THREE.Mesh(jambGeo, wallMat);
    jl.position.set(-C / 2 - 0.03, H / 2, 0);
    const jr = jl.clone();
    jr.position.x = C / 2 + 0.03;

    // A caged work lamp on a bracket above the door, on the maze side: weak and stuttering while
    // the door is locked, steady once the keys are in. A stencilled EXIT on the lintel.
    this.lampMat = wallBulb(this.group, 0, doorH + 0.22, -WORLD.wall / 2, Math.PI);
    const sign = stencilTexture('EXIT', '#cfc8b4', 4242);
    const signMat = new THREE.MeshStandardMaterial({ map: sign.tex, transparent: true, depthWrite: false, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2 });
    const signMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.34 * sign.aspect, 0.34), signMat);
    signMesh.position.set(0.75, doorH + 0.22, -WORLD.wall / 2 - 0.005);
    signMesh.rotation.y = Math.PI;

    // Light beyond the door: only visible once it opens.
    // A short corridor that brightens toward a far, overexposed end.
    const tunnelGeo = new THREE.BoxGeometry(C, H, 7, 1, 1, 8);
    const tp = tunnelGeo.getAttribute('position');
    const tc: number[] = [];
    for (let i = 0; i < tp.count; i++) {
      const k = (tp.getZ(i) + 3.5) / 7; // 0 at the doorway, 1 at the far end
      const v = 0.01 + Math.pow(k, 3) * 1.2;
      tc.push(v * 0.92, v * 0.96, v);
    }
    tunnelGeo.setAttribute('color', new THREE.Float32BufferAttribute(tc, 3));
    const tunnelMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false });
    this.tunnel = new THREE.Mesh(tunnelGeo, tunnelMat);
    this.tunnel.position.set(0, H / 2, WORLD.wall / 2 + 3.5);
    this.tunnel.visible = false;

    this.group.add(this.left, this.right, lintel, jl, jr, signMesh, this.tunnel);
    for (const mesh of [lLeaf, rLeaf, lintel, jl, jr]) photoOccluder(mesh);

    const lp = new THREE.Vector3(0, doorH + 0.05, -WORLD.wall / 2 - 0.45).applyEuler(this.group.rotation).add(this.group.position);
    this.lamp = { x: lp.x, y: lp.y, z: lp.z, color: new THREE.Color(LIGHT.bulb), power: 2.4, mode: 'flicker', level: 1, bulb: this.lampMat, seed: 0, priority: 60 };
  }

  unlock() {
    if (this.state !== 'locked') return;
    this.state = 'unlocked';
    this.lamp.mode = 'steady';
    this.lamp.power = 5;
  }

  open() {
    if (this.state !== 'unlocked') return;
    this.state = 'opening';
    this.tunnel.visible = true;
  }

  update(dt: number) {
    if (this.state === 'opening' || this.state === 'open') {
      this.openT = Math.min(1, this.openT + dt / 1.8);
      const e = 1 - Math.pow(1 - this.openT, 3);
      this.left.rotation.y = -e * 1.75;
      this.right.rotation.y = e * 1.75;
      if (this.openT >= 1) this.state = 'open';
      // Once ajar, the doorway itself becomes the brightest lamp in the maze.
      this.lamp.color.setHex(0xe8f0ff);
      this.lamp.power = 3 + e * 9;
      this.lamp.x = this.x + this.inX * 0.9;
      this.lamp.z = this.z + this.inZ * 0.9;
      this.lamp.y = 1.4;
    }
  }
}

// ---------------------------------------------------------------- set dressing

export function buildDecals(maze: Maze, rnd: () => number, scratch: THREE.Texture[], parent: THREE.Object3D) {
  // Claw marks on walls next to dead ends, and glossy puddles on the floor.
  const decalMat = scratch.map((t) => new THREE.MeshStandardMaterial({ map: t, transparent: true, depthWrite: false, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2 }));
  const geo = new THREE.PlaneGeometry(1.3, 1.3);
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (const de of maze.deadEnds()) {
    if (rnd() > 0.45) continue;
    const c = maze.cellCenter(de.cx, de.cy);
    const closed = dirs.filter(([dx, dy]) => !maze.open(de.cx, de.cy, dx, dy));
    const [dx, dy] = closed[Math.floor(rnd() * closed.length)];
    const m = new THREE.Mesh(geo, decalMat[Math.floor(rnd() * decalMat.length)]);
    const off = WORLD.cell / 2 - 0.01;
    m.position.set(c.x + dx * off + (dy !== 0 ? (rnd() - 0.5) * 1.2 : 0), 1.1 + rnd() * 0.8, c.z + dy * off + (dx !== 0 ? (rnd() - 0.5) * 1.2 : 0));
    m.lookAt(c.x - dx * 10, m.position.y, c.z - dy * 10);
    m.rotation.z += (rnd() - 0.5) * 0.6;
    parent.add(m);
  }
  const puddleMat = new THREE.MeshStandardMaterial({ color: 0x050607, roughness: 0.04, metalness: 0.2, transparent: true, opacity: 0.75, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 });
  const pgeo = new THREE.CircleGeometry(1, 20);
  pgeo.rotateX(-Math.PI / 2);
  for (let cy = 0; cy < maze.ch; cy++)
    for (let cx = 0; cx < maze.cw; cx++) {
      if (rnd() > 0.22) continue;
      const c = maze.cellCenter(cx, cy);
      const p = new THREE.Mesh(pgeo, puddleMat);
      p.position.set(c.x + (rnd() - 0.5) * 1.4, 0.006, c.z + (rnd() - 0.5) * 1.4);
      p.scale.set(0.4 + rnd() * 0.8, 1, 0.3 + rnd() * 0.6);
      p.rotation.y = rnd() * Math.PI;
      parent.add(p);
    }
}
