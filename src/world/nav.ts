import type { Maze, P2 } from './maze';

/**
 * Dijkstra distance field over the tile grid, in metres.
 * One field from the player serves every monster (chasing, hearing, heartbeat);
 * each monster keeps its own small field for patrol/investigate goals.
 */
export class Field {
  readonly dist: Float32Array;
  goalX = 0;
  goalZ = 0;
  private heapV: Int32Array;
  private heapP: Float32Array;

  constructor(readonly maze: Maze) {
    const n = maze.tw * maze.th;
    this.dist = new Float32Array(n);
    this.heapV = new Int32Array(n * 4);
    this.heapP = new Float32Array(n * 4);
  }

  compute(x: number, z: number) {
    const m = this.maze;
    this.goalX = x;
    this.goalZ = z;
    this.dist.fill(Infinity);
    let si = m.tileAt(x);
    let sj = m.tileAt(z);
    if (m.isSolid(si, sj)) {
      const c = this.nearestOpen(si, sj);
      if (!c) return;
      [si, sj] = c;
    }
    const tw = m.tw;
    let size = 0;
    const hv = this.heapV;
    const hp = this.heapP;
    const push = (v: number, p: number) => {
      let i = size++;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (hp[parent] <= p) break;
        hv[i] = hv[parent];
        hp[i] = hp[parent];
        i = parent;
      }
      hv[i] = v;
      hp[i] = p;
    };
    const pop = (): number => {
      const top = hv[0];
      const lv = hv[--size];
      const lp = hp[size];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= size) break;
        if (c + 1 < size && hp[c + 1] < hp[c]) c++;
        if (hp[c] >= lp) break;
        hv[i] = hv[c];
        hp[i] = hp[c];
        i = c;
      }
      hv[i] = lv;
      hp[i] = lp;
      return top;
    };
    const s = sj * tw + si;
    this.dist[s] = 0;
    push(s, 0);
    while (size > 0) {
      const p0 = hp[0];
      const u = pop();
      if (p0 > this.dist[u]) continue;
      const ui = u % tw;
      const uj = (u / tw) | 0;
      for (let d = 0; d < 4; d++) {
        const vi = ui + (d === 0 ? 1 : d === 1 ? -1 : 0);
        const vj = uj + (d === 2 ? 1 : d === 3 ? -1 : 0);
        if (m.isSolid(vi, vj)) continue;
        const cost = d < 2 ? (m.tileSize(ui) + m.tileSize(vi)) / 2 : (m.tileSize(uj) + m.tileSize(vj)) / 2;
        const v = vj * tw + vi;
        const nd = p0 + cost;
        if (nd < this.dist[v] && size < hv.length) {
          this.dist[v] = nd;
          push(v, nd);
        }
      }
    }
  }

  private nearestOpen(i: number, j: number): [number, number] | null {
    const m = this.maze;
    for (let r = 1; r < 4; r++)
      for (let dj = -r; dj <= r; dj++)
        for (let di = -r; di <= r; di++) if (!m.isSolid(i + di, j + dj)) return [i + di, j + dj];
    return null;
  }

  /** Approximate path distance (m) from a world point to this field's goal. */
  at(x: number, z: number): number {
    const m = this.maze;
    const i = m.tileAt(x);
    const j = m.tileAt(z);
    if (!m.inBounds(i, j)) return Infinity;
    const d = this.dist[j * m.tw + i];
    if (d === 0) return Math.hypot(x - this.goalX, z - this.goalZ);
    return d + Math.hypot(x - m.tileCenter(i), z - m.tileCenter(j)) * 0.5;
  }

  private next(t: number): number {
    const m = this.maze;
    const tw = m.tw;
    const i = t % tw;
    const j = (t / tw) | 0;
    let best = -1;
    let bd = this.dist[t];
    const cand = [t + 1, t - 1, t + tw, t - tw];
    const ci = [i + 1, i - 1, i, i];
    const cj = [j, j, j + 1, j - 1];
    for (let k = 0; k < 4; k++) {
      if (m.isSolid(ci[k], cj[k])) continue;
      if (this.dist[cand[k]] < bd) {
        bd = this.dist[cand[k]];
        best = cand[k];
      }
    }
    return best;
  }

  /**
   * Where should an agent at (x,z) head next? Walks down the gradient and keeps the
   * farthest waypoint it can reach in a straight line (simple string-pulling).
   */
  steer(x: number, z: number, r: number, out: P2): boolean {
    const m = this.maze;
    const tw = m.tw;
    let i = m.tileAt(x);
    let j = m.tileAt(z);
    if (m.isSolid(i, j)) {
      const c = this.nearestOpen(i, j);
      if (!c) return false;
      [i, j] = c;
    }
    let t = j * tw + i;
    if (!isFinite(this.dist[t])) return false;
    if (this.dist[t] === 0) {
      out.x = this.goalX;
      out.z = this.goalZ;
      return true;
    }
    let found = false;
    for (let k = 0; k < 10; k++) {
      const n = this.next(t);
      if (n < 0) break;
      const isGoal = this.dist[n] === 0;
      const cx = isGoal ? this.goalX : m.tileCenter(n % tw);
      const cz = isGoal ? this.goalZ : m.tileCenter((n / tw) | 0);
      if (found && !m.sweepClear(x, z, cx, cz, r * 0.9)) break;
      out.x = cx;
      out.z = cz;
      found = true;
      t = n;
      if (isGoal) break;
    }
    return found;
  }
}
