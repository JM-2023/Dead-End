import * as THREE from 'three';
import { MONSTER } from '../config';
import type { Maze, P2 } from '../world/maze';
import { Field } from '../world/nav';
import { CreatureModel, type Pose } from './creature';

export type MState = 'patrol' | 'investigate' | 'alert' | 'chase' | 'search' | 'attack' | 'recover' | 'stunned' | 'feed';
/** Recorded voices (each with several takes) and synthesised body sounds. */
export type MonsterVoice = 'roar_spot' | 'growl_ambush' | 'growl_lurk' | 'growl_search' | 'growl_warn' | 'bite' | 'growl_feed';
export type MonsterSound = MonsterVoice | 'breath' | 'breath_hard' | 'swipe' | 'tear';

export interface PlayerView {
  x: number;
  z: number;
  crouching: boolean;
  flashlight: boolean;
  lookX: number;
  lookZ: number;
  alive: boolean;
}

export interface MonsterCtx {
  maze: Maze;
  playerField: Field;
  player: PlayerView;
  diff: { speed: number; sight: number; hunt: number };
  speedBoost: number;
  others: Monster[];
  rnd: () => number;
  hitPlayer(m: Monster): boolean;
  sound(m: Monster, s: MonsterSound): void;
  step(m: Monster, loud: number): void;
  spotted(m: Monster): void;
}

const EYE: Record<string, THREE.Color> = {
  calm: new THREE.Color(0.9, 0.72, 0.45),
  curious: new THREE.Color(1.0, 0.5, 0.12),
  hunting: new THREE.Color(1.0, 0.08, 0.04),
  frozen: new THREE.Color(0.35, 0.85, 1.0),
};

const COS_HALF_FOV = Math.cos(((MONSTER.fovDeg / 2) * Math.PI) / 180);

/**
 * Patrol -> (noise) investigate -> (seen) alert/roar -> chase -> attack/recover,
 * and when the trail goes cold: search -> patrol. A frozen monster is harmless for a while.
 */
export class Monster {
  readonly model: CreatureModel;
  x: number;
  z: number;
  yaw = 0;
  private vel = 0;
  state: MState = 'patrol';
  private stateT = 0;
  awareness = 0;
  sees = false;
  private los = false;
  private field: Field;
  private goalSet = false;
  private goal: P2 = { x: 0, z: 0 };
  private fastInvestigate = false;
  private lastSeen: P2 = { x: 0, z: 0 };
  private lostT = 0;
  private thinkT = 0;
  private steerT = 0;
  private steer: P2 = { x: 0, z: 0 };
  private hasSteer = false;
  private huntT: number;
  private growlT = 4;
  private breathT = 2;
  /** Seconds since its last growl or roar: it only breathes audibly in between. */
  private quietT = 10;
  /** Bites taken over a body. It stops after a few; nothing should loop under the death screen. */
  private feedBites = 0;
  private pauseT = 0;
  private search: P2 = { x: 0, z: 0 };
  private struck = false;
  private recoverFor = 1;
  /** Seconds left before it may strike again, after landing a blow. */
  private satedT = 0;
  private bestLeft = Infinity;
  private stuckT = 0;
  private ctx: MonsterCtx | null = null;

  constructor(maze: Maze, x: number, z: number, rnd: () => number) {
    this.model = new CreatureModel();
    this.x = x;
    this.z = z;
    this.yaw = rnd() * Math.PI * 2;
    this.field = new Field(maze);
    this.huntT = 20 + rnd() * 10;
    this.model.onStep = (loud) => this.ctx?.step(this, loud * Math.min(1, this.vel / 3 + 0.3));
    this.sync();
  }

  /** Speed factor while sated: satedSpeed at first, back to 1 as the window runs out. */
  get satedPace(): number {
    return 1 - (1 - MONSTER.satedSpeed) * Math.min(1, this.satedT / MONSTER.satedEase);
  }

  /** It landed a blow recently and will not strike again yet. */
  get sated(): boolean {
    return this.satedT > 0;
  }

  get hunting(): boolean {
    return this.state === 'chase' || this.state === 'alert' || this.state === 'attack' || this.state === 'recover' || this.state === 'feed';
  }

