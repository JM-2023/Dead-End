import * as THREE from 'three';
import { CreatureModel } from '../entities/creature';
import type { Maze } from '../world/maze';
import type { Lamp } from '../world/props';
import type { AudioSys, Clip, Emitter } from './audio';

/**
 * The director: while nothing is hunting the player, it waits a while and then stages something,
 * so the quiet stretches never feel safe. Nothing it does can hurt; it only frightens.
 */

export interface DirectorHost {
  maze: Maze;
  t: number;
  player: { x: number; z: number; lookX: number; lookZ: number; flashlight: boolean; alive: boolean };
  lamps: Lamp[];
  world: THREE.Object3D;
  audio: AudioSys;
  /** Path distance from the player to the nearest creature, and whether one is hunting. */
  threat: { d: number; hunting: boolean };
  /** Above 1: events come more often. */
  pace: number;
  fright(amount: number): void;
  torchCut(seconds: number): void;
}

type EventName = 'steps' | 'distant' | 'burst' | 'blackout' | 'apparition' | 'whisper' | 'bang' | 'breath';

const WEIGHTS: Record<EventName, number> = {
  steps: 1.3,
  distant: 0.9,
  burst: 1,
  blackout: 0.8,
  apparition: 1,
  whisper: 0.8,
  bang: 0.9,
  breath: 0.7,
};

export class Director {
  private timer = 16;
  private last: EventName | null = null;
  private steps: { e: Emitter; x: number; z: number; dx: number; dz: number; left: number; next: number } | null = null;
  private ghost: { model: CreatureModel; x: number; z: number; born: number; seen: boolean; vanishAt: number; light: Lamp; lamps: Lamp[] } | null = null;
  private blackout: { start: number; end: number; x: number; z: number } | null = null;
  private sparks: { pts: THREE.Points; vel: Float32Array; life: number } | null = null;
  private temp: Emitter[] = [];

  reset() {
    this.dispose();
    this.timer = 14 + Math.random() * 8;
    this.last = null;
  }

  dispose() {
    if (this.ghost) this.removeGhost();
    this.steps?.e.dispose();
    this.steps = null;
    this.blackout = null;
    if (this.sparks) {
      this.sparks.pts.removeFromParent();
      this.sparks.pts.geometry.dispose();
      (this.sparks.pts.material as THREE.Material).dispose();
      this.sparks = null;
    }
    for (const e of this.temp) e.dispose();
    this.temp = [];
  }

  /** Extra brightness factor for a lamp (1 = untouched). */
  lampScale(l: Lamp, t: number): number {
    const b = this.blackout;
    if (!b || t > b.end + 0.6) return 1;
    if (Math.hypot(l.x - b.x, l.z - b.z) > 22) return 1;
    const k = t - b.start;
    if (k < 0.7) return Math.sin(t * 60 + l.seed) > 0.1 ? 1 : 0.05;
    if (t < b.end) return 0.03;
    return Math.min(1, (t - b.end) / 0.6);
  }

  update(dt: number, h: DirectorHost) {
    this.updateSteps(h);
    this.updateGhost(dt, h);
    this.updateSparks(dt);
    if (this.blackout && h.t > this.blackout.end + 0.6) this.blackout = null;

    const calm = h.player.alive && !h.threat.hunting && h.threat.d > 13 && !this.ghost && !this.steps;
    if (!calm) return;
    this.timer -= dt * h.pace;
    if (this.timer > 0) return;
    this.timer = 18 + Math.random() * 24;
    this.fire(h);
  }

  private fire(h: DirectorHost) {
    const options = (Object.keys(WEIGHTS) as EventName[]).filter((e) => e !== this.last);
    let total = 0;
    for (const e of options) total += WEIGHTS[e];
    for (let tries = 0; tries < 6; tries++) {
      let v = Math.random() * total;
      let pick: EventName = options[0];
      for (const e of options) {
        v -= WEIGHTS[e];
        if (v <= 0) {
          pick = e;
          break;
        }
      }
      if (this.run(pick, h)) {
        this.last = pick;
        return;
      }
    }
    this.run('whisper', h);
  }

  private behind(h: DirectorHost, d: number) {
    return { x: h.player.x - h.player.lookX * d, z: h.player.z - h.player.lookZ * d };
  }

