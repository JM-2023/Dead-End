import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { ellipsoid, meshSDF, noise3, roundBox, roundCone, type Prim } from '../render/sdf';

/**
 * Shared parts for set dressing: bevelled boxes (so edges catch the torch), lathe-turned drums
 * and cans, soft contact shadows, and a few sculpted shapes that boxes cannot do (bodies under
 * sheets, a body bag). Everything here is cached and shared between levels.
 */

function shared<T extends THREE.BufferGeometry>(g: T): T {
  g.userData.shared = true;
  return g;
}

// ---------------------------------------------------------------- bevelled boxes

const boxCache = new Map<string, THREE.BufferGeometry>();

/** A box of real size with rounded edges. Sizes are rounded to the centimetre for caching. */
export function rbox(w: number, h: number, d: number, r = 0.012): THREE.BufferGeometry {
  const q = (v: number) => Math.max(0.005, Math.round(v * 100) / 100);
  const key = `${q(w)},${q(h)},${q(d)},${r}`;
  let g = boxCache.get(key);
  if (!g) {
    const rr = Math.min(r, q(w) / 2 - 0.001, q(h) / 2 - 0.001, q(d) / 2 - 0.001);
    g = shared(new RoundedBoxGeometry(q(w), q(h), q(d), 2, Math.max(0.0005, rr)));
    boxCache.set(key, g);
  }
  return g;
}

// ---------------------------------------------------------------- lathe shapes

function lathe(pts: [number, number][], seg = 28): THREE.BufferGeometry {
  return shared(new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(Math.max(0.0005, r), y)), seg));
}

function makeLathes() {
  // A 200 litre steel drum: rolled chimes at both ends, two rolling hoops, a recessed lid.
  const R = 0.29;
  const drum: [number, number][] = [[0, 0.012], [R - 0.02, 0.012], [R - 0.01, 0.004], [R + 0.006, 0.0], [R + 0.008, 0.018], [R - 0.004, 0.026]];
  for (const hy of [0.3, 0.6]) {
    drum.push([R - 0.004, hy - 0.03], [R + 0.004, hy - 0.012], [R + 0.006, hy], [R + 0.004, hy + 0.012], [R - 0.004, hy + 0.03]);
  }
  drum.push([R - 0.004, 0.86], [R + 0.008, 0.868], [R + 0.006, 0.886], [R - 0.01, 0.884], [R - 0.02, 0.872], [0, 0.872]);
  // Paint tin with a lid rim.
  const tin: [number, number][] = [[0, 0], [0.08, 0], [0.083, 0.006], [0.083, 0.18], [0.086, 0.186], [0.084, 0.192], [0.07, 0.19], [0, 0.19]];
  // Glass jar with a shoulder and a screw lid.
  const jar: [number, number][] = [[0, 0], [0.05, 0], [0.055, 0.01], [0.056, 0.11], [0.046, 0.135], [0.04, 0.14], [0.041, 0.16], [0, 0.16]];
  // Gas cylinder: domed top and a neck.
  const cyl: [number, number][] = [[0, 0], [0.1, 0], [0.11, 0.02], [0.11, 0.78]];
  for (let i = 1; i <= 6; i++) {
    const a = (i / 6) * (Math.PI / 2);
    cyl.push([0.11 * Math.cos(a), 0.78 + 0.1 * Math.sin(a)]);
  }
  cyl.push([0.025, 0.9], [0.025, 0.95], [0, 0.95]);
  // Bucket.
  const bucket: [number, number][] = [[0, 0.004], [0.1, 0.004], [0.104, 0], [0.135, 0.27], [0.142, 0.275], [0.139, 0.282], [0.128, 0.276], [0.096, 0.012], [0, 0.012]];
  return { drum: lathe(drum, 32), tin: lathe(tin, 20), jar: lathe(jar, 18), gas: lathe(cyl, 20), bucket: lathe(bucket, 22) };
}

let latheSet: ReturnType<typeof makeLathes> | null = null;
export function lathes() {
  latheSet ??= makeLathes();
  return latheSet;
}

// ---------------------------------------------------------------- contact shadows

let shadowGeo: THREE.BufferGeometry | null = null;
let shadowMat: THREE.MeshBasicMaterial | null = null;

