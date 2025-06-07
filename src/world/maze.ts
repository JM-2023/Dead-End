import { WORLD } from '../config';
import { RNG } from '../rng';

export interface P2 {
  x: number;
  z: number;
}

export interface Exit {
  cx: number;
  cy: number;
  dx: number; // outward direction in cell space
  dy: number;
  ti: number; // the outer-wall tile that holds the door
  tj: number;
}

export interface Room {
  cx: number;
  cy: number;
  size: number; // 2: open square, 3: pillar hall
}

export interface Obstacle {
  x: number;
  z: number;
  r: number;
}

const DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

/**
 * A perfect maze on a cell grid, stored as a tile grid of (2w+1)x(2h+1).
 * Odd tiles are cells (corridors), even tiles are walls/posts/connectors.
 * Tiles have different world sizes: cells are WORLD.cell wide, walls WORLD.wall thick.
 */
export class Maze {
  readonly cw: number;
  readonly ch: number;
  readonly tw: number;
  readonly th: number;
  readonly solid: Uint8Array;
  readonly C = WORLD.cell;
  readonly T = WORLD.wall;
  readonly P = WORLD.cell + WORLD.wall;
  readonly rooms: Room[] = [];
  /** Props that block movement (crates, beds...). They never block sight or sound. */
  readonly obstacles: Obstacle[] = [];
  private obsGrid = new Map<number, number[]>();
  private obsStamp: Uint32Array = new Uint32Array(0);
  private stamp = 0;
  exit!: Exit;
  start = { cx: 0, cy: 0 };
  /** Cell steps from the start cell, computed once after generation. */
  startDist!: Int32Array;

  /** Pass an RNG to generate a maze; pass null for a blank (all solid) grid to carve by hand. */
  constructor(size: number, rng: RNG | null, braid = 0, roomCount = 0, height = size) {
    this.cw = size;
    this.ch = height;
    this.tw = size * 2 + 1;
    this.th = height * 2 + 1;
    this.solid = new Uint8Array(this.tw * this.th).fill(1);
    if (rng) this.generate(rng, braid, roomCount);
  }

  // ---------- authored layouts (the tutorial) ----------
  carveCell(cx: number, cy: number) {
    this.carve(2 * cx + 1, 2 * cy + 1);
  }
  /** Open the wall between two neighbouring cells. */
  connect(ax: number, ay: number, bx: number, by: number) {
    this.carve(ax + bx + 1, ay + by + 1);
  }
  setExit(cx: number, cy: number, dx: number, dy: number) {
    this.exit = { cx, cy, dx, dy, ti: 2 * cx + 1 + dx, tj: 2 * cy + 1 + dy };
  }
  finish(startCx: number, startCy: number) {
    this.start = { cx: startCx, cy: startCy };
    this.startDist = this.cellDistances(startCx, startCy);
  }

  // ---------- tile geometry ----------
  idx(i: number, j: number): number {
    return j * this.tw + i;
  }
  inBounds(i: number, j: number): boolean {
    return i >= 0 && j >= 0 && i < this.tw && j < this.th;
  }
  isSolid(i: number, j: number): boolean {
    return !this.inBounds(i, j) || this.solid[j * this.tw + i] === 1;
  }
  tileMin(i: number): number {
    return Math.floor(i / 2) * this.P + ((i & 1) === 1 ? this.T : 0);
  }
  tileSize(i: number): number {
    return (i & 1) === 1 ? this.C : this.T;
  }
  tileCenter(i: number): number {
    return this.tileMin(i) + this.tileSize(i) / 2;
  }
  tileAt(v: number): number {
    const k = Math.floor(v / this.P);
    const r = v - k * this.P;
    return r < this.T ? 2 * k : 2 * k + 1;
  }
  get width(): number {
    return this.tileMin(this.tw - 1) + this.T;
  }
  get depth(): number {
    return this.tileMin(this.th - 1) + this.T;
  }
  cellCenter(cx: number, cy: number): P2 {
    return { x: this.tileCenter(2 * cx + 1), z: this.tileCenter(2 * cy + 1) };
  }
  cellOf(x: number, z: number): { cx: number; cy: number } {
    const cx = Math.min(this.cw - 1, Math.max(0, Math.floor(x / this.P)));
    const cy = Math.min(this.ch - 1, Math.max(0, Math.floor(z / this.P)));
    return { cx, cy };
  }
  /** Is the wall between a cell and its neighbour open? */
  open(cx: number, cy: number, dx: number, dy: number): boolean {
    return !this.isSolid(2 * cx + 1 + dx, 2 * cy + 1 + dy);
  }
  openCount(cx: number, cy: number): number {
    let n = 0;
    for (const [dx, dy] of DIRS) if (this.open(cx, cy, dx, dy)) n++;
    return n;
  }

