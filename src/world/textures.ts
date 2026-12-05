import * as THREE from 'three';

// Procedural, tileable PBR textures painted on the CPU at load time (no image files needed).

export interface TexSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  /** Optional higher detail replacement, generated when Photoreal is first selected. */
  photoreal?: () => TexSet;
}

function hash2(x: number, y: number, s: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Tileable value noise; period is in lattice units. */
function vnoise(x: number, y: number, period: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const x0 = ((xi % period) + period) % period;
  const y0 = ((yi % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** Fractal noise over a [0,1)^2 tile, starting at `base` lattice cells. */
function fbm(u: number, v: number, base: number, oct: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = base;
  for (let o = 0; o < oct; o++) {
    sum += vnoise(u * p, v * p, p, seed + o * 17) * amp;
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / norm;
}

/**
 * Tileable cell noise over [0,1)^2 with `cells` cells a side. Returns the distance to the
 * boundary between the two nearest cells (in UV units) and their ids.
 */
function worley(u: number, v: number, cells: number, seed: number): { edge: number; id1: number; id2: number } {
  const x = u * cells;
  const y = v * cells;
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  let d1 = Infinity;
  let d2 = Infinity;
  let p1x = 0;
  let p1y = 0;
  let p2x = 0;
  let p2y = 0;
  let id1 = 0;
  let id2 = 0;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = xi + ox;
      const cy = yi + oy;
      const wx = ((cx % cells) + cells) % cells;
      const wy = ((cy % cells) + cells) % cells;
      const px = cx + 0.15 + hash2(wx, wy, seed) * 0.7;
      const py = cy + 0.15 + hash2(wx, wy, seed + 1) * 0.7;
      const d = (px - x) ** 2 + (py - y) ** 2;
      const id = wy * cells + wx;
      if (d < d1) {
        d2 = d1;
        p2x = p1x;
        p2y = p1y;
        id2 = id1;
        d1 = d;
        p1x = px;
        p1y = py;
        id1 = id;
      } else if (d < d2) {
        d2 = d;
        p2x = px;
        p2y = py;
        id2 = id;
      }
    }
  }
  // Distance from the point to the bisector of the two nearest sites.
  const mx = (p1x + p2x) / 2;
  const my = (p1y + p2y) / 2;
  const nx = p2x - p1x;
  const ny = p2y - p1y;
  const len = Math.hypot(nx, ny) || 1;
  const edge = Math.abs(((x - mx) * nx + (y - my) * ny) / len) / cells;
  return { edge, id1, id2 };
}

interface Painter {
  (u: number, v: number, x: number, y: number): { r: number; g: number; b: number; h: number; rough: number; alpha?: number };
}

function bake(size: number, paint: Painter, bump: number): TexSet {
  const n = size * size;
  const col = new Uint8ClampedArray(n * 4);
  const rough = new Uint8ClampedArray(n * 4);
  const height = new Float32Array(n);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const k = y * size + x;
      const p = paint(x / size, y / size, x, y);
      col[k * 4] = p.r * 255;
      col[k * 4 + 1] = p.g * 255;
      col[k * 4 + 2] = p.b * 255;
      col[k * 4 + 3] = (p.alpha ?? 1) * 255;
      const rv = p.rough * 255;
      rough[k * 4] = rv;
      rough[k * 4 + 1] = rv;
      rough[k * 4 + 2] = rv;
      rough[k * 4 + 3] = 255;
      height[k] = p.h;
    }
  }
  // The normal map's alpha carries the height (0 = deepest, 1 = top) for parallax relief in Photoreal.
  let hMin = Infinity;
  let hMax = -Infinity;
  for (let k = 0; k < n; k++) {
    if (height[k] < hMin) hMin = height[k];
    if (height[k] > hMax) hMax = height[k];
  }
  const hSpan = hMax - hMin > 1e-6 ? hMax - hMin : 1;
  const nrm = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const l = height[y * size + ((x - 1 + size) % size)];
      const r = height[y * size + ((x + 1) % size)];
      const up = height[((y - 1 + size) % size) * size + x];
      const dn = height[((y + 1) % size) * size + x];
      let nx = -(r - l) * bump;
      let ny = -(dn - up) * bump; // row y+1 is higher v (flipY = false)
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const k = (y * size + x) * 4;
      nrm[k] = (nx * 0.5 + 0.5) * 255;
      nrm[k + 1] = (ny * 0.5 + 0.5) * 255;
      nrm[k + 2] = (nz * 0.5 + 0.5) * 255;
      nrm[k + 3] = ((height[y * size + x] - hMin) / hSpan) * 255;
    }
  }
  const tex = (data: Uint8ClampedArray, srgb: boolean) => {
    const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.flipY = false; // row 0 = v 0; the normal-map maths below assumes this
    t.needsUpdate = true;
    return t;
  };
  return { map: tex(col, true), normalMap: tex(nrm, false), roughnessMap: tex(rough, false) };
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Damp concrete blocks with mortar, grime streaks and saltpetre stains. Covers 2 m x 2 m. */
export function wallTextures(size = 512): TexSet {
  const cols = 5;
  const rows = 10;
  const base = bake(
    size,
    (u, v) => {
      const row = Math.floor(v * rows);
      const off = (row & 1) * 0.5;
      const bu = u * cols + off;
      const col = Math.floor(bu);
      const fu = bu - col;
      const fv = v * rows - row;
      const edge = Math.min(fu, 1 - fu) * 2.2 + 0; // horizontal distance to joint (in block-widths x2)
      const edgeV = Math.min(fv, 1 - fv);
      const joint = Math.min(edge * 0.4, edgeV);
      const mortar = joint < 0.05;
      const tone = hash2((col + cols) % cols, row, 3);
      const n = fbm(u, v, 8, 5, 11);
      const fine = fbm(u, v, 64, 2, 7);
      const streak = fbm(u * 1, v * 0.08, 32, 3, 21);
      const stain = fbm(u, v, 3, 4, 5);
      let base = 0.36 + tone * 0.08 + (n - 0.5) * 0.22 + (fine - 0.5) * 0.08;
      if (mortar) base = 0.22 + (fine - 0.5) * 0.08;
      const grime = clamp01((streak - 0.45) * 2.4) * 0.5;
      const salt = clamp01((stain - 0.62) * 4) * 0.25;
      const lum = clamp01(base * (1 - grime) + salt);
      const bevel = mortar ? 0 : Math.min(1, joint * 12);
      return {
        r: lum * 1.02,
        g: lum * 1.0,
        b: lum * 0.93,
        h: (mortar ? 0.1 : 0.55 + bevel * 0.3) + (fine - 0.5) * 0.18 + (n - 0.5) * 0.15,
        rough: mortar ? 0.95 : clamp01(0.82 - grime * 0.35 + (fine - 0.5) * 0.1),
      };
    },
    5.5,
  );
  let worn: TexSet | undefined;
  base.photoreal = () => {
    if (!worn) {
      worn = weatheredBlocks(size * 2);
      worn.map.anisotropy = base.map.anisotropy;
      worn.normalMap.anisotropy = base.normalMap.anisotropy;
      worn.roughnessMap.anisotropy = base.roughnessMap.anisotropy;
    }
    return worn;
  };
  return base;
}

