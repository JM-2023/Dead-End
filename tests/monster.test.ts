import { describe, expect, it } from 'vitest';
import type { Threat } from '../src/config';
import { Monster, type MonsterCtx, type PlayerView } from '../src/entities/monster';
import { RNG } from '../src/rng';
import { Maze } from '../src/world/maze';
import { Field } from '../src/world/nav';

function setup(seed: number) {
  const maze = new Maze(10, new RNG(seed), 0.4, 2);
  const field = new Field(maze);
  const start = maze.cellCenter(0, 0);
  const player: PlayerView = { x: start.x, z: start.z, crouching: false, flashlight: true, lookX: 1, lookZ: 0, alive: true };
  field.compute(player.x, player.z);
  const far = maze.cellCenter(maze.exit.cx, maze.exit.cy);
  const rng = new RNG(seed + 1);
  const m = new Monster(maze, far.x, far.z, () => rng.next());
  let hits = 0;
  const ctx: MonsterCtx = {
    maze,
    playerField: field,
    player,
    diff: { speed: 1, sight: 1, hunt: 1 } satisfies Threat,
    speedBoost: 1,
    others: [m],
    rnd: () => rng.next(),
    hitPlayer: () => {
      hits++;
      return true;
    },
    sound: () => {},
    step: () => {},
    spotted: () => {},
  };
  return { maze, field, player, m, ctx, hits: () => hits };
}

function run(m: Monster, ctx: MonsterCtx, seconds: number, until?: () => boolean) {
  for (let t = 0; t < seconds; t += 1 / 30) {
    m.update(1 / 30, ctx);
    if (until?.()) return t;
  }
  return Infinity;
}

describe('monster AI', () => {
  it('hears a loud noise, comes over, spots the player and attacks', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { m, ctx, field, player, hits } = setup(seed);
      m.hear(player.x, player.z, 999, field.at(m.x, m.z), ctx);
      expect(m.state).toBe('investigate');
      const t = run(m, ctx, 90, () => hits() > 0);
      expect(t).toBeLessThan(90);
    }
  });

  it('loses the player after line of sight is broken for long enough', () => {
    const { m, ctx, maze, field, player } = setup(5);
    m.hear(player.x, player.z, 999, field.at(m.x, m.z), ctx);
    run(m, ctx, 90, () => m.state === 'chase');
    expect(m.state).toBe('chase');
    // Teleport the player far away behind walls, out of sight.
    const away = maze.cellCenter(maze.cw - 1, 0);
    player.x = away.x;
    player.z = away.z;
    player.flashlight = false;
    player.crouching = true;
    const t = run(m, ctx, 20, () => m.state === 'investigate' || m.state === 'search');
    expect(t).toBeLessThan(20);
  });

  it('goes quiet over a body: a few bites, then nothing, however long the death screen stays up', () => {
    const { m, ctx, player } = setup(3);
    const heard: [number, string][] = [];
    let now = 0;
    ctx.sound = (_m, s) => heard.push([now, s]);
    m.x = player.x + 1;
    m.z = player.z;
    player.alive = false;
    m.killed();
    for (; now < 60; now += 1 / 30) m.update(1 / 30, ctx);
    expect(heard.length).toBeGreaterThan(0);
    expect(heard.length).toBeLessThanOrEqual(4);
    expect(heard.every(([t]) => t < 6)).toBe(true);
    expect(heard.filter(([, s]) => s === 'bite').length).toBe(1);
  });

  it('breathes between growls, and harder in the chase', () => {
    const { m, ctx, field, player } = setup(5);
    const heard: string[] = [];
    ctx.sound = (_m, s) => heard.push(s);
    run(m, ctx, 30);
    expect(heard).toContain('breath');
    heard.length = 0;
    m.hear(player.x, player.z, 999, field.at(m.x, m.z), ctx);
    run(m, ctx, 90, () => m.state === 'chase');
    run(m, ctx, 6);
    expect(heard).toContain('breath_hard');
  });

  it('a frozen monster stays put, then searches', () => {
    const { m, ctx } = setup(9);
    m.stun();
    const x = m.x;
    const z = m.z;
    run(m, ctx, 3);
    expect(Math.hypot(m.x - x, m.z - z)).toBeLessThan(0.05);
    run(m, ctx, 3);
    expect(m.state).not.toBe('stunned');
  });
});
