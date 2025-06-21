import * as THREE from 'three';

/**
 * Organic meshes from signed distance fields.
 *
 * A shape is a list of primitives (round cones, ellipsoids) blended together with a smooth
 * minimum, optionally carved by others, then turned into a single seamless triangle mesh with
 * surface nets. Every primitive belongs to a bone, so the result comes out ready for skinning:
 * each vertex is weighted to the bones of the primitives it is closest to.
 */

export type V3 = [number, number, number];

export interface Prim {
  /** Signed distance (metres) from a point in model space. */
  d(x: number, y: number, z: number): number;
  min: V3;
  max: V3;
  bone: number;
  /** Blend radius with everything added before it. */
  k: number;
  /** Carve this shape out instead of adding it. */
  sub?: boolean;
}

// ---------------------------------------------------------------- primitives

/** A capsule whose radius changes from ra at a to rb at b. */
export function roundCone(a: V3, b: V3, ra: number, rb: number, bone: number, k = 0.03): Prim {
  const [ax, ay, az] = a;
  const bax = b[0] - ax;
  const bay = b[1] - ay;
  const baz = b[2] - az;
  const l2 = bax * bax + bay * bay + baz * baz || 1e-9;
  const rr = ra - rb;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  const r = Math.max(ra, rb);
  return {
    bone,
    k,
    min: [Math.min(ax, b[0]) - r, Math.min(ay, b[1]) - r, Math.min(az, b[2]) - r],
    max: [Math.max(ax, b[0]) + r, Math.max(ay, b[1]) + r, Math.max(az, b[2]) + r],
    d(x, y, z) {
      const pax = x - ax;
      const pay = y - ay;
      const paz = z - az;
      const yy = pax * bax + pay * bay + paz * baz;
      const zz = yy - l2;
      const qx = pax * l2 - bax * yy;
      const qy = pay * l2 - bay * yy;
      const qz = paz * l2 - baz * yy;
      const x2 = qx * qx + qy * qy + qz * qz;
      const y2 = yy * yy * l2;
      const z2 = zz * zz * l2;
      const kk = Math.sign(rr) * rr * rr * x2;
      if (Math.sign(zz) * a2 * z2 > kk) return Math.sqrt(x2 + z2) * il2 - rb;
      if (Math.sign(yy) * a2 * y2 < kk) return Math.sqrt(x2 + y2) * il2 - ra;
      return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - ra;
    },
  };
}

/** An ellipsoid with radii r, turned by Euler angles rot (radians, XYZ). */
export function ellipsoid(c: V3, r: V3, bone: number, k = 0.03, rot: V3 = [0, 0, 0]): Prim {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])).invert().elements;
  const [rx, ry, rz] = r;
  const R = Math.max(rx, ry, rz);
  return {
    bone,
    k,
    min: [c[0] - R, c[1] - R, c[2] - R],
    max: [c[0] + R, c[1] + R, c[2] + R],
    d(x, y, z) {
      const px = x - c[0];
      const py = y - c[1];
      const pz = z - c[2];
      const lx = m[0] * px + m[4] * py + m[8] * pz;
      const ly = m[1] * px + m[5] * py + m[9] * pz;
      const lz = m[2] * px + m[6] * py + m[10] * pz;
      const k0 = Math.hypot(lx / rx, ly / ry, lz / rz);
      const k1 = Math.hypot(lx / (rx * rx), ly / (ry * ry), lz / (rz * rz));
      return k1 < 1e-9 ? -Math.min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
    },
  };
}

/** A box with half extents `half` and rounded edges of radius `r`, turned by Euler angles rot. */
export function roundBox(c: V3, half: V3, r: number, bone: number, k = 0.03, rot: V3 = [0, 0, 0]): Prim {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])).invert().elements;
  const R = Math.hypot(half[0], half[1], half[2]);
  const bx = half[0] - r;
  const by = half[1] - r;
  const bz = half[2] - r;
  return {
    bone,
    k,
    min: [c[0] - R, c[1] - R, c[2] - R],
    max: [c[0] + R, c[1] + R, c[2] + R],
    d(x, y, z) {
      const px = x - c[0];
      const py = y - c[1];
      const pz = z - c[2];
      const qx = Math.abs(m[0] * px + m[4] * py + m[8] * pz) - bx;
      const qy = Math.abs(m[1] * px + m[5] * py + m[9] * pz) - by;
      const qz = Math.abs(m[2] * px + m[6] * py + m[10] * pz) - bz;
      const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0));
      return out + Math.min(Math.max(qx, qy, qz), 0) - r;
    },
  };
}