  /** It got the player: stand over the body. */
  killed() {
    this.set('feed');
    this.feedBites = 0;
  }

  private say(ctx: MonsterCtx, s: MonsterVoice) {
    ctx.sound(this, s);
    this.quietT = 0;
  }

  private set(s: MState) {
    this.state = s;
    this.stateT = 0;
  }

  private setGoal(x: number, z: number) {
    this.goal.x = x;
    this.goal.z = z;
    this.field.compute(x, z);
    this.goalSet = true;
    this.steerT = 0;
    this.bestLeft = Infinity;
    this.stuckT = 0;
  }

  /** True once the goal is reached, or when no progress toward it has been made for a while. */
  private arrived(dt: number, within: number): boolean {
    const left = this.field.at(this.x, this.z);
    if (left < this.bestLeft - 0.4) {
      this.bestLeft = left;
      this.stuckT = 0;
    } else this.stuckT += dt;
    return Math.hypot(this.goal.x - this.x, this.goal.z - this.z) < within || this.stuckT > 5;
  }

  private investigate(x: number, z: number, fast: boolean) {
    this.set('investigate');
    this.fastInvestigate = fast;
    this.setGoal(x, z);
  }

  private enterSearch(x: number, z: number, ctx: MonsterCtx) {
    this.set('search');
    this.search.x = x;
    this.search.z = z;
    this.goalSet = false;
    this.pauseT = 1.2;
    if (ctx.rnd() < 0.6) this.say(ctx, 'growl_search');
  }

  /** A noise was made `pathDist` metres away (through the maze) with the given audible radius. */
  hear(x: number, z: number, radius: number, pathDist: number, ctx: MonsterCtx) {
    if (this.state === 'stunned' || pathDist > radius) return;
    const strength = 1 - pathDist / radius;
    if (this.hunting) {
      this.lastSeen.x = x;
      this.lastSeen.z = z;
      this.lostT = Math.min(this.lostT, MONSTER.loseTime * 0.5);
      return;
    }
    this.awareness = Math.min(1.2, this.awareness + 0.12 + strength * 0.4);
    if (this.state !== 'investigate' || strength > 0.3) {
      if (this.state === 'patrol' && ctx.rnd() < 0.5) this.say(ctx, 'growl_warn');
      this.investigate(x, z, strength > 0.55);
    }
  }

  stun() {
    this.set('stunned');
    this.awareness = 0;
    this.vel = 0;
  }

  private perceive(ctx: MonsterCtx, dist: number, dx: number, dz: number) {
    const p = ctx.player;
    if (!p.alive || this.state === 'stunned') {
      this.sees = false;
      return;
    }
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const cosA = (dx * fx + dz * fz) / Math.max(dist, 1e-3);
    const range = (p.flashlight ? MONSTER.sight : p.crouching ? MONSTER.sightCrouchDark : MONSTER.sightDark) * ctx.diff.sight;
    this.los = dist < 32 && ctx.maze.lineClear(this.x, this.z, p.x, p.z);
    const sees = this.los && (dist < MONSTER.closeSense || (cosA >= COS_HALF_FOV && dist < range));
    let beam = false;
    if (!sees && this.los && p.flashlight && dist < MONSTER.beamNotice * ctx.diff.sight) {
      // The beam is shining on it: it notices the light even when facing away.
      beam = p.lookX * (-dx / dist) + p.lookZ * (-dz / dist) > 0.9;
    }
    this.sees = sees;
    if (sees) {
      this.lastSeen.x = p.x;
      this.lastSeen.z = p.z;
      this.lostT = 0;
    }
    if (sees || beam) {
      const gain = sees ? THREE.MathUtils.lerp(4.5, 0.9, Math.min(1, dist / range)) : 0.6;
      const wary = this.state === 'search' || this.state === 'investigate' ? 1.6 : 1;
      this.awareness = Math.min(1.2, this.awareness + gain * 0.1 * wary);
      if (beam && !sees && this.state === 'patrol') this.investigate(p.x, p.z, false);
    } else if (!this.hunting) {
      this.awareness = Math.max(0, this.awareness - 0.025);
    }
    if (this.awareness >= 1 && !this.hunting) {
      ctx.spotted(this);
      if (dist < 4.5) {
        this.set('chase');
        this.say(ctx, 'growl_ambush');
      } else {
        this.set('alert');
        this.say(ctx, 'roar_spot');
      }
      this.lostT = 0;
    }
  }

