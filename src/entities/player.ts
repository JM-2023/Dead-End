import * as THREE from 'three';
import { NOISE, PLAYER } from '../config';
import type { Maze } from '../world/maze';
import type { Input } from '../systems/input';

export interface PlayerSettings {
  sensitivity: number;
  invertY: boolean;
  headBob: boolean;
}

export type StepKind = 'sprint' | 'walk' | 'crouch' | 'land';

export interface BlinkSpot {
  x: number;
  z: number;
  dist: number;
  through: boolean;
}

/** First-person controller: movement, stamina, flashlight battery, health and the blink ability. */
export class Player {
  x = 0;
  z = 0;
  y = 0; // feet height (jumping)
  private vy = 0;
  yaw = 0;
  pitch = 0;
  private vx = 0;
  private vz = 0;
  speed = 0;
  crouch = 0; // 0 standing .. 1 crouched (smoothed)
  crouching = false;
  sprinting = false;
  stamina: number = PLAYER.staminaMax;
  private staminaIdle = 0;
  winded = false;
  maxHp = 3;
  hp = 3;
  alive = true;
  invulnT = 0;
  adrenalineT = 0; // after being hurt
  boostT = 0; // adrenaline pickup
  blinkCd = 0;
  battery = 1;
  flashlight = true;
  cryo = 0;
  private bobPhase = 0;
  private lastStepSign = 1;
  private bobAmp = 0;
  shake = 0;
  private grounded = true;
  deathT = 0;
  // Being hit: a shove, a stagger, and the head snapped toward whatever did it.
  private kx = 0;
  private kz = 0;
  staggerT = 0;
  private turnLeft = 0;
  private rollKick = 0;
  private pitchKick = 0;
  private killer: { x: number; z: number } | null = null;

  onStep: (kind: StepKind, noise: number) => void = () => {};

  reset(x: number, z: number, yaw: number, maxHp: number) {
    Object.assign(this, {
      x, z, y: 0, vy: 0, yaw, pitch: 0, vx: 0, vz: 0, speed: 0, crouch: 0, crouching: false, sprinting: false,
      stamina: PLAYER.staminaMax, staminaIdle: 0, winded: false, maxHp, hp: maxHp, alive: true, invulnT: 0,
      adrenalineT: 0, boostT: 0, blinkCd: 0, battery: 1, flashlight: true, cryo: 0, bobPhase: 0, shake: 0,
      grounded: true, deathT: 0, kx: 0, kz: 0, staggerT: 0, turnLeft: 0, rollKick: 0, pitchKick: 0, killer: null,
    });
  }

  /** Keep health/battery/items when moving to the next level, but refill what should refill. */
  carryOver(x: number, z: number, yaw: number) {
    const keep = { hp: this.hp, maxHp: this.maxHp, battery: Math.max(this.battery, 0.6), cryo: this.cryo };
    this.reset(x, z, yaw, keep.maxHp);
    Object.assign(this, keep);
  }

  get lookX(): number {
    return -Math.sin(this.yaw);
  }
  get lookZ(): number {
    return -Math.cos(this.yaw);
  }
  get eyeHeight(): number {
    return THREE.MathUtils.lerp(PLAYER.eye, PLAYER.crouchEye, this.crouch) + this.y;
  }