/** A unit floor quad and a soft dark blob material: the occlusion where an object meets the floor. */
export function contactShadow(): { geo: THREE.BufferGeometry; mat: THREE.MeshBasicMaterial } {
  if (!shadowGeo || !shadowMat) {
    shadowGeo = shared(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
    const S = 128;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d')!;
    // A rounded rectangle blurred out: dark under the footprint, fading past its edges.
    const img = g.createImageData(S, S);
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        const u = Math.abs(x / (S - 1) - 0.5) * 2;
        const v = Math.abs(y / (S - 1) - 0.5) * 2;
        const d = Math.hypot(Math.max(u - 0.55, 0), Math.max(v - 0.55, 0)) / 0.45;
        const a = Math.max(0, 1 - d) ** 1.6;
        const i = (y * S + x) * 4;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.round(a * 255);
        img.data[i + 3] = 255;
      }
    g.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    shadowMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      alphaMap: tex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    shadowMat.userData.noShadow = true;
    shadowMat.userData.keep = true;
  }
  return { geo: shadowGeo, mat: shadowMat };
}

// ---------------------------------------------------------------- sculpted shapes

const sculpts = new Map<string, THREE.BufferGeometry>();

function sculpt(key: string, build: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let g = sculpts.get(key);
  if (!g) {
    g = shared(build());
    g.deleteAttribute('skinIndex');
    g.deleteAttribute('skinWeight');
    sculpts.set(key, g);
  }
  return g;
}

const SHEET = 0;
const STAIN = 1;
const SKIN = 2;

function clothColor(base: THREE.Color, stain: THREE.Color, skin: THREE.Color) {
  const c = new THREE.Color();
  return (x: number, y: number, z: number, bone: number, ao: number, out: THREE.Color) => {
    const n = noise3(x * 9, y * 9, z * 9) * 0.5 + 0.5;
    const f = noise3(x * 31, y * 31, z * 31) * 0.5 + 0.5;
    if (bone === SKIN) {
      c.copy(skin).multiplyScalar(0.8 + f * 0.25);
    } else {
      c.copy(base).multiplyScalar(0.82 + n * 0.22);
      // Yellowed, dirty toward the bottom, and a seep of old blood where `stain` shapes are.
      c.lerp(new THREE.Color(0.09, 0.075, 0.05), THREE.MathUtils.clamp(0.35 - y * 0.6, 0, 0.5) * (0.6 + n * 0.6));
      if (bone === STAIN) c.lerp(stain, THREE.MathUtils.smoothstep(n + f * 0.4, 0.35, 0.8) * 0.9);
    }
    out.copy(c).multiplyScalar(0.3 + 0.7 * ao);
  };
}

/** A body lying on its back under a sheet, on a mattress top at y = 0, head toward -x. */
export function sheetOnBody(variant: number): THREE.BufferGeometry {
  return sculpt(`bed${variant}`, () => {
    const p: Prim[] = [];
    const v = variant % 3;
    const S = v === 1 ? STAIN : SHEET;
    p.push(roundBox([0, 0.012, 0], [0.98, 0.012, 0.44], 0.01, SHEET, 0.02));
    // Drop down both sides of the mattress.
    for (const sz of [-1, 1]) p.push(roundBox([0, -0.1, sz * 0.445], [0.97, 0.11, 0.01], 0.008, SHEET, 0.06));
    p.push(ellipsoid([-0.74, 0.1, 0], [0.11, 0.09, 0.1], S, 0.1));
    p.push(ellipsoid([-0.6, 0.075, 0], [0.06, 0.05, 0.08], SHEET, 0.08));
    p.push(roundBox([-0.42, 0.1, 0], [0.13, 0.065, 0.2], 0.05, S, 0.12));
    p.push(ellipsoid([-0.18, 0.09, 0], [0.18, 0.08, 0.16], v === 2 ? STAIN : SHEET, 0.12));
    p.push(ellipsoid([0.04, 0.085, 0], [0.12, 0.075, 0.18], SHEET, 0.1));
    for (const sz of [-1, 1]) {
      p.push(roundCone([0.12, 0.08, sz * 0.09], [0.52, 0.07, sz * 0.085], 0.075, 0.055, SHEET, 0.1));
      p.push(roundCone([0.52, 0.07, sz * 0.085], [0.86, 0.06, sz * 0.09], 0.055, 0.045, SHEET, 0.08));
      p.push(ellipsoid([0.9, 0.11, sz * 0.1], [0.04, 0.08, 0.04], SHEET, 0.07, [0, 0, 0.2]));
      p.push(roundCone([-0.42, 0.06, sz * 0.22], [-0.02, 0.05, sz * 0.21], 0.045, 0.04, SHEET, 0.08));
    }
    return meshSDF(p, {
      cell: 0.014,
      detail: (x, y, z) => noise3(x * 14, y * 14, z * 14) * 0.006 + Math.sin(x * 22 + z * 9) * 0.0025,
      color: clothColor(new THREE.Color(0.3, 0.29, 0.26), new THREE.Color(0.06, 0.012, 0.008), new THREE.Color(0.16, 0.14, 0.12)),
    });
  });
}

