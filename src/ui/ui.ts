import { DEFAULT_NAME, cleanName, fmtTime, type Standing } from '../leaderboard';

export type Quality = 'low' | 'normal' | 'photoreal';

export interface Settings {
  sensitivity: number;
  fov: number;
  volume: number;
  /** Low for weak machines, Normal, or Photoreal (ambient occlusion, bloom, deep textures, lamp shadows). */
  quality: Quality;
  /** Frames per second at most; 0 = as fast as the display allows. Lower runs cooler. */
  fpsCap: number;
  headBob: boolean;
  invertY: boolean;
}

export const DEFAULT_SETTINGS: Settings = { sensitivity: 1, fov: 75, volume: 0.8, quality: 'normal', fpsCap: 60, headBob: true, invertY: false };

const QUALITY_NOTES: Record<Quality, string> = {
  low: 'For older machines: lower resolution, no shadows.',
  normal: 'The standard look. Runs cool.',
  photoreal:
    'Lamps cast shadows across the room and your hand. Standing water reflects the corridor, and a grazing beam reveals chips and mortar in the walls. Resolution adapts to GPU load.',
};

/** Settings saved by older versions used other names for the quality levels. */
export function migrateSettings(s: Settings): Settings {
  const q = s.quality as string;
  const quality: Quality = q === 'low' || q === 'photoreal' ? q : 'normal';
  const fpsCap = [0, 30, 60].includes(Number(s.fpsCap)) ? Number(s.fpsCap) : 60;
  return { ...s, quality, fpsCap };
}

export function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

export function saveJSON(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage may be unavailable (private mode, sandboxed frame) */
  }
}

const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;

/** Text where [X] marks a key or button, drawn as a keycap. */
function rich(el: Element, text: string) {
  el.replaceChildren(
    ...text.split(/\[([^\]]+)\]/).map((part, i) => {
      if (i % 2 === 0) return document.createTextNode(part);
      const k = document.createElement('kbd');
      k.textContent = part;
      return k;
    }),
  );
}

const SVG = 'http://www.w3.org/2000/svg';

/**
 * Tally marks for the tutorial: one stroke per step, struck through in fives. Done steps are in
 * ink, the rest faint pencil; `fresh` marks the stroke being drawn right now.
 */
function tally(done: number, total: number, fresh = -1): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  const groups = Math.ceil(total / 5);
  const w = groups * 25 - 5;
  svg.setAttribute('viewBox', `-2 0 ${w + 4} 16`);
  svg.setAttribute('width', String(w + 4));
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < total; i++) {
    const g = Math.floor(i / 5);
    const j = i % 5;
    const gx = g * 25;
    const jit = (n: number) => (Math.sin(i * 12.9898 + n * 78.233) * 43758.5453) % 1;
    const line = document.createElementNS(SVG, 'line');
    if (j < 4) {
      const x = gx + j * 5 + jit(1) * 0.8;
      line.setAttribute('x1', String(x + jit(2) * 0.9));
      line.setAttribute('y1', String(1.5 + Math.abs(jit(3))));
      line.setAttribute('x2', String(x - jit(4) * 0.9));
      line.setAttribute('y2', String(14 - Math.abs(jit(5))));
    } else {
      line.setAttribute('x1', String(gx - 2.5));
      line.setAttribute('y1', String(11.5 + jit(6)));
      line.setAttribute('x2', String(gx + 18.5));
      line.setAttribute('y2', String(4 + jit(7)));
    }
    line.setAttribute('class', i < done ? (i === fresh ? 'ink fresh' : 'ink') : 'pencil');
    svg.appendChild(line);
  }
  return svg;
}

// ------------------------------------------------------------------ ECG trace

function gauss(p: number, c: number, w: number) {
  const d = (p - c) / w;
  return Math.exp(-d * d);
}

/** One heartbeat (P wave, QRS complex, T wave) as a function of beat phase 0..1. */
function beatShape(p: number): number {
  return 0.1 * gauss(p, 0.12, 0.025) - 0.12 * gauss(p, 0.232, 0.008) + gauss(p, 0.25, 0.011) - 0.3 * gauss(p, 0.27, 0.01) + 0.22 * gauss(p, 0.46, 0.04);
}