  update(dt: number, ctx: MonsterCtx) {
    this.ctx = ctx;
    this.stateT += dt;
    this.satedT = Math.max(0, this.satedT - dt);
    const p = ctx.player;
    const dx = p.x - this.x;
    const dz = p.z - this.z;
    const dist = Math.hypot(dx, dz);
    this.thinkT -= dt;
    if (this.thinkT <= 0) {
      this.thinkT = 0.1;
      this.perceive(ctx, dist, dx, dz);
    }

    const sp = ctx.diff.speed;
    let speed = 0;
    let useField: Field | null = null;
    let direct: P2 | null = null;
    let face: P2 | null = null;
    let pose: Pose = 'move';
    let poseT = 0;
    let agitation = 0.15;
    let eye = EYE.calm;
    let backoff = 0;

    switch (this.state) {
      case 'patrol': {
        this.huntT -= dt;
        this.growlT -= dt;
        if (this.growlT <= 0) {
          this.growlT = 8 + ctx.rnd() * 9;
          this.say(ctx, 'growl_lurk');
        }
        if (this.pauseT > 0) {
          this.pauseT -= dt;
          pose = 'sniff';
          break;
        }
        if (!this.goalSet || this.arrived(dt, 0.9)) {
          if (this.goalSet) this.pauseT = 1 + ctx.rnd() * 2.2;
          this.pickPatrolGoal(ctx);
        }
        speed = MONSTER.patrol * sp;
        useField = this.field;
        break;
      }
      case 'investigate': {
        agitation = 0.5;
        eye = EYE.curious;
        speed = (this.fastInvestigate ? MONSTER.chase * 0.85 : MONSTER.investigate) * sp;
        useField = this.field;
        if (this.arrived(dt, 1.0)) this.enterSearch(this.x, this.z, ctx);
        break;
      }
      case 'alert': {
        agitation = 1;
        eye = EYE.hunting;
        pose = 'roar';
        poseT = this.stateT / MONSTER.roarTime;
        face = p;
        if (this.stateT >= MONSTER.roarTime) this.set('chase');
        break;
      }
      case 'chase': {
        agitation = 1;
        eye = EYE.hunting;
        if (!p.alive) {
          this.enterSearch(this.x, this.z, ctx);
          break;
        }
        speed = Math.min(MONSTER.chaseMax, MONSTER.chase * sp * ctx.speedBoost);
        if (!this.sees) this.lostT += dt;
        if (this.lostT > MONSTER.loseTime) {
          this.investigate(this.lastSeen.x, this.lastSeen.z, true);
          break;
        }
        // Still sated from its last blow: it stalks at a distance rather than closing in, and gives
        // ground if it is too close, so a cornered player has room to slip past.
        if (this.satedT > 0 && this.sees && dist < MONSTER.holdOff) {
          face = p;
          if (dist < MONSTER.holdOff - 0.3) backoff = 0.9;
        } else if (this.sees && ctx.maze.sweepClear(this.x, this.z, p.x, p.z, MONSTER.radius * 0.9)) direct = p;
        else useField = ctx.playerField;
        if (dist <= MONSTER.attackRange && this.los && this.satedT <= 0) {
          this.set('attack');
          this.struck = false;
          this.say(ctx, 'bite');
        }
        this.growlT -= dt;
        if (this.growlT <= 0) {
          this.growlT = 3 + ctx.rnd() * 3;
          this.say(ctx, 'growl_ambush');
        }
        break;
      }
      case 'attack': {
        agitation = 1;
        eye = EYE.hunting;
        pose = 'attack';
        const total = MONSTER.windup + 0.3;
        poseT = Math.min(1, (this.stateT / MONSTER.windup) * 0.7);
        if (this.stateT > MONSTER.windup) poseT = 0.7 + ((this.stateT - MONSTER.windup) / 0.3) * 0.3;
        face = p;
        // Creep in while rearing up, then lunge, but only to arm's length (see the standoff below).
        speed = dist <= MONSTER.standoff + 0.05 ? 0 : this.stateT < MONSTER.windup ? 0.8 : 3.2;
        direct = p;
        if (!this.struck && this.stateT >= MONSTER.windup) {
          this.struck = true;
          ctx.sound(this, 'swipe');
          // Damage is only dealt if the player is *still* in reach when the claws land: it can be dodged.
          const stillThere = Math.hypot(p.x - this.x, p.z - this.z) <= MONSTER.hitRange && ctx.maze.lineClear(this.x, this.z, p.x, p.z);
          const hit = stillThere && ctx.hitPlayer(this);
          this.recoverFor = hit ? MONSTER.recoverHit : MONSTER.recoverMiss;
          if (hit) this.satedT = MONSTER.sated;
        }
        if (this.stateT >= total) this.set('recover');
        break;
      }
      case 'recover': {
        agitation = 0.8;
        eye = EYE.hunting;
        pose = 'sniff';
        face = p;
        // After landing a blow it steps back a little, which gives the player a moment to run.
        if (this.recoverFor === MONSTER.recoverHit && this.stateT < 0.6) backoff = 1.1;
        if (this.stateT >= this.recoverFor) {
          if (p.alive) this.set('chase');
          else this.enterSearch(this.x, this.z, ctx);
        }
        break;
      }
      case 'search': {
        agitation = 0.4;
        eye = EYE.curious;
        if (this.pauseT > 0) {
          this.pauseT -= dt;
          pose = 'sniff';
        } else {
          if (!this.goalSet || this.arrived(dt, 0.9)) {
            if (this.goalSet) this.pauseT = 0.8 + ctx.rnd() * 1.5;
            const m = ctx.maze;
            const c = m.cellOf(this.search.x, this.search.z);
            const nx = Math.max(0, Math.min(m.cw - 1, c.cx + Math.round((ctx.rnd() - 0.5) * 4)));
            const ny = Math.max(0, Math.min(m.ch - 1, c.cy + Math.round((ctx.rnd() - 0.5) * 4)));
            const g = m.cellCenter(nx, ny);
            this.setGoal(g.x, g.z);
          }
          speed = MONSTER.patrol * 1.25 * sp;
          useField = this.field;
        }
        if (this.stateT > MONSTER.searchTime) {
          this.set('patrol');
          this.goalSet = false;
        }
        break;
      }
      case 'feed': {
        agitation = 1;
        eye = EYE.hunting;
        face = p;
        if (dist > MONSTER.feedGap) {
          direct = p;
          speed = 1.1;
        }
        // Crouched over the body, tearing; the bite lands as the head jerks back.
        pose = 'feed';
        poseT = (this.stateT * 0.8) % 1;
        const was = ((this.stateT - dt) * 0.8) % 1;
        // A bite, tearing, a low growl over the body, one more tear: then it stays quiet.
        if (was < 0.58 && poseT >= 0.58 && this.feedBites < 4) {
          this.feedBites++;
          if (this.feedBites === 1) this.say(ctx, 'bite');
          else if (this.feedBites === 3) this.say(ctx, 'growl_feed');
          else ctx.sound(this, 'tear');
        }
        break;
      }
      case 'stunned': {
        eye = EYE.frozen;
        pose = 'stun';
        if (this.stateT >= MONSTER.stunTime) {
          this.awareness = 0.55;
          this.enterSearch(this.x, this.z, ctx);
        }
        break;
      }
    }

    // After a blow it moves slowly at first, then picks up again toward the end of the sated window.
    if (this.satedT > 0 && this.state !== 'attack' && this.state !== 'feed') speed *= this.satedPace;

    // ---- breathing, between growls; quicker and harsher when it is after you
    this.quietT += dt;
    this.breathT -= dt;
    if (this.breathT <= 0) {
      const hard = this.state === 'chase' || this.state === 'recover' || this.state === 'search';
      this.breathT = hard ? 1.2 + ctx.rnd() * 0.8 : 2.6 + ctx.rnd() * 2.4;
      const silent = this.state === 'stunned' || this.state === 'feed' || this.state === 'attack' || this.state === 'alert';
      if (!silent && this.quietT > 1.8) ctx.sound(this, hard ? 'breath_hard' : 'breath');
    }

    // ---- steering
    let target: P2 | null = direct;
    if (!target && useField) {
      this.steerT -= dt;
      if (this.steerT <= 0) {
        this.steerT = 0.15;
        this.hasSteer = useField.steer(this.x, this.z, MONSTER.radius, this.steer);
        if (!this.hasSteer && useField === this.field) this.goalSet = false;
      }
      if (this.hasSteer) target = this.steer;
    }
    const aim = target ?? face;
    if (aim) {
      const want = Math.atan2(aim.x - this.x, aim.z - this.z);
      let d = want - this.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      const turn = MONSTER.turnRate * dt * (this.state === 'chase' ? 1.4 : 1);
      this.yaw += Math.max(-turn, Math.min(turn, d));
      if (target) speed *= Math.max(0.25, Math.cos(d));
      else speed = 0;
    } else speed = 0;

    this.vel += (speed - this.vel) * (1 - Math.exp(-6 * dt));
    this.x += Math.sin(this.yaw) * (this.vel - backoff) * dt;
    this.z += Math.cos(this.yaw) * (this.vel - backoff) * dt;

    // Never walk into the player: its arms reach, its body stays at arm's length.
    const gap = this.state === 'feed' ? MONSTER.feedGap : MONSTER.standoff;
    const ox = this.x - p.x;
    const oz = this.z - p.z;
    const od = Math.hypot(ox, oz);
    if (od < gap) {
      const k = od > 1e-3 ? 1 / od : 0;
      const nx = k ? ox * k : -Math.sin(this.yaw);
      const nz = k ? oz * k : -Math.cos(this.yaw);
      this.x = p.x + nx * gap;
      this.z = p.z + nz * gap;
      this.vel = Math.min(this.vel, 0);
    }

    for (const o of ctx.others) {
      if (o === this) continue;
      const ox = this.x - o.x;
      const oz = this.z - o.z;
      const d = Math.hypot(ox, oz);
      if (d > 0.001 && d < 1.1) {
        this.x += (ox / d) * (1.1 - d) * 0.5;
        this.z += (oz / d) * (1.1 - d) * 0.5;
      }
    }
    ctx.maze.resolveCircle(this, MONSTER.radius);
    this.sync();
    this.model.update(dt, { speed: this.vel, pose, poseT, agitation, eye, view: dist });
  }