  // ---------- generation ----------
  private carve(i: number, j: number) {
    this.solid[this.idx(i, j)] = 0;
  }

  private generate(rng: RNG, braid: number, roomCount: number) {
    const { cw, ch } = this;
    for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) this.carve(2 * cx + 1, 2 * cy + 1);

    // Iterative recursive-backtracker (same algorithm as the Unity version, without recursion limits).
    const seen = new Uint8Array(cw * ch);
    const stack: number[] = [0];
    seen[0] = 1;
    while (stack.length) {
      const cur = stack[stack.length - 1];
      const cx = cur % cw;
      const cy = (cur / cw) | 0;
      const options: number[] = [];
      for (let d = 0; d < 4; d++) {
        const nx = cx + DIRS[d][0];
        const ny = cy + DIRS[d][1];
        if (nx >= 0 && ny >= 0 && nx < cw && ny < ch && !seen[ny * cw + nx]) options.push(d);
      }
      if (!options.length) {
        stack.pop();
        continue;
      }
      const d = rng.pick(options);
      const nx = cx + DIRS[d][0];
      const ny = cy + DIRS[d][1];
      this.carve(2 * cx + 1 + DIRS[d][0], 2 * cy + 1 + DIRS[d][1]);
      seen[ny * cw + nx] = 1;
      stack.push(ny * cw + nx);
    }

    // Starting room: 2x2 cells in the corner, fully open.
    this.openRoom(0, 0, 2);

    // Open rooms give space to juke around a pursuer. Bigger mazes also get 3x3 pillar halls.
    for (let r = 0, tries = 0; r < roomCount && tries < 80; tries++) {
      const s = cw >= 10 && rng.chance(0.45) ? 3 : 2;
      const cx = 1 + rng.int(cw - s - 1);
      const cy = 1 + rng.int(ch - s - 1);
      if (cx < 3 && cy < 3) continue;
      if (this.rooms.some((o) => cx < o.cx + o.size + 1 && o.cx < cx + s + 1 && cy < o.cy + o.size + 1 && o.cy < cy + s + 1)) continue;
      this.openRoom(cx, cy, s);
      this.rooms.push({ cx, cy, size: s });
      r++;
    }

