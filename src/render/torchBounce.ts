import * as THREE from 'three';
import { WORLD } from '../config';
import type { Maze } from '../world/maze';

/** Follow the beam through the open tiles. The first opaque face supplies the bounce direction. */
export function shellHit(maze: Maze, origin: THREE.Vector3, dir: THREE.Vector3, limit: number, normal: THREE.Vector3): number {
  let i = maze.tileAt(origin.x);
  let j = maze.tileAt(origin.z);
  if (maze.isSolid(i, j)) return Infinity;
  const stepX = Math.sign(dir.x);
  const stepZ = Math.sign(dir.z);
  const horizontal = dir.y > 0 ? (WORLD.height - origin.y) / dir.y : dir.y < 0 ? -origin.y / dir.y : Infinity;
  let tx = stepX ? (maze.tileMin(i + (stepX > 0 ? 1 : 0)) - origin.x) / dir.x : Infinity;
  let tz = stepZ ? (maze.tileMin(j + (stepZ > 0 ? 1 : 0)) - origin.z) / dir.z : Infinity;
  for (;;) {
    const d = Math.min(tx, tz, horizontal);
    if (d < 0 || d >= limit) return Infinity;
    if (horizontal === d) {
      normal.set(0, -Math.sign(dir.y), 0);
      return d;
    }
    if (tx <= tz) {
      i += stepX;
      normal.set(-stepX, 0, 0);
      tx += maze.tileSize(i) / Math.abs(dir.x);
    } else {
      j += stepZ;
      normal.set(0, 0, -stepZ);
      tz += maze.tileSize(j) / Math.abs(dir.z);
    }
    if (maze.isSolid(i, j)) {
      // The exit is a separate moving assembly with a cavity behind it.
      return i === maze.exit.ti && j === maze.exit.tj ? Infinity : d;
    }
  }
}

/** Large furniture registers footprints in the maze. Keep the wall behind it from emitting
 * reflected light when the beam crosses one, while letting rays pass above normal storage racks. */
export function furnitureBlocks(maze: Maze, origin: THREE.Vector3, dir: THREE.Vector3, distance: number): boolean {
  const height = 2.15;
  let near = 0;
  let far = Math.max(0, distance - 0.025);
  if (dir.y > 0) far = Math.min(far, (height - origin.y) / dir.y);
  else if (dir.y < 0) near = Math.max(0, (height - origin.y) / dir.y);
  else if (origin.y > height) return false;
  if (near >= far) return false;
  return !maze.sweepClear(origin.x + near * dir.x, origin.z + near * dir.z, origin.x + far * dir.x, origin.z + far * dir.z, 0.008);
}

/** Integrate the baked base colour in linear light once, so a pale tiled wall returns more light than iron. */
export function diffuseReflectance(map: THREE.Texture, tint = 0xffffff, metalness = 0): THREE.Color {
  const { data, width, height } = map.image as { data: ArrayLike<number>; width: number; height: number };
  const sample = new THREE.Color();
  const sum = new THREE.Color(0);
  const n = 12;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const k = 4 * (Math.floor((y + 0.5) * height / n) * width + Math.floor((x + 0.5) * width / n));
      sum.add(sample.setRGB(data[k] / 255, data[k + 1] / 255, data[k + 2] / 255, THREE.SRGBColorSpace));
    }
  }
  return sum.multiplyScalar((1 - metalness) / (n * n)).multiply(sample.setHex(tint));
}