/** A sweeping heart-monitor trace. */
export class ECG {
  private ys: Float32Array = new Float32Array(1);
  private head = 0;
  private phase = 0;
  private w = 0;
  private h = 0;
  private g: CanvasRenderingContext2D;
  onBeat: () => void = () => {};

  constructor(
    private c: HTMLCanvasElement,
    private opts: { speed: number; amp: number; width: number; color: string; glow: number },
  ) {
    this.g = c.getContext('2d')!;
    this.resize();
  }

  resize() {
    const r = this.c.getBoundingClientRect();
    const dpr = Math.min(2, devicePixelRatio || 1);
    this.w = Math.max(10, Math.round(r.width * dpr));
    this.h = Math.max(10, Math.round(r.height * dpr));
    this.c.width = this.w;
    this.c.height = this.h;
    this.ys = new Float32Array(this.w);
    this.head = 0;
  }

  update(dt: number, bpm: number, alive: boolean) {
    const dpr = Math.min(2, devicePixelRatio || 1);
    // The canvas may have been hidden (zero size) when created: size it once it is visible.
    const cw = Math.round(this.c.clientWidth * dpr);
    if (cw > 0 && cw !== this.w) this.resize();
    const cols = this.opts.speed * dpr * dt;
    const n = Math.max(1, Math.round(cols));
    const step = dt / n;
    for (let i = 0; i < n; i++) {
      const before = this.phase;
      this.phase += (step * bpm) / 60;
      if (this.phase >= 1) this.phase -= 1;
      if (alive && before < 0.25 && this.phase >= 0.25) this.onBeat();
      const noise = (Math.random() - 0.5) * 0.02;
      this.ys[this.head] = alive ? beatShape(this.phase) + noise : noise * 0.3;
      this.head = (this.head + 1) % this.w;
    }
  }

  draw() {
    const { g, w, h, ys } = this;
    g.clearRect(0, 0, w, h);
    const mid = h * 0.62;
    const amp = h * this.opts.amp;
    const gap = Math.round(w * 0.06);
    g.lineWidth = this.opts.width * Math.min(2, devicePixelRatio || 1);
    g.lineJoin = 'round';
    g.strokeStyle = this.opts.color;
    g.shadowColor = this.opts.color;
    g.shadowBlur = this.opts.glow;
    // Draw from the oldest sample to the write head, leaving a gap ahead of it like a real monitor.
    g.beginPath();
    let first = true;
    for (let k = gap; k < w; k++) {
      const x = (this.head + k) % w;
      const y = mid - ys[x] * amp;
      if (first || x === 0) {
        g.moveTo(x, y);
        first = false;
      } else g.lineTo(x, y);
    }
    g.stroke();
    const hx = (this.head - 1 + w) % w;
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(hx, mid - ys[hx] * amp, g.lineWidth * 1.3, 0, Math.PI * 2);
    g.fill();
  }
}

// ------------------------------------------------------------------ UI shell

export type Screen = 'title' | 'pause' | 'dead' | 'won' | 'tutdone' | null;

export class UI {
  private toastTimer = 0;
  private hurtV = 0;
  private frostV = 0;
  readonly ecg: ECG;
  readonly titleEcg: ECG;
  private screens: Record<Exclude<Screen, null>, HTMLElement>;
  private keySlots = -1;
  private heartSlots = -1;
  private settingsCb: ((s: Settings) => void) | null = null;
  private objText = '';
  private objTimer = 0;
  private promptText = '';

  constructor() {
    this.screens = { title: $('#title'), pause: $('#pause'), dead: $('#dead'), won: $('#won'), tutdone: $('#tutdone') };
    this.ecg = new ECG($('[data-ecg]'), { speed: 70, amp: 0.55, width: 1.6, color: '#e0262f', glow: 6 });
    this.titleEcg = new ECG($('[data-title-ecg]'), { speed: 150, amp: 0.42, width: 2, color: '#c8141e', glow: 14 });
    addEventListener('resize', () => {
      this.ecg.resize();
      this.titleEcg.resize();
    });
    if (matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window) document.documentElement.classList.add('is-touch');
  }

