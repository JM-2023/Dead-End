// Recorded clips come from the original Maze-Hunt project (the author's own creature recordings);
// everything else is synthesised here. Each creature sound has several takes, picked at random.
const FILES = import.meta.glob('../../assets/audio/*.mp3', { eager: true, import: 'default' }) as Record<string, string>;
const CLIPS: Record<string, string> = {};
for (const [path, url] of Object.entries(FILES)) CLIPS[path.slice(path.lastIndexOf('/') + 1, -4)] = url;

/** Sounds the game asks for by name. Creature sounds are pools of takes: name, name_2, name_3... */
export type Clip =
  | 'bite'
  | 'blink'
  | 'growl_ambush'
  | 'growl_feed'
  | 'growl_lurk'
  | 'growl_search'
  | 'growl_warn'
  | 'heartbeat'
  | 'hurt'
  | 'roar_far'
  | 'roar_spot';

/** Takes of one sound, in order: the first is the reference for loudness. */
export function takesOf(name: string, files: string[]): string[] {
  const re = new RegExp(`^${name}(_\\d+)?$`);
  return files.filter((f) => re.test(f)).sort((a, b) => (a === name ? -1 : b === name ? 1 : a.localeCompare(b, 'en', { numeric: true })));
}

/** Pick a take at random, never the one played last time (when there is a choice). */
export function pickTake<T>(takes: T[], last: T | undefined, rnd: () => number): T {
  if (takes.length < 2) return takes[0];
  const pool = takes.filter((t) => t !== last);
  return pool[Math.floor(rnd() * pool.length) % pool.length];
}

/** Loudness of the sounding part of a clip (quiet tails and gaps are left out). */
function activeRms(buf: AudioBuffer): number {
  const d = buf.getChannelData(0);
  let sum = 0;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    const v = d[i] * d[i];
    if (v > 1e-4) {
      sum += v;
      n++;
    }
  }
  return n ? Math.sqrt(sum / n) : 0;
}

export type Surface = 'brick' | 'tile' | 'concrete';

// How each floor sounds underfoot: the body of the step, its grit, a ring for hard tile, loose debris.
const SURFACES: Record<Surface, { body: number; q: number; decay: number; tick: number; grit: number; ring: number; debris: number }> = {
  brick: { body: 520, q: 1.0, decay: 0.12, tick: 3200, grit: 0.55, ring: 0, debris: 0.28 },
  tile: { body: 1150, q: 1.5, decay: 0.065, tick: 4600, grit: 0.7, ring: 2900, debris: 0.08 },
  concrete: { body: 380, q: 0.9, decay: 0.14, tick: 2500, grit: 0.35, ring: 0, debris: 0.16 },
};

async function decode(ctx: AudioContext, url: string): Promise<AudioBuffer> {
  let data: ArrayBuffer;
  if (url.startsWith('data:')) {
    // Inlined in the single-file build. Decoding by hand avoids fetch(), which strict CSPs may block.
    const bin = atob(url.slice(url.indexOf(',') + 1));
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    data = u8.buffer;
  } else {
    data = await (await fetch(url)).arrayBuffer();
  }
  return ctx.decodeAudioData(data);
}

/** A positional sound emitter (one per monster, one for the door) with wall occlusion. */
export class Emitter {
  readonly input: GainNode;
  private lp: BiquadFilterNode;
  private pan: PannerNode;
  private occl = 1;

  constructor(private a: AudioSys) {
    const ctx = a.ctx!;
    this.input = ctx.createGain();
    this.lp = ctx.createBiquadFilter();
    this.lp.type = 'lowpass';
    this.lp.frequency.value = 18000;
    this.pan = ctx.createPanner();
    this.pan.panningModel = 'HRTF';
    this.pan.distanceModel = 'inverse';
    this.pan.refDistance = 1.6;
    this.pan.rolloffFactor = 1.15;
    this.pan.maxDistance = 80;
    this.input.connect(this.lp).connect(this.pan);
    this.pan.connect(a.sfx);
    this.pan.connect(a.reverbSend);
  }

  /** occluded: no line of sight. pathRatio: straight distance / path distance (sound bends round corners). */
  update(x: number, y: number, z: number, occluded: boolean, pathRatio: number) {
    const ctx = this.a.ctx!;
    const t = ctx.currentTime;
    if (this.pan.positionX) {
      this.pan.positionX.setTargetAtTime(x, t, 0.03);
      this.pan.positionY.setTargetAtTime(y, t, 0.03);
      this.pan.positionZ.setTargetAtTime(z, t, 0.03);
    } else this.pan.setPosition(x, y, z);
    const want = occluded ? Math.max(0.3, Math.min(1, pathRatio)) : 1;
    this.occl += (want - this.occl) * 0.2;
    this.lp.frequency.setTargetAtTime(occluded ? 650 + 1800 * pathRatio : 18000, t, 0.08);
    this.input.gain.setTargetAtTime(this.occl, t, 0.08);
  }

  dispose() {
    this.input.disconnect();
    this.pan.disconnect();
  }
}