  private pickPatrolGoal(ctx: MonsterCtx) {
    const m = ctx.maze;
    if (this.huntT <= 0) {
      // Hunter instinct: drift toward where the player is, without knowing exactly.
      const [a, b] = MONSTER.huntInterval;
      this.huntT = (a + ctx.rnd() * (b - a)) / ctx.diff.hunt;
      const pc = m.cellOf(ctx.player.x, ctx.player.z);
      const nx = Math.max(0, Math.min(m.cw - 1, pc.cx + Math.round((ctx.rnd() - 0.5) * 5)));
      const ny = Math.max(0, Math.min(m.ch - 1, pc.cy + Math.round((ctx.rnd() - 0.5) * 5)));
      const g = m.cellCenter(nx, ny);
      this.setGoal(g.x, g.z);
      return;
    }
    const here = m.cellOf(this.x, this.z);
    for (let k = 0; k < 12; k++) {
      const cx = Math.floor(ctx.rnd() * m.cw);
      const cy = Math.floor(ctx.rnd() * m.ch);
      if (Math.abs(cx - here.cx) + Math.abs(cy - here.cy) < 4 && k < 11) continue;
      const g = m.cellCenter(cx, cy);
      this.setGoal(g.x, g.z);
      return;
    }
  }

  private sync() {
    this.model.root.position.set(this.x, 0, this.z);
    this.model.root.rotation.y = this.yaw;
  }
}