  show(s: Screen) {
    for (const [k, el] of Object.entries(this.screens)) el.hidden = k !== s;
  }

  hud(on: boolean) {
    $('#hud').hidden = !on;
  }

  touch(on: boolean) {
    $('#touch').hidden = !on;
  }

  loaded() {
    $('#loading').hidden = true;
  }

  /** Route every [data-act] button inside screens and modals to one handler. */
  onAction(fn: (act: string) => void) {
    document.querySelectorAll<HTMLElement>('.screen [data-act], .modal [data-act]').forEach((b) =>
      b.addEventListener('click', () => fn(b.dataset.act!)),
    );
  }

  // ---- title
  /**
   * The name fields (title screen and pause menu). Typing keeps to plain English characters;
   * the name is committed when a field loses focus or Enter is pressed.
   */
  bindName(name: string, onCommit: (name: string) => void, onEnter: () => void) {
    const inputs = document.querySelectorAll<HTMLInputElement>('[data-name]');
    const shown = (n: string) => (n === DEFAULT_NAME ? '' : n); // the placeholder already says it
    const commit = (el: HTMLInputElement) => {
      const n = cleanName(el.value);
      inputs.forEach((i) => (i.value = shown(n)));
      onCommit(n);
    };
    inputs.forEach((el) => {
      el.value = shown(name);
      el.addEventListener('input', () => {
        const v = el.value.replace(/[^\x20-\x7e]/g, '');
        if (v !== el.value) el.value = v;
      });
      el.addEventListener('change', () => commit(el));
      el.addEventListener('keydown', (e) => {
        e.stopPropagation(); // typing a name never steers the game
        if (e.key === 'Enter') {
          commit(el);
          el.blur();
          if (el.closest('#title')) onEnter();
        }
      });
    });
  }

  /** The name as currently typed in the visible field. */
  typedName(): string | null {
    const el = Array.from(document.querySelectorAll<HTMLInputElement>('[data-name]')).find((i) => i.offsetParent !== null);
    return el ? cleanName(el.value) : null;
  }

  setRecords(text: string) {
    $('[data-records]').textContent = text;
  }

  /** The two side panels on the title screen share one spot: opening one closes the other. */
  help(open: boolean) {
    $('[data-help]').hidden = !open;
    if (open) $('[data-board-panel]').hidden = true;
  }

  boardPanel(open: boolean) {
    $('[data-board-panel]').hidden = !open;
    if (open) $('[data-help]').hidden = true;
  }

  /** Fill a leaderboard table. `me` is highlighted; `gap` rows stand for ranks left out. */
  board(which: 'title' | 'dead', rows: (Standing | 'gap')[], me: string, empty: string) {
    const table = $(`[data-board="${which}"]`);
    const mine = cleanName(me).toLowerCase();
    const cell = (tag: 'td' | 'th', text: string, cls = '') => {
      const c = document.createElement(tag);
      c.textContent = text;
      if (cls) c.className = cls;
      return c;
    };
    const head = document.createElement('tr');
    head.append(cell('th', '#', 'rank'), cell('th', 'Name', 'who'), cell('th', 'Levels', 'num'), cell('th', 'Time', 'num'));
    const body = rows.map((r) => {
      const tr = document.createElement('tr');
      if (r === 'gap') {
        tr.className = 'gap';
        tr.append(cell('td', '...', 'rank'), cell('td', ''), cell('td', ''), cell('td', ''));
        return tr;
      }
      if (r.name.toLowerCase() === mine) tr.className = 'me';
      tr.append(cell('td', String(r.rank), 'rank'), cell('td', r.name, 'who'), cell('td', String(r.levels), 'num'), cell('td', fmtTime(r.time), 'num'));
      return tr;
    });
    if (!body.length) {
      const tr = document.createElement('tr');
      const td = cell('td', empty, 'empty');
      td.colSpan = 4;
      tr.append(td);
      body.push(tr);
    }
    const thead = document.createElement('thead');
    thead.append(head);
    const tbody = document.createElement('tbody');
    tbody.append(...body);
    table.replaceChildren(thead, tbody);
  }