    // Braid: open a share of dead ends into loops, so a chase is not always a death sentence.
    const deadEnds: [number, number][] = [];
    for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) if (this.openCount(cx, cy) === 1) deadEnds.push([cx, cy]);
    rng.shuffle(deadEnds);
    for (const [cx, cy] of deadEnds) {
      if (this.openCount(cx, cy) !== 1 || !rng.chance(braid)) continue;
      const closed = DIRS.filter(([dx, dy]) => {
        const nx = cx + dx;
        const ny = cy + dy;
        return nx >= 0 && ny >= 0 && nx < cw && ny < ch && !this.open(cx, cy, dx, dy);
      });
      if (!closed.length) continue;
      const pref = closed.filter(([dx, dy]) => this.openCount(cx + dx, cy + dy) === 1);
      const [dx, dy] = rng.pick(pref.length ? pref : closed);
      this.carve(2 * cx + 1 + dx, 2 * cy + 1 + dy);
    }

    this.finish(0, 0);

    // Exit: the boundary cell farthest (by path) from the start, door in its outer wall.
    let best = -1;
    let exit: Exit | null = null;
    for (let cy = 0; cy < ch; cy++) {
      for (let cx = 0; cx < cw; cx++) {
        const onEdge = cx === 0 || cy === 0 || cx === cw - 1 || cy === ch - 1;
        if (!onEdge || (cx < 2 && cy < 2)) continue;
        const d = this.startDist[cy * cw + cx] + rng.next() * 0.5;
        if (d > best) {
          best = d;
          const [dx, dy] = cx === cw - 1 ? [1, 0] : cy === ch - 1 ? [0, 1] : cx === 0 ? [-1, 0] : [0, -1];
          exit = { cx, cy, dx, dy, ti: 2 * cx + 1 + dx, tj: 2 * cy + 1 + dy };
        }
      }
    }
    this.exit = exit!;
  }

  /** Open an s x s block of cells. A 2x2 room loses its centre post; a 3x3 hall keeps its four posts as pillars. */
  private openRoom(cx: number, cy: number, s: number) {
    for (let y = 0; y < s; y++)
      for (let x = 0; x < s; x++) {
        this.carve(2 * (cx + x) + 1, 2 * (cy + y) + 1);
        if (x < s - 1) this.carve(2 * (cx + x) + 2, 2 * (cy + y) + 1);
        if (y < s - 1) this.carve(2 * (cx + x) + 1, 2 * (cy + y) + 2);
      }
    if (s === 2) this.carve(2 * cx + 2, 2 * cy + 2);
  }

  roomAt(cx: number, cy: number): Room | null {
    for (const r of this.rooms) if (cx >= r.cx && cy >= r.cy && cx < r.cx + r.size && cy < r.cy + r.size) return r;
    return null;
  }

  setDoorOpen(open: boolean) {
    this.solid[this.idx(this.exit.ti, this.exit.tj)] = open ? 0 : 1;
  }

  /** BFS over cells, in cell steps. */
  cellDistances(sx: number, sy: number): Int32Array {
    const { cw, ch } = this;
    const dist = new Int32Array(cw * ch).fill(-1);
    const q = [sy * cw + sx];
    dist[q[0]] = 0;
    for (let h = 0; h < q.length; h++) {
      const c = q[h];
      const cx = c % cw;
      const cy = (c / cw) | 0;
      for (const [dx, dy] of DIRS) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= cw || ny >= ch || !this.open(cx, cy, dx, dy)) continue;
        const n = ny * cw + nx;
        if (dist[n] < 0) {
          dist[n] = dist[c] + 1;
          q.push(n);
        }
      }
    }
    return dist;
  }

  deadEnds(): { cx: number; cy: number }[] {
    const out: { cx: number; cy: number }[] = [];
    for (let cy = 0; cy < this.ch; cy++)
      for (let cx = 0; cx < this.cw; cx++) if (this.openCount(cx, cy) === 1) out.push({ cx, cy });
    return out;
  }

  // ---------- obstacles ----------
  addObstacle(x: number, z: number, r: number) {
    const id = this.obstacles.push({ x, z, r }) - 1;
    for (let j = this.tileAt(z - r); j <= this.tileAt(z + r); j++)
      for (let i = this.tileAt(x - r); i <= this.tileAt(x + r); i++) {
        const k = j * this.tw + i;
        const list = this.obsGrid.get(k);
        if (list) list.push(id);
        else this.obsGrid.set(k, [id]);
      }
    if (this.obsStamp.length < this.obstacles.length) {
      const next = new Uint32Array(Math.max(64, this.obstacles.length * 2));
      next.set(this.obsStamp);
      this.obsStamp = next;
    }
  }

  /** Visit each obstacle whose tiles overlap the circle's bounding box, once. */
  private eachObstacle(x: number, z: number, r: number, fn: (o: Obstacle) => void) {
    if (!this.obstacles.length) return;
    const stamp = ++this.stamp;
    for (let j = this.tileAt(z - r); j <= this.tileAt(z + r); j++)
      for (let i = this.tileAt(x - r); i <= this.tileAt(x + r); i++) {
        const list = this.obsGrid.get(j * this.tw + i);
        if (!list) continue;
        for (const id of list) {
          if (this.obsStamp[id] === stamp) continue;
          this.obsStamp[id] = stamp;
          fn(this.obstacles[id]);
        }
      }
  }

  // ---------- collision & visibility ----------
  /** Push a circle out of solid tiles and obstacles. Returns true if it touched anything. */
  resolveCircle(p: P2, r: number): boolean {
    let hit = false;
    for (let iter = 0; iter < 3; iter++) {
      let moved = false;
      const i0 = this.tileAt(p.x - r);
      const i1 = this.tileAt(p.x + r);
      const j0 = this.tileAt(p.z - r);
      const j1 = this.tileAt(p.z + r);
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          if (!this.isSolid(i, j)) continue;
          const minX = this.tileMin(i);
          const maxX = minX + this.tileSize(i);
          const minZ = this.tileMin(j);
          const maxZ = minZ + this.tileSize(j);
          const qx = Math.max(minX, Math.min(p.x, maxX));
          const qz = Math.max(minZ, Math.min(p.z, maxZ));
          const dx = p.x - qx;
          const dz = p.z - qz;
          const d2 = dx * dx + dz * dz;
          if (d2 >= r * r) continue;
          if (d2 > 1e-10) {
            const d = Math.sqrt(d2);
            p.x += (dx / d) * (r - d);
            p.z += (dz / d) * (r - d);
          } else {
            // Centre is inside the box: leave by the shallowest side.
            const exits = [p.x - minX + r, maxX - p.x + r, p.z - minZ + r, maxZ - p.z + r];
            const m = Math.min(...exits);
            if (m === exits[0]) p.x = minX - r;
            else if (m === exits[1]) p.x = maxX + r;
            else if (m === exits[2]) p.z = minZ - r;
            else p.z = maxZ + r;
          }
          hit = moved = true;
        }
      }
      this.eachObstacle(p.x, p.z, r, (o) => {
        const dx = p.x - o.x;
        const dz = p.z - o.z;
        const min = r + o.r;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min) return;
        const d = Math.sqrt(d2);
        if (d < 1e-4) p.x += min;
        else {
          p.x += (dx / d) * (min - d);
          p.z += (dz / d) * (min - d);
        }
        hit = moved = true;
      });
      if (!moved) break;
    }
    return hit;
  }

  circleFree(x: number, z: number, r: number): boolean {
    const i0 = this.tileAt(x - r);
    const i1 = this.tileAt(x + r);
    const j0 = this.tileAt(z - r);
    const j1 = this.tileAt(z + r);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        if (!this.isSolid(i, j)) continue;
        const minX = this.tileMin(i);
        const minZ = this.tileMin(j);
        const qx = Math.max(minX, Math.min(x, minX + this.tileSize(i)));
        const qz = Math.max(minZ, Math.min(z, minZ + this.tileSize(j)));
        if ((x - qx) ** 2 + (z - qz) ** 2 < r * r) return false;
      }
    }
    let free = true;
    this.eachObstacle(x, z, r, (o) => {
      if ((x - o.x) ** 2 + (z - o.z) ** 2 < (r + o.r) ** 2) free = false;
    });
    return free;
  }

  pointSolid(x: number, z: number): boolean {
    return this.isSolid(this.tileAt(x), this.tileAt(z));
  }

  /** Straight line of sight on the floor plan (walls are full height, so 2D is enough). */
  lineClear(ax: number, az: number, bx: number, bz: number, step = 0.2): boolean {
    const d = Math.hypot(bx - ax, bz - az);
    const n = Math.ceil(d / step);
    for (let k = 1; k < n; k++) {
      const t = k / n;
      if (this.pointSolid(ax + (bx - ax) * t, az + (bz - az) * t)) return false;
    }
    return true;
  }

  /** Can a circle of radius r slide straight from a to b? */
  sweepClear(ax: number, az: number, bx: number, bz: number, r: number): boolean {
    const d = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.ceil(d / 0.25));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      if (!this.circleFree(ax + (bx - ax) * t, az + (bz - az) * t, r)) return false;
    }
    return true;
  }
}
