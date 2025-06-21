import * as THREE from 'three';
import { enhance } from '../render/surface';
import { carve, ellipsoid, meshSDF, noise3, roundCone, type Prim, type V3 } from '../render/sdf';
import { glowSprite } from '../world/props';

/**
 * The creature: a starved, too-tall humanoid with arms long enough to drag.
 *
 * The body is one seamless skinned mesh, sculpted from a signed distance field (bones under
 * stretched skin: ribs, spine, shoulder blades, collarbones, neck tendons, a long skull with
 * sunken sockets and a jaw that opens too far) and bound to a skeleton that is animated
 * procedurally. Teeth, claws and eyes are small rigid parts riding on the bones.
 * Local +z is forward, feet at y = 0.
 */

export type Pose = 'move' | 'roar' | 'attack' | 'stun' | 'sniff' | 'feed';

export interface AnimInput {
  speed: number; // current ground speed, m/s
  pose: Pose;
  poseT: number; // 0..1 progress within roar/attack, or the tearing cycle when feeding
  agitation: number; // 0 calm .. 1 frenzied (jaw, twitches)
  eye: THREE.Color;
  /** Distance to the viewer, to size the eye shine. */
  view?: number;
}

// ---------------------------------------------------------------- the rig

const B = {
  root: 0, hips: 1, spine: 2, chest: 3, ribs: 4, neck: 5, head: 6, jaw: 7,
  shoulderL: 8, elbowL: 9, wristL: 10, fingersL: 11,
  shoulderR: 12, elbowR: 13, wristR: 14, fingersR: 15,
  hipL: 16, kneeL: 17, ankleL: 18,
  hipR: 19, kneeR: 20, ankleR: 21,
} as const;

/** The jaw's hinge, in the head bone's frame (just in front of the ear). */
const JAW: V3 = [0, -0.004, 0.008];

/** The dental arch: how far forward the teeth sit at a given sideways offset (head frame). */
const archZ = (x: number) => 0.093 - 0.046 * (x / 0.031) ** 2;

/** Hinged at the ear, the jaw cannot swing as far before the chin meets the throat. */
const JAW_REACH = 0.62;

/** A point given in the head's frame, in the jaw's frame (the jaw is not turned at rest). */
const jl0 = (p: V3): V3 => [p[0] - JAW[0], p[1] - JAW[1], p[2] - JAW[2]];

/** [parent, position, rotation z] of each bone in the bind pose. */
const RIG: [number, V3, number][] = [
  [-1, [0, 0, 0], 0], // root
  [B.root, [0, 1.0, 0], 0], // hips
  [B.hips, [0, 0.04, 0], 0], // spine
  [B.spine, [0, 0.34, 0], 0], // chest
  [B.chest, [0, 0, 0], 0], // ribs (breathing)
  [B.chest, [0, 0.42, 0.02], 0], // neck
  [B.neck, [0, 0.17, 0.02], 0], // head
  [B.head, JAW, 0], // jaw, hinged near the ear
  [B.chest, [-0.19, 0.35, -0.02], -0.32], // shoulder L
  [B.shoulderL, [0, -0.6, 0], 0],
  [B.elbowL, [0, -0.64, 0], 0],
  [B.wristL, [0, -0.1, 0], 0],
  [B.chest, [0.19, 0.35, -0.02], 0.32], // shoulder R
  [B.shoulderR, [0, -0.6, 0], 0],
  [B.elbowR, [0, -0.64, 0], 0],
  [B.wristR, [0, -0.1, 0], 0],
  [B.hips, [-0.11, -0.03, 0], 0], // hip L
  [B.hipL, [0, -0.48, 0], 0],
  [B.kneeL, [0, -0.46, 0], 0],
  [B.hips, [0.11, -0.03, 0], 0], // hip R
  [B.hipR, [0, -0.48, 0], 0],
  [B.kneeR, [0, -0.46, 0], 0],
];

function bindMatrices(): THREE.Matrix4[] {
  const out: THREE.Matrix4[] = [];
  for (const [parent, p, rz] of RIG) {
    const local = new THREE.Matrix4().makeRotationZ(rz).setPosition(p[0], p[1], p[2]);
    out.push(parent < 0 ? local : out[parent].clone().multiply(local));
  }
  return out;
}

// ---------------------------------------------------------------- sculpting

interface Sculpt {
  body: THREE.BufferGeometry;
  head: THREE.BufferGeometry;
}

let sculpted: Sculpt | null = null;

