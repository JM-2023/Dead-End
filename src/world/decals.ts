import * as THREE from 'three';

// Canvas-painted decals: writing on the walls, blood, handprints, stencilled signs and CRT static.
// Every function is deterministic for a seed, so a maze seed always dresses the same way.

function seeded(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

function texture(c: HTMLCanvasElement): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Things the people who came before left on the walls. */
export const MESSAGES = [
  'IT HEARS YOU',
  "DON'T RUN",
  'LIGHTS OFF',
  'NO WAY OUT',
  'STAY LOW',
  'IT LEARNS',
  'TURN BACK',
  'HELP ME',
  'WHERE IS THE DOOR',
  "IT'S BEHIND YOU",
  'KEEP MOVING',
  'NOT ALONE',
  "DON'T LOOK AT IT",
  'THE KEYS ARE BAIT',
  'IT WAS SMILING',
  'SAME WALL AGAIN',
];

export type PaintStyle = 'blood' | 'spray' | 'chalk';

const BLOOD = (r: () => number, a: number) => `rgba(${70 + Math.floor(r() * 40)},${4 + Math.floor(r() * 6)},${4 + Math.floor(r() * 6)},${a})`;

function drip(g: CanvasRenderingContext2D, x: number, y: number, len: number, w: number, color: string) {
  g.strokeStyle = color;
  g.fillStyle = color;
  g.lineCap = 'round';
  const steps = 6;
  for (let s = 0; s < steps; s++) {
    g.lineWidth = w * (1 - (s / steps) * 0.6);
    g.beginPath();
    g.moveTo(x, y + (len * s) / steps);
    g.lineTo(x + Math.sin(s) * 0.6, y + (len * (s + 1)) / steps);
    g.stroke();
  }
  g.beginPath();
  g.arc(x, y + len, w * 0.75, 0, Math.PI * 2);
  g.fill();
}

/**
 * A message painted on a wall. Returns the texture and its aspect (width / height) so the
 * caller can size the decal.
 */
export function paintedText(text: string, style: PaintStyle, seed: number): { tex: THREE.CanvasTexture; aspect: number } {
  const r = seeded(seed);
  const W = 1024;
  const H = 320;
  const [c, g] = canvas(W, H);
  const fonts: Record<PaintStyle, string> = {
    blood: `900 150px Impact, 'Arial Black', 'Helvetica Neue', Arial, sans-serif`,
    spray: `700 140px 'Marker Felt', 'Chalkboard SE', 'Comic Sans MS', 'Arial Rounded MT Bold', sans-serif`,
    chalk: `400 130px 'Chalkboard SE', 'Bradley Hand', 'Segoe Print', 'Comic Sans MS', cursive`,
  };
  g.font = fonts[style];
  g.textBaseline = 'alphabetic';
  const total = g.measureText(text).width + text.length * 6;
  const scale = Math.min(1, (W - 80) / total);
  const base = 200;
  let x = (W - total * scale) / 2;
  const paint = style === 'blood' ? () => BLOOD(r, 0.32) : style === 'spray' ? () => 'rgba(12,12,12,0.5)' : () => 'rgba(222,216,198,0.42)';
  if (style === 'spray') {
    g.shadowColor = 'rgba(10,10,10,0.8)';
    g.shadowBlur = 10;
  }
  const bottoms: [number, number][] = [];
  for (const ch of text) {
    const cw = g.measureText(ch).width * scale;
    g.save();
    g.translate(x, base + (r() - 0.5) * 22);
    g.rotate((r() - 0.5) * 0.16);
    g.scale(scale * (0.92 + r() * 0.16), 0.92 + r() * 0.2);
    for (let k = 0; k < 6; k++) {
      g.fillStyle = paint();
      g.fillText(ch, (r() - 0.5) * 5, (r() - 0.5) * 5);
    }
    g.restore();
    if (ch !== ' ') bottoms.push([x + cw * (0.2 + r() * 0.6), base + 4]);
    x += cw + 6 * scale;
  }
  g.shadowBlur = 0;
  if (style === 'blood') {
    for (const [bx, by] of bottoms) {
      if (r() < 0.55) drip(g, bx, by - 6, 20 + r() * (H - by - 30), 3 + r() * 4, BLOOD(r, 0.85));
    }
  } else if (style === 'spray') {
    // Overspray and a couple of runs.
    for (let k = 0; k < 400; k++) {
      g.fillStyle = 'rgba(12,12,12,0.25)';
      g.beginPath();
      g.arc(r() * W, base - 60 + (r() - 0.5) * 220, r() * 2, 0, Math.PI * 2);
      g.fill();
    }
    for (const [bx, by] of bottoms) if (r() < 0.25) drip(g, bx, by - 10, 10 + r() * 60, 2.5, 'rgba(12,12,12,0.6)');
  }
  // Dry-brush wear: knock holes out of the paint.
  g.globalCompositeOperation = 'destination-out';
  for (let k = 0; k < (style === 'chalk' ? 1400 : 500); k++) {
    g.fillStyle = `rgba(0,0,0,${0.2 + r() * 0.6})`;
    g.fillRect(r() * W, r() * H, 1 + r() * 4, 1 + r() * (style === 'chalk' ? 2 : 4));
  }
  g.globalCompositeOperation = 'source-over';
  return { tex: texture(c), aspect: W / H };
}

/** Tally marks scratched into the wall: someone counting days. */
export function tallyTexture(seed: number): THREE.CanvasTexture {
  const r = seeded(seed);
  const [c, g] = canvas(512, 256);
  g.strokeStyle = 'rgba(205,198,180,0.55)';
  g.lineCap = 'round';
  const groups = 6 + Math.floor(r() * 8);
  for (let k = 0; k < groups; k++) {
    const gx = 30 + (k % 6) * 78 + (r() - 0.5) * 8;
    const gy = 30 + Math.floor(k / 6) * 90 + (r() - 0.5) * 8;
    const marks = k === groups - 1 ? 1 + Math.floor(r() * 4) : 5;
    for (let m = 0; m < Math.min(4, marks); m++) {
      g.lineWidth = 2 + r() * 2;
      g.beginPath();
      g.moveTo(gx + m * 12 + (r() - 0.5) * 3, gy);
      g.lineTo(gx + m * 12 + (r() - 0.5) * 6, gy + 62);
      g.stroke();
    }
    if (marks === 5) {
      g.beginPath();
      g.moveTo(gx - 8, gy + 50);
      g.lineTo(gx + 50, gy + 12);
      g.stroke();
    }
  }
  return texture(c);
}

/** One to three bloody handprints, some dragged down the wall. */
export function handprintTexture(seed: number): THREE.CanvasTexture {
  const r = seeded(seed);
  const [c, g] = canvas(256, 256);
  const prints = 1 + Math.floor(r() * 3);
  for (let p = 0; p < prints; p++) {
    const x = 50 + r() * 150;
    const y = 50 + r() * 90;
    const a = (r() - 0.5) * 0.8;
    const s = 0.8 + r() * 0.3;
    g.save();
    g.translate(x, y);
    g.rotate(a);
    g.scale(s, s);
    g.fillStyle = BLOOD(r, 0.8);
    g.beginPath();
    g.ellipse(0, 18, 20, 24, 0, 0, Math.PI * 2);
    g.fill();
    const fingers: [number, number, number][] = [
      [-17, -10, -0.35],
      [-6, -18, -0.1],
      [6, -19, 0.05],
      [16, -14, 0.22],
    ];
    g.lineCap = 'round';
    g.strokeStyle = g.fillStyle;
    for (const [fx, fy, fa] of fingers) {
      g.lineWidth = 9;
      g.beginPath();
      g.moveTo(fx * 0.6, fy * 0.2 + 4);
      g.lineTo(fx + Math.sin(fa) * 22, fy - Math.cos(fa) * 22);
      g.stroke();
    }
    g.lineWidth = 10;
    g.beginPath();
    g.moveTo(-14, 26);
    g.lineTo(-34, 6);
    g.stroke();
    // Drag the print downward.
    if (r() < 0.6) {
      g.globalAlpha = 0.35;
      for (let k = 0; k < 8; k++) {
        g.fillRect(-18 + k * 5, 30, 4, 30 + r() * 80);
      }
      g.globalAlpha = 1;
    }
    g.restore();
  }
  g.globalCompositeOperation = 'destination-out';
  for (let k = 0; k < 300; k++) {
    g.fillStyle = `rgba(0,0,0,${r() * 0.6})`;
    g.fillRect(r() * 256, r() * 256, 2, 2);
  }
  return texture(c);
}

/** A splash of blood with flung droplets. */
export function splatTexture(seed: number): THREE.CanvasTexture {
  const r = seeded(seed);
  const [c, g] = canvas(256, 256);
  const cx = 128;
  const cy = 128;
  for (let k = 0; k < 26; k++) {
    g.fillStyle = BLOOD(r, 0.75);
    g.beginPath();
    g.arc(cx + (r() - 0.5) * 70, cy + (r() - 0.5) * 70, 8 + r() * 26, 0, Math.PI * 2);
    g.fill();
  }
  for (let k = 0; k < 70; k++) {
    const a = r() * Math.PI * 2;
    const d = 50 + r() * 70;
    g.fillStyle = BLOOD(r, 0.85);
    g.beginPath();
    g.ellipse(cx + Math.cos(a) * d, cy + Math.sin(a) * d, 1 + r() * 4, 1 + r() * 2, a, 0, Math.PI * 2);
    g.fill();
  }
  return texture(c);
}

/** A long smear where something was dragged across the floor. Horizontal: drag runs along +u. */
export function smearTexture(seed: number): THREE.CanvasTexture {
  const r = seeded(seed);
  const [c, g] = canvas(512, 128);
  for (let s = 0; s < 14; s++) {
    const y = 30 + r() * 68;
    g.strokeStyle = BLOOD(r, 0.18 + r() * 0.2);
    g.lineWidth = 4 + r() * 12;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(10 + r() * 40, y);
    for (let x = 60; x < 500; x += 40) g.lineTo(x, y + (r() - 0.5) * 10);
    g.stroke();
  }
  // Fade out toward the end of the drag.
  const grad = g.createLinearGradient(0, 0, 512, 0);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(0.6, 'rgba(0,0,0,0.3)');
  grad.addColorStop(1, 'rgba(0,0,0,1)');
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 128);
  return texture(c);
}