  private farPoint(h: DirectorHost): { x: number; z: number } | null {
    const m = h.maze;
    for (let i = 0; i < 30; i++) {
      const c = m.cellCenter(Math.floor(Math.random() * m.cw), Math.floor(Math.random() * m.ch));
      const d = Math.hypot(c.x - h.player.x, c.z - h.player.z);
      if (d > 16 && d < 34 && !m.pointSolid(c.x, c.z)) return c;
    }
    return null;
  }

  private run(e: EventName, h: DirectorHost): boolean {
    const p = h.player;
    const m = h.maze;
    const a = h.audio;
    switch (e) {
      case 'steps': {
        const emitter = a.emitter();
        if (!emitter) return false;
        const s = this.behind(h, 7);
        this.steps = { e: emitter, x: s.x, z: s.z, dx: p.lookX, dz: p.lookZ, left: 6, next: h.t + 0.3 };
        h.fright(10);
        return true;
      }
      case 'distant': {
        const at = this.farPoint(h);
        const emitter = a.emitter();
        if (!at || !emitter) return false;
        emitter.update(at.x, 1.5, at.z, true, 0.4);
        const clips: Clip[] = ['roar_far', 'growl_lurk', 'growl_search'];
        a.play(clips[Math.floor(Math.random() * clips.length)], { to: emitter, vol: 0.55, rate: 0.75 + Math.random() * 0.15 });
        this.temp.push(emitter);
        window.setTimeout(() => {
          emitter.dispose();
          this.temp = this.temp.filter((x) => x !== emitter);
        }, 7000);
        h.fright(6);
        return true;
      }
      case 'burst': {
        let best: Lamp | null = null;
        let bd = Infinity;
        for (const l of h.lamps) {
          if (!l.bulb || l.priority || (l.mode !== 'steady' && l.mode !== 'flicker' && l.mode !== 'dying')) continue;
          const dx = l.x - p.x;
          const dz = l.z - p.z;
          const d = Math.hypot(dx, dz);
          if (d < 3.5 || d > 13 || (dx * p.lookX + dz * p.lookZ) / d < 0.35 || !m.lineClear(p.x, p.z, l.x, l.z)) continue;
          if (d < bd) {
            bd = d;
            best = l;
          }
        }
        if (!best) return false;
        const lamp = best;
        lamp.mode = 'burst';
        lamp.flash = h.t + 0.14;
        window.setTimeout(() => {
          lamp.mode = 'off';
        }, 160);
        a.spatial(lamp.x, lamp.y, lamp.z, false, (d) => a.glassPop(d));
        this.spawnSparks(h.world, lamp.x, lamp.y - 0.05, lamp.z);
        h.fright(9);
        return true;
      }
      case 'blackout': {
        this.blackout = { start: h.t, end: h.t + 3.4, x: p.x, z: p.z };
        a.powerDown();
        window.setTimeout(() => h.torchCut(0.9), 500);
        h.fright(10);
        return true;
      }
      case 'apparition': {
        if (!p.flashlight) return false;
        let spot: { x: number; z: number } | null = null;
        for (let d = 10; d >= 7; d -= 0.5) {
          const x = p.x + p.lookX * d;
          const z = p.z + p.lookZ * d;
          if (m.circleFree(x, z, 0.45) && m.lineClear(p.x, p.z, x, z)) {
            spot = { x, z };
            break;
          }
        }
        if (!spot) return false;
        const model = new CreatureModel();
        model.makeShade();
        model.root.position.set(spot.x, 0, spot.z);
        model.root.rotation.y = Math.atan2(p.x - spot.x, p.z - spot.z);
        h.world.add(model.root);
        // A cold light just behind it, so it stands out as a silhouette instead of vanishing into the dark.
        let lx = spot.x + p.lookX * 1.1;
        let lz = spot.z + p.lookZ * 1.1;
        if (!m.circleFree(lx, lz, 0.3)) {
          lx = spot.x + p.lookX * 0.5;
          lz = spot.z + p.lookZ * 0.5;
        }
        const light: Lamp = { x: lx, y: 2.3, z: lz, color: new THREE.Color(0xd2d9e6), power: 14, mode: 'steady', level: 1, bulb: null, seed: 3, priority: 10000 };
        h.lamps.push(light);
        this.ghost = { model, x: spot.x, z: spot.z, born: h.t, seen: false, vanishAt: Infinity, light, lamps: h.lamps };
        return true;
      }
      case 'whisper':
        a.whisper(Math.random() < 0.5 ? -0.85 : 0.85);
        h.fright(6);
        return true;
      case 'bang': {
        const at = this.farPoint(h);
        if (!at) return false;
        a.spatial(at.x, 1.5, at.z, true, (d) => a.metalBang(d), 6);
        h.fright(7);
        return true;
      }
      case 'breath': {
        const s = this.behind(h, 0.9);
        a.spatial(s.x, 1.65, s.z, false, (d) => a.breathBehind(d), 6);
        h.fright(16);
        return true;
      }
    }
  }