export class AudioSys {
  ctx: AudioContext | null = null;
  master!: GainNode;
  sfx!: GainNode;
  reverbSend!: GainNode;
  private amb!: GainNode;
  /** World sounds (everything in the maze). Faded out under the death and result screens. */
  private world!: GainNode;
  /** Menu clicks: never faded. */
  private uiBus!: GainNode;
  private buffers = new Map<string, AudioBuffer>();
  /** Gain that brings each take to the loudness of its sound's first take. */
  private level = new Map<string, number>();
  private takes = new Map<string, string[]>();
  private lastTake = new Map<string, string>();
  private foot = 1;
  private drone: OscillatorNode[] = [];
  /** The run is over (death, escape): the place stops making its little noises. */
  private hushed = false;
  private noise!: AudioBuffer;
  private ambTimers: number[] = [];
  private volume = 0.8;
  private tensionGain: GainNode | null = null;
  private tensionLp: BiquadFilterNode | null = null;
  private shrillGain: GainNode | null = null;
  ready = false;

  /** Must be called from a user gesture (click/tap). */
  async init() {
    if (this.ctx) {
      if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    this.master.connect(comp).connect(ctx.destination);
    this.world = ctx.createGain();
    this.world.connect(this.master);
    this.uiBus = ctx.createGain();
    this.uiBus.connect(this.master);
    this.sfx = ctx.createGain();
    this.sfx.connect(this.world);
    this.amb = ctx.createGain();
    this.amb.gain.value = AMB_LEVEL;
    this.amb.connect(this.master);

    // Long, dark convolution reverb: the sound of wet concrete tunnels.
    const rev = ctx.createConvolver();
    rev.buffer = this.impulse(2.6);
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.38;
    const revOut = ctx.createGain();
    revOut.gain.value = 0.75;
    this.reverbSend.connect(rev).connect(revOut).connect(this.world);

    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    await Promise.all(
      Object.keys(CLIPS).map(async (k) => {
        try {
          this.buffers.set(k, await decode(ctx, CLIPS[k]));
        } catch {
          /* a missing clip only means silence */
        }
      }),
    );
    // Group the takes of each sound and level them to its first take, which the mix was tuned on.
    const names = [...this.buffers.keys()];
    for (const n of names) {
      if (/_\d+$/.test(n)) continue;
      const takes = takesOf(n, names);
      this.takes.set(n, takes);
      const ref = activeRms(this.buffers.get(n)!);
      for (const t of takes) {
        const r = activeRms(this.buffers.get(t)!);
        this.level.set(t, r > 0 && ref > 0 ? Math.min(2.5, Math.max(0.4, ref / r)) : 1);
      }
    }
    this.startAmbience();
    this.ready = true;
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  /**
   * Fade every sound in the maze to `to` (0..1) over about `sec` seconds. The ambient bed (drone
   * and air) fades to `bed`; while the maze is hushed, no drips or distant events are scheduled.
   */
  duck(to: number, sec: number, bed = to) {
    if (!this.ctx) return;
    this.hushed = to < 0.5;
    const now = this.ctx.currentTime;
    const tc = Math.max(0.01, sec / 3);
    for (const [g, v] of [
      [this.world.gain, to],
      [this.amb.gain, AMB_LEVEL * bed],
    ] as const) {
      g.cancelScheduledValues(now);
      g.setTargetAtTime(v, now, tc);
    }
  }

  suspend() {
    this.ctx?.suspend().catch(() => {});
  }
  resume() {
    this.ctx?.resume().catch(() => {});
  }

  private impulse(sec: number): AudioBuffer {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * sec);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const ch = buf.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        lp += ((Math.random() * 2 - 1) - lp) * (0.35 - t * 0.25); // darker as it decays
        ch[i] = lp * Math.pow(1 - t, 2.6) * (i < 400 ? i / 400 : 1);
      }
    }
    return buf;
  }

  setListener(x: number, y: number, z: number, fx: number, fy: number, fz: number) {
    if (!this.ctx) return;
    const L = this.ctx.listener;
    if (L.positionX) {
      const t = this.ctx.currentTime;
      L.positionX.setTargetAtTime(x, t, 0.02);
      L.positionY.setTargetAtTime(y, t, 0.02);
      L.positionZ.setTargetAtTime(z, t, 0.02);
      L.forwardX.setTargetAtTime(fx, t, 0.02);
      L.forwardY.setTargetAtTime(fy, t, 0.02);
      L.forwardZ.setTargetAtTime(fz, t, 0.02);
      L.upX.value = 0;
      L.upY.value = 1;
      L.upZ.value = 0;
    } else {
      L.setPosition(x, y, z);
      L.setOrientation(fx, fy, fz, 0, 1, 0);
    }
  }

  emitter(): Emitter | null {
    return this.ctx ? new Emitter(this) : null;
  }

  /**
   * Play a recorded sound, either flat (the player's own) or through an emitter. Sounds with
   * several takes pick one (never the same twice running), and every play varies a little in
   * pitch and level, so nothing repeats exactly.
   */
  play(name: Clip, opts: { vol?: number; rate?: number; to?: Emitter | null; wet?: number; at?: number; vary?: number } = {}) {
    const ctx = this.ctx;
    if (!ctx) return;
    const takes = this.takes.get(name) ?? [name];
    const take = pickTake(takes, this.lastTake.get(name), Math.random);
    this.lastTake.set(name, take);
    const buf = this.buffers.get(take);
    if (!buf) return;
    const vary = opts.vary ?? (takes.length > 1 ? 1 : 0.3);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = (opts.rate ?? 1) * (1 + (Math.random() - 0.5) * 0.14 * vary);
    const g = ctx.createGain();
    g.gain.value = (opts.vol ?? 1) * (this.level.get(take) ?? 1) * (1 + (Math.random() - 0.5) * 0.3 * vary);
    src.connect(g);
    if (opts.to) g.connect(opts.to.input);
    else {
      g.connect(this.sfx);
      if (opts.wet) {
        const w = ctx.createGain();
        w.gain.value = opts.wet;
        g.connect(w).connect(this.reverbSend);
      }
    }
    src.start(ctx.currentTime + (opts.at ?? 0));
  }

  // ------------------------------------------------------------ synthesis helpers

  private env(g: GainNode, t: number, peak: number, attack: number, decay: number) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  private noiseHit(dest: AudioNode, t: number, vol: number, type: BiquadFilterType, freq: number, q: number, decay: number, attack = 0.003) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    this.env(g, t, vol, attack, decay);
    src.connect(f).connect(g).connect(dest);
    src.start(t, Math.random() * 1.5, attack + decay + 0.05);
  }

  private tone(dest: AudioNode, t: number, type: OscillatorType, f0: number, f1: number, vol: number, attack: number, decay: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + attack + decay);
    const g = ctx.createGain();
    this.env(g, t, vol, attack, decay);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + attack + decay + 0.05);
  }

  private wetBus(wet: number): GainNode {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.connect(this.sfx);
    const w = ctx.createGain();
    w.gain.value = wet;
    g.connect(w).connect(this.reverbSend);
    return g;
  }

  // ------------------------------------------------------------ sound effects

  /** One footstep: heel and roll, the floor's own grit or ring, now and then loose debris. */
  footstep(kind: 'walk' | 'sprint' | 'crouch' | 'land', surface: Surface = 'concrete') {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const S = SURFACES[surface];
    const j = () => 0.86 + Math.random() * 0.28;
    this.foot = -this.foot; // left and right feet land a little differently
    const vol = (kind === 'sprint' ? 0.5 : kind === 'land' ? 0.62 : kind === 'crouch' ? 0.1 : 0.26) * j() * (this.foot > 0 ? 1 : 0.88);
    const bus = this.wetBus(surface === 'tile' ? 0.45 : 0.35);
    const body = S.body * (this.foot > 0 ? 1 : 0.92) * j();
    const quick = kind === 'sprint' ? 0.75 : 1;
    this.noiseHit(bus, t, vol, 'bandpass', body, S.q, S.decay * quick);
    if (kind !== 'land') this.noiseHit(bus, t + (kind === 'sprint' ? 0.035 : 0.075) * j(), vol * 0.42, 'bandpass', body * 1.45, S.q, S.decay * 0.6 * quick);
    this.noiseHit(bus, t + 0.008, vol * S.grit * j(), 'highpass', S.tick * j(), 0.7, 0.025 + Math.random() * 0.035);
    if (S.ring) this.tone(bus, t, 'sine', S.ring * j(), S.ring * 0.97, vol * 0.05, 0.002, 0.07);
    this.tone(bus, t, 'sine', 115 * j(), 48, vol * (kind === 'land' ? 0.9 : 0.55), 0.004, kind === 'land' ? 0.14 : 0.08);
    if (Math.random() < S.debris * (kind === 'crouch' ? 0.4 : 1)) {
      const grains = 3 + Math.floor(Math.random() * 5);
      for (let k = 0; k < grains; k++)
        this.noiseHit(bus, t + 0.01 + k * (0.008 + Math.random() * 0.016), vol * (0.12 + Math.random() * 0.18), 'highpass', 3500 + Math.random() * 4000, 0.8, 0.008 + Math.random() * 0.012);
    }
    if (kind === 'sprint' && Math.random() < 0.35) this.noiseHit(bus, t + 0.05, vol * 0.22, 'bandpass', 1700 * j(), 0.8, 0.12, 0.03); // a scuff
  }

  /** The creature's step: a heavy bare foot, claws on the floor, sometimes a dragging scrape. */
  monsterStep(to: Emitter, loud: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const j = () => 0.85 + Math.random() * 0.3;
    this.noiseHit(to.input, t, 0.55 * loud * j(), 'lowpass', 300 + Math.random() * 180, 0.8, 0.16 * j());
    this.tone(to.input, t, 'sine', 62 + Math.random() * 24, 36, 0.7 * loud * j(), 0.005, 0.18);
    const claws = 1 + Math.floor(Math.random() * 3);
    for (let k = 0; k < claws; k++) this.noiseHit(to.input, t + 0.02 + k * (0.015 + Math.random() * 0.03), 0.13 * loud * j(), 'bandpass', 1900 + Math.random() * 1500, 3, 0.04);
    if (Math.random() < 0.22) this.noiseHit(to.input, t + 0.06, 0.18 * loud, 'bandpass', 800 + Math.random() * 500, 0.9, 0.28, 0.08);
  }

  /** Filtered noise with a moving formant and an optional wet rattle: breath, rasps, tearing. */
  private rasp(dest: AudioNode, t: number, dur: number, vol: number, f0: number, f1: number, rattle: number, q: number) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = q;
    bp.frequency.setValueAtTime(f0, t);
    bp.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const am = ctx.createGain();
    am.gain.value = rattle > 0 ? 0.55 : 1;
    if (rattle > 0) {
      const lfo = ctx.createOscillator();
      lfo.type = 'triangle';
      lfo.frequency.value = rattle;
      const depth = ctx.createGain();
      depth.gain.value = 0.45;
      lfo.connect(depth).connect(am.gain);
      lfo.start(t);
      lfo.stop(t + dur + 0.1);
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bp).connect(am).connect(g).connect(dest);
    src.start(t, Math.random() * 1.2, dur + 0.1);
  }

  /** The creature breathing: a wet, rattling inhale and exhale. Faster and harsher in the chase. */
  creatureBreath(to: Emitter, hard: boolean) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const k = 0.85 + Math.random() * 0.3;
    const inhale = (hard ? 0.32 : 0.7) * k;
    const exhale = (hard ? 0.5 : 1.15) * k;
    this.rasp(to.input, t, inhale, hard ? 0.2 : 0.12, 520 * k, 950 * k, Math.random() < 0.4 ? 30 : 0, 2.6);
    this.rasp(to.input, t + inhale + 0.04, exhale, hard ? 0.34 : 0.2, 430 * k, 250 * k, 20 + Math.random() * 20, 1.8);
    this.rasp(to.input, t + inhale + 0.04, exhale * 0.8, hard ? 0.1 : 0.06, 1500 * k, 900 * k, 0, 4);
  }

  /** Claws cutting the air as it strikes. */
  swipe(to: Emitter) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.3;
    f.frequency.setValueAtTime(500, t);
    f.frequency.exponentialRampToValueAtTime(3400 + Math.random() * 1200, t + 0.12);
    f.frequency.exponentialRampToValueAtTime(700, t + 0.28);
    const g = ctx.createGain();
    this.env(g, t, 0.55, 0.1, 0.2);
    src.connect(f).connect(g).connect(to.input);
    src.start(t, Math.random(), 0.4);
  }

  /** A blow landing on the player: a dull thump through the body and a wet crack. */
  impact() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const bus = this.wetBus(0.25);
    this.tone(bus, t, 'sine', 75, 32, 1.0, 0.003, 0.3);
    this.noiseHit(bus, t, 0.8, 'lowpass', 240, 1, 0.22);
    for (let k = 0; k < 4; k++) this.noiseHit(bus, t + 0.01 + k * 0.012 * Math.random(), 0.25, 'bandpass', 1200 + Math.random() * 1500, 2.5, 0.03);
    this.rasp(bus, t + 0.03, 0.25, 0.2, 900, 400, 45, 1.5);
  }

  /** Tearing at a body: irregular wet rips over a low squelch. */
  tear(to: Emitter) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    let at = t;
    const rips = 5 + Math.floor(Math.random() * 5);
    for (let k = 0; k < rips; k++) {
      this.noiseHit(to.input, at, 0.18 + Math.random() * 0.2, 'bandpass', 700 + Math.random() * 1800, 2 + Math.random() * 3, 0.03 + Math.random() * 0.05);
      at += 0.03 + Math.random() * 0.09;
    }
    this.rasp(to.input, t, 0.5, 0.25, 260, 140, 35, 2);
    this.tone(to.input, t, 'sine', 140, 70, 0.25, 0.01, 0.35);
  }

  /** The player's heart giving out: a few last beats, each slower and fainter. */
  heartStop() {
    let at = 0.15;
    for (let k = 0; k < 4; k++) {
      this.play('heartbeat', { vol: 0.9 - k * 0.2, rate: 1.02 - k * 0.08, at, vary: 0 });
      at += 0.75 + k * 0.45;
    }
  }

  keyChime() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const bus = this.wetBus(0.7);
    for (const [r, v] of [
      [1, 0.25],
      [2.76, 0.12],
      [5.4, 0.07],
      [8.93, 0.04],
    ])
      this.tone(bus, t, 'sine', 880 * r, 880 * r * 0.998, v, 0.003, 1.4 / Math.sqrt(r));
    for (let k = 0; k < 3; k++) this.noiseHit(bus, t + 0.05 + k * 0.06, 0.12, 'bandpass', 6000, 4, 0.04);
  }

  pickup() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const bus = this.wetBus(0.3);
    this.noiseHit(bus, t, 0.2, 'bandpass', 2500, 2, 0.03);
    this.tone(bus, t + 0.02, 'triangle', 520, 1040, 0.18, 0.01, 0.16);
  }

  click() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseHit(this.uiBus, t, 0.25, 'bandpass', 3500, 3, 0.025);
    this.tone(this.uiBus, t, 'square', 1800, 900, 0.03, 0.001, 0.02);
  }

  doorLocked(to: Emitter | null) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const dest = to ? to.input : this.wetBus(0.5);
    for (let k = 0; k < 5; k++) this.noiseHit(dest, t + k * 0.055 + Math.random() * 0.02, 0.5, 'bandpass', 1400 + Math.random() * 900, 5, 0.05);
    this.tone(dest, t, 'sine', 90, 60, 0.5, 0.005, 0.25);
  }

  doorUnlock(to: Emitter | null) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const dest = to ? to.input : this.wetBus(0.6);
    this.noiseHit(dest, t, 0.9, 'lowpass', 300, 1, 0.35);
    this.tone(dest, t, 'sine', 70, 40, 0.9, 0.005, 0.4);
    this.noiseHit(dest, t + 0.25, 0.6, 'bandpass', 1800, 6, 0.1);
    this.tone(dest, t + 0.3, 'sine', 660, 655, 0.2, 0.01, 1.2);
    this.tone(dest, t + 0.3, 'sine', 990, 985, 0.12, 0.01, 1.0);
  }

  doorOpen(to: Emitter | null) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const dest = to ? to.input : this.wetBus(0.6);
    // Creak: a buzzy oscillator with wobbling pitch through a narrow resonant band.
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(85, t);
    o.frequency.linearRampToValueAtTime(130, t + 1.6);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 9;
    const lg = ctx.createGain();
    lg.gain.value = 14;
    lfo.connect(lg).connect(o.frequency);
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 750;
    f.Q.value = 9;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5, t + 0.15);
    g.gain.setValueAtTime(0.5, t + 1.3);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.75);
    o.connect(f).connect(g).connect(dest);
    o.start(t);
    lfo.start(t);
    o.stop(t + 1.8);
    lfo.stop(t + 1.8);
    this.noiseHit(dest, t + 1.75, 0.9, 'lowpass', 260, 1, 0.5);
    this.tone(dest, t + 1.75, 'sine', 60, 35, 0.9, 0.005, 0.5);
  }

  cryo() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const bus = this.wetBus(0.8);
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.5;
    f.frequency.setValueAtTime(7000, t);
    f.frequency.exponentialRampToValueAtTime(600, t + 0.7);
    const g = ctx.createGain();
    this.env(g, t, 0.8, 0.01, 0.8);
    src.connect(f).connect(g).connect(bus);
    src.start(t, 0, 0.9);
    for (let k = 0; k < 6; k++) this.tone(bus, t + 0.05 + k * 0.05, 'sine', 2200 + Math.random() * 2400, 2000, 0.06, 0.005, 0.9);
  }

  breath() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseHit(this.sfx, t, 0.16, 'bandpass', 1100, 1.2, 0.45, 0.18);
    this.noiseHit(this.sfx, t + 0.6, 0.12, 'bandpass', 800, 1.2, 0.5, 0.12);
  }

  heartbeat(vol: number, rate: number) {
    this.play('heartbeat', { vol, rate, vary: 0.15 });
  }

  // ------------------------------------------------------------ positional one-shots and scares

  /** Play a synthesised sound from a point in the world, muffled if a wall is in the way. */
  spatial(x: number, y: number, z: number, muffled: boolean, fn: (dest: AudioNode) => void, life = 4) {
    const ctx = this.ctx;
    if (!ctx) return;
    const input = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = muffled ? 900 : 18000;
    const pan = ctx.createPanner();
    pan.panningModel = 'HRTF';
    pan.distanceModel = 'inverse';
    pan.refDistance = 1.6;
    pan.rolloffFactor = 1.1;
    if (pan.positionX) {
      pan.positionX.value = x;
      pan.positionY.value = y;
      pan.positionZ.value = z;
    } else pan.setPosition(x, y, z);
    input.connect(lp).connect(pan);
    pan.connect(this.sfx);
    pan.connect(this.reverbSend);
    fn(input);
    window.setTimeout(() => {
      input.disconnect();
      pan.disconnect();
    }, life * 1000);
  }

  /** Electrical crackle from a broken wire. */
  spark(dest: AudioNode) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (let k = 0; k < 9; k++) this.noiseHit(dest, t + k * 0.022 + Math.random() * 0.03, 0.35 + Math.random() * 0.3, 'highpass', 2500 + Math.random() * 3000, 0.7, 0.015 + Math.random() * 0.02);
    this.tone(dest, t, 'square', 120, 100, 0.05, 0.005, 0.18);
  }

  /** A lamp blowing out: a pop, a fizz, and glass on the floor. */
  glassPop(dest: AudioNode) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseHit(dest, t, 0.9, 'bandpass', 3200, 1.2, 0.06);
    this.tone(dest, t, 'sine', 180, 60, 0.6, 0.002, 0.15);
    for (let k = 0; k < 7; k++) this.tone(dest, t + 0.25 + Math.random() * 0.35, 'sine', 3500 + Math.random() * 4000, 3000, 0.05, 0.002, 0.12);
    this.noiseHit(dest, t + 0.02, 0.2, 'highpass', 5000, 0.7, 0.4);
  }

  /** Far-off metal door slammed shut. */
  metalBang(dest: AudioNode) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseHit(dest, t, 1.0, 'lowpass', 220, 1, 0.5);
    this.tone(dest, t, 'sine', 55, 32, 1.0, 0.004, 0.7);
    for (const r of [1, 1.47, 2.09, 2.76, 3.41]) this.tone(dest, t, 'sine', 140 * r, 139 * r, 0.22 / r, 0.003, 3.2 / Math.sqrt(r));
  }

  /** Slow, heavy breathing close behind the listener. */
  breathBehind(dest: AudioNode) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (let b = 0; b < 2; b++) {
      const t0 = t + b * 1.9;
      this.noiseHit(dest, t0, 0.5, 'bandpass', 380, 2.5, 0.7, 0.5);
      this.noiseHit(dest, t0 + 1.0, 0.6, 'bandpass', 300, 2.5, 0.6, 0.12);
      this.tone(dest, t0 + 1.0, 'sawtooth', 70, 55, 0.05, 0.1, 0.5);
    }
  }

  /** Every light on the floor losing power at once. */
  powerDown() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const bus = this.wetBus(0.7);
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(120, t);
    o.frequency.exponentialRampToValueAtTime(22, t + 1.2);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 700;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.14, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.3);
    o.connect(lp).connect(g).connect(bus);
    o.start(t);
    o.stop(t + 1.35);
    this.noiseHit(bus, t, 0.5, 'lowpass', 180, 1, 0.4);
    this.spark(bus);
  }

  /** Whispering, just under the threshold of words. */
  whisper(pan: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    const g = ctx.createGain();
    g.gain.value = 0.5;
    p.connect(g).connect(this.sfx);
    const w = ctx.createGain();
    w.gain.value = 0.6;
    g.connect(w).connect(this.reverbSend);
    const syllables = 5 + Math.floor(Math.random() * 6);
    let at = t;
    for (let k = 0; k < syllables; k++) {
      const len = 0.08 + Math.random() * 0.16;
      const f = [700, 1200, 2400][Math.floor(Math.random() * 3)] * (0.8 + Math.random() * 0.5);
      this.noiseHit(p, at, 0.22 + Math.random() * 0.15, 'bandpass', f, 4 + Math.random() * 4, len, len * 0.4);
      this.noiseHit(p, at, 0.1, 'highpass', 4500, 1, len * 0.6, 0.01);
      at += len + 0.03 + (Math.random() < 0.2 ? 0.25 : 0);
    }
  }

  /** The stinger for something seen that should not be there. */
  sting() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const bus = this.wetBus(1.2);
    for (const f of [311, 330, 466, 494]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(f * 0.5, t);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.5);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.06, t + 0.45);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2400;
      o.connect(lp).connect(g).connect(bus);
      o.start(t);
      o.stop(t + 1.5);
    }
    this.noiseHit(bus, t, 0.4, 'highpass', 2000, 0.7, 0.5, 0.45);
    this.tone(bus, t + 0.45, 'sine', 70, 30, 0.9, 0.005, 1.0);
    this.noiseHit(bus, t + 0.45, 0.6, 'lowpass', 200, 1, 0.6);
  }

  /** 0 calm .. 1 terror: a dissonant drone under everything, with a shrill edge at the top. */
  setTension(v: number) {
    if (!this.ctx || !this.tensionGain || !this.tensionLp || !this.shrillGain) return;
    const t = this.ctx.currentTime;
    this.tensionGain.gain.setTargetAtTime(v * 0.11, t, 0.4);
    this.tensionLp.frequency.setTargetAtTime(110 + v * 900, t, 0.4);
    this.shrillGain.gain.setTargetAtTime(Math.max(0, v - 0.55) * 0.05, t, 0.6);
  }

  // ------------------------------------------------------------ ambience

  private startAmbience() {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    // Low drone with a slowly breathing filter.
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 160;
    lp.Q.value = 2;
    const dg = ctx.createGain();
    dg.gain.value = 0.05;
    for (const f of DRONES[0]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(lp);
      o.start(t);
      this.drone.push(o);
    }
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.05;
    const lfoG = ctx.createGain();
    lfoG.gain.value = 70;
    lfo.connect(lfoG).connect(lp.frequency);
    lfo.start(t);
    lp.connect(dg).connect(this.amb);

    // Tension: a detuned cluster that opens up as fear rises, and a thin, beating high pair.
    const tlp = ctx.createBiquadFilter();
    tlp.type = 'lowpass';
    tlp.frequency.value = 110;
    tlp.Q.value = 3;
    const tg = ctx.createGain();
    tg.gain.value = 0;
    for (const f of [55, 58.27, 82.41, 87.31]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(tlp);
      o.start(t);
    }
    tlp.connect(tg).connect(this.amb);
    const sg = ctx.createGain();
    sg.gain.value = 0;
    const trem = ctx.createGain();
    trem.gain.value = 0.5;
    const tremLfo = ctx.createOscillator();
    tremLfo.frequency.value = 5.5;
    const tremDepth = ctx.createGain();
    tremDepth.gain.value = 0.5;
    tremLfo.connect(tremDepth).connect(trem.gain);
    tremLfo.start(t);
    for (const f of [1318.5, 1396.9]) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f;
      o.connect(trem);
      o.start(t);
    }
    trem.connect(sg).connect(this.amb);
    const sgw = ctx.createGain();
    sgw.gain.value = 0.8;
    sg.connect(sgw).connect(this.reverbSend);
    this.tensionGain = tg;
    this.tensionLp = tlp;
    this.shrillGain = sg;

    // Air moving through the tunnels.
    const air = ctx.createBufferSource();
    air.buffer = this.noise;
    air.loop = true;
    const af = ctx.createBiquadFilter();
    af.type = 'bandpass';
    af.frequency.value = 420;
    af.Q.value = 0.6;
    const ag = ctx.createGain();
    ag.gain.value = 0.035;
    air.connect(af).connect(ag).connect(this.amb);
    air.start(t);

    // The drone never sits still: every minute or so it slides to another low, uneasy chord.
    let chord = 0;
    const drift = () => {
      if (!this.ctx) return;
      chord = (chord + 1 + Math.floor(Math.random() * (DRONES.length - 1))) % DRONES.length;
      const now = this.ctx.currentTime;
      this.drone.forEach((o, i) => o.frequency.setTargetAtTime(DRONES[chord][i], now, 6));
      lfo.frequency.setTargetAtTime(0.03 + Math.random() * 0.06, now, 4);
      af.frequency.setTargetAtTime(300 + Math.random() * 300, now, 5);
      this.ambTimers.push(window.setTimeout(drift, 40000 + Math.random() * 40000));
    };

    // Water: single drips at their own pace.
    const drip = () => {
      if (!this.ctx) return;
      if (!this.hushed)
        this.distant(Math.random() * 2 - 1, 0.5 + Math.random() * 0.5, 0.9, (dest, now) => {
          const f = 1400 + Math.random() * 1600;
          this.tone(dest, now, 'sine', f, f * 0.45, 0.06, 0.002, 0.07);
        });
      this.ambTimers.push(window.setTimeout(drip, 900 + Math.random() * 4200));
    };

    // Everything else the place does, somewhere off in the dark. Never the same thing twice running.
    let last = -1;
    const event = () => {
      if (!this.ctx) return;
      if (!this.hushed) {
        let k = Math.floor(Math.random() * AMBIENT_EVENTS.length);
        if (k === last) k = (k + 1) % AMBIENT_EVENTS.length;
        last = k;
        this[AMBIENT_EVENTS[k]]();
      }
      this.ambTimers.push(window.setTimeout(event, 6000 + Math.random() * 12000));
    };
    this.ambTimers.push(window.setTimeout(drip, 1200), window.setTimeout(event, 7000), window.setTimeout(drift, 30000));
  }

  /** A sound placed somewhere off to the side, softened by distance and soaked in the tunnel reverb. */
  private distant(pan: number, vol: number, wet: number, fn: (dest: AudioNode, now: number) => void, muffle = 0) {
    const ctx = this.ctx!;
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = muffle ? 4200 - muffle * 3600 : 18000;
    const g = ctx.createGain();
    g.gain.value = vol;
    p.connect(lp).connect(g).connect(this.amb);
    const w = ctx.createGain();
    w.gain.value = wet;
    g.connect(w).connect(this.reverbSend);
    fn(p, ctx.currentTime);
    window.setTimeout(() => p.disconnect(), 12000);
  }

  private side = () => (Math.random() < 0.5 ? -1 : 1) * (0.3 + Math.random() * 0.7);

  /** Metal knocked somewhere: a pipe, a railing. */
  private clank() {
    this.distant(this.side(), 0.12, 1, (dest, now) => {
      const base = 120 + Math.random() * 180;
      for (const r of [1, 2.3, 3.9, 5.2]) this.tone(dest, now, 'sine', base * r, base * r * 0.99, 0.3 / r, 0.003, 2.2 / Math.sqrt(r));
      this.noiseHit(dest, now, 0.3, 'bandpass', 900, 2, 0.15);
    });
  }

  /** Old pipes groaning under pressure. */
  private pipeGroan() {
    this.distant(this.side(), 0.5, 1.1, (dest, now) => {
      const ctx = this.ctx!;
      const dur = 2.2 + Math.random() * 2;
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      const f = 48 + Math.random() * 30;
      o.frequency.setValueAtTime(f, now);
      o.frequency.linearRampToValueAtTime(f * (0.8 + Math.random() * 0.5), now + dur);
      const wob = ctx.createOscillator();
      wob.frequency.value = 3 + Math.random() * 4;
      const wg = ctx.createGain();
      wg.gain.value = f * 0.06;
      wob.connect(wg).connect(o.frequency);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 260 + Math.random() * 200;
      bp.Q.value = 7;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.16, now + dur * 0.4);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      o.connect(bp).connect(g).connect(dest);
      o.start(now);
      wob.start(now);
      o.stop(now + dur + 0.1);
      wob.stop(now + dur + 0.1);
    }, 0.4);
  }

  /** A run of drips: a leak somewhere close to a wall. */
  private trickle() {
    this.distant(this.side(), 0.6, 0.8, (dest, now) => {
      let at = now;
      const n = 8 + Math.floor(Math.random() * 10);
      for (let k = 0; k < n; k++) {
        const f = 1800 + Math.random() * 1800;
        this.tone(dest, at, 'sine', f, f * 0.5, 0.04 + Math.random() * 0.03, 0.002, 0.05);
        at += 0.05 + Math.random() * 0.12;
      }
    });
  }

  /** Something knocking, slow and deliberate, far off. */
  private knocks() {
    this.distant(this.side(), 0.55, 1.3, (dest, now) => {
      const n = 2 + Math.floor(Math.random() * 3);
      const wood = Math.random() < 0.5;
      let at = now;
      for (let k = 0; k < n; k++) {
        this.noiseHit(dest, at, 0.5, 'lowpass', wood ? 500 : 900, 1.2, 0.08);
        this.tone(dest, at, 'sine', wood ? 110 : 190, wood ? 80 : 170, 0.35, 0.002, wood ? 0.12 : 0.5);
        at += 0.35 + Math.random() * 0.3;
      }
    }, 0.6);
  }

  /** Rats running along the wall, and a squeak. */
  private rats() {
    const from = this.side();
    this.distant(0, 0.35, 0.5, (dest, now) => {
      const ctx = this.ctx!;
      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(from, now);
      p.pan.linearRampToValueAtTime(-from * 0.6, now + 1.4);
      p.connect(dest);
      const n = 12 + Math.floor(Math.random() * 12);
      for (let k = 0; k < n; k++) this.noiseHit(p, now + k * (0.04 + Math.random() * 0.05), 0.15 + Math.random() * 0.15, 'highpass', 3500 + Math.random() * 3000, 1, 0.012);
      for (let k = 0; k < 1 + Math.floor(Math.random() * 2); k++) {
        const at = now + 0.3 + Math.random() * 0.9;
        const f = 3600 + Math.random() * 1800;
        this.tone(p, at, 'sine', f, f * 1.25, 0.05, 0.01, 0.09);
      }
    });
  }

  /** Air pushed through the tunnels. */
  private gust() {
    this.distant(this.side() * 0.5, 0.6, 0.6, (dest, now) => {
      const ctx = this.ctx!;
      const dur = 3 + Math.random() * 3;
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 0.9;
      bp.frequency.setValueAtTime(220, now);
      bp.frequency.linearRampToValueAtTime(480 + Math.random() * 300, now + dur * 0.5);
      bp.frequency.linearRampToValueAtTime(200, now + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.09, now + dur * 0.45);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      src.connect(bp).connect(g).connect(dest);
      src.start(now);
      src.stop(now + dur + 0.1);
    });
  }

  /** A hanging chain set swinging. */
  private chain() {
    this.distant(this.side(), 0.25, 1, (dest, now) => {
      let at = now;
      const n = 5 + Math.floor(Math.random() * 6);
      for (let k = 0; k < n; k++) {
        const f = 1800 + Math.random() * 2600;
        this.tone(dest, at, 'sine', f, f * 0.995, 0.06, 0.002, 0.25);
        this.tone(dest, at, 'sine', f * 1.53, f * 1.52, 0.03, 0.002, 0.15);
        this.noiseHit(dest, at, 0.12, 'highpass', 4000, 1, 0.02);
        at += 0.06 + Math.random() * 0.22;
      }
    }, 0.3);
  }

  /** A door on old hinges, swinging somewhere you cannot see. */
  private creak() {
    this.distant(this.side(), 0.3, 1.2, (dest, now) => {
      const ctx = this.ctx!;
      const dur = 1 + Math.random() * 1.4;
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      const f = 70 + Math.random() * 60;
      o.frequency.setValueAtTime(f, now);
      o.frequency.linearRampToValueAtTime(f * (1.2 + Math.random() * 0.6), now + dur);
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 6 + Math.random() * 8;
      const lg = ctx.createGain();
      lg.gain.value = 10 + Math.random() * 10;
      lfo.connect(lg).connect(o.frequency);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 600 + Math.random() * 500;
      bp.Q.value = 8;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.3, now + 0.2);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      o.connect(bp).connect(g).connect(dest);
      o.start(now);
      lfo.start(now);
      o.stop(now + dur + 0.1);
      lfo.stop(now + dur + 0.1);
    }, 0.5);
  }

  /** Heavy steps somewhere above or beyond the walls, slowing, then stopping. */
  private farSteps() {
    this.distant(this.side() * 0.6, 0.45, 1.2, (dest, now) => {
      let at = now;
      const n = 4 + Math.floor(Math.random() * 4);
      for (let k = 0; k < n; k++) {
        this.noiseHit(dest, at, 0.5, 'lowpass', 220, 1, 0.14);
        this.tone(dest, at, 'sine', 60, 35, 0.5, 0.004, 0.16);
        at += 0.55 + k * 0.08 + Math.random() * 0.1;
      }
    }, 0.85);
  }

  /** Something dropped: a bottle, a can, rolling away. */
  private debris() {
    this.distant(this.side(), 0.3, 0.9, (dest, now) => {
      const glass = Math.random() < 0.5;
      const base = glass ? 2400 + Math.random() * 1500 : 700 + Math.random() * 500;
      this.tone(dest, now, 'sine', base, base * 0.98, 0.12, 0.002, glass ? 0.4 : 0.2);
      this.noiseHit(dest, now, 0.3, 'bandpass', base, 3, 0.05);
      let at = now + 0.15;
      for (let k = 0; k < 6; k++) {
        this.tone(dest, at, 'sine', base * (1 + Math.random() * 0.05), base, 0.05 * (1 - k / 6), 0.002, 0.08);
        at += 0.12 + k * 0.04 + Math.random() * 0.05;
      }
    }, 0.3);
  }
}

/** The ambience bus level while the maze is live. */
const AMB_LEVEL = 0.9;

/** The ambient drone's chords (three detuned voices each), all low and unresolved. */
const DRONES: number[][] = [
  [41.2, 41.7, 61.9],
  [38.9, 39.3, 58.3],
  [43.65, 44.1, 61.7],
  [36.7, 37.1, 55.4],
  [41.2, 41.6, 58.3],
];

const AMBIENT_EVENTS = ['clank', 'pipeGroan', 'trickle', 'knocks', 'rats', 'gust', 'chain', 'creak', 'farSteps', 'debris'] as const;