/** Someone sitting against the wall under a dirty tarp, one foot showing. Frame: floor at the wall, +z out. */
export function tarpCorpse(variant: number): THREE.BufferGeometry {
  return sculpt(`tarp${variant}`, () => {
    const p: Prim[] = [];
    const lean = variant % 2 ? 1 : -1;
    // Skirt of tarp spread on the floor around them.
    p.push(roundBox([0, 0.012, 0.5], [0.42, 0.012, 0.52], 0.01, SHEET, 0.02, [0, lean * 0.15, 0]));
    p.push(ellipsoid([0, 0.17, 0.26], [0.2, 0.15, 0.17], SHEET, 0.12)); // hips
    p.push(roundCone([0, 0.26, 0.2], [lean * 0.03, 0.6, 0.14], 0.17, 0.19, SHEET, 0.12)); // torso against the wall
    p.push(ellipsoid([lean * 0.11, 0.78, 0.22], [0.1, 0.11, 0.1], STAIN, 0.1)); // head dropped to one side
    for (const sx of [-1, 1]) {
      p.push(roundCone([sx * 0.1, 0.17, 0.32], [sx * 0.14, 0.42, 0.62], 0.08, 0.065, SHEET, 0.1)); // thighs up
      p.push(roundCone([sx * 0.14, 0.42, 0.62], [sx * 0.15, 0.07, 0.92], 0.06, 0.045, SHEET, 0.08)); // shins down
      p.push(roundCone([sx * 0.2, 0.55, 0.18], [sx * 0.2, 0.3, 0.42], 0.055, 0.045, SHEET, 0.1)); // arms over the knees
    }
    // A bare foot out from under the edge.
    p.push(roundCone([0.16, 0.04, 0.96], [0.17, 0.035, 1.12], 0.035, 0.028, SKIN, 0.03));
    p.push(ellipsoid([0.17, 0.04, 1.14], [0.035, 0.022, 0.03], SKIN, 0.02));
    return meshSDF(p, {
      cell: 0.014,
      detail: (x, y, z) => noise3(x * 12, y * 12, z * 12) * 0.008 + Math.sin(y * 30 + x * 11) * 0.002,
      color: clothColor(new THREE.Color(0.14, 0.135, 0.11), new THREE.Color(0.05, 0.01, 0.006), new THREE.Color(0.15, 0.13, 0.11)),
    });
  });
}

/** A zipped body bag lying along x on the floor, head toward -x. */
export function bodyBagShape(variant: number): THREE.BufferGeometry {
  return sculpt(`bag${variant}`, () => {
    const p: Prim[] = [];
    const turn = variant % 2 ? 0.25 : -0.2;
    p.push(roundBox([0, 0.06, 0], [0.98, 0.06, 0.32], 0.05, SHEET, 0.03));
    p.push(ellipsoid([-0.76, 0.14, 0.02], [0.11, 0.1, 0.1], SHEET, 0.09));
    p.push(roundBox([-0.45, 0.15, 0], [0.13, 0.08, 0.22], 0.06, SHEET, 0.12));
    p.push(ellipsoid([-0.15, 0.14, 0], [0.2, 0.09, 0.19], SHEET, 0.12));
    for (const sz of [-1, 1]) {
      p.push(roundCone([0.05, 0.13, sz * 0.1], [0.48, 0.11, sz * 0.09], 0.085, 0.06, SHEET, 0.1));
      p.push(roundCone([0.48, 0.11, sz * 0.09], [0.86, 0.09, sz * (0.1 + turn * 0.1)], 0.06, 0.05, SHEET, 0.08));
      p.push(ellipsoid([0.92, 0.15, sz * 0.1], [0.045, 0.08, 0.05], SHEET, 0.08, [0, 0, 0.15 + turn * sz]));
    }
    return meshSDF(p, {
      cell: 0.014,
      detail: (x, y, z) => noise3(x * 16, y * 16, z * 16) * 0.004 + Math.max(0, Math.sin(x * 40 + z * 6)) * 0.002,
      color: (x, y, z, _b, ao, out) => {
        const n = noise3(x * 20, y * 20, z * 20) * 0.5 + 0.5;
        out.setRGB(0.018 + n * 0.008, 0.019 + n * 0.008, 0.021 + n * 0.008);
        // Zip down the middle, and dust on the lower sides.
        if (Math.abs(z) < 0.012 && y > 0.1) out.setRGB(0.05, 0.05, 0.048);
        out.lerp(new THREE.Color(0.12, 0.11, 0.09), THREE.MathUtils.clamp(0.08 - y, 0, 0.08) * 6 * n);
        out.multiplyScalar(0.4 + 0.6 * ao);
      },
    });
  });
}
