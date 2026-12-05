import { describe, expect, it } from 'vitest';
import { levelSpec } from '../src/config';
import { RNG } from '../src/rng';
import { Maze } from '../src/world/maze';
import { Sight } from '../src/world/sight';

const HEIGHT = 3;

/** Walks the segment in small steps and reports whether it crosses a wall face that blocks it. */
function blocked(m: Maze, ax: number, az: number, bx: number, bz: number, bothSides: boolean): boolean {
  const isExit = (i: number, j: number) => i === m.exit.ti && j === m.exit.tj;
  const wall = (i: number, j: number) => m.inBounds(i, j) && m.isSolid(i, j) && !isExit(i, j);
  const open = (i: number, j: number) => m.inBounds(i, j) && !m.isSolid(i, j) && !isExit(i, j);
  const len = Math.hypot(bx - ax, bz - az);
  const steps = Math.ceil(len / 0.004);
  let pi = m.tileAt(ax);
  let pj = m.tileAt(az);
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const i = m.tileAt(ax + (bx - ax) * t);
    const j = m.tileAt(az + (bz - az) * t);
    if (i === pi && j === pj) continue;
    const blocks = (ci: number, cj: number, ni: number, nj: number) => (wall(ci, cj) && open(ni, nj)) || (bothSides && open(ci, cj) && wall(ni, nj));
    if (i !== pi && j !== pj) {
      // The step passes within millimetres of a corner: count it only if both ways round block.
      if (blocks(pi, pj, i, pj) || blocks(i, pj, i, j)) {
        if (blocks(pi, pj, pi, j) || blocks(pi, j, i, j)) return true;
      }
    } else if (blocks(pi, pj, i, j)) return true;
    pi = i;
    pj = j;
  }
  return false;
}

describe('what a lamp can see past the walls', () => {
  for (const bothSides of [true, false]) {
    it(`never calls something hidden that a sight line reaches (${bothSides ? 'both sides' : 'far side'} of walls)`, () => {
      let hidden = 0;
      let asked = 0;
      for (const level of [2, 6]) {
        const spec = levelSpec(level);
        for (const seed of [11, 4242]) {
          const m = new Maze(spec.size, new RNG(seed), spec.braid, spec.rooms);
          const rnd = new RNG(seed + 1);
          for (let n = 0; n < 6; n++) {
            const c = m.cellCenter(Math.floor(rnd.next() * m.cw), Math.floor(rnd.next() * m.ch));
            const lx = c.x + (rnd.next() - 0.5) * 2;
            const lz = c.z + (rnd.next() - 0.5) * 2;
            const sight = new Sight(m, lx, 2.5, lz, 11 * Math.SQRT2 + 8, HEIGHT, bothSides);
            for (let q = 0; q < 40; q++) {
              const a = rnd.next() * Math.PI * 2;
              const d = 1 + rnd.next() * 14;
              const r = 0.05 + rnd.next() * 1.2;
              const x = lx + Math.cos(a) * d;
              const z = lz + Math.sin(a) * d;
              asked++;
              if (!sight.hides(x, z, r, 0, 2)) continue;
              hidden++;
              // Every point of the circle must sit behind a blocking face.
              for (let s = 0; s < 24; s++) {
                const ang = (s / 24) * Math.PI * 2;
                for (const f of [0, 0.5, 1]) {
                  const px = x + Math.cos(ang) * r * f;
                  const pz = z + Math.sin(ang) * r * f;
                  expect(blocked(m, lx, lz, px, pz, bothSides)).toBe(true);
                }
              }
            }
          }
        }
      }
      // The check means something only if plenty of things were hidden.
      expect(hidden).toBeGreaterThan(asked / 5);
    });
  }

  it('sees everything from inside a wall, from above the walls, or round the light itself', () => {
    const spec = levelSpec(3);
    const m = new Maze(spec.size, new RNG(7), spec.braid, spec.rooms);
    const c = m.cellCenter(1, 1);
    const inWall = new Sight(m, m.tileMin(0) + 0.4, 2.5, c.z, 24, HEIGHT, true);
    const above = new Sight(m, c.x, HEIGHT + 0.1, c.z, 24, HEIGHT, true);
    const here = new Sight(m, c.x, 2.5, c.z, 24, HEIGHT, true);
    for (let k = 0; k < 50; k++) {
      const x = c.x + (k % 10) * 1.7 - 8;
      const z = c.z + Math.floor(k / 10) * 2.3 - 5;
      expect(inWall.hides(x, z, 0.3, 0, 2)).toBe(false);
      expect(above.hides(x, z, 0.3, 0, 2)).toBe(false);
    }
    expect(here.hides(c.x + 0.5, c.z, 1, 0, 2)).toBe(false);
  });

  it('widens what pokes out above the walls or below the floor', () => {
    const spec = levelSpec(6);
    const m = new Maze(spec.size, new RNG(5), spec.braid, spec.rooms);
    const rnd = new RNG(9);
    let narrowed = 0;
    for (let n = 0; n < 200; n++) {
      const c = m.cellCenter(Math.floor(rnd.next() * m.cw), Math.floor(rnd.next() * m.ch));
      const sight = new Sight(m, c.x, 2.5, c.z, 24, HEIGHT, true);
      const x = c.x + (rnd.next() - 0.5) * 16;
      const z = c.z + (rnd.next() - 0.5) * 16;
      const inside = sight.hides(x, z, 0.4, 0, 2);
      const poking = sight.hides(x, z, 0.4, -0.4, 2);
      // Poking out can only make it easier to see.
      if (poking) expect(inside).toBe(true);
      if (inside && !poking) narrowed++;
    }
    expect(narrowed).toBeGreaterThan(0);
  });
});