  verdict(which: 'dead' | 'won', text: string) {
    $(`[data-${which}-verdict]`).textContent = text;
  }

  /** The pause menu differs between a run (name field, quitting ends the run) and the tutorial. */
  pauseMode(run: boolean) {
    document.querySelectorAll<HTMLElement>('#pause [data-run-only]').forEach((el) => (el.hidden = !run));
    document.querySelectorAll<HTMLElement>('#pause [data-tutorial-only]').forEach((el) => (el.hidden = run));
    $('#pause [data-quit-label]').textContent = run ? 'End the run' : 'Quit to title';
  }

  /** The tutorial button says "start here" until the tutorial has been finished once. */
  tutorialHint(firstTime: boolean) {
    $('[data-tut-hint]').textContent = firstTime ? 'First time? Start here.' : 'Replay the basics.';
    $('[data-act="tutorial"]').classList.toggle('fresh', firstTime);
  }

  // ---- HUD
  setLevel(label: string, value: string) {
    $('[data-level-label]').textContent = label;
    $('[data-level]').textContent = value;
  }

  /**
   * The tutorial's current instruction, written on a scrap of paper, or null to hide it. When the
   * step changes, the old line is crossed out and a tally mark is added before the new one shows.
   */
  objective(text: string | null, step = 0, total = 0) {
    const box = $('[data-objective]');
    clearTimeout(this.objTimer);
    box.classList.remove('done');
    if (!text) {
      box.hidden = true;
      this.objText = '';
      return;
    }
    if (text === this.objText && !box.hidden) return;
    const show = () => {
      this.objText = text;
      box.hidden = false;
      rich($('[data-obj-text]', box), text);
      $('[data-obj-step]', box).textContent = step === total ? 'Last step' : `Step ${step} of ${total}`;
      $('[data-tally]', box).replaceChildren(tally(step - 1, total));
      const note = $('[data-note]', box);
      note.classList.remove('new');
      void note.offsetWidth; // restart the animation
      note.classList.add('new');
    };
    if (box.hidden || !this.objText || step < 2) {
      show();
      return;
    }
    // Cross out the finished step and ink its tally mark, then turn to the next.
    box.classList.add('done');
    $('[data-tally]', box).replaceChildren(tally(step - 1, total, step - 2));
    this.objTimer = window.setTimeout(() => {
      box.classList.remove('done');
      show();
    }, 900);
  }

  setKeys(got: number, total: number) {
    const box = $('[data-keys]');
    if (this.keySlots !== total) {
      box.innerHTML = Array.from({ length: total }, () => '<svg viewBox="0 0 24 24"><use href="#i-key"/></svg>').join('');
      this.keySlots = total;
    }
    box.querySelectorAll('svg').forEach((s, i) => s.classList.toggle('got', i < got));
  }

  setHearts(hp: number, max: number) {
    const box = $('[data-hearts]');
    if (this.heartSlots !== max) {
      box.innerHTML = Array.from({ length: max }, () => '<svg viewBox="0 0 24 24"><use href="#i-heart"/></svg>').join('');
      this.heartSlots = max;
    }
    box.querySelectorAll('svg').forEach((s, i) => s.classList.toggle('lost', i >= hp));
  }

  setBpm(bpm: number) {
    $('[data-bpm]').textContent = String(Math.round(bpm));
  }

  setBattery(frac: number, on: boolean) {
    ($('[data-battery]') as HTMLElement).style.width = `${Math.round(frac * 100)}%`;
    const g = $('[data-gear="battery"]');
    g.classList.toggle('low', frac < 0.2);
    g.classList.toggle('off', !on);
  }

  setBlink(frac: number) {
    ($('[data-blink]') as HTMLElement).style.width = `${Math.round(frac * 100)}%`;
    $('[data-gear="blink"]').classList.toggle('ready', frac >= 1);
  }

  setCryo(n: number) {
    $('[data-cryo]').textContent = String(n);
    $('[data-gear="cryo"]').classList.toggle('empty', n === 0);
  }