function sculpt(): Sculpt {
  if (sculpted) return sculpted;
  const W = bindMatrices();
  const v = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const at = (bone: number, p: V3): V3 => {
    v.set(p[0], p[1], p[2]).applyMatrix4(W[bone]);
    return [v.x, v.y, v.z];
  };
  const prims: Prim[] = [];
  // Shapes given in a bone's own frame.
  const cone = (bone: number, a: V3, b: V3, ra: number, rb: number, k = 0.03, skinBone = bone) => prims.push(roundCone(at(bone, a), at(bone, b), ra, rb, skinBone, k));
  const ell = (bone: number, c: V3, r: V3, k = 0.03, rot: V3 = [0, 0, 0], skinBone = bone) => {
    q.setFromRotationMatrix(W[bone]).multiply(new THREE.Quaternion().setFromEuler(e.set(rot[0], rot[1], rot[2])));
    e.setFromQuaternion(q);
    prims.push(ellipsoid(at(bone, c), r, skinBone, k, [e.x, e.y, e.z]));
  };
  const hole = (bone: number, c: V3, r: V3, k = 0.012, rot: V3 = [0, 0, 0]) => {
    ell(bone, c, r, k, rot);
    carve(prims[prims.length - 1]);
  };

  // ---- pelvis and belly
  ell(B.hips, [0, 0.03, -0.005], [0.125, 0.085, 0.085], 0.04);
  for (const s of [-1, 1]) {
    ell(B.hips, [s * 0.075, -0.015, -0.02], [0.062, 0.07, 0.062], 0.04);
    ell(B.hips, [s * 0.1, 0.065, 0.012], [0.03, 0.022, 0.05], 0.02);
  }
  ell(B.spine, [0, 0.16, -0.008], [0.092, 0.17, 0.066], 0.05);
  for (let t = 0; t < 5; t++) ell(B.spine, [0, 0.03 + t * 0.065, -0.068], [0.017, 0.019, 0.02], 0.012);

  // ---- ribcage: a core that breathes, ribs and sternum standing out of the skin
  ell(B.chest, [0, 0.17, 0], [0.132, 0.2, 0.092], 0.045, [0, 0, 0], B.ribs);
  for (let n = 0; n < 7; n++) {
    const yBack = 0.33 - n * 0.046;
    const thMax = n < 5 ? 2.65 : 2.25;
    for (const s of [-1, 1]) {
      let prev: V3 | null = null;
      for (let i = 0; i <= 5; i++) {
        const th = 0.3 + ((thMax - 0.3) * i) / 5;
        const y = yBack - 0.085 * ((th - 0.3) / 2.35) - n * 0.006 * (th / 2.65);
        const sc = Math.sqrt(Math.max(0.15, 1 - ((y - 0.17) / 0.205) ** 2));
        const p: V3 = [s * (0.132 * sc + 0.004) * Math.sin(th), y, -(0.092 * sc + 0.004) * Math.cos(th)];
        if (prev) cone(B.chest, prev, p, 0.0105, 0.0105, 0.011, B.ribs);
        prev = p;
      }
    }
  }
  cone(B.chest, [0, 0.3, 0.092], [0, 0.1, 0.094], 0.016, 0.011, 0.016, B.ribs);
  ell(B.chest, [0, 0.33, -0.04], [0.11, 0.06, 0.07], 0.05);
  for (let t = 0; t < 6; t++) ell(B.chest, [0, 0.02 + t * 0.065, -0.094 + Math.sin(t * 0.5) * 0.006], [0.016, 0.018, 0.019], 0.011);
  for (const s of [-1, 1]) {
    ell(B.chest, [s * 0.075, 0.26, -0.088], [0.055, 0.075, 0.017], 0.022, [0, 0, s * 0.25]);
    cone(B.chest, [s * 0.02, 0.36, 0.075], [s * 0.17, 0.38, 0.0], 0.013, 0.016, 0.014);
    ell(B.chest, [s * 0.185, 0.35, -0.02], [0.04, 0.042, 0.044], 0.04);
  }

  // ---- neck
  cone(B.neck, [0, -0.04, 0], [0, 0.18, 0.012], 0.041, 0.033, 0.04);
  for (const s of [-1, 1]) cone(B.neck, [s * 0.035, 0.15, -0.012], [s * 0.012, -0.02, 0.048], 0.011, 0.012, 0.014);
  ell(B.neck, [0, 0.06, 0.038], [0.013, 0.02, 0.012], 0.012);

  // ---- skull: skin shrunk onto bone, built like a real skull (all in the head bone's frame, metres).
  // Cranium with hollow temples, a brow ridge over deep orbits, a rotted-away nose, cheekbones over
  // sunken cheeks, and a jaw hinged at the ear. There are no lips: the gums and long teeth show.
  const H = B.head;
  const jl = (p: V3): V3 => [p[0] - JAW[0], p[1] - JAW[1], p[2] - JAW[2]];
  const jaw = (c: V3, r: V3, k: number, rot: V3 = [0, 0, 0]) => ell(B.jaw, jl(c), r, k, rot);
  // The big masses first, blended wide so the head reads as one surface: cranium, face, jaw.
  ell(H, [0, 0.084, -0.028], [0.066, 0.074, 0.1], 0.03); // vault
  ell(H, [0, 0.05, -0.07], [0.055, 0.05, 0.048], 0.03); // occiput
  ell(H, [0, -0.005, -0.02], [0.04, 0.03, 0.04], 0.03); // skull base, into the neck
  ell(H, [0, 0.034, 0.03], [0.058, 0.068, 0.065], 0.045); // face, merging back into the skull
  jaw([0, -0.056, 0.048], [0.027, 0.018, 0.031], 0.026); // floor of the mouth and the front of the jaw
  // The mandible: from the chin along the jawline to the angle, then straight up to the hinge.
  const mand: V3[] = [
    [0.012, -0.071, 0.079],
    [0.034, -0.065, 0.046],
    [0.04, -0.058, 0.01],
    [0.045, -0.012, 0.002],
  ];
  for (const s of [-1, 1])
    for (let i = 0; i < mand.length - 1; i++) {
      const a = mand[i];
      const b = mand[i + 1];
      cone(B.jaw, jl([s * a[0], a[1], a[2]]), jl([s * b[0], b[1], b[2]]), 0.008, 0.0075, 0.016);
    }
  jaw([0, -0.074, 0.076], [0.014, 0.01, 0.009], 0.018); // point of the chin
  // Bone showing through: brow ridge, cheekbones and the arches running back to the ears.
  for (const s of [-1, 1]) ell(H, [s * 0.026, 0.056, 0.083], [0.028, 0.0105, 0.013], 0.022, [0, s * 0.42, s * 0.08]);
  for (const s of [-1, 1]) {
    ell(H, [s * 0.044, 0.016, 0.066], [0.016, 0.011, 0.016], 0.028, [0, s * 0.5, 0]);
    ell(H, [s * 0.055, 0.013, 0.036], [0.0055, 0.006, 0.026], 0.026);
  }
  for (let t = -1; t <= 1.001; t += 0.25) ell(H, [0.031 * t, -0.018, archZ(0.031 * t)], [0.0105, 0.011, 0.0085], 0.015); // upper gum ridge
  for (let t = -1; t <= 1.001; t += 0.25) jaw([0.029 * t, -0.052, archZ(0.029 * t) - 0.009], [0.009, 0.011, 0.0075], 0.015); // lower gum ridge
  ell(H, [0, 0.042, 0.091], [0.0062, 0.015, 0.005], 0.016); // nasal bridge
  // The cheek wall, stretched from the upper gum back towards the jaw, so the mouth stays closed at the sides.
  for (const s of [-1, 1]) ell(H, [s * 0.04, -0.03, 0.036], [0.011, 0.02, 0.024], 0.026);
  // Starved hollows: temples, cheeks, and the groove under the lower teeth.
  for (const s of [-1, 1]) {
    hole(H, [s * 0.07, 0.058, 0.032], [0.008, 0.022, 0.024], 0.034);
    hole(H, [s * 0.066, -0.018, 0.046], [0.006, 0.02, 0.02], 0.03);
  }
  // Shrivelled ears.
  for (const s of [-1, 1]) {
    ell(H, [s * 0.063, 0.015, -0.008], [0.0055, 0.017, 0.011], 0.012, [0, 0, s * 0.15]);
    hole(H, [s * 0.068, 0.011, -0.006], [0.004, 0.005, 0.004], 0.004);
  }
  // Orbits, deep enough to hold shadow, and the bare nasal cavity where the nose has rotted away.
  for (const s of [-1, 1]) hole(H, [s * 0.03, 0.033, 0.088], [0.017, 0.0145, 0.024], 0.01, [0.1, s * 0.2, -s * 0.1]);
  hole(H, [0, 0.013, 0.094], [0.0055, 0.012, 0.02], 0.006); // the nasal aperture: narrow at the top,
  hole(H, [0, -0.001, 0.096], [0.0105, 0.0095, 0.02], 0.006); // wide at the bottom
  // Mouth: a dark cavity behind a slot that follows the dental arch and tears a little into the cheeks.
  hole(H, [0, -0.035, 0.05], [0.022, 0.013, 0.032], 0.01);
  for (let t = -0.875; t <= 0.876; t += 0.125) hole(H, [0.032 * t, -0.035, archZ(0.032 * t) + 0.004], [0.0075, 0.0085, 0.018], 0.004);
  for (const s of [-1, 1]) hole(H, [s * 0.031, -0.035, 0.064], [0.005, 0.0036, 0.007], 0.004, [0, s * 0.8, 0]);
  // Heavy lids: the eye shows only as a wet slit.
  for (const s of [-1, 1]) {
    ell(H, [s * 0.03, 0.0385, 0.073], [0.0125, 0.0058, 0.0088], 0.004, [0.35, 0, 0]);
    ell(H, [s * 0.03, 0.0245, 0.071], [0.012, 0.0042, 0.008], 0.004, [-0.3, 0, 0]);
  }

  // ---- arms and hands
  for (const s of [-1, 1]) {
    const [sh, el, wr, fi] = s < 0 ? [B.shoulderL, B.elbowL, B.wristL, B.fingersL] : [B.shoulderR, B.elbowR, B.wristR, B.fingersR];
    ell(sh, [0, -0.06, -0.005], [0.04, 0.085, 0.043], 0.04);
    cone(sh, [0, 0, 0], [0, -0.6, 0], 0.04, 0.029, 0.04);
    ell(sh, [0, -0.25, 0.012], [0.03, 0.12, 0.03], 0.03);
    ell(el, [0, 0.005, -0.018], [0.025, 0.03, 0.025], 0.02);
    cone(el, [0, 0, 0], [0, -0.64, 0], 0.031, 0.021, 0.03);
    ell(el, [0, -0.14, 0.006], [0.034, 0.12, 0.029], 0.03);
    cone(el, [0, -0.05, -0.02], [0, -0.6, -0.015], 0.011, 0.01, 0.014);
    ell(wr, [0, 0, 0], [0.024, 0.02, 0.022], 0.02);
    ell(wr, [0, -0.055, 0], [0.016, 0.058, 0.04], 0.018);
    cone(wr, [-s * 0.004, -0.035, 0.03], [-s * 0.012, -0.09, 0.062], 0.011, 0.008, 0.012);
    cone(wr, [-s * 0.012, -0.09, 0.062], [-s * 0.03, -0.13, 0.068], 0.008, 0.006, 0.006);
    for (let f = 0; f < 4; f++) {
      const z0 = (f - 1.5) * 0.021;
      ell(wr, [0, -0.1, z0], [0.012, 0.012, 0.011], 0.012);
      const mid: V3 = [-s * 0.012, -0.12, z0 * 1.5];
      const tip: V3 = [-s * 0.035, -0.22, z0 * 2.3];
      cone(fi, [0, 0, z0], mid, 0.0105, 0.0085, 0.008);
      cone(fi, mid, tip, 0.0085, 0.0055, 0.006);
      ell(fi, mid, [0.0095, 0.01, 0.0095], 0.006);
    }
  }

  // ---- legs and feet
  for (const s of [-1, 1]) {
    const [hp, kn, an] = s < 0 ? [B.hipL, B.kneeL, B.ankleL] : [B.hipR, B.kneeR, B.ankleR];
    cone(hp, [0, 0, 0], [0, -0.48, 0], 0.062, 0.038, 0.045);
    ell(hp, [0, -0.2, 0.02], [0.048, 0.15, 0.043], 0.04);
    ell(hp, [0, -0.22, -0.024], [0.04, 0.14, 0.034], 0.04);
    ell(kn, [0, 0, 0.03], [0.029, 0.031, 0.021], 0.02);
    ell(kn, [0, 0, 0], [0.039, 0.04, 0.037], 0.03);
    cone(kn, [0, 0, 0], [0, -0.46, 0], 0.038, 0.025, 0.035);
    ell(kn, [0, -0.13, -0.027], [0.037, 0.1, 0.034], 0.035);
    cone(kn, [0, -0.03, 0.03], [0, -0.42, 0.02], 0.0095, 0.009, 0.015);
    ell(an, [0, -0.01, 0], [0.032, 0.03, 0.03], 0.025);
    ell(an, [0, -0.04, -0.035], [0.027, 0.027, 0.034], 0.025);
    ell(an, [0, -0.046, 0.06], [0.04, 0.021, 0.1], 0.03);
    for (let t = 0; t < 4; t++) {
      const x = (t - 1.5) * 0.02;
      cone(an, [x, -0.05, 0.13], [x * 1.4, -0.064, 0.22], 0.0115, 0.0075, 0.01);
    }
  }

  // ---- skin: mottled, veined, dead at the extremities, darker in every crease
  const tone = new THREE.Color();
  const dead = new THREE.Color(0.022, 0.016, 0.014);
  const vein = new THREE.Color(0.06, 0.055, 0.075);
  const bruise = new THREE.Color(0.07, 0.055, 0.06);
  const grime = new THREE.Color(0.035, 0.028, 0.02);
  const socket = new THREE.Color(0.014, 0.009, 0.009);
  const gum = new THREE.Color(0.045, 0.011, 0.01);
  const throat = new THREE.Color(0.012, 0.004, 0.004);
  const head = new THREE.Vector3().setFromMatrixPosition(W[B.head]);
  const HEAD_Y = head.y;
  const HEAD_Z = head.z;
  const color = (x: number, y: number, z: number, bone: number, ao: number, out: THREE.Color) => {
    const m = noise3(x * 9, y * 9, z * 9) * 0.5 + noise3(x * 31, y * 31, z * 31) * 0.25;
    tone.setRGB(0.118 + m * 0.03, 0.108 + m * 0.026, 0.094 + m * 0.02);
    const vv = Math.abs(noise3(x * 22 + 7, y * 14, z * 22));
    if (vv < 0.06) tone.lerp(vein, (1 - vv / 0.06) * 0.55);
    // Bruise-like blotches and grime that gets worse toward the feet.
    const blot = noise3(x * 4.5 + 3, y * 4.5, z * 4.5);
    if (blot > 0.25) tone.lerp(bruise, Math.min(1, (blot - 0.25) * 2.2) * 0.6);
    tone.lerp(grime, (1 - THREE.MathUtils.smoothstep(y, 0.05, 0.75)) * 0.55);
    if (bone === B.fingersL || bone === B.fingersR) tone.lerp(dead, 0.75);
    else if (bone === B.wristL || bone === B.wristR) tone.lerp(dead, 0.45);
    else if (bone === B.ankleL || bone === B.ankleR) tone.lerp(dead, 0.5);
    if (bone === B.head || bone === B.jaw) {
      const hx = x;
      const hy = y - HEAD_Y;
      const hz = z - HEAD_Z;
      // Bruised hollows around the eyes, deepest inside the orbits.
      for (const sx of [-1, 1]) {
        const d = Math.hypot((hx - sx * 0.03) / 1.15, (hy - 0.032) / 1.05, (hz - 0.074) / 1.5);
        tone.lerp(socket, (1 - THREE.MathUtils.smoothstep(d, 0.008, 0.03)) * 0.85);
      }
      // The nasal cavity goes dark a little way in.
      const nd = Math.hypot(hx / 0.012, (hy - 0.005) / 0.018);
      if (nd < 1.4) tone.lerp(throat, (1 - THREE.MathUtils.smoothstep(nd, 0.55, 1.4)) * (1 - THREE.MathUtils.smoothstep(hz, 0.086, 0.099)) * 0.92);
      // Gums where the lips should be, and a dark throat behind them.
      if (Math.abs(hx) < 0.045 && hy < -0.01 && hy > -0.06) {
        const ax = Math.abs(hx);
        const front = archZ(Math.min(0.031, ax)) - (ax > 0.031 ? (ax - 0.031) * 1.6 : 0);
        const edge = Math.abs(hy + 0.035) - 0.0085;
        const sides = 1 - THREE.MathUtils.smoothstep(ax, 0.03, 0.038);
        tone.lerp(gum, (1 - THREE.MathUtils.smoothstep(edge, -0.001, 0.0035)) * (1 - THREE.MathUtils.smoothstep(hz, front + 0.004, front + 0.012)) * 0.85 * sides);
        const inside = 1 - THREE.MathUtils.smoothstep(hz, front - 0.016, front - 0.004);
        tone.lerp(throat, inside * (1 - THREE.MathUtils.smoothstep(edge, 0.004, 0.014)));
      }
      // Skin over bone (brow, cheekbones, chin) is a little paler and drier.
      const bony = Math.max(0, 1 - Math.hypot(hx * 0.35, hy - 0.056, hz - 0.088) / 0.018) + Math.max(0, 1 - Math.hypot(Math.abs(hx) - 0.05, hy - 0.018, hz - 0.07) / 0.016);
      tone.multiplyScalar(1 + Math.min(1, bony) * 0.18);
    }
    tone.multiplyScalar(0.35 + 0.65 * ao ** 1.4);
    out.copy(tone);
  };
  // Fine pores, loose folds, and long creases where the skin is stretched over bone.
  const skinDetail = (x: number, y: number, z: number) =>
    noise3(x * 22, y * 28, z * 22) * 0.0035 - (1 - Math.abs(noise3(x * 40, y * 9, z * 40))) ** 6 * 0.0028;
  // The head gets its own, much finer mesh. The two overlap in the middle of the neck: there the
  // body shrinks by a hair, so the finer neck covers it and neither open edge can be seen.
  const neckY = new THREE.Vector3().setFromMatrixPosition(W[B.neck]).y;
  const cutY = neckY + 0.085;
  const overlap = 0.016;
  const body = meshSDF(prims, {
    cell: 0.0095,
    softness: 0.018,
    clip: { max: [9, cutY + overlap, 9] },
    detail: (x, y, z) => skinDetail(x, y, z) + noise3(x * 85, y * 85, z * 85) * 0.0016 + 0.0018 * THREE.MathUtils.smoothstep(y, cutY - overlap, cutY),
    color,
  });
  const headGeo = meshSDF(prims, {
    cell: 0.0026,
    softness: 0.01,
    clip: { min: [-0.12, cutY - overlap, -0.2], max: [0.12, 9, 0.25] },
    detail: (x, y, z) => {
      const face = THREE.MathUtils.smoothstep(y, cutY, cutY + 0.04);
      const hy = y - HEAD_Y;
      const hz = z - HEAD_Z;
      // Pores, and a few deep horizontal creases across the forehead.
      const pores = noise3(x * 260, y * 260, z * 260) * 0.0004 + noise3(x * 85, y * 85, z * 85) * 0.0007;
      // A few fine creases across the middle of the forehead.
      const fore = hz > 0.05 && hy > 0.065 && hy < 0.115 ? (1 - THREE.MathUtils.smoothstep(Math.abs(x), 0.02, 0.04)) : 0;
      const brow = fore > 0 ? (1 - Math.abs(Math.sin(hy * 560 + noise3(x * 40, 0, z * 40) * 1.5))) ** 10 * 0.0006 * fore : 0;
      // Stretched over bone, the face is smoother than the body.
      return skinDetail(x, y, z) * (1 - 0.6 * face) + noise3(x * 85, y * 85, z * 85) * 0.0016 * (1 - face) + (pores + brow) * face;
    },
    color,
  });
  body.userData.shared = true;
  headGeo.userData.shared = true;
  sculpted = { body, head: headGeo };
  return sculpted;
}