/** Cast block faces with broken arrises, sand, exposed aggregate and recessed mortar beds. */
function weatheredBlocks(size: number): TexSet {
  return bake(size, (u, v, x, y) => {
    const row = Math.floor(v * 10);
    const shifted = u * 5 + (row % 2) * 0.5;
    const column = Math.floor(shifted);
    const stone = hash2(column % 5, row, 291);
    const friability = hash2(column % 5, row, 319);
    const casting = vnoise(u * 9, v * 9, 9, 323);
    const age = vnoise(u * 18, v * 18, 18, 293);
    const chips = vnoise(u * 86, v * 86, 86, 297);
    const coarse = vnoise(u * 210, v * 210, 210, 299);
    const sand = hash2(x, y, 303);
    // Signed distance to a slightly rounded 400 x 200 mm block; distances here are metres.
    const radius = 0.004 + stone * 0.006;
    const dx = Math.abs(shifted - column - 0.5) * 0.4 - (0.194 - radius);
    const dy = Math.abs(v * 10 - row - 0.5) * 0.2 - (0.095 - radius);
    const flake = smooth(0.51, 0.84, chips * 0.72 + age * 0.28);
    const inset = radius - Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) - Math.min(Math.max(dx, dy), 0)
                - flake * 0.014 + (coarse - 0.5) * 0.005;
    const block = smooth(-0.0008, 0.0015, inset);
    const bevel = smooth(-0.0008, 0.006 + flake * 0.004, inset);
    // The cast skin wears off in patches, exposing grit and small voids in the broken paste.
    // Jittered inclusions span a few millimetres each on the two-metre texture.
    const wear = smooth(0.46, 0.76, age * 0.53 + chips * 0.22 + friability * 0.25)
               * smooth(0.09, 0.66, friability);
    const gx = u * 112;
    const gy = v * 112;
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const mineral = hash2(ix, iy, 317);
    const px = gx - ix - (0.22 + 0.56 * hash2(ix, iy, 311));
    const py = gy - iy - (0.22 + 0.56 * hash2(ix, iy, 313));
    const skew = px + (mineral - 0.5) * py;
    const inclusion = 1 - smooth(0.71, 1.08, (Math.abs(skew) + 0.68 * Math.abs(py)) / (0.09 + 0.16 * mineral));
    const exposed = inclusion * wear;
    const pores = smooth(0.68, 0.88, coarse * 0.89 + sand * 0.11) * (0.12 + 0.88 * wear)
                + (mineral < 0.25 ? exposed : 0);
    const gravel = mineral >= 0.25 ? exposed : 0;
    const bloom = smooth(0.52, 0.82, age * 0.75 + chips * 0.25);
    const mortar = 0.33 + (age - 0.5) * 0.065 + (sand - 0.5) * 0.12;
    const cement = 0.375 + stone * 0.09 + (casting - 0.5) * 0.075 + (age - 0.5) * 0.095 + (coarse - 0.5) * 0.05
                 + (sand - 0.5) * 0.042 - wear * 0.065 - pores * 0.11
                 + gravel * (mineral - 0.57) * 0.28 + bloom * 0.045;
    const lum = mortar + block * (cement - mortar);
    // Concave tooled mortar rises towards the sides; the fresh core of a chip stays porous.
    const shoulder = smooth(-0.009, 0.001, inset);
    const intactSkin = bevel * (1 - wear) * (1 - clamp01(pores)) * (1 - flake * 0.55);
    return {
      r: lum * (1.018 + block * (0.065 * (stone - 0.5) + wear * 0.045)),
      g: lum,
      b: lum * (0.975 - block * (0.035 + wear * 0.065) + 0.022 * bloom),
      h: 0.10 + shoulder * 0.095 + (sand - 0.5) * 0.035 + bevel * (0.49 + stone * 0.11)
          + block * ((casting - 0.5) * 0.15 + (age - 0.5) * 0.10 + (coarse - 0.5) * (0.05 + wear * 0.12)
          - wear * 0.065 - pores * 0.12 + gravel * 0.054),
      rough: clamp01(0.965 - intactSkin * 0.145 - gravel * 0.24 + (sand - 0.5) * 0.036),
      // Opaque block colour uses its spare alpha to carry the fraction that can hold a surface film.
      alpha: clamp01(intactSkin + gravel * 0.25 * block),
    };
  }, size * 0.0048);
}