  setStamina(frac: number, winded: boolean) {
    const s = $('[data-stamina]');
    s.classList.toggle('show', frac < 0.999);
    s.classList.toggle('winded', winded);
    ($('i', s) as HTMLElement).style.width = `${Math.round(frac * 100)}%`;
  }

  /** A short hint near the middle of the screen; [X] is drawn as a keycap. */
  prompt(text: string | null) {
    const p = $('[data-prompt]');
    if (text && text !== this.promptText) rich(p, text);
    if (text) this.promptText = text;
    p.classList.toggle('show', !!text);
  }

  toast(text: string, kind: '' | 'warn' | 'good' = '', ms = 2600) {
    const t = $('[data-toast]');
    t.textContent = text;
    t.className = `toast show ${kind}`;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => t.classList.remove('show'), ms);
  }

  map(open: boolean) {
    $('[data-mapwrap]').hidden = !open;
  }

  mapCanvas(): HTMLCanvasElement {
    return $('[data-map]');
  }

  // ---- full-screen effects
  hurt() {
    this.hurtV = 1;
  }
  frost() {
    this.frostV = 1;
  }

  fx(dt: number, fear: number, lowHp: boolean, beatPulse: number) {
    this.hurtV = Math.max(0, this.hurtV - dt * 1.4);
    this.frostV = Math.max(0, this.frostV - dt * 1.2);
    $('.hurt').style.opacity = String(Math.max(this.hurtV, lowHp ? 0.18 + beatPulse * 0.22 : 0));
    $('.fear').style.opacity = String(Math.min(1, fear * 0.75 + beatPulse * fear * 0.25));
    $('.frost').style.opacity = String(this.frostV * 0.8);
  }

  fade(opacity: number, white = false) {
    const f = $('.fade');
    f.classList.toggle('white', white);
    f.style.opacity = String(opacity);
  }

  // ---- results
  stats(target: 'dead' | 'won', rows: [string, string][]) {
    const dl = $(target === 'dead' ? '[data-dead-stats]' : '[data-won-stats]');
    dl.replaceChildren(
      ...rows.flatMap(([k, v]) => {
        const dt = document.createElement('dt');
        dt.textContent = k;
        const dd = document.createElement('dd');
        dd.textContent = v;
        return [dt, dd];
      }),
    );
  }

  wonTitle(text: string) {
    $('[data-won-title]').textContent = text;
  }

  pauseMeta(text: string) {
    $('[data-pause-meta]').textContent = text;
  }

  // ---- settings modal
  openSettings(s: Settings, cb: (s: Settings) => void) {
    this.settingsCb = cb;
    const m = $('#settings');
    m.hidden = false;
    const fmt: Record<string, (v: number) => string> = {
      sensitivity: (v) => v.toFixed(2),
      fov: (v) => String(v),
      volume: (v) => `${Math.round(v * 100)}%`,
    };
    m.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-set]').forEach((el) => {
      const key = el.dataset.set as keyof Settings;
      if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = s[key] as boolean;
      else el.value = String(s[key]);
      const out = m.querySelector(`[data-out="${key}"]`);
      const sync = () => {
        let v: string | number | boolean = el.value;
        if (el instanceof HTMLInputElement && el.type === 'checkbox') v = el.checked;
        else if (el instanceof HTMLInputElement || el.dataset.num !== undefined) v = Number(el.value);
        (s as unknown as Record<string, unknown>)[key] = v;
        if (out && typeof v === 'number') out.textContent = fmt[key](v);
        this.settingsCb?.(s);
      };
      el.oninput = sync;
      el.onchange = sync;
      if (out) out.textContent = fmt[key](Number(el.value));
    });
    const note = m.querySelector<HTMLElement>('[data-quality-note]');
    const quality = m.querySelector<HTMLSelectElement>('[data-set="quality"]');
    if (note && quality) {
      const say = () => (note.textContent = QUALITY_NOTES[quality.value as Quality] ?? '');
      say();
      quality.addEventListener('change', say);
    }
  }

  closeSettings() {
    $('#settings').hidden = true;
    this.settingsCb = null;
  }

  get settingsOpen(): boolean {
    return !$('#settings').hidden;
  }
}
