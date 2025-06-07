import type { Maze } from '../world/maze';

export interface MapMarks {
  px: number;
  pz: number;
  lookX: number;
  lookZ: number;
  keys: { x: number; z: number; seen: boolean; collected: boolean }[];
  pickups: { x: number; z: number; seen: boolean; taken: boolean }[];
  door: { seen: boolean; unlocked: boolean };
  t: number;
}

/** Fog-of-war map: only tiles the player has actually seen are drawn. */
export function drawMap(c: HTMLCanvasElement, maze: Maze, explored: Uint8Array, m: MapMarks) {
  const dpr = Math.min(2, devicePixelRatio || 1);
  const r = c.getBoundingClientRect();
  const W = Math.max(50, Math.round(r.width * dpr));
  const H = Math.max(50, Math.round(r.height * dpr));
  if (c.width !== W || c.height !== H) {
    c.width = W;
    c.height = H;
  }
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, W, H);
  const s = Math.min(W / maze.width, H / maze.depth);
  const ox = (W - maze.width * s) / 2;
  const oy = (H - maze.depth * s) / 2;
  const X = (x: number) => ox + x * s;
  const Y = (z: number) => oy + z * s;

  g.fillStyle = 'rgba(221, 214, 200, 0.2)';
  for (let j = 0; j < maze.th; j++) {
    for (let i = 0; i < maze.tw; i++) {
      if (!explored[j * maze.tw + i] || maze.isSolid(i, j)) continue;
      g.fillRect(X(maze.tileMin(i)) - 0.5, Y(maze.tileMin(j)) - 0.5, maze.tileSize(i) * s + 1, maze.tileSize(j) * s + 1);
    }
  }

  if (m.door.seen) {
    const e = maze.exit;
    g.fillStyle = m.door.unlocked ? '#50ff80' : '#c8141e';
    g.fillRect(X(maze.tileMin(e.ti)), Y(maze.tileMin(e.tj)), maze.tileSize(e.ti) * s, maze.tileSize(e.tj) * s);
  }

  const dot = (x: number, z: number, rad: number, color: string, glow: number) => {
    g.shadowColor = color;
    g.shadowBlur = glow;
    g.fillStyle = color;
    g.beginPath();
    g.arc(X(x), Y(z), rad, 0, Math.PI * 2);
    g.fill();
    g.shadowBlur = 0;
  };
  for (const p of m.pickups) if (p.seen && !p.taken) dot(p.x, p.z, 2.5 * dpr, '#7fd8ff', 6);
  const pulse = 0.75 + Math.sin(m.t * 4) * 0.25;
  for (const k of m.keys) if (k.seen && !k.collected) dot(k.x, k.z, 4 * dpr * pulse, '#f0b54a', 10);

  // Player arrow.
  const a = Math.atan2(m.lookZ, m.lookX);
  const L = Math.max(7, s * 0.9);
  g.save();
  g.translate(X(m.px), Y(m.pz));
  g.rotate(a);
  g.fillStyle = '#ff3b3b';
  g.shadowColor = '#ff3b3b';
  g.shadowBlur = 8;
  g.beginPath();
  g.moveTo(L, 0);
  g.lineTo(-L * 0.6, L * 0.55);
  g.lineTo(-L * 0.3, 0);
  g.lineTo(-L * 0.6, -L * 0.55);
  g.closePath();
  g.fill();
  g.restore();
}