/** Mark a primitive as carving. */
export function carve(p: Prim): Prim {
  p.sub = true;
  return p;
}

// ---------------------------------------------------------------- noise (for skin detail)

function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Smooth value noise in -1..1. */
export function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const fx = x - xi;
  const fy = y - yi;
  const fz = z - zi;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const w = fz * fz * (3 - 2 * fz);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (i: number, j: number, k: number) => hash3(xi + i, yi + j, zi + k);
  return (
    l(
      l(l(c(0, 0, 0), c(1, 0, 0), u), l(c(0, 1, 0), c(1, 1, 0), u), v),
      l(l(c(0, 0, 1), c(1, 0, 1), u), l(c(0, 1, 1), c(1, 1, 1), u), v),
      w,
    ) *
      2 -
    1
  );
}

// ---------------------------------------------------------------- meshing

export interface MeshOptions {
  /** Voxel size in metres. */
  cell: number;
  /** Extra offset added near the surface, for wrinkles and bumps. */
  detail?: (x: number, y: number, z: number) => number;
  /** Vertex colour from position, the dominant bone and ambient occlusion (0 dark .. 1 open). */
  color?: (x: number, y: number, z: number, bone: number, ao: number, out: THREE.Color) => void;
  /** How quickly skin weights fall off with distance from a bone's shapes (metres). */
  softness?: number;
  /**
   * Only mesh inside this box (model space). The mesh is left open where the box cuts it, so two
   * meshes of the same shapes at different resolutions can overlap and hide each other's edges.
   */
  clip?: { min?: V3; max?: V3 };
}

const smin = (a: number, b: number, k: number) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};
const smax = (a: number, b: number, k: number) => -smin(-a, -b, k);

