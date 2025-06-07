import { describe, expect, it } from 'vitest';
import { PLAYER, levelSpec } from '../src/config';
import { Player, type BlinkSpot } from '../src/entities/player';
import { RNG } from '../src/rng';
import type { Input } from '../src/systems/input';
import { buildTutorial } from '../src/tutorial';
import { Maze } from '../src/world/maze';
import { assignZones } from '../src/world/zones';

/** An input that is not pushing the stick, so a blink goes where the player looks. */
const still = { axis: () => ({ x: 0, y: 0 }) } as unknown as Input;

/** Yaw that looks along (dx, dz); the player looks along (-sin yaw, -cos yaw). */
const yawFor = (dx: number, dz: number) => Math.atan2(-dx, -dz);

function playerAt(x: number, z: number, yaw: number) {
  const p = new Player();
  p.reset(x, z, yaw, 3);
  return p;
}

describe('blink', () => {
  it('goes through a wall into the next cell', () => {
    // Two cells side by side with no opening between them.
    const m = new Maze(2, null, 0, 0, 1);
    m.carveCell(0, 0);
    m.carveCell(1, 0);
    m.finish(0, 0);
    const a = m.cellCenter(0, 0);
    const p = playerAt(a.x, a.z, yawFor(1, 0));
    const spot: BlinkSpot = { x: 0, z: 0, dist: 0, through: false };
    expect(p.blinkTarget(m, still, spot)).toBe(true);
    expect(spot.through).toBe(true);
    expect(m.cellOf(spot.x, spot.z)).toEqual({ cx: 1, cy: 0 });
    expect(m.circleFree(spot.x, spot.z, PLAYER.radius)).toBe(true);
    p.blinkTo(spot);
    expect(p.blinkCd).toBe(PLAYER.blinkCooldown);
  });

  it('never lands inside a wall, an obstacle or outside the maze', () => {
    const spec = levelSpec(4);
    const spot: BlinkSpot = { x: 0, z: 0, dist: 0, through: false };
    for (const seed of [11, 222, 3333]) {
      const rng = new RNG(seed);
      const m = new Maze(spec.size, rng, spec.braid, spec.rooms);
      for (let k = 0; k < 40; k++) {
        const c = m.cellCenter(rng.int(m.cw), rng.int(m.ch));
        m.addObstacle(c.x + rng.range(-1, 1), c.z + rng.range(-1, 1), 0.4);
      }
      for (let k = 0; k < 600; k++) {
        const c = m.cellCenter(rng.int(m.cw), rng.int(m.ch));
        const x = c.x + rng.range(-1.1, 1.1);
        const z = c.z + rng.range(-1.1, 1.1);
        if (!m.circleFree(x, z, PLAYER.radius)) continue;
        const p = playerAt(x, z, rng.range(-Math.PI, Math.PI));
        if (!p.blinkTarget(m, still, spot)) continue;
        expect(m.circleFree(spot.x, spot.z, PLAYER.radius)).toBe(true);
        expect(spot.x).toBeGreaterThan(m.T);
        expect(spot.z).toBeGreaterThan(m.T);
        expect(spot.x).toBeLessThan(m.width - m.T);
        expect(spot.z).toBeLessThan(m.depth - m.T);
        expect(spot.dist).toBeLessThanOrEqual(PLAYER.blinkDist + 1e-9);
      }
    }
  });
});

describe('obstacles', () => {
  it('block circles and push them out', () => {
    const m = new Maze(4, new RNG(5), 0, 0);
    const c = m.cellCenter(1, 1);
    m.addObstacle(c.x, c.z, 0.5);
    expect(m.circleFree(c.x, c.z, 0.3)).toBe(false);
    expect(m.circleFree(c.x + 0.9, c.z, 0.3)).toBe(true);
    const p = { x: c.x + 0.1, z: c.z };
    for (let k = 0; k < 20; k++) m.resolveCircle(p, 0.3);
    expect(Math.hypot(p.x - c.x, p.z - c.z)).toBeGreaterThanOrEqual(0.8 - 1e-3);
  });
});