  update(dt: number, input: Input, maze: Maze, s: PlayerSettings) {
    // ---- look
    const look = input.consumeLook();
    // The shove from a hit carries on even while collapsing.
    const kd = Math.exp(-7 * dt);
    this.kx *= kd;
    this.kz *= kd;
    if (Math.abs(this.kx) + Math.abs(this.kz) > 0.05) {
      const n = Math.max(1, Math.ceil((Math.hypot(this.kx, this.kz) * dt) / 0.15));
      for (let i = 0; i < n; i++) {
        this.x += (this.kx * dt) / n;
        this.z += (this.kz * dt) / n;
        maze.resolveCircle(this, PLAYER.radius);
      }
    }
    if (!this.alive) return;
    const k = 0.0022 * s.sensitivity;
    this.yaw -= look.dx * k;
    this.pitch -= look.dy * k * (s.invertY ? -1 : 1);
    this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch));
    // Head snapped toward the attacker after a hit.
    const turn = this.turnLeft * (1 - Math.exp(-16 * dt));
    this.yaw += turn;
    this.turnLeft -= turn;
    this.staggerT = Math.max(0, this.staggerT - dt);

    // ---- timers
    this.invulnT = Math.max(0, this.invulnT - dt);
    this.adrenalineT = Math.max(0, this.adrenalineT - dt);
    this.boostT = Math.max(0, this.boostT - dt);
    this.blinkCd = Math.max(0, this.blinkCd - dt);
    this.shake = Math.max(0, this.shake - dt * 2.5);
    if (this.flashlight) {
      this.battery = Math.max(0, this.battery - PLAYER.batteryDrain * dt);
      if (this.battery <= 0) this.flashlight = false;
    }

    // ---- movement intent
    const ax = input.axis();
    const moving = Math.hypot(ax.x, ax.y) > 0.1;
    this.crouching = input.down('crouch');
    this.crouch += ((this.crouching ? 1 : 0) - this.crouch) * (1 - Math.exp(-10 * dt));
    const freeRun = this.adrenalineT > 0 || this.boostT > 0;
    const wantSprint = input.down('sprint') && ax.y > 0.3 && !this.crouching;
    this.sprinting = wantSprint && moving && !this.winded && (this.stamina > 0 || freeRun);

    let target = this.crouching ? PLAYER.crouch : this.sprinting ? PLAYER.sprint : PLAYER.walk;
    if (this.boostT > 0) target *= 1.12;
    if (this.staggerT > 0) target *= 0.4;
    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    const wx = (fx * ax.y + rx * ax.x) * target;
    const wz = (fz * ax.y + rz * ax.x) * target;
    const a = 1 - Math.exp(-PLAYER.accel * dt * (this.grounded ? 1 : 0.3));
    this.vx += (wx - this.vx) * a;
    this.vz += (wz - this.vz) * a;

    // ---- stamina
    if (this.sprinting && !freeRun) {
      this.stamina = Math.max(0, this.stamina - dt);
      this.staminaIdle = 0;
      if (this.stamina <= 0) this.winded = true;
    } else {
      this.staminaIdle += dt;
      if (this.staminaIdle > PLAYER.staminaDelay || freeRun) {
        this.stamina = Math.min(PLAYER.staminaMax, this.stamina + PLAYER.staminaRegen * dt * (moving ? 0.7 : 1.2));
      }
      if (this.winded && this.stamina >= PLAYER.staminaMax * PLAYER.windedUntil) this.winded = false;
    }

    // ---- jump & gravity
    if (input.pressed('jump') && this.grounded && !this.crouching) {
      this.vy = PLAYER.jumpVel;
      this.grounded = false;
    }
    if (!this.grounded) {
      this.vy -= PLAYER.gravity * dt;
      this.y += this.vy * dt;
      if (this.y <= 0) {
        this.y = 0;
        const impact = -this.vy;
        this.vy = 0;
        this.grounded = true;
        if (impact > 2) this.onStep('land', NOISE.land);
      }
    }

    // ---- integrate with sub-steps so nothing tunnels
    const dist = Math.hypot(this.vx, this.vz) * dt;
    const n = Math.max(1, Math.ceil(dist / 0.15));
    for (let i = 0; i < n; i++) {
      this.x += (this.vx * dt) / n;
      this.z += (this.vz * dt) / n;
      maze.resolveCircle(this, PLAYER.radius);
    }
    this.speed = Math.hypot(this.vx, this.vz);

    // ---- footsteps and head bob
    const stepLen = 0.6 + this.speed * 0.22;
    if (this.grounded && this.speed > 0.4) {
      this.bobPhase += (this.speed / stepLen) * Math.PI * dt;
      const sign = Math.sign(Math.sin(this.bobPhase)) || 1;
      if (sign !== this.lastStepSign) {
        const kind: StepKind = this.crouching ? 'crouch' : this.sprinting ? 'sprint' : 'walk';
        const base = kind === 'sprint' ? NOISE.sprintStep : kind === 'crouch' ? NOISE.crouchStep : NOISE.walkStep;
        this.onStep(kind, base * Math.min(1, this.speed / target + 0.2));
      }
      this.lastStepSign = sign;
    }
    const want = !s.headBob ? 0 : this.speed < 0.4 ? 0 : this.crouching ? 0.018 : this.sprinting ? 0.06 : 0.035;
    this.bobAmp += (want - this.bobAmp) * (1 - Math.exp(-8 * dt));
  }

  /**
   * Where a blink would land: the farthest free spot within range along the look (or movement)
   * direction. Walls in between do not matter, so a blink can go straight through one.
   */
  blinkTarget(maze: Maze, input: Input, out: BlinkSpot): boolean {
    if (!this.alive) return false;
    const ax = input.axis();
    let dx = -Math.sin(this.yaw);
    let dz = -Math.cos(this.yaw);
    if (Math.hypot(ax.x, ax.y) > 0.2) {
      const rx = Math.cos(this.yaw);
      const rz = -Math.sin(this.yaw);
      dx = dx * ax.y + rx * ax.x;
      dz = dz * ax.y + rz * ax.x;
      const l = Math.hypot(dx, dz);
      dx /= l;
      dz /= l;
    }
    for (let d = PLAYER.blinkDist; d >= PLAYER.blinkMin; d -= 0.1) {
      const x = this.x + dx * d;
      const z = this.z + dz * d;
      if (!maze.circleFree(x, z, PLAYER.radius)) continue;
      out.x = x;
      out.z = z;
      out.dist = d;
      out.through = !maze.lineClear(this.x, this.z, x, z, 0.1);
      return true;
    }
    return false;
  }

  blinkTo(spot: BlinkSpot) {
    this.x = spot.x;
    this.z = spot.z;
    this.blinkCd = PLAYER.blinkCooldown;
  }

  /** Returns true if the hit landed. */
  hurt(): boolean {
    if (this.invulnT > 0 || !this.alive) return false;
    this.hp -= 1;
    this.invulnT = PLAYER.invuln;
    this.shake = 1;
    if (this.hp <= 0) {
      this.hp = 0;
      this.alive = false;
      this.deathT = 0;
    } else {
      this.adrenalineT = PLAYER.adrenaline;
      this.winded = false;
      this.stamina = Math.max(this.stamina, PLAYER.staminaMax * 0.5);
    }
    return true;
  }

  /** Ease the view toward a point (the face of whatever is attacking), at the given rate. */
  lookToward(x: number, y: number, z: number, rate: number, dt: number) {
    const dx = x - this.x;
    const dz = z - this.z;
    const h = Math.hypot(dx, dz);
    if (h < 0.05) return;
    const k = 1 - Math.exp(-rate * dt);
    let dy = Math.atan2(-dx, -dz) - this.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw += dy * k;
    const pitch = Math.atan2(y - this.eyeHeight, h);
    this.pitch += (Math.max(-0.6, Math.min(0.7, pitch)) - this.pitch) * k;
  }

  /** A hit from something standing at (fromX, fromZ): get shoved away and turned to face it. */
  react(fromX: number, fromZ: number) {
    const dx = this.x - fromX;
    const dz = this.z - fromZ;
    const d = Math.hypot(dx, dz) || 1;
    this.kx = (dx / d) * 4.2;
    this.kz = (dz / d) * 4.2;
    this.vx = 0;
    this.vz = 0;
    this.staggerT = 0.55;
    // Looking along (-sin yaw, -cos yaw) toward the attacker means yaw = atan2(dx, dz).
    let delta = Math.atan2(dx, dz) - this.yaw;
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    this.turnLeft = delta * 0.6;
    this.rollKick = (delta >= 0 ? 1 : -1) * 0.2;
    this.pitchKick = 0.16;
    this.killer = { x: fromX, z: fromZ };
  }

  /** How far the held torch swings with your stride, in view space (x right, y up). */
  handBob(out: THREE.Vector2): THREE.Vector2 {
    const s = Math.sin(this.bobPhase);
    return out.set(s * this.bobAmp * 0.28, -Math.abs(s) * this.bobAmp * 0.35 - (this.sprinting ? 0.025 : 0) - (this.crouching ? 0.008 : 0));
  }

  applyCamera(cam: THREE.PerspectiveCamera, dt: number) {
    let ex = this.x;
    let ey = this.eyeHeight;
    let ez = this.z;
    let roll = 0;
    let pitch = this.pitch;
    if (this.alive) {
      ey += (Math.abs(Math.sin(this.bobPhase)) - 0.5) * this.bobAmp;
      const sway = Math.sin(this.bobPhase) * this.bobAmp * 0.5;
      ex += Math.cos(this.yaw) * sway;
      ez += -Math.sin(this.yaw) * sway;
      roll = Math.sin(this.bobPhase) * this.bobAmp * 0.25;
    } else {
      // Knocked onto your back, looking up at the thing standing over you.
      this.deathT += dt;
      const t = Math.min(1, this.deathT / 1.0);
      const e = t * t * (3 - 2 * t);
      if (this.killer) {
        let d = Math.atan2(this.x - this.killer.x, this.z - this.killer.z) - this.yaw;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        this.yaw += d * (1 - Math.exp(-5 * dt));
      }
      ey = THREE.MathUtils.lerp(this.eyeHeight, 0.32, e);
      roll = e * 0.3;
      pitch = THREE.MathUtils.lerp(this.pitch, 0.82, e);
    }
    this.rollKick *= Math.exp(-5 * dt);
    this.pitchKick *= Math.exp(-6 * dt);
    roll += this.rollKick;
    pitch += this.pitchKick;
    if (this.shake > 0) {
      const s = this.shake * this.shake * 0.08;
      ex += (Math.random() - 0.5) * s;
      ey += (Math.random() - 0.5) * s;
      roll += (Math.random() - 0.5) * s;
    }
    cam.position.set(ex, ey, ez);
    cam.rotation.set(pitch, this.yaw, roll, 'YXZ');
  }
}
