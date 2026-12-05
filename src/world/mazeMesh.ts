import * as THREE from 'three';
import { WORLD } from '../config';
import type { Maze } from './maze';
import type { TexSet } from './textures';
import { enhance } from '../render/surface';
import { photoOccluder } from './fixtures';

/** How one zone's walls and floor look. */
export interface ZoneSurface {
  wall: TexSet;
  wallU: number; // metres per texture repeat along the wall
  wallV: number; // metres per texture repeat up the wall
  wallColor: number;
  wallNormal: number;
  wallRough: number;
  floor: TexSet;
  floorRep: number;
  floorColor: number;
  floorMetal: number;
  /** Photoreal relief depth in metres for the wall and the floor. */
  wallDepth: number;
  floorDepth: number;
  /** Share of the floor that is wet, 0..1 (Photoreal). */
  floorWet: number;
}

/**
 * Builds the maze as a few merged meshes: walls (one draw call per zone material), floor tiles
 * (likewise) and the ceiling. Only wall faces that border open space are emitted.
 */
export function buildMazeMeshes(maze: Maze, surfaces: ZoneSurface[], zoneAt: (i: number, j: number) => number, ceilingTex: TexSet): THREE.Group {
  const group = new THREE.Group();
  group.name = 'maze';
  const H = WORLD.height;
  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[][] = surfaces.map(() => []);

  // Height bands per face so vertex colour can darken the damp bottom and the ceiling join.
  const bands = [
    [0, 0.5],
    [0.75, 1.0],
    [H - 0.35, 0.95],
    [H, 0.6],
  ];

  const quad = (ax: number, az: number, bx: number, bz: number, nx: number, nz: number, uStart: number, zone: number) => {
    const s = surfaces[zone];
    const len = Math.hypot(bx - ax, bz - az);
    const base = pos.length / 3;
    for (const [y, shade] of bands) {
      for (const [px, pz, u] of [
        [ax, az, uStart],
        [bx, bz, uStart + len],
      ]) {
        pos.push(px, y, pz);
        nrm.push(nx, 0, nz);
        uv.push(u / s.wallU, y / s.wallV);
        col.push(shade, shade, shade * 0.97);
      }
    }
    for (let b = 0; b < bands.length - 1; b++) {
      const v = base + b * 2;
      idx[zone].push(v, v + 1, v + 3, v, v + 3, v + 2);
    }
  };

  for (let j = 0; j < maze.th; j++) {
    for (let i = 0; i < maze.tw; i++) {
      if (!maze.isSolid(i, j)) continue;
      if (i === maze.exit.ti && j === maze.exit.tj) continue; // the door fills this hole
      const x0 = maze.tileMin(i);
      const x1 = x0 + maze.tileSize(i);
      const z0 = maze.tileMin(j);
      const z1 = z0 + maze.tileSize(j);
      // Each face winds so its normal points into the open neighbour, and takes that neighbour's zone.
      // U follows world position, so the pattern lines up across faces.
      if (maze.inBounds(i + 1, j) && !maze.isSolid(i + 1, j)) quad(x1, z1, x1, z0, 1, 0, -z1, zoneAt(i + 1, j));
      if (maze.inBounds(i - 1, j) && !maze.isSolid(i - 1, j)) quad(x0, z0, x0, z1, -1, 0, z0, zoneAt(i - 1, j));
      if (maze.inBounds(i, j + 1) && !maze.isSolid(i, j + 1)) quad(x0, z1, x1, z1, 0, 1, x0, zoneAt(i, j + 1));
      if (maze.inBounds(i, j - 1) && !maze.isSolid(i, j - 1)) quad(x1, z0, x0, z0, 0, -1, -x1, zoneAt(i, j - 1));
    }
  }

  const merged = (p: number[], n: number[], t: number[], c: number[] | null, parts: number[][]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(t, 2));
    if (c) g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    const all: number[] = [];
    parts.forEach((list, m) => {
      if (!list.length) return;
      g.addGroup(all.length, list.length, m);
      for (const v of list) all.push(v);
    });
    g.setIndex(all);
    g.computeBoundingSphere();
    return g;
  };

  const wallMats = surfaces.map((s, zone) =>
    enhance(
      new THREE.MeshStandardMaterial({
        map: s.wall.map,
        normalMap: s.wall.normalMap,
        roughnessMap: s.wall.roughnessMap,
        normalScale: new THREE.Vector2(s.wallNormal, s.wallNormal),
        color: s.wallColor,
        vertexColors: true,
        roughness: s.wallRough,
        metalness: 0,
      }),
      {
        maps: s.wall, pomDepth: s.wallDepth, uvPerM: [1 / s.wallU, 1 / s.wallV],
        tiling: zone === 0 ? 'blocks' : undefined, detail: 0.0009, freq: 26, streak: 0.3,
        photo: { shadowSide: THREE.DoubleSide }, base: { shadowSide: null },
      },
    ),
  );
  const walls = new THREE.Mesh(merged(pos, nrm, uv, col, idx), wallMats);
  walls.receiveShadow = true;
  walls.castShadow = true; // so the lamp that casts shadows (Photoreal) does not shine through walls
  walls.name = 'walls';
  group.add(walls);

  // Floor: one quad per open tile, so each area can have its own floor.
  const fp: number[] = [];
  const fn: number[] = [];
  const ft: number[] = [];
  const fi: number[][] = surfaces.map(() => []);
  for (let j = 0; j < maze.th; j++) {
    for (let i = 0; i < maze.tw; i++) {
      const door = i === maze.exit.ti && j === maze.exit.tj;
      if (maze.isSolid(i, j) && !door) continue;
      const zone = zoneAt(i, j);
      const rep = surfaces[zone].floorRep;
      const x0 = maze.tileMin(i);
      const x1 = x0 + maze.tileSize(i);
      const z0 = maze.tileMin(j);
      const z1 = z0 + maze.tileSize(j);
      const b = fp.length / 3;
      for (const [x, z] of [
        [x0, z0],
        [x1, z0],
        [x1, z1],
        [x0, z1],
      ]) {
        fp.push(x, 0, z);
        fn.push(0, 1, 0);
        ft.push(x / rep, z / rep);
      }
      fi[zone].push(b, b + 2, b + 1, b, b + 3, b + 2);
    }
  }
  const floorMats = surfaces.map((s, zone) =>
    enhance(
      new THREE.MeshStandardMaterial({
        map: s.floor.map,
        normalMap: s.floor.normalMap,
        roughnessMap: s.floor.roughnessMap,
        color: s.floorColor,
        roughness: 1,
        metalness: s.floorMetal,
      }),
      {
        pomDepth: s.floorDepth, uvPerM: [1 / s.floorRep, 1 / s.floorRep],
        tiling: zone === 0 ? 'slabs' : zone === 1 ? 'checker' : undefined,
        detail: 0.0007, freq: 30, wet: s.floorWet,
      },
    ),
  );
  const floor = new THREE.Mesh(merged(fp, fn, ft, null, fi), floorMats);
  floor.receiveShadow = true;
  floor.name = 'floor';
  group.add(floor);

  const W = maze.width;
  const D = maze.depth;
  const geo = new THREE.PlaneGeometry(W, D);
  geo.rotateX(Math.PI / 2);
  geo.translate(W / 2, H, D / 2);
  const uvs = geo.getAttribute('uv') as THREE.BufferAttribute;
  for (let k = 0; k < uvs.count; k++) uvs.setXY(k, (uvs.getX(k) * W) / 4, (uvs.getY(k) * D) / 4);
  const ceiling = new THREE.Mesh(
    geo,
    enhance(new THREE.MeshStandardMaterial({
      map: ceilingTex.map,
      normalMap: ceilingTex.normalMap,
      roughnessMap: ceilingTex.roughnessMap,
      color: 0xbdbdbd,
      roughness: 1,
      metalness: 0,
    }), { pomDepth: 0.008, uvPerM: [0.25, 0.25], detail: 0.0008, freq: 22 }),
  );
  ceiling.receiveShadow = true;
  ceiling.name = 'ceiling';
  group.add(ceiling);
  return group;
}

