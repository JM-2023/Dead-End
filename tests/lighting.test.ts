import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { WORLD } from '../src/config';
import { diffuseReflectance, furnitureBlocks, shellHit } from '../src/render/torchBounce';
import { Maze } from '../src/world/maze';

describe('torch bounce', () => {
  const maze = new Maze(3, null, 0, 0, 1);
  for (let cx = 0; cx < 3; cx++) maze.carveCell(cx, 0);
  maze.connect(0, 0, 1, 0);
  maze.setExit(0, 0, -1, 0);
  const start = maze.cellCenter(0, 0);
  const origin = new THREE.Vector3(start.x, 1.1, start.z);

  it('traverses the narrower connectors and finds the room side of the first wall', () => {
    const n = new THREE.Vector3();
    const d = shellHit(maze, origin, new THREE.Vector3(1, 0, 0), 10, n);
    expect(d).toBeCloseTo(WORLD.cell * 1.5 + WORLD.wall);
    expect(n.toArray()).toEqual([-1, 0, 0]);
    expect(shellHit(maze, origin, new THREE.Vector3(1, 0, 0), d - 0.01, n)).toBe(Infinity);
    expect(shellHit(maze, origin, new THREE.Vector3(-1, 0, 0), 10, n)).toBe(Infinity);
  });

  it('hits horizontal surfaces with the normal facing the bulb, even for vertical rays', () => {
    const n = new THREE.Vector3();
    expect(shellHit(maze, origin, new THREE.Vector3(0, 1, 0), 5, n)).toBeCloseTo(WORLD.height - origin.y);
    expect(n.toArray()).toEqual([0, -1, 0]);
    const down = new THREE.Vector3(0.2, -1, 0).normalize();
    expect(shellHit(maze, origin, down, 5, n)).toBeCloseTo(origin.y / -down.y);
    expect(n.toArray()).toEqual([0, 1, 0]);
  });

  it('uses linear albedo and excludes the metallic share from diffuse return', () => {
    const tex = new THREE.DataTexture(new Uint8Array([128, 64, 0, 255]), 1, 1);
    const c = diffuseReflectance(tex, 0xffffff, 0.5);
    const expected = new THREE.Color(0x804000).multiplyScalar(0.5);
    expect(c.r).toBeCloseTo(expected.r);
    expect(c.g).toBeCloseTo(expected.g);
    expect(c.b).toBe(0);
  });

  it('suppresses wall return when the beam passes through a prop footprint', () => {
    const room = new Maze(2, null);
    room.carveCell(0, 0);
    room.addObstacle(origin.x + 0.8, origin.z, 0.25);
    const dir = new THREE.Vector3(1, 0, 0);
    expect(furnitureBlocks(room, origin, dir, 1.5)).toBe(true);
    expect(furnitureBlocks(room, origin, dir, 0.4)).toBe(false);
    expect(furnitureBlocks(room, origin.clone().setY(2.7), dir, 1.5)).toBe(false);
  });
});