/**
 * One tooth, root at the origin and tip at y = -1, to be scaled per tooth: a narrow neck, a
 * crown that swells and then tapers to a worn point, dark at the root and yellowed at the tip.
 */
function teeth(): { geo: THREE.BufferGeometry; mat: THREE.Material } {
  const prof: [number, number][] = [
    [0.0, -1],
    [0.18, -0.95],
    [0.46, -0.8],
    [0.72, -0.56],
    [0.78, -0.4],
    [0.62, -0.2],
    [0.5, 0],
    [0.36, 0.25],
  ];
  const geo = new THREE.LatheGeometry(
    prof.map(([r, y]) => new THREE.Vector2(r, y)),
    9,
  );
  const pos = geo.getAttribute('position');
  const col = new Float32Array(pos.count * 3);
  const tip = new THREE.Color(0x8a7f66);
  const mid = new THREE.Color(0x6b5a40);
  const root = new THREE.Color(0x2e1f12);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y < -0.5) c.copy(mid).lerp(tip, (-0.5 - y) / 0.5);
    else c.copy(mid).lerp(root, THREE.MathUtils.smoothstep(y, -0.45, 0.05));
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return { geo, mat: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34 }) };
}

/** A unit eyeball looking along +z: a cataract-clouded pupil and iris, yellowed, veined white. */
function eyeball(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 24, 16);
  const pos = geo.getAttribute('position');
  const col = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  const white = new THREE.Color(0x8c8270);
  const veined = new THREE.Color(0x7a4a40);
  const iris = new THREE.Color(0x4c4a44);
  const ring = new THREE.Color(0x1c1a18);
  const milk = new THREE.Color(0x6f747a);
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    const a = Math.atan2(pos.getY(i), pos.getX(i));
    if (z > 0.955) c.copy(milk);
    else if (z > 0.86) c.copy(iris).lerp(milk, (z - 0.86) / 0.095 * 0.5 + Math.sin(a * 23) * 0.08);
    else if (z > 0.83) c.copy(ring);
    else c.copy(white).lerp(veined, THREE.MathUtils.smoothstep(z, 0.6, 0.0) * (0.55 + 0.45 * Math.sin(a * 9) ** 2));
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