/** Concentric rings and marks drawn in blood on the floor of a nest. */
export function ritualTexture(seed: number): THREE.CanvasTexture {
  const r = seeded(seed);
  const [c, g] = canvas(512, 512);
  g.translate(256, 256);
  for (const [rad, w] of [
    [220, 10],
    [190, 5],
    [90, 7],
  ] as const) {
    g.strokeStyle = BLOOD(r, 0.7);
    g.lineWidth = w;
    g.beginPath();
    for (let a = 0; a <= Math.PI * 2 + 0.01; a += 0.08) {
      const rr = rad + (r() - 0.5) * 8;
      if (a === 0) g.moveTo(rr, 0);
      else g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    g.stroke();
  }
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2 + (r() - 0.5) * 0.1;
    g.strokeStyle = BLOOD(r, 0.75);
    g.lineWidth = 5;
    g.beginPath();
    g.moveTo(Math.cos(a) * 100, Math.sin(a) * 100);
    g.lineTo(Math.cos(a) * 185, Math.sin(a) * 185);
    g.stroke();
    // A small tick across each spoke.
    const m = 140 + r() * 30;
    g.beginPath();
    g.moveTo(Math.cos(a) * m + Math.cos(a + 1.57) * 12, Math.sin(a) * m + Math.sin(a + 1.57) * 12);
    g.lineTo(Math.cos(a) * m - Math.cos(a + 1.57) * 12, Math.sin(a) * m - Math.sin(a + 1.57) * 12);
    g.stroke();
  }
  g.globalCompositeOperation = 'destination-out';
  for (let k = 0; k < 900; k++) {
    g.fillStyle = `rgba(0,0,0,${r() * 0.7})`;
    g.fillRect((r() - 0.5) * 512, (r() - 0.5) * 512, 3, 3);
  }
  return texture(c);
}

