import { describe, expect, it } from 'vitest';
import { levelSpec } from '../src/config';
import { RNG } from '../src/rng';
import { Maze } from '../src/world/maze';
import { Field } from '../src/world/nav';

const seeds = Array.from({ length: 40 }, (_, k) => 1000 + k * 7919);

describe('maze generation', () => {
  for (const level of [1, 2, 3, 6, 9, 12]) {
    it(`every cell is reachable and the exit is valid (level ${level})`, () => {
      const spec = levelSpec(level);
      for (const s of seeds) {
        const m = new Maze(spec.size, new RNG(s), spec.braid, spec.rooms);
        expect(Array.from(m.startDist).every((d) => d >= 0)).toBe(true);
        const { cx, cy, ti, tj } = m.exit;
        // Door sits in the outer wall, right next to its cell.
        expect(ti === 0 || tj === 0 || ti === m.tw - 1 || tj === m.th - 1).toBe(true);
        expect(Math.abs(ti - (2 * cx + 1)) + Math.abs(tj - (2 * cy + 1))).toBe(1);
        expect(m.isSolid(ti, tj)).toBe(true);
        // Exit is far from the start.
        expect(m.startDist[cy * m.cw + cx]).toBeGreaterThanOrEqual(spec.size);
      }
    });
  }

  it('is deterministic for a seed', () => {
    const a = new Maze(10, new RNG(42), 0.4, 2);
    const b = new Maze(10, new RNG(42), 0.4, 2);
    expect(Array.from(a.solid)).toEqual(Array.from(b.solid));
  });
});

describe('navigation', () => {
  it('distance field reaches every open tile and steering moves downhill', () => {
    const m = new Maze(10, new RNG(7), 0.4, 2);
    const f = new Field(m);
    const goal = m.cellCenter(m.exit.cx, m.exit.cy);
    f.compute(goal.x, goal.z);
    for (let j = 0; j < m.th; j++)
      for (let i = 0; i < m.tw; i++) if (!m.isSolid(i, j)) expect(Number.isFinite(f.dist[j * m.tw + i])).toBe(true);

    // Walk an agent from the start to the goal using only steer().
    const p = m.cellCenter(0, 0);
    const out = { x: 0, z: 0 };
    let steps = 0;
    while (Math.hypot(p.x - goal.x, p.z - goal.z) > 0.3 && steps < 5000) {
      expect(f.steer(p.x, p.z, 0.45, out)).toBe(true);
      const dx = out.x - p.x;
      const dz = out.z - p.z;
      const d = Math.hypot(dx, dz) || 1;
      const s = Math.min(0.1, d);
      p.x += (dx / d) * s;
      p.z += (dz / d) * s;
      m.resolveCircle(p, 0.45);
      steps++;
    }
    expect(steps).toBeLessThan(5000);
  });

  it('collision keeps a circle out of walls', () => {
    const m = new Maze(6, new RNG(3), 0, 0);
    const p = { x: m.tileCenter(1), z: m.tileCenter(1) };
    for (let k = 0; k < 200; k++) {
      p.x -= 0.05;
      m.resolveCircle(p, 0.32);
    }
    expect(p.x).toBeGreaterThanOrEqual(m.T + 0.32 - 1e-6);
    expect(m.circleFree(p.x, p.z, 0.3)).toBe(true);
  });
});
