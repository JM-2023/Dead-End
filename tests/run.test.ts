import { describe, expect, it } from 'vitest';
import { RUN, levelSpec } from '../src/config';
import { DEFAULT_NAME, MAX_RUNS, addRun, boardRows, cleanName, compareRuns, parseRuns, standingOf, standings, type RunRecord } from '../src/leaderboard';
import { RNG } from '../src/rng';
import { Maze } from '../src/world/maze';

describe('the run difficulty curve', () => {
  const specs = Array.from({ length: 20 }, (_, i) => levelSpec(i + 1));
  const creatures = (n: number) => specs[n - 1].monsters + specs[n - 1].spawnAtKeys.length;

  it('starts gentle: one slow, short-sighted creature in a small maze', () => {
    const s = specs[0];
    expect(creatures(1)).toBe(1);
    expect(s.threat.speed).toBeLessThan(1);
    expect(s.threat.sight).toBeLessThan(1);
    expect(s.size).toBeLessThanOrEqual(8);
  });

  it('makes level 2 bigger, more crowded and more dangerous than level 1', () => {
    const [a, b] = specs;
    expect(b.size).toBeGreaterThan(a.size);
    expect(creatures(2)).toBeGreaterThan(creatures(1));
    expect(b.threat.speed).toBeGreaterThan(a.threat.speed);
    expect(b.threat.sight).toBeGreaterThan(a.threat.sight);
    expect(b.braid).toBeLessThan(a.braid);
  });

  it('never gets easier from one level to the next', () => {
    for (let i = 1; i < specs.length; i++) {
      const [a, b] = [specs[i - 1], specs[i]];
      expect(b.size).toBeGreaterThanOrEqual(a.size);
      expect(b.keys).toBeGreaterThanOrEqual(a.keys);
      expect(creatures(i + 1)).toBeGreaterThanOrEqual(creatures(i));
      expect(b.threat.speed).toBeGreaterThanOrEqual(a.threat.speed);
      expect(b.threat.sight).toBeGreaterThanOrEqual(a.threat.sight);
      expect(b.threat.hunt).toBeGreaterThanOrEqual(a.threat.hunt);
      expect(b.braid).toBeLessThanOrEqual(a.braid);
      expect(b.lampEvery).toBeGreaterThanOrEqual(a.lampEvery);
      expect(b.pace).toBeGreaterThanOrEqual(a.pace);
    }
    // ...and keeps growing for a good while before the caps.
    expect(specs[9].size).toBeGreaterThan(specs[4].size);
    expect(creatures(10)).toBeGreaterThan(creatures(5));
  });

  it('stays within limits the game can handle', () => {
    for (const s of specs) {
      expect(s.size).toBeLessThanOrEqual(22);
      expect(s.keys).toBeLessThanOrEqual(6);
      expect(s.threat.speed).toBeLessThanOrEqual(1.12);
      for (const k of s.spawnAtKeys) expect(k).toBeLessThan(s.keys);
    }
  });

  it('is fixed: every run gets the same mazes', () => {
    for (const level of [1, 2, 5]) {
      const spec = levelSpec(level);
      const seed = (RUN.seed ^ Math.imul(level, 0x9e3779b1)) >>> 0;
      const a = new Maze(spec.size, new RNG(seed), spec.braid, spec.rooms);
      const b = new Maze(spec.size, new RNG(seed), spec.braid, spec.rooms);
      expect(Array.from(a.solid)).toEqual(Array.from(b.solid));
      expect(levelSpec(level)).toEqual(spec);
    }
  });
});

describe('the leaderboard', () => {
  const run = (name: string, levels: number, time: number, date = 0): RunRecord => ({ name, levels, time, date });

  it('ranks by levels escaped, then by time, then by who got there first', () => {
    const sorted = [run('a', 2, 300), run('b', 3, 900), run('c', 3, 400), run('d', 3, 400, -5)].sort(compareRuns);
    expect(sorted.map((r) => r.name)).toEqual(['d', 'c', 'b', 'a']);
  });

  it("lists each player once, by their best run, and counts their runs", () => {
    const board = standings([run('Ana', 1, 100), run('Ben', 2, 500), run('ana', 4, 900), run('Ana', 0, 20)]);
    expect(board.map((s) => [s.name.toLowerCase(), s.levels, s.rank, s.runs])).toEqual([
      ['ana', 4, 1, 3],
      ['ben', 2, 2, 1],
    ]);
  });

  it('shows the top rows plus your own row when you rank lower', () => {
    const runs = Array.from({ length: 12 }, (_, i) => run(`P${i}`, 12 - i, 100));
    const board = standings(runs);
    const rows = boardRows(board, 'P11', 5);
    expect(rows.length).toBe(7);
    expect(rows[5]).toBe('gap');
    expect((rows[6] as { rank: number }).rank).toBe(12);
    expect(boardRows(board, 'P2', 5).length).toBe(5);
    expect(boardRows(board, 'P5', 5).length).toBe(6); // rank 6 sits right under the top 5: no gap
    expect(standingOf(board, 'p3')?.rank).toBe(4);
  });

  it('keeps names to plain English characters', () => {
    expect(cleanName('  Jo   Ann  ')).toBe('Jo Ann');
    // Built from character codes so this file itself stays plain English.
    expect(cleanName(String.fromCharCode(0x5f20, 0x4e09))).toBe(DEFAULT_NAME);
    expect(cleanName(`Caf${String.fromCharCode(0xe9)} Runner`)).toBe('Caf Runner');
    expect(cleanName('')).toBe(DEFAULT_NAME);
    expect(cleanName('x'.repeat(40)).length).toBe(16);
  });

  it("never drops anyone's best run when storage is full", () => {
    let runs: RunRecord[] = [run('Champion', 9, 1000, 1)];
    for (let i = 0; i < MAX_RUNS + 50; i++) runs = addRun(runs, run(`R${i % 30}`, i % 3, 100 + i, 10 + i));
    expect(runs.length).toBeLessThanOrEqual(MAX_RUNS);
    expect(standings(runs)[0].name).toBe('Champion');
    expect(standings(runs).length).toBe(31);
  });

  it('always keeps the run just added, even when every stored run is someone\'s best', () => {
    let runs: RunRecord[] = Array.from({ length: MAX_RUNS }, (_, i) => run(`Player ${i}`, 3, 100, i));
    runs = addRun(runs, run('Newcomer', 0, 0, 1e12));
    expect(runs.length).toBeLessThanOrEqual(MAX_RUNS + 1);
    expect(runs[runs.length - 1].name).toBe('Newcomer');
  });

  it('reads stored runs defensively', () => {
    expect(parseRuns(null)).toEqual([]);
    expect(parseRuns({ runs: 'nope' })).toEqual([]);
    const ok = parseRuns({ runs: [{ name: 'A', levels: 2, time: 50, date: 3 }, { name: 'B', levels: -1, time: 5 }, 7, { levels: 'x' }] });
    expect(ok).toEqual([{ name: 'A', levels: 2, time: 50, date: 3 }]);
  });
});