describe('tutorial', () => {
  const plan = buildTutorial();
  const m = plan.maze;
  const carved = (cx: number, cy: number) => !m.isSolid(2 * cx + 1, 2 * cy + 1);

  it('part one is reachable on foot, part two only through the blink wall', () => {
    const fromStart = m.cellDistances(m.start.cx, m.start.cy);
    const [bx, by, bdx, bdy] = plan.blinkWall;
    const fromLanding = m.cellDistances(bx + bdx, by + bdy);
    for (let cy = 0; cy < m.ch; cy++)
      for (let cx = 0; cx < m.cw; cx++) {
        if (!carved(cx, cy)) continue;
        const c = cy * m.cw + cx;
        if (cy <= 2) expect(fromStart[c], `cell ${cx},${cy}`).toBeGreaterThanOrEqual(0);
        else {
          expect(fromStart[c], `cell ${cx},${cy}`).toBe(-1);
          expect(fromLanding[c], `cell ${cx},${cy}`).toBeGreaterThanOrEqual(0);
        }
      }
    // The blink wall is closed, and the exit opens out of part two.
    expect(m.open(bx, by, bdx, bdy)).toBe(false);
    expect(m.exit.cy).toBeGreaterThanOrEqual(3);
  });

  it('items, lamps and the creature sit in carved cells', () => {
    for (const [cx, cy] of plan.keys) expect(carved(cx, cy)).toBe(true);
    for (const [, cx, cy] of plan.pickups) expect(carved(cx, cy)).toBe(true);
    for (const l of plan.lamps) expect(carved(l.cx, l.cy)).toBe(true);
    expect(carved(...plan.monsterAt)).toBe(true);
  });

  it('a blink from part one reaches part two only next to the blink wall', () => {
    const spot: BlinkSpot = { x: 0, z: 0, dist: 0, through: false };
    const rng = new RNG(99);
    let crossed = 0;
    for (let k = 0; k < 4000; k++) {
      const cx = rng.int(m.cw);
      const cy = rng.int(3);
      if (!carved(cx, cy)) continue;
      const c = m.cellCenter(cx, cy);
      const x = c.x + rng.range(-1.1, 1.1);
      const z = c.z + rng.range(-1.1, 1.1);
      if (!m.circleFree(x, z, PLAYER.radius)) continue;
      const p = playerAt(x, z, rng.range(-Math.PI, Math.PI));
      if (!p.blinkTarget(m, still, spot)) continue;
      if (m.cellOf(spot.x, spot.z).cy >= 3) {
        crossed++;
        expect(cy).toBe(2);
        expect(Math.abs(cx - plan.blinkWall[0])).toBeLessThanOrEqual(1);
      }
    }
    expect(crossed).toBeGreaterThan(0);
    // Standing in the dead end and facing the marked wall works.
    const [bx, by, bdx, bdy] = plan.blinkWall;
    const c = m.cellCenter(bx, by);
    expect(playerAt(c.x, c.z, yawFor(bdx, bdy)).blinkTarget(m, still, spot)).toBe(true);
    expect(m.cellOf(spot.x, spot.z)).toEqual({ cx: bx + bdx, cy: by + bdy });
  });
});

describe('zones', () => {
  it('give every cell a kind, keep rooms in one zone and start in the tunnels', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const spec = levelSpec(5);
      const rng = new RNG(seed);
      const m = new Maze(spec.size, rng, spec.braid, spec.rooms);
      const zones = assignZones(m, () => rng.next());
      expect(zones.length).toBe(m.cw * m.ch);
      expect(Array.from(zones).every((z) => z >= 0 && z <= 2)).toBe(true);
      expect(zones[m.start.cy * m.cw + m.start.cx]).toBe(0);
      for (const r of m.rooms) {
        const first = zones[r.cy * m.cw + r.cx];
        for (let dy = 0; dy < r.size; dy++) for (let dx = 0; dx < r.size; dx++) expect(zones[(r.cy + dy) * m.cw + r.cx + dx]).toBe(first);
      }
    }
  });
});