/** Wet concrete slabs with seams, cracks and glossy puddle patches. Covers 4 m x 4 m. */
export function floorTextures(size = 512): TexSet {
  const slabs = 4;
  return bake(
    size,
    (u, v) => {
      const su = u * slabs;
      const sv = v * slabs;
      const fu = su - Math.floor(su);
      const fv = sv - Math.floor(sv);
      const seam = Math.min(fu, 1 - fu, fv, 1 - fv) < 0.012;
      const n = fbm(u, v, 6, 5, 31);
      const fine = fbm(u, v, 96, 2, 33);
      const wet = fbm(u, v, 3, 4, 41);
      // Cracks only in a few places, thin and tapering, rather than a net over the whole floor.
      // Cracks follow the edges of jittered cells (straight runs that meet at junctions, like
      // real shrinkage cracks), only some edges break, and only in a few areas of the floor.
      const crackMask = clamp01((fbm(u, v, 2, 2, 57) - 0.5) * 6);
      let crack = false;
      if (crackMask > 0) {
        const ju = u + (fbm(u, v, 24, 3, 53) - 0.5) * 0.012;
        const jv = v + (fbm(u, v, 24, 3, 54) - 0.5) * 0.012;
        const w = worley(ju, jv, 10, 59);
        crack = w.edge < 0.0022 * crackMask && hash2(Math.min(w.id1, w.id2), Math.max(w.id1, w.id2), 61) < 0.55;
      }
      const puddle = clamp01((wet - 0.56) * 6);
      // Dirt gathers along the seams; a few rust-brown stains.
      const seamD = Math.min(fu, 1 - fu, fv, 1 - fv);
      const stain = clamp01((fbm(u, v, 5, 4, 71) - 0.6) * 5);
      let lum = 0.3 + (n - 0.5) * 0.2 + (fine - 0.5) * 0.08;
      lum *= 1 - 0.2 * clamp01(1 - seamD / 0.05) - 0.18 * stain;
      if (seam) lum *= 0.45;
      if (crack) lum *= 0.55;
      lum *= 1 - puddle * 0.35;
      return {
        r: lum * 0.98,
        g: lum * (1 - 0.06 * stain),
        b: lum * (0.97 - 0.14 * stain),
        h: (seam || crack ? 0.15 : 0.5) + (fine - 0.5) * 0.25 * (1 - puddle) + (n - 0.5) * 0.1,
        rough: clamp01(0.88 - puddle * 0.78 + (fine - 0.5) * 0.08),
      };
    },
    4,
  );
}