/** Build a skinned-ready geometry (position, normal, color, skinIndex, skinWeight) from primitives. */
export function meshSDF(prims: Prim[], opt: MeshOptions): THREE.BufferGeometry {
  const h = opt.cell;
  const pad = 3 * h;
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const p of prims) {
    if (p.sub) continue;
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], p.min[a] - p.k - pad);
      hi[a] = Math.max(hi[a], p.max[a] + p.k + pad);
    }
  }
  for (let a = 0; a < 3; a++) {
    if (opt.clip?.min) lo[a] = Math.max(lo[a], opt.clip.min[a]);
    if (opt.clip?.max) hi[a] = Math.min(hi[a], opt.clip.max[a]);
  }
  const nx = Math.ceil((hi[0] - lo[0]) / h) + 1;
  const ny = Math.ceil((hi[1] - lo[1]) / h) + 1;
  const nz = Math.ceil((hi[2] - lo[2]) / h) + 1;
  const sx = 1;
  const sy = nx;
  const sz = nx * ny;
  const FAR = 1;
  const f = new Float32Array(nx * ny * nz).fill(FAR);
  const gx = (i: number) => lo[0] + i * h;
  const gy = (j: number) => lo[1] + j * h;
  const gz = (k: number) => lo[2] + k * h;

  // ---- sample: each primitive only touches the grid points near it
  for (const p of prims) {
    const m = p.k + pad;
    const i0 = Math.max(0, Math.floor((p.min[0] - m - lo[0]) / h));
    const i1 = Math.min(nx - 1, Math.ceil((p.max[0] + m - lo[0]) / h));
    const j0 = Math.max(0, Math.floor((p.min[1] - m - lo[1]) / h));
    const j1 = Math.min(ny - 1, Math.ceil((p.max[1] + m - lo[1]) / h));
    const k0 = Math.max(0, Math.floor((p.min[2] - m - lo[2]) / h));
    const k1 = Math.min(nz - 1, Math.ceil((p.max[2] + m - lo[2]) / h));
    for (let k = k0; k <= k1; k++)
      for (let j = j0; j <= j1; j++) {
        let idx = i0 + j * sy + k * sz;
        for (let i = i0; i <= i1; i++, idx++) {
          const d = p.d(gx(i), gy(j), gz(k));
          f[idx] = p.sub ? smax(f[idx], -d, p.k) : smin(f[idx], d, p.k);
        }
      }
  }
  if (opt.detail) {
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const idx = i + j * sy + k * sz;
          if (Math.abs(f[idx]) < 0.03) f[idx] += opt.detail(gx(i), gy(j), gz(k));
        }
  }

  const sample = (x: number, y: number, z: number) => {
    const fx = Math.min(nx - 1.001, Math.max(0, (x - lo[0]) / h));
    const fy = Math.min(ny - 1.001, Math.max(0, (y - lo[1]) / h));
    const fz = Math.min(nz - 1.001, Math.max(0, (z - lo[2]) / h));
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const k = Math.floor(fz);
    const u = fx - i;
    const v = fy - j;
    const w = fz - k;
    const b = i + j * sy + k * sz;
    const c00 = f[b] + (f[b + sx] - f[b]) * u;
    const c10 = f[b + sy] + (f[b + sy + sx] - f[b + sy]) * u;
    const c01 = f[b + sz] + (f[b + sz + sx] - f[b + sz]) * u;
    const c11 = f[b + sz + sy] + (f[b + sz + sy + sx] - f[b + sz + sy]) * u;
    const c0 = c00 + (c10 - c00) * v;
    const c1 = c01 + (c11 - c01) * v;
    return c0 + (c1 - c0) * w;
  };
  const grad = (x: number, y: number, z: number, out: THREE.Vector3) => {
    const e = h * 0.5;
    out.set(sample(x + e, y, z) - sample(x - e, y, z), sample(x, y + e, z) - sample(x, y - e, z), sample(x, y, z + e) - sample(x, y, z - e));
    return out.normalize();
  };

  // ---- surface nets: one vertex per cell the surface passes through
  const cellVert = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cidx = (i: number, j: number, k: number) => i + j * (nx - 1) + k * (nx - 1) * (ny - 1);
  const pos: number[] = [];
  const corner = new Float32Array(8);
  const EDGES = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        const b = i + j * sy + k * sz;
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const v = f[b + (c & 1 ? sx : 0) + (c & 2 ? sy : 0) + (c & 4 ? sz : 0)];
          corner[c] = v;
          if (v < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        let ax = 0;
        let ay = 0;
        let az = 0;
        let n = 0;
        for (const [c0, c1] of EDGES) {
          const v0 = corner[c0];
          const v1 = corner[c1];
          if (v0 < 0 === v1 < 0) continue;
          const t = v0 / (v0 - v1);
          ax += (c0 & 1) + ((c1 & 1) - (c0 & 1)) * t;
          ay += ((c0 >> 1) & 1) + (((c1 >> 1) & 1) - ((c0 >> 1) & 1)) * t;
          az += ((c0 >> 2) & 1) + (((c1 >> 2) & 1) - ((c0 >> 2) & 1)) * t;
          n++;
        }
        cellVert[cidx(i, j, k)] = pos.length / 3;
        pos.push(gx(i) + (ax / n) * h, gy(j) + (ay / n) * h, gz(k) + (az / n) * h);
      }

  // ---- faces: a quad around every grid edge the surface crosses
  const index: number[] = [];
  const P = (v: number) => new THREE.Vector3(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (!flip) [b, d] = [d, b];
    // Split along the shorter diagonal.
    if (P(a).distanceToSquared(P(c)) < P(b).distanceToSquared(P(d))) index.push(a, b, c, a, c, d);
    else index.push(a, b, d, b, c, d);
  };
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        const v0 = f[i + j * sy + k * sz];
        const inside = v0 < 0;
        if (j > 0 && k > 0 && inside !== f[i + 1 + j * sy + k * sz] < 0)
          quad(cidx(i, j - 1, k - 1), cidx(i, j, k - 1), cidx(i, j, k), cidx(i, j - 1, k), inside);
        if (i > 0 && k > 0 && inside !== f[i + (j + 1) * sy + k * sz] < 0)
          quad(cidx(i - 1, j, k - 1), cidx(i - 1, j, k), cidx(i, j, k), cidx(i, j, k - 1), inside);
        if (i > 0 && j > 0 && inside !== f[i + j * sy + (k + 1) * sz] < 0)
          quad(cidx(i - 1, j - 1, k), cidx(i, j - 1, k), cidx(i, j, k), cidx(i - 1, j, k), inside);
      }
  // Map cell ids in the index list to vertex ids.
  for (let q = 0; q < index.length; q++) index[q] = cellVert[index[q]];

  // ---- project vertices onto the surface, then normals from the field gradient
  const nv = pos.length / 3;
  const P3 = new Float32Array(pos);
  const N3 = new Float32Array(nv * 3);
  const g = new THREE.Vector3();
  for (let v = 0; v < nv; v++) {
    let x = P3[v * 3];
    let y = P3[v * 3 + 1];
    let z = P3[v * 3 + 2];
    for (let it = 0; it < 3; it++) {
      const d = sample(x, y, z);
      grad(x, y, z, g);
      x -= g.x * d;
      y -= g.y * d;
      z -= g.z * d;
    }
    P3[v * 3] = x;
    P3[v * 3 + 1] = y;
    P3[v * 3 + 2] = z;
    grad(x, y, z, g);
    N3[v * 3] = g.x;
    N3[v * 3 + 1] = g.y;
    N3[v * 3 + 2] = g.z;
  }

  // ---- skin weights: bones of the nearest shapes, softly blended (at most four)
  const soft = opt.softness ?? 0.02;
  const SI = new Uint16Array(nv * 4);
  const SW = new Float32Array(nv * 4);
  const COL = new Float32Array(nv * 3);
  const col = new THREE.Color();
  const near = new Map<number, number>();
  const adds = prims.filter((p) => !p.sub);
  for (let v = 0; v < nv; v++) {
    const x = P3[v * 3];
    const y = P3[v * 3 + 1];
    const z = P3[v * 3 + 2];
    near.clear();
    let dmin = Infinity;
    for (const p of adds) {
      const m = 0.12;
      if (x < p.min[0] - m || y < p.min[1] - m || z < p.min[2] - m || x > p.max[0] + m || y > p.max[1] + m || z > p.max[2] + m) continue;
      const d = p.d(x, y, z);
      const prev = near.get(p.bone);
      if (prev === undefined || d < prev) near.set(p.bone, d);
      if (d < dmin) dmin = d;
    }
    const list = [...near.entries()].map(([bone, d]) => [bone, Math.exp(-(d - dmin) / soft)] as [number, number]);
    list.sort((a, b) => b[1] - a[1]);
    let total = 0;
    for (let q = 0; q < 4 && q < list.length; q++) total += list[q][1];
    for (let q = 0; q < 4; q++) {
      SI[v * 4 + q] = q < list.length ? list[q][0] : 0;
      SW[v * 4 + q] = q < list.length && total > 0 ? list[q][1] / total : 0;
    }
    if (!list.length) SW[v * 4] = 1;
    // Ambient occlusion from the field: how much room there is above the surface.
    const nxv = N3[v * 3];
    const nyv = N3[v * 3 + 1];
    const nzv = N3[v * 3 + 2];
    let occ = 0;
    for (const s of [0.015, 0.035, 0.07]) occ += Math.max(0, s - sample(x + nxv * s, y + nyv * s, z + nzv * s)) / s;
    const ao = Math.max(0, 1 - occ * 0.45);
    col.setRGB(ao, ao, ao);
    opt.color?.(x, y, z, list.length ? list[0][0] : 0, ao, col);
    COL[v * 3] = col.r;
    COL[v * 3 + 1] = col.g;
    COL[v * 3 + 2] = col.b;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(P3, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(N3, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(COL, 3));
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(SI, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(SW, 4));
  geo.setIndex(nv > 65535 ? new THREE.Uint32BufferAttribute(index, 1) : new THREE.Uint16BufferAttribute(index, 1));
  geo.computeBoundingSphere();
  return geo;
}