/** Build the creature mesh ahead of time (it takes a moment). */
export function prepareCreature() {
  sculpt();
}

// ---------------------------------------------------------------- the model

export class CreatureModel {
  readonly root = new THREE.Group(); // positioned by the owning entity
  private inner = new THREE.Group(); // local shake/tremble
  private bones: THREE.Bone[] = [];
  private mesh: THREE.SkinnedMesh;
  private eyeMat: THREE.MeshStandardMaterial;
  private eyeGlow: THREE.Sprite[] = [];
  private skin: THREE.MeshPhysicalMaterial;
  private parts: THREE.Mesh[] = [];
  private phase = Math.random() * 10;
  private lastStepSign = 1;
  private w = { roar: 0, attack: 0, stun: 0, sniff: 0, feed: 0 };
  private twitch = 0;
  private twitchT = 1;
  private twitchTarget = new THREE.Vector2();
  private headNoise = new THREE.Vector2();
  /** Called whenever a foot hits the ground. */
  onStep: (loud: number) => void = () => {};

  constructor() {
    const { body, head } = sculpt();
    // Clammy rather than glossy: a soft sheen, no hard highlights.
    this.skin = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.58, metalness: 0, specularIntensity: 0.4, emissive: 0x000000, sheenColor: new THREE.Color(0x6a2216), sheenRoughness: 0.5 });
    // Photoreal: wrinkled, blotched skin with a faint damp film and a blood-red sheen where light grazes it.
    enhance(this.skin, {
      object: true,
      wrinkle: true,
      detail: 0.0024,
      freq: 34,
      photo: { clearcoat: 0.1, clearcoatRoughness: 0.55, sheen: 0.45 },
      base: { clearcoat: 0, clearcoatRoughness: 0, sheen: 0 },
    });
    const W = bindMatrices();
    for (let i = 0; i < RIG.length; i++) {
      const b = new THREE.Bone();
      const [parent, p, rz] = RIG[i];
      b.position.set(p[0], p[1], p[2]);
      b.rotation.z = rz;
      this.bones.push(b);
      if (parent >= 0) this.bones[parent].add(b);
    }
    this.mesh = new THREE.SkinnedMesh(body, this.skin);
    this.mesh.add(this.bones[0]);
    this.mesh.bind(new THREE.Skeleton(this.bones, W.map((m) => m.clone().invert())));
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    // The head is a separate, finer mesh on the same skeleton.
    const headMesh = new THREE.SkinnedMesh(head, this.skin);
    headMesh.bind(this.mesh.skeleton, this.mesh.bindMatrix);
    headMesh.castShadow = true;
    headMesh.frustumCulled = false;
    this.root.add(this.inner);
    this.inner.add(this.mesh, headMesh);

    // ---- teeth, claws, tongue and eyes ride on the bones
    const nail = new THREE.MeshStandardMaterial({ color: 0x17120f, roughness: 0.35 });
    // Base at the origin, point at +y (a negative y scale points it down).
    const fang = new THREE.ConeGeometry(1, 1, 6);
    fang.translate(0, 0.5, 0);
    const add = (bone: number, geo: THREE.BufferGeometry, mat: THREE.Material, p: V3, s: V3, r: V3 = [0, 0, 0]) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(p[0], p[1], p[2]);
      m.scale.set(s[0], s[1], s[2]);
      m.rotation.set(r[0], r[1], r[2]);
      m.castShadow = false;
      this.bones[bone].add(m);
      this.parts.push(m);
      return m;
    };
    // Long teeth, bared to the roots by receding gums: crowded, uneven, filed to points, a few
    // broken or missing, stained brown toward the gum.
    const { geo: toothGeo, mat: toothMat } = teeth();
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const row = (upper: boolean) => {
      const n = upper ? 14 : 13;
      for (let i = 0; i < n; i++) {
        const t = ((i / (n - 1)) * 2 - 1) * 0.88;
        if (rnd() < 0.07) continue; // missing
        const x = (upper ? 0.03 : 0.0275) * t;
        const z = archZ(x / (upper ? 1 : 0.94)) + (upper ? 0.003 : 0.0005);
        const front = Math.abs(t) < 0.3;
        const canine = Math.abs(Math.abs(t) - 0.42) < 0.12;
        const w = front ? 0.0062 : canine ? 0.0058 : 0.0072;
        const th = front ? 0.0042 : canine ? 0.0056 : 0.0068;
        let len = (front ? 0.019 : canine ? 0.024 : 0.015) * (0.75 + rnd() * 0.45);
        if (rnd() < 0.12) len *= 0.55; // broken
        // Face outward from the arch, tips flared forward a little, each one a bit crooked.
        const yaw = Math.atan2(0.092 * t, 0.031);
        const tilt = (upper ? -1 : 1) * (0.18 + rnd() * 0.12);
        const m = upper
          ? add(B.head, toothGeo, toothMat, [x, -0.021, z], [w, len, th], [tilt, yaw + (rnd() - 0.5) * 0.4, (rnd() - 0.5) * 0.25])
          : add(B.jaw, toothGeo, toothMat, jl0([x, -0.049, z - 0.006]), [w, -len * 0.92, th], [tilt, yaw + (rnd() - 0.5) * 0.4, (rnd() - 0.5) * 0.25]);
        m.rotation.order = 'YXZ'; // flare along the tooth's own outward direction
      }
    };
    row(true);
    row(false);
    const tongue = new THREE.MeshStandardMaterial({ color: 0x1c0807, roughness: 0.62, envMapIntensity: 0.25 });
    add(B.jaw, new THREE.SphereGeometry(1, 14, 10), tongue, jl0([0, -0.047, 0.056]), [0.016, 0.0065, 0.027]);
    for (const s of [-1, 1]) {
      const fi = s < 0 ? B.fingersL : B.fingersR;
      for (let f = 0; f < 4; f++) {
        const z0 = (f - 1.5) * 0.021;
        add(fi, fang, nail, [-s * 0.035, -0.212, z0 * 2.3], [0.0055, -0.055, 0.0055], [0.05 * (f - 1.5), 0, -s * 0.35]);
      }
      const an = s < 0 ? B.ankleL : B.ankleR;
      for (let t = 0; t < 4; t++) add(an, fang, nail, [(t - 1.5) * 0.028, -0.064, 0.212], [0.006, 0.03, 0.006], [1.75, 0, 0]);
    }
    // Clouded, wet eyes sunk deep under the lids; they only shine at a distance (see the glow sprites).
    this.eyeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.05, emissive: 0xffe9b0, emissiveIntensity: 0.35 });
    const eyeGeo = eyeball();
    for (const s of [-1, 1]) {
      const eye = add(B.head, eyeGeo, this.eyeMat, [s * 0.03, 0.032, 0.068], [0.0098, 0.0098, 0.0098], [0, s * 0.15, 0]);
      eye.castShadow = false;
      const glow = glowSprite(0xffd9a0, 0.08, 0.8);
      glow.position.set(s * 0.03, 0.032, 0.09);
      this.bones[B.head].add(glow);
      this.eyeGlow.push(glow);
    }
  }

  /** Turn the creature into a flat black silhouette with pale eyes (for apparitions). */
  makeShade() {
    const black = new THREE.MeshBasicMaterial({ color: 0x000000 });
    const old = new Set<THREE.Material>();
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || m.material === this.eyeMat) return;
      old.add(m.material as THREE.Material);
      m.material = black;
      m.castShadow = false;
    });
    for (const m of old) m.dispose();
  }

  /** Where the head is in the world right now. */
  headPosition(out: THREE.Vector3): THREE.Vector3 {
    return this.bones[B.head].getWorldPosition(out);
  }

  /** Height of the eyes above the floor (for line-of-sight checks). */
  get eyeHeight(): number {
    return 1.55;
  }

  update(dt: number, a: AnimInput) {
    const bn = this.bones;
    const k = (rate: number) => 1 - Math.exp(-rate * dt);
    this.w.roar += ((a.pose === 'roar' ? 1 : 0) - this.w.roar) * k(10);
    this.w.attack += ((a.pose === 'attack' ? 1 : 0) - this.w.attack) * k(14);
    this.w.stun += ((a.pose === 'stun' ? 1 : 0) - this.w.stun) * k(6);
    this.w.sniff += ((a.pose === 'sniff' ? 1 : 0) - this.w.sniff) * k(4);
    this.w.feed += ((a.pose === 'feed' ? 1 : 0) - this.w.feed) * k(4);
    const { roar, attack, stun, sniff } = this.w;
    const live = 1 - stun * 0.92;

    // ---- gait
    const speed = a.speed;
    const run = THREE.MathUtils.smoothstep(speed, 2.4, 4.2);
    const stride = THREE.MathUtils.lerp(1.15, 2.0, run);
    this.phase += ((dt * speed * Math.PI) / stride) * live;
    const amp = Math.min(1, speed / 1.6) * live;
    const s = Math.sin(this.phase);
    const c = Math.cos(this.phase);
    const sign = Math.sign(s) || 1;
    if (sign !== this.lastStepSign && amp > 0.15) this.onStep(0.4 + run * 0.6);
    this.lastStepSign = sign;

    const t = performance.now() / 1000;
    const breathe = Math.sin(t * (1.6 + a.agitation * 2.5)) * 0.5 + 0.5;

    // ---- random head twitches
    this.twitchT -= dt;
    if (this.twitchT <= 0) {
      this.twitchT = 0.3 + Math.random() * (2.5 - a.agitation * 1.8);
      this.twitchTarget.set((Math.random() - 0.5) * 0.9, (Math.random() - 0.5) * 0.5);
      this.twitch = 1;
    }
    this.twitch = Math.max(0, this.twitch - dt * 3);
    this.headNoise.lerp(this.twitchTarget, k(25) * this.twitch);
    this.headNoise.multiplyScalar(1 - k(1.5));

    // ---- attack: rear back with the arms raised, then lunge, folding down to the victim's eye level
    const strike = a.pose === 'attack' ? (a.poseT < 0.7 ? -(a.poseT / 0.7) : 1) : 0;
    const lean = 0.42 + run * 0.5 - roar * 0.5 + attack * (strike < 0 ? strike * 0.55 : 0.5) + sniff * 0.3;
    bn[B.spine].rotation.x = lean * 0.45 + breathe * 0.015;
    bn[B.chest].rotation.x = lean * 0.55 + breathe * 0.015;
    bn[B.spine].rotation.z = s * 0.05 * amp;
    bn[B.chest].rotation.y = c * 0.12 * amp;
    bn[B.hips].position.y = 1.0 - run * 0.14 + Math.abs(c) * 0.05 * amp - sniff * 0.1 - attack * 0.1;
    bn[B.hips].rotation.y = -c * 0.1 * amp;
    bn[B.ribs].scale.set(1 + breathe * 0.035, 1, 1 + breathe * 0.045);

    // ---- legs
    for (let i = 0; i < 2; i++) {
      const p = i === 0 ? this.phase : this.phase + Math.PI;
      const sp = Math.sin(p);
      const [hp, kn, an] = i === 0 ? [B.hipL, B.kneeL, B.ankleL] : [B.hipR, B.kneeR, B.ankleR];
      bn[hp].rotation.x = -0.3 - sp * (0.55 + run * 0.25) * amp - attack * 0.45;
      bn[kn].rotation.x = 0.55 + Math.max(0, Math.cos(p)) * (0.8 + run * 0.5) * amp + sniff * 0.4 + attack * 0.4;
      bn[an].rotation.x = -0.3 - Math.max(0, -Math.cos(p)) * 0.4 * amp - attack * 0.1;
    }

    // ---- arms: dangle and swing when walking, reach when running, spread when roaring, rake when striking
    for (let i = 0; i < 2; i++) {
      const sx = i === 0 ? -1 : 1;
      const p = i === 0 ? this.phase + Math.PI : this.phase;
      const sp = Math.sin(p);
      const [sh, el, wr, fi] = i === 0 ? [B.shoulderL, B.elbowL, B.wristL, B.fingersL] : [B.shoulderR, B.elbowR, B.wristR, B.fingersR];
      const dangle = -lean * 0.85; // keep arms roughly vertical against the lean
      const swing = sp * (0.45 + run * 0.4) * amp;
      let ax = dangle + swing - run * 0.55;
      let az = sx * (0.14 + roar * 0.95);
      let ex = -0.25 - run * 0.35 - Math.max(0, sp) * 0.3 * amp;
      let wy = 0;
      let curl = 0.25 + a.agitation * 0.2;
      if (attack > 0.01) {
        // Wind up: both arms high, forearms hanging forward so the claws are over its head.
        // Strike: the left then the right claw rake down and across, in front of the victim's face.
        const wind = strike < 0 ? -strike : 0;
        const lag = i === 0 ? 0 : 0.1;
        const pt = strike > 0 ? Math.max(0, Math.min(1, (a.poseT - 0.7 - lag) / 0.2)) : 0;
        const up = strike > 0 ? 1 - pt : wind;
        ax = THREE.MathUtils.lerp(ax, dangle * (1 - up) - 2.6 * up - 0.5 * (1 - up), attack);
        az = THREE.MathUtils.lerp(az, sx * (0.35 * up - 0.3 * (1 - up)), attack);
        ex = THREE.MathUtils.lerp(ex, -1.35 * up - 0.3 * (1 - up), attack);
        wy = sx * 1.1 * attack;
        curl = THREE.MathUtils.lerp(curl, up > 0.5 ? -0.15 : 0.7, attack);
      }
      bn[sh].rotation.x = ax - roar * 0.6;
      bn[sh].rotation.z = az;
      bn[el].rotation.x = ex - roar * 0.5;
      bn[wr].rotation.x = -0.2 + Math.sin(t * 9 + i) * 0.08 * a.agitation;
      bn[wr].rotation.y = wy;
      bn[fi].rotation.z = -sx * curl;
    }

    // ---- neck / head / jaw: during a strike the face comes forward and down, level with the victim's
    const lookUp = -roar * 0.75;
    bn[B.neck].rotation.x = -lean * 0.7 + lookUp * 0.5 + sniff * 0.4 + attack * (strike < 0 ? -0.15 : 0.15);
    bn[B.head].rotation.x = lookUp * 0.6 + this.headNoise.y * live + sniff * Math.sin(t * 7) * 0.15 - attack * (strike > 0 ? 0.35 : 0.1);
    bn[B.head].rotation.y = this.headNoise.x * live * (1 - attack * 0.7) + sniff * Math.sin(t * 1.7) * 0.7;
    bn[B.head].rotation.z = this.headNoise.x * 0.4 * live;
    const chatter = a.agitation > 0.5 ? Math.max(0, Math.sin(t * 30)) * 0.12 : 0;
    const jawOpen = 0.06 + a.agitation * 0.15 + roar * 0.9 + attack * (strike < 0 ? 0.5 : 1.0) + chatter + sniff * 0.08;
    bn[B.jaw].rotation.x = Math.min(1.0, jawOpen) * live * JAW_REACH;

    // ---- feeding: down on its haunches over the body, face low, pulling and tearing
    const feed = this.w.feed;
    if (feed > 0.01) {
      const ft = a.poseT;
      const S = THREE.MathUtils.smoothstep;
      const jerk = S(ft, 0.5, 0.58) * (1 - S(ft, 0.62, 0.95)); // head and one arm yank back
      const dig = S(ft, 0.05, 0.45) * (1 - S(ft, 0.5, 0.56)); // face pushed down into the body
      const side = Math.floor(t * 0.8) % 2; // alternate the pulling arm
      const L = (b: number, v: number) => (bn[b].rotation.x = THREE.MathUtils.lerp(bn[b].rotation.x, v, feed));
      bn[B.hips].position.y = THREE.MathUtils.lerp(bn[B.hips].position.y, 0.62 + jerk * 0.05, feed);
      L(B.spine, 0.42 + dig * 0.12 - jerk * 0.12 + breathe * 0.03);
      L(B.chest, 0.48 + dig * 0.12 - jerk * 0.2);
      for (const [hp, kn, an] of [[B.hipL, B.kneeL, B.ankleL], [B.hipR, B.kneeR, B.ankleR]]) {
        L(hp, -1.25);
        L(kn, 2.05);
        L(an, -0.8);
      }
      for (let i = 0; i < 2; i++) {
        const sx = i === 0 ? -1 : 1;
        const [sh, el, , fi] = i === 0 ? [B.shoulderL, B.elbowL, B.wristL, B.fingersL] : [B.shoulderR, B.elbowR, B.wristR, B.fingersR];
        const pull = i === side ? jerk : 0;
        L(sh, -0.75 - pull * 0.9 + dig * 0.15);
        bn[sh].rotation.z = THREE.MathUtils.lerp(bn[sh].rotation.z, sx * (0.32 + pull * 0.2), feed);
        L(el, -0.35 - pull * 1.1);
        bn[fi].rotation.z = THREE.MathUtils.lerp(bn[fi].rotation.z, -sx * (0.9 - pull * 0.3), feed);
      }
      L(B.neck, 0.05 + dig * 0.25 - jerk * 0.55);
      L(B.head, 0.15 + dig * 0.15 - jerk * 0.5);
      bn[B.head].rotation.z = THREE.MathUtils.lerp(bn[B.head].rotation.z, (side ? 1 : -1) * jerk * 0.35, feed);
      bn[B.jaw].rotation.x = THREE.MathUtils.lerp(bn[B.jaw].rotation.x, (0.25 + dig * 0.55 + jerk * 0.15) * JAW_REACH, feed);
    }

    // ---- shiver when frozen, tremble when roaring
    const shake = stun * 0.012 + roar * 0.01;
    this.inner.position.x = (Math.random() - 0.5) * shake;
    this.inner.position.z = (Math.random() - 0.5) * shake;

    // ---- eyes: a pinprick of eyeshine far away, real eyes up close
    this.eyeMat.emissive.copy(a.eye);
    const view = a.view ?? 10;
    this.eyeMat.emissiveIntensity = 0.03 + THREE.MathUtils.smoothstep(view, 2.5, 8) * 0.69;
    const size = THREE.MathUtils.clamp(0.03 + view * 0.012, 0.045, 0.3);
    const op = THREE.MathUtils.smoothstep(view, 1.5, 5) * 0.85;
    for (const g of this.eyeGlow) {
      const m = g.material as THREE.SpriteMaterial;
      m.color.copy(a.eye);
      m.opacity = op;
      g.scale.setScalar(size);
    }
    this.skin.emissive.setRGB(0.05 * stun, 0.12 * stun, 0.22 * stun);
  }
}