  private updateSteps(h: DirectorHost) {
    const s = this.steps;
    if (!s || h.t < s.next) return;
    // Each step lands a little closer; the last ones hurry. Then nothing.
    s.x += s.dx * 0.75;
    s.z += s.dz * 0.75;
    const occluded = !h.maze.lineClear(h.player.x, h.player.z, s.x, s.z);
    s.e.update(s.x, 0.3, s.z, occluded, 0.7);
    h.audio.monsterStep(s.e, 0.65);
    s.left--;
    s.next = h.t + (s.left > 2 ? 0.55 : 0.36);
    if (s.left <= 0) {
      const e = s.e;
      window.setTimeout(() => e.dispose(), 2000);
      this.steps = null;
    }
  }

  private updateGhost(dt: number, h: DirectorHost) {
    const g = this.ghost;
    if (!g) return;
    const p = h.player;
    const dx = g.x - p.x;
    const dz = g.z - p.z;
    const d = Math.hypot(dx, dz);
    if ((dx * p.lookX + dz * p.lookZ) / d > 0.9 && p.flashlight) g.seen = true;
    g.model.update(dt, { speed: 0, pose: 'sniff', poseT: 0, agitation: 0.6, eye: new THREE.Color(0.75, 0.82, 1.0) });
    if (g.vanishAt === Infinity && (h.t - g.born > 2.6 || d < 5 || !p.flashlight)) {
      // Kill the light, and when it comes back it is gone.
      h.torchCut(0.35);
      g.vanishAt = h.t + 0.08;
      if (g.seen) {
        h.audio.sting();
        h.fright(24);
      }
    }
    if (h.t >= g.vanishAt) this.removeGhost();
  }

  private removeGhost() {
    const g = this.ghost!;
    const i = g.lamps.indexOf(g.light);
    if (i >= 0) g.lamps.splice(i, 1);
    g.model.root.removeFromParent();
    g.model.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry && !mesh.geometry.userData.shared) mesh.geometry.dispose();
    });
    this.ghost = null;
  }

  private spawnSparks(parent: THREE.Object3D, x: number, y: number, z: number) {
    if (this.sparks) {
      this.sparks.pts.removeFromParent();
      this.sparks.pts.geometry.dispose();
      (this.sparks.pts.material as THREE.Material).dispose();
    }
    const N = 40;
    const pos = new Float32Array(N * 3);
    const vel = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      pos.set([x, y, z], i * 3);
      vel.set([(Math.random() - 0.5) * 3, Math.random() * 1.2, (Math.random() - 0.5) * 3], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color: new THREE.Color(3, 2.3, 1.4), size: 0.04, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    pts.frustumCulled = false;
    parent.add(pts);
    this.sparks = { pts, vel, life: 1.2 };
  }

  private updateSparks(dt: number) {
    const s = this.sparks;
    if (!s) return;
    s.life -= dt;
    const attr = s.pts.geometry.getAttribute('position') as THREE.BufferAttribute;
    const pos = attr.array as Float32Array;
    for (let i = 0; i < pos.length / 3; i++) {
      s.vel[i * 3 + 1] -= 9.8 * dt;
      pos[i * 3] += s.vel[i * 3] * dt;
      pos[i * 3 + 1] = Math.max(0.01, pos[i * 3 + 1] + s.vel[i * 3 + 1] * dt);
      pos[i * 3 + 2] += s.vel[i * 3 + 2] * dt;
    }
    attr.needsUpdate = true;
    (s.pts.material as THREE.PointsMaterial).opacity = Math.max(0, s.life / 1.2);
    if (s.life <= 0) {
      s.pts.removeFromParent();
      s.pts.geometry.dispose();
      (s.pts.material as THREE.Material).dispose();
      this.sparks = null;
    }
  }
}