/** Ceiling pipes running along some corridors: instanced cylinders, purely decorative. */
export function buildPipes(maze: Maze, rnd: () => number): THREE.InstancedMesh {
  const runs: { x: number; z: number; len: number; alongX: boolean; side: number }[] = [];
  for (let cy = 0; cy < maze.ch; cy++) {
    for (let cx = 0; cx < maze.cw; cx++) {
      if (rnd() > 0.28) continue;
      const c = maze.cellCenter(cx, cy);
      const alongX = maze.open(cx, cy, 1, 0) || maze.open(cx, cy, -1, 0);
      const side = rnd() < 0.5 ? -1 : 1;
      runs.push({ x: c.x, z: c.z, len: maze.P, alongX, side });
    }
  }
  const geo = new THREE.CylinderGeometry(0.09, 0.09, 1, 10, 1, true);
  geo.rotateZ(Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 0.55, metalness: 0.6 });
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, runs.length));
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const off = WORLD.cell / 2 - 0.25;
  runs.forEach((r, k) => {
    const p = new THREE.Vector3(
      r.alongX ? r.x : r.x + r.side * off,
      WORLD.height - 0.22,
      r.alongX ? r.z + r.side * off : r.z,
    );
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), r.alongX ? 0 : Math.PI / 2);
    m.compose(p, q, new THREE.Vector3(r.len, 1, 1));
    mesh.setMatrixAt(k, m);
  });
  mesh.count = runs.length;
  mesh.name = 'pipes';
  photoOccluder(mesh);
  return mesh;
}
