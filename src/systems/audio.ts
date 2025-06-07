import bite from '../../assets/audio/bite.mp3';
import blink from '../../assets/audio/blink.mp3';
import growlAmbush from '../../assets/audio/growl_ambush.mp3';
import growlLurk from '../../assets/audio/growl_lurk.mp3';
import growlSearch from '../../assets/audio/growl_search.mp3';
import growlWarn from '../../assets/audio/growl_warn.mp3';
import heartbeat from '../../assets/audio/heartbeat.mp3';
import hurt from '../../assets/audio/hurt.mp3';
import roarFar from '../../assets/audio/roar_far.mp3';
import roarSpot from '../../assets/audio/roar_spot.mp3';

// Recorded clips come from the original Maze-Hunt project; everything else is synthesised here.
const CLIPS = { bite, blink, growl_ambush: growlAmbush, growl_lurk: growlLurk, growl_search: growlSearch, growl_warn: growlWarn, heartbeat, hurt, roar_far: roarFar, roar_spot: roarSpot };
export type Clip = keyof typeof CLIPS;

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
  private buffers = new Map<Clip, AudioBuffer>();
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
    this.sfx = ctx.createGain();
    this.sfx.connect(this.master);
    this.amb = ctx.createGain();
    this.amb.gain.value = 0.9;
    this.amb.connect(this.master);

    // Long, dark convolution reverb: the sound of wet concrete tunnels.
    const rev = ctx.createConvolver();
    rev.buffer = this.impulse(2.6);
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.38;
    const revOut = ctx.createGain();
    revOut.gain.value = 0.75;
    this.reverbSend.connect(rev).connect(revOut).connect(this.master);

    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    await Promise.all(
      (Object.keys(CLIPS) as Clip[]).map(async (k) => {
        try {
          this.buffers.set(k, await decode(ctx, CLIPS[k]));
        } catch {
          /* a missing clip only means silence */
        }
      }),
    );
    this.startAmbience();
    this.ready = true;
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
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

  /** Play a recorded clip, either flat (UI/self) or through an emitter. */
  play(name: Clip, opts: { vol?: number; rate?: number; to?: Emitter | null; wet?: number } = {}) {
    const ctx = this.ctx;
    const buf = this.buffers.get(name);
    if (!ctx || !buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = opts.rate ?? 1;
    const g = ctx.createGain();
    g.gain.value = opts.vol ?? 1;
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
    src.start();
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

  footstep(kind: 'walk' | 'sprint' | 'crouch' | 'land') {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const vol = kind === 'sprint' ? 0.5 : kind === 'land' ? 0.6 : kind === 'crouch' ? 0.1 : 0.26;
    const bus = this.wetBus(0.35);
    this.noiseHit(bus, t, vol, 'bandpass', 500 + Math.random() * 500, 0.9, kind === 'sprint' ? 0.09 : 0.12);
    this.noiseHit(bus, t + 0.012, vol * 0.5, 'highpass', 3000 + Math.random() * 2000, 0.7, 0.04);
    this.tone(bus, t, 'sine', 120, 50, vol * 0.6, 0.004, 0.08);
  }

  monsterStep(to: Emitter, loud: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseHit(to.input, t, 0.55 * loud, 'lowpass', 380, 0.8, 0.16);
    this.tone(to.input, t, 'sine', 75, 38, 0.7 * loud, 0.005, 0.18);
    this.noiseHit(to.input, t + 0.03, 0.15 * loud, 'bandpass', 2400, 3, 0.05); // claws on concrete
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
    this.noiseHit(this.sfx, t, 0.25, 'bandpass', 3500, 3, 0.025);
    this.tone(this.sfx, t, 'square', 1800, 900, 0.03, 0.001, 0.02);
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
    this.play('heartbeat', { vol, rate });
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
    for (const f of [41.2, 41.7, 61.9]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(lp);
      o.start(t);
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

    const drip = () => {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.random() * 2 - 1;
      const g = this.ctx.createGain();
      g.gain.value = 0.5 + Math.random() * 0.5;
      p.connect(g).connect(this.amb);
      const w = this.ctx.createGain();
      w.gain.value = 0.9;
      g.connect(w).connect(this.reverbSend);
      const f = 1400 + Math.random() * 1600;
      this.tone(p, now, 'sine', f, f * 0.45, 0.06, 0.002, 0.07);
      this.ambTimers.push(window.setTimeout(drip, 900 + Math.random() * 4200));
    };
    const clank = () => {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.random() * 2 - 1;
      const g = this.ctx.createGain();
      g.gain.value = 0.12;
      p.connect(g);
      g.connect(this.reverbSend);
      g.connect(this.amb);
      const base = 120 + Math.random() * 180;
      for (const r of [1, 2.3, 3.9, 5.2]) this.tone(p, now, 'sine', base * r, base * r * 0.99, 0.3 / r, 0.003, 2.2 / Math.sqrt(r));
      this.noiseHit(p, now, 0.3, 'bandpass', 900, 2, 0.15);
      this.ambTimers.push(window.setTimeout(clank, 14000 + Math.random() * 26000));
    };
    this.ambTimers.push(window.setTimeout(drip, 1200), window.setTimeout(clank, 9000));
  }
}
