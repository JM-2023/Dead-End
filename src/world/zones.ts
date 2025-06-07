import type { Maze } from './maze';

/**
 * The maze is split into areas with their own look, so it reads as a place instead of one
 * endless corridor: brick maintenance tunnels, an abandoned hospital ward, and raw industrial concrete.
 */
export type ZoneKind = 'brick' | 'tile' | 'concrete';
export const ZONE_KINDS: ZoneKind[] = ['brick', 'tile', 'concrete'];

/** Names stencilled at the entrance of each area. */
export const ZONE_SIGNS: Record<ZoneKind, string[]> = {
  brick: ['MAINTENANCE', 'SERVICE TUNNEL 4', 'STORAGE B'],
  tile: ['WARD B', 'ISOLATION', 'RECOVERY', 'WARD D'],
  concrete: ['SECTOR 7', 'PUMP ROOM', 'SUBLEVEL 3'],
};

/**
 * One zone per cell. A few seed cells are spread over the maze and every cell joins the seed
 * that is closest along the corridors, so areas follow the paths and never speckle.
 */
export function assignZones(maze: Maze, rnd: () => number): Uint8Array {
  const { cw, ch } = maze;
  const count = Math.max(3, Math.min(7, Math.round((cw * ch) / 20)));
  const order = rnd() < 0.5 ? [1, 2] : [2, 1];
  const seeds: { cx: number; cy: number; kind: number }[] = [{ cx: maze.start.cx, cy: maze.start.cy, kind: 0 }];
  for (let k = 1; k < count; k++) {
    let best = { cx: 0, cy: 0 };
    let bestD = -1;
    for (let t = 0; t < 16; t++) {
      const cx = Math.floor(rnd() * cw);
      const cy = Math.floor(rnd() * ch);
      const d = Math.min(...seeds.map((s) => Math.abs(s.cx - cx) + Math.abs(s.cy - cy)));
      if (d > bestD) {
        bestD = d;
        best = { cx, cy };
      }
    }
    const kind = k <= 2 ? order[k - 1] : Math.floor(rnd() * 3);
    seeds.push({ ...best, kind });
  }
  const dists = seeds.map((s) => maze.cellDistances(s.cx, s.cy));
  const zones = new Uint8Array(cw * ch);
  for (let c = 0; c < cw * ch; c++) {
    let best = 0;
    let bd = Infinity;
    for (let k = 0; k < seeds.length; k++) {
      const d = dists[k][c] < 0 ? Infinity : dists[k][c];
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    zones[c] = seeds[best].kind;
  }
  // A room or hall is always one area.
  for (const r of maze.rooms) {
    const z = zones[r.cy * cw + r.cx];
    for (let y = 0; y < r.size; y++) for (let x = 0; x < r.size; x++) zones[(r.cy + y) * cw + r.cx + x] = z;
  }
  return zones;
}

/** Zone of any tile: walls and connectors take the zone of the cell up and to the left of them. */
export function tileZone(maze: Maze, zones: Uint8Array, i: number, j: number): number {
  const cx = Math.min(maze.cw - 1, Math.max(0, (i - 1) >> 1));
  const cy = Math.min(maze.ch - 1, Math.max(0, (j - 1) >> 1));
  return zones[cy * maze.cw + cx];
}