/** Stained concrete ceiling panels. Covers 4 m x 4 m. */
export function ceilingTextures(size = 256): TexSet {
  return bake(
    size,
    (u, v) => {
      const fu = (u * 2) % 1;
      const seam = Math.min(fu, 1 - fu) < 0.01;
      const n = fbm(u, v, 5, 5, 61);
      const fine = fbm(u, v, 48, 2, 63);
      const drip = clamp01((fbm(u, v, 8, 3, 67) - 0.6) * 4);
      let lum = 0.25 + (n - 0.5) * 0.18 + (fine - 0.5) * 0.06;
      if (seam) lum *= 0.5;
      lum *= 1 - drip * 0.45;
      return { r: lum, g: lum * 0.98, b: lum * 0.94, h: seam ? 0.1 : 0.5 + (fine - 0.5) * 0.3, rough: 0.92 - drip * 0.3 };
    },
    3,
  );
}

/** Rusted, riveted steel for the exit door. */
export function rustTextures(size = 256): TexSet {
  return bake(
    size,
    (u, v) => {
      const n = fbm(u, v, 4, 5, 81);
      const rust = clamp01((fbm(u, v, 6, 5, 83) - 0.42) * 3);
      const fine = fbm(u, v, 64, 2, 87);
      const pu = (u * 4) % 1;
      const pv = (v * 8) % 1;
      const rivet = Math.hypot(pu - 0.5, pv - 0.5) < 0.12 && (u * 4 < 0.5 || u * 4 > 3.5 || v * 8 < 0.5 || v * 8 > 7.5);
      const steel = 0.32 + (n - 0.5) * 0.15;
      return {
        r: clamp01(steel * (1 - rust) + rust * (0.38 + fine * 0.1)),
        g: clamp01(steel * (1 - rust) + rust * (0.2 + fine * 0.05)),
        b: clamp01(steel * 1.05 * (1 - rust) + rust * 0.1),
        h: (rivet ? 0.9 : 0.5) + rust * 0.15 + (fine - 0.5) * 0.2,
        rough: clamp01(0.45 + rust * 0.45 + (fine - 0.5) * 0.1),
      };
    },
    6,
  );
}