/** A stencilled sign painted on the wall (area names, arrows). */
export function stencilTexture(text: string, color: string, seed: number): { tex: THREE.CanvasTexture; aspect: number } {
  const r = seeded(seed);
  const W = 1024;
  const H = 256;
  const [c, g] = canvas(W, H);
  g.font = `700 150px 'DIN Condensed', 'Arial Narrow', 'Helvetica Neue', Arial, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const w = g.measureText(text).width;
  const s = Math.min(1, (W - 60) / w);
  g.save();
  g.translate(W / 2, H / 2 + 8);
  g.scale(s, 1);
  g.fillStyle = color;
  g.fillText(text, 0, 0);
  g.restore();
  g.globalCompositeOperation = 'destination-out';
  // Stencil bridges: thin vertical gaps through the letters.
  for (let x = 40; x < W; x += 34 + r() * 30) g.fillRect(x, 0, 5, H);
  for (let k = 0; k < 2600; k++) {
    g.fillStyle = `rgba(0,0,0,${r() * 0.8})`;
    g.fillRect(r() * W, r() * H, 2 + r() * 6, 2 + r() * 3);
  }
  return { tex: texture(c), aspect: W / H };
}

/** Animated CRT static, shared by every monitor in the level. */
export class CrtStatic {
  readonly tex: THREE.CanvasTexture;
  private g: CanvasRenderingContext2D;
  private img: ImageData;
  private next = 0;
  private roll = 0;

  constructor() {
    const [c, g] = canvas(96, 72);
    this.g = g;
    this.img = g.createImageData(96, 72);
    this.tex = texture(c);
    this.tex.magFilter = THREE.NearestFilter;
    this.update(0);
  }

  update(t: number) {
    if (t < this.next) return;
    this.next = t + 1 / 14;
    this.roll = (this.roll + 3) % 72;
    const d = this.img.data;
    for (let y = 0; y < 72; y++) {
      const bar = Math.abs(y - this.roll) < 6 ? 40 : 0;
      for (let x = 0; x < 96; x++) {
        const k = (y * 96 + x) * 4;
        const v = Math.random() * 150 + bar + (y % 2) * -20;
        d[k] = v * 0.8;
        d[k + 1] = v * 0.9;
        d[k + 2] = v;
        d[k + 3] = 255;
      }
    }
    this.g.putImageData(this.img, 0, 0);
    if (Math.floor(t / 7) % 3 === 0) {
      this.g.fillStyle = 'rgba(210,230,255,0.85)';
      this.g.font = '700 11px monospace';
      this.g.fillText('NO SIGNAL', 20, 40);
    }
    this.tex.needsUpdate = true;
  }
}