/** Soft round sprite used for glows (keys, eyes, lamps). */
export function glowTexture(size = 64): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grad.addColorStop(0.6, 'rgba(255,255,255,0.12)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Claw-mark / scrawl decal painted on a transparent canvas. */
export function scratchTexture(seed: number, size = 256): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const rnd = (k: number) => hash2(seed, k, 91);
  const sets = 1 + Math.floor(rnd(0) * 2);
  for (let s = 0; s < sets; s++) {
    const x0 = size * (0.2 + rnd(s * 10 + 1) * 0.5);
    const y0 = size * (0.1 + rnd(s * 10 + 2) * 0.3);
    const ang = -0.4 + rnd(s * 10 + 3) * 0.8;
    for (let k = 0; k < 4; k++) {
      const len = size * (0.45 + rnd(s * 10 + 4 + k) * 0.25);
      const ox = k * size * 0.06;
      g.strokeStyle = `rgba(20,12,10,${0.55 + rnd(k + 40) * 0.3})`;
      g.lineWidth = 3 + rnd(k + 50) * 3;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(x0 + ox, y0);
      g.quadraticCurveTo(x0 + ox + Math.sin(ang) * len * 0.5 + 8, y0 + len * 0.5, x0 + ox + Math.sin(ang) * len, y0 + len);
      g.stroke();
      g.strokeStyle = 'rgba(150,140,125,0.35)';
      g.lineWidth = 1;
      g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Value noise with separate periods per axis, for stretched patterns such as wood grain. */
function vnoise2(x: number, y: number, px: number, py: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const x0 = ((xi % px) + px) % px;
  const y0 = ((yi % py) + py) % py;
  const x1 = (x0 + 1) % px;
  const y1 = (y0 + 1) % py;
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/**
 * Old hospital wall: cracked ceramic tiles to shoulder height, a dark trim, then peeling paint.
 * Covers 2 m wide x 3 m tall (one repeat per wall height).
 */
export function tileWallTextures(size = 512): TexSet {
  const TILE = 0.2;
  const TOP = 1.5;
  return bake(
    size,
    (u, v) => {
      const X = u * 2;
      const Y = v * 3;
      const fine = fbm(u, v, 64, 2, 101);
      const n = fbm(u, v, 6, 4, 103);
      const streak = vnoise2(u * 40, v * 3, 40, 3, 107) * 0.6 + vnoise2(u * 90, v * 6, 90, 6, 109) * 0.4;
      const stain = clamp01((fbm(u, v, 5, 4, 121) - 0.55) * 5) * clamp01((streak - 0.35) * 3);
      let r: number, g: number, b: number, h: number, rough: number;
      if (Y < TOP) {
        const tx = X / TILE;
        const ty = Y / TILE;
        const ix = Math.floor(tx);
        const iy = Math.floor(ty);
        const fx = tx - ix;
        const fy = ty - iy;
        const toGrout = Math.min(fx, 1 - fx, fy, 1 - fy) * TILE;
        const grout = toGrout < 0.006;
        const id = hash2(ix % 10, iy, 111);
        const missing = id < 0.05;
        const crackLine = hash2(ix % 10, iy, 113) < 0.14 && Math.abs(fx - 0.5 + (fy - 0.5) * (id - 0.5) * 3) < 0.02;
        if (missing) {
          const p = 0.24 + (n - 0.5) * 0.1 + (fine - 0.5) * 0.1;
          [r, g, b, h, rough] = [p, p * 0.94, p * 0.86, 0.12 + fine * 0.1, 0.95];
        } else if (grout) {
          const p = 0.2 + (fine - 0.5) * 0.06;
          [r, g, b, h, rough] = [p, p * 0.97, p * 0.9, 0.25, 0.92];
        } else {
          const t = 0.64 + (id - 0.5) * 0.1 + (n - 0.5) * 0.08;
          const bevel = Math.min(1, toGrout / 0.014);
          [r, g, b] = [t * 0.93, t, t * 0.9];
          h = 0.58 + bevel * 0.16 + (fine - 0.5) * 0.03;
          rough = 0.16 + (fine - 0.5) * 0.06;
          if (crackLine) {
            [r, g, b] = [r * 0.35, g * 0.35, b * 0.35];
            h -= 0.2;
            rough = 0.8;
          }
        }
        const dirt = clamp01(1 - Y / 0.55) * 0.55 + clamp01((n - 0.6) * 2) * 0.3;
        r *= 1 - dirt * 0.6;
        g *= 1 - dirt * 0.62;
        b *= 1 - dirt * 0.68;
        rough = Math.min(0.95, rough + dirt * 0.5);
      } else if (Y < TOP + 0.07) {
        const p = 0.16 + (fine - 0.5) * 0.05;
        [r, g, b, h, rough] = [p * 0.85, p * 1.35, p * 1.05, 0.78, 0.2];
      } else {
        const peelN = fbm(u, v, 10, 4, 131);
        const peeled = peelN > 0.6;
        const edge = Math.abs(peelN - 0.6) < 0.012;
        const mold = clamp01((fbm(u, v, 28, 3, 137) - 0.68) * 6);
        const wet = clamp01((streak - 0.45) * 2.5) * smooth(1.7, 3, Y);
        if (peeled) [r, g, b] = [0.34, 0.31, 0.27];
        else [r, g, b] = [0.46, 0.51, 0.46];
        const k = (n - 0.5) * 0.12 + (fine - 0.5) * 0.05;
        r += k;
        g += k;
        b += k;
        const dark = Math.max(wet * 0.5, mold * 0.7, edge ? 0.4 : 0);
        r *= 1 - dark;
        g *= 1 - dark * 0.9;
        b *= 1 - dark;
        h = (peeled ? 0.38 : 0.52) + (fine - 0.5) * 0.12 + (edge ? 0.1 : 0);
        rough = 0.88 - wet * 0.3;
      }
      // Old rust-and-something stains running down from the trim.
      r = r * (1 - stain * 0.55) + stain * 0.22;
      g = g * (1 - stain * 0.75) + stain * 0.06;
      b = b * (1 - stain * 0.8) + stain * 0.04;
      return { r: clamp01(r), g: clamp01(g), b: clamp01(b), h, rough: clamp01(rough + stain * 0.2) };
    },
    6,
  );
}

/** Poured concrete with form lines, tie holes bleeding rust, and a chipped hazard stripe. Covers 2 m x 3 m. */
export function concreteWallTextures(size = 512): TexSet {
  return bake(
    size,
    (u, v) => {
      const X = u * 2;
      const Y = v * 3;
      const fine = fbm(u, v, 80, 2, 151);
      const n = fbm(u, v, 5, 5, 153);
      const blot = fbm(u, v, 14, 3, 157);
      const streak = vnoise2(u * 60, v * 4, 60, 4, 159);
      const seamV = Math.abs(X - Math.round(X)) < 0.007;
      const fy = Y / 0.6 - Math.round(Y / 0.6);
      const seamH = Math.abs(fy) * 0.6 < 0.005;
      const px = X - Math.floor(X);
      const py = Y / 0.6 - Math.floor(Y / 0.6);
      let hole = false;
      let rust = 0;
      for (const hx of [0.25, 0.75]) {
        const dx = Math.abs(px - hx);
        const dy = (py - 0.5) * 0.6;
        if (Math.hypot(dx, dy) < 0.02) hole = true;
        if (dy < 0 && dy > -0.4 && dx < 0.007 + fine * 0.008) rust = Math.max(rust, (1 + dy / 0.4) * 0.8);
      }
      let lum = 0.4 + (n - 0.5) * 0.16 + (blot - 0.5) * 0.08 + (fine - 0.5) * 0.06;
      lum *= 1 - clamp01(1 - Y / 0.6) * 0.35; // damp foot
      lum *= 1 - clamp01((streak - 0.5) * 2) * smooth(1.2, 3, Y) * 0.4;
      let r = lum;
      let g = lum * 0.99;
      let b = lum * 0.96;
      let h = 0.5 + (fine - 0.5) * 0.25 + (blot - 0.5) * 0.1;
      let rough = 0.9;
      if (Y > 0.92 && Y < 1.06) {
        const paint = fbm(u, v, 24, 3, 161) > 0.36;
        if (paint) {
          const stripe = ((X + Y) / 0.14) % 1 < 0.5;
          const [pr, pg, pb] = stripe ? [0.6, 0.47, 0.1] : [0.07, 0.07, 0.07];
          r = r * 0.3 + pr * 0.7;
          g = g * 0.3 + pg * 0.7;
          b = b * 0.3 + pb * 0.7;
          h += 0.03;
          rough = 0.6;
        }
      }
      if (rust > 0) {
        r = r * (1 - rust) + rust * 0.36;
        g = g * (1 - rust) + rust * 0.17;
        b = b * (1 - rust) + rust * 0.07;
        rough = 0.8;
      }
      if (seamV || seamH) {
        r *= 0.55;
        g *= 0.55;
        b *= 0.55;
        h = 0.3;
      }
      if (hole) {
        r *= 0.15;
        g *= 0.15;
        b *= 0.15;
        h = 0.02;
      }
      return { r: clamp01(r), g: clamp01(g), b: clamp01(b), h, rough };
    },
    5,
  );
}

/** Checkered hospital floor tiles, cracked and filthy. Covers 2 m x 2 m. */
export function tileFloorTextures(size = 512): TexSet {
  const TILE = 0.25;
  return bake(
    size,
    (u, v) => {
      const X = u * 2;
      const Y = v * 2;
      const ix = Math.floor(X / TILE);
      const iy = Math.floor(Y / TILE);
      const fx = X / TILE - ix;
      const fy = Y / TILE - iy;
      const toGrout = Math.min(fx, 1 - fx, fy, 1 - fy) * TILE;
      const fine = fbm(u, v, 96, 2, 171);
      const n = fbm(u, v, 6, 4, 173);
      const wet = clamp01((fbm(u, v, 3, 4, 177) - 0.55) * 5);
      const id = hash2(ix % 8, iy % 8, 179);
      const light = ((ix + iy) & 1) === 0;
      let base = light ? 0.5 : 0.15;
      base *= 0.9 + id * 0.2;
      let [r, g, b] = light ? [base, base * 0.98, base * 0.9] : [base * 0.85, base, base * 0.95];
      const grime = clamp01((n - 0.4) * 1.6) * 0.6 + (fine - 0.5) * 0.1;
      r *= 1 - grime * 0.6;
      g *= 1 - grime * 0.6;
      b *= 1 - grime * 0.65;
      let h = 0.6 + Math.min(1, toGrout / 0.01) * 0.1 + (fine - 0.5) * 0.04;
      let rough = 0.35 + grime * 0.45 - wet * 0.3;
      if (toGrout < 0.005) {
        [r, g, b] = [0.12, 0.115, 0.1];
        h = 0.3;
        rough = 0.9;
      }
      if (id < 0.04) {
        const p = 0.16 + (fine - 0.5) * 0.08;
        [r, g, b] = [p, p * 0.95, p * 0.88];
        h = 0.15;
        rough = 0.95;
      }
      return { r: clamp01(r), g: clamp01(g), b: clamp01(b), h, rough: clamp01(rough) };
    },
    4,
  );
}

/** Rusting diamond-plate steel floor with panel seams and bolts. Covers 2 m x 2 m. */
export function plateFloorTextures(size = 512): TexSet {
  const CELL = 0.1;
  return bake(
    size,
    (u, v) => {
      const X = u * 2;
      const Y = v * 2;
      const ix = Math.floor(X / CELL);
      const iy = Math.floor(Y / CELL);
      const lx = X / CELL - ix - 0.5;
      const ly = Y / CELL - iy - 0.5;
      const flip = ((ix + iy) & 1) === 0;
      const a = (lx + (flip ? ly : -ly)) / Math.SQRT2;
      const c = (lx - (flip ? ly : -ly)) / Math.SQRT2;
      const lozenge = (a / 0.34) ** 2 + (c / 0.08) ** 2 < 1;
      const fine = fbm(u, v, 96, 2, 181);
      const rust = clamp01((fbm(u, v, 5, 5, 183) - 0.45) * 3);
      const dirt = clamp01((fbm(u, v, 12, 3, 187) - 0.5) * 2);
      const seam = Math.min(Math.abs(X - Math.round(X)), Math.abs(Y - Math.round(Y))) < 0.006;
      const bx = X - Math.round(X);
      const by = Y - Math.round(Y);
      const bolt = [0.06, -0.06].some((o) => Math.hypot(bx - o, by - o) < 0.014 || Math.hypot(bx - o, by + o) < 0.014);
      const steel = 0.3 + (fine - 0.5) * 0.06;
      let r = steel * (1 - rust) + rust * (0.3 + fine * 0.08);
      let g = steel * 0.98 * (1 - rust) + rust * (0.16 + fine * 0.04);
      let b = steel * 0.95 * (1 - rust) + rust * 0.07;
      let h = lozenge ? 0.7 : 0.45;
      if (!lozenge) {
        r *= 1 - dirt * 0.5;
        g *= 1 - dirt * 0.5;
        b *= 1 - dirt * 0.5;
      }
      if (seam) {
        r *= 0.4;
        g *= 0.4;
        b *= 0.4;
        h = 0.2;
      }
      if (bolt) h = 0.85;
      return { r: clamp01(r), g: clamp01(g), b: clamp01(b), h: h + (fine - 0.5) * 0.05, rough: clamp01(0.42 + rust * 0.45 + (lozenge ? -0.08 : 0.1)) };
    },
    5,
  );
}

/** Weathered planks for crates and furniture. Covers 1 m x 1 m. */
export function woodTextures(size = 256): TexSet {
  return bake(
    size,
    (u, v) => {
      const rows = 5;
      const row = Math.floor(v * rows);
      const fv = v * rows - row;
      const gap = Math.min(fv, 1 - fv) < 0.035;
      const tone = hash2(row, 0, 191);
      const grain = vnoise2(u * 3, v * 70, 3, 70, 193 + row) * 0.6 + vnoise2(u * 9, v * 140, 9, 140, 197) * 0.4;
      const stain = clamp01((fbm(u, v, 4, 4, 199) - 0.55) * 3);
      const lum = 0.36 + tone * 0.1 + (grain - 0.5) * 0.18;
      let r = lum * 1.15;
      let g = lum * 0.85;
      let b = lum * 0.55;
      r *= 1 - stain * 0.5;
      g *= 1 - stain * 0.55;
      b *= 1 - stain * 0.55;
      if (gap) {
        r *= 0.25;
        g *= 0.25;
        b *= 0.25;
      }
      return { r: clamp01(r), g: clamp01(g), b: clamp01(b), h: gap ? 0.1 : 0.55 + (grain - 0.5) * 0.3, rough: 0.85 };
    },
    3,
  );
}

/** Stained fabric (mattresses, sheets, clothes, curtains); tint it with the material colour. Covers 1 m x 1 m. */
export function clothTextures(size = 256): TexSet {
  return bake(
    size,
    (u, v) => {
      const weave = (Math.sin(u * size * 1.6) + Math.sin(v * size * 1.6)) * 0.5;
      const n = fbm(u, v, 5, 4, 211);
      const stain = clamp01((fbm(u, v, 4, 5, 213) - 0.56) * 4);
      const blood = clamp01((fbm(u, v, 3, 5, 217) - 0.66) * 6);
      const lum = 0.72 + (n - 0.5) * 0.15 + weave * 0.03;
      let r = lum * (1 - stain * 0.35);
      let g = lum * (1 - stain * 0.42);
      let b = lum * (1 - stain * 0.55);
      r = r * (1 - blood) + blood * 0.3;
      g = g * (1 - blood) + blood * 0.03;
      b = b * (1 - blood) + blood * 0.03;
      return { r: clamp01(r), g: clamp01(g), b: clamp01(b), h: 0.5 + weave * 0.1, rough: 0.95 - blood * 0.4 };
    },
    1.5,
  );
}

/**
 * The beam pattern of a cheap torch, projected by the flashlight in Photoreal: a hot centre, the
 * faint ring of the reflector, a dimmer spill and the smudges of a dirty lens. Values above 1 are
 * allowed (half-float), so the centre can be brighter than the plain beam.
 */
export function flashlightCookie(size = 256): THREE.DataTexture {
  const data = new Uint16Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) / size - 0.5;
      const dy = (y + 0.5) / size - 0.5;
      const r = Math.hypot(dx, dy) * 2;
      const a = Math.atan2(dy, dx);
      const core = 0.75 * Math.exp(-((r / 0.17) ** 2));
      const ring = 0.22 * Math.exp(-(((r - 0.36) / 0.045) ** 2)) + 0.1 * Math.exp(-(((r - 0.52) / 0.03) ** 2));
      const spill = 0.62 * (1 - THREE.MathUtils.smoothstep(r, 0.3, 1.0));
      const ripple = 0.035 * Math.sin(r * 70) * THREE.MathUtils.smoothstep(r, 0.12, 0.3) * (1 - THREE.MathUtils.smoothstep(r, 0.6, 0.9));
      const smudge = (fbm((a / (Math.PI * 2) + 0.5) % 1, Math.min(0.999, r), 6, 3, 91) - 0.5) * 0.22 * THREE.MathUtils.smoothstep(r, 0.1, 0.5);
      const v = r >= 1 ? 0 : Math.max(0, 0.42 + core + ring + spill + ripple + smudge) * (1 - THREE.MathUtils.smoothstep(r, 0.82, 1.0));
      const h = THREE.DataUtils.toHalfFloat(v);
      const k = (y * size + x) * 4;
      data[k] = h;
      data[k + 1] = THREE.DataUtils.toHalfFloat(v * 0.985);
      data[k + 2] = THREE.DataUtils.toHalfFloat(v * 0.96);
      data[k + 3] = THREE.DataUtils.toHalfFloat(1);
    }
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.HalfFloatType);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}
