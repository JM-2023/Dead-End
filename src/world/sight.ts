import type { Maze } from './maze';

/**
 * Everything a light at a fixed spot could see across the floor plan, so it can tell when
 * something is entirely behind walls and cannot reach its shadow map.
 *
 * Walls run from floor to ceiling, so in plan a sight line is blocked at the first wall face it
 * crosses that the shadow pass draws: the face where it leaves a wall tile for open space (single
 * sided walls are drawn from behind in shadow maps), or with walls drawn from both sides
 * (Photoreal) already the face where it enters one. Whatever lies beyond that face along the line
 * is drawn into the shadow map behind the wall, and loses the depth test to it. The exit tile
 * counts as open, since its door swings and the wall mesh has no faces there. Out of bounds,
 * nothing exists.
 *
 * Something that reaches a little above the walls or below the floor could be seen over or under
 * a wall close in front of it, so its circle is widened by the part of a sight line that could
 * run outside the walls' height.
 *
 * The visible region is a fan of wedges around the light. Wedge edges point at every wall corner
 * in range, so inside one wedge every sight line ends on the same wall face, and the wedge is the
 * triangle from the light to the two ends of that face. Corners a little beyond the range are
 * included as well, so a face that only partly lies in range still bounds its wedges. Wedges are
 * at most a degree wide, and a wedge too thin to trace reliably counts as open to the full range.
 * The answer only errs toward "visible": a false "hidden" would freeze a shadow it should redraw.
 */

/** Gap kept between a hidden thing and anything the light can see, in metres. */
const MARGIN = 0.01;
/** Widest wedge, in radians. */
const STEP = Math.PI / 180;
/** Wedges narrower than this are not traced, only treated as open. */
const THIN = 1e-6;

export class Sight {
  /** Wedge k spans angles start[k]..start[k + 1]; far ends of its two edges in (ax, az, bx, bz). */
  private start: Float64Array = new Float64Array(0);
  private far: Float64Array = new Float64Array(0);
  private built = false;
  private readonly blind: boolean;
  /** Distance below which an answer is reliable: wedge far edges never come closer than this. */
  private readonly sure: number;

  /**
   * `range` is the farthest distance from the light that questions will reach (centre distance
   * plus radius). `height` is the wall height; a light outside 0..height sees over the walls.
   */
  constructor(
    private readonly maze: Maze,
    private readonly lx: number,
    private readonly ly: number,
    private readonly lz: number,
    private readonly range: number,
    private readonly height: number,
    /** The shadow pass draws both sides of the walls, so the near face blocks too. */
    private readonly bothSides: boolean,
  ) {
    const i = maze.tileAt(lx);
    const j = maze.tileAt(lz);
    this.blind = !(ly > 0 && ly < height) || !this.open(i, j);
    this.sure = range * Math.cos(STEP / 2);
  }

  /**
   * True when no sight line from the light reaches anything within radius r of (x, z) in plan,
   * between heights `low` and `high`.
   */
  hides(x: number, z: number, r: number, low: number, high: number): boolean {
    if (this.blind || !(low > -Infinity && high < Infinity)) return false;
    const dx = x - this.lx;
    const dz = z - this.lz;
    const d = Math.hypot(dx, dz);
    // Share of a sight line that may run above the walls or below the floor, at its far end.
    const over = Math.max(high > this.height ? (high - this.height) / (high - this.ly) : 0, low < 0 ? -low / (this.ly - low) : 0);
    const rho = r + MARGIN + over * (d + r);
    if (!(d > rho) || !(d + rho < this.sure)) return false;
    if (!this.built) this.build();
    const start = this.start;
    const n = start.length;
    const half = Math.asin(rho / d);
    const first = start[0];
    let lo = Math.atan2(dz, dx) - half;
    while (lo < first) lo += 2 * Math.PI;
    while (lo >= first + 2 * Math.PI) lo -= 2 * Math.PI;
    const hi = lo + 2 * half;
    // The wedge holding `lo`, then every wedge until one starts past `hi`.
    let a = 0;
    let b = n;
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (start[m] <= lo) a = m;
      else b = m;
    }
    for (let k = a; k < a + n; k++) {
      const w = k % n;
      const from = start[w] + (k >= n ? 2 * Math.PI : 0);
      if (k > a && from >= hi) break;
      const f = this.far;
      if (discMeetsTriangle(x, z, rho, this.lx, this.lz, f[w * 4], f[w * 4 + 1], f[w * 4 + 2], f[w * 4 + 3])) return false;
    }
    return true;
  }

  private wall(i: number, j: number): boolean {
    const m = this.maze;
    return m.inBounds(i, j) && m.isSolid(i, j) && !(i === m.exit.ti && j === m.exit.tj);
  }

  private open(i: number, j: number): boolean {
    const m = this.maze;
    return m.inBounds(i, j) && !m.isSolid(i, j) && !(i === m.exit.ti && j === m.exit.tj);
  }

  /** Grid line k (0..tw) as a coordinate. */
  private line(k: number): number {
    return this.maze.tileMin(k);
  }

  private build() {
    this.built = true;
    const m = this.maze;
    // Corners of wall faces within reach of the range, plus a face's length to spare.
    const reach = this.range + 2 * m.C;
    const i0 = Math.max(0, m.tileAt(this.lx - reach));
    const i1 = Math.min(m.tw - 1, m.tileAt(this.lx + reach));
    const j0 = Math.max(0, m.tileAt(this.lz - reach));
    const j1 = Math.min(m.th - 1, m.tileAt(this.lz + reach));
    const angles: number[] = [];
    const seen = new Set<number>();
    const stride = m.tw + 1;
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        if (!this.wall(i, j)) continue;
        if (!this.open(i + 1, j) && !this.open(i - 1, j) && !this.open(i, j + 1) && !this.open(i, j - 1)) continue;
        for (let c = 0; c < 4; c++) {
          const ci = i + (c & 1);
          const cj = j + (c >> 1);
          const key = cj * stride + ci;
          if (seen.has(key)) continue;
          seen.add(key);
          const cx = this.line(ci) - this.lx;
          const cz = this.line(cj) - this.lz;
          if (cx * cx + cz * cz <= reach * reach) angles.push(Math.atan2(cz, cx));
        }
      }
    for (let k = 0; k < 360; k++) angles.push(-Math.PI + k * STEP);
    angles.sort((p, q) => p - q);
    const start: number[] = [];
    for (const t of angles) if (!start.length || t > start[start.length - 1]) start.push(t);
    const n = start.length;
    const far = new Float64Array(n * 4);
    for (let w = 0; w < n; w++) {
      const ta = start[w];
      const tb = w + 1 < n ? start[w + 1] : start[0] + 2 * Math.PI;
      const ca = Math.cos(ta), sa = Math.sin(ta);
      const cb = Math.cos(tb), sb = Math.sin(tb);
      // Open to the full range unless a face is found and both edges meet its line in range.
      let ra = this.range;
      let rb = this.range;
      if (tb - ta >= THIN) {
        const hit = this.face((ta + tb) / 2);
        if (hit) {
          const [alongX, at] = hit;
          const ea = alongX ? (at - this.lx) / ca : (at - this.lz) / sa;
          const eb = alongX ? (at - this.lx) / cb : (at - this.lz) / sb;
          if (ea > 0 && eb > 0 && ea < this.range && eb < this.range) {
            ra = ea;
            rb = eb;
          }
        }
      }
      far[w * 4] = this.lx + ca * ra;
      far[w * 4 + 1] = this.lz + sa * ra;
      far[w * 4 + 2] = this.lx + cb * rb;
      far[w * 4 + 3] = this.lz + sb * rb;
    }
    this.start = Float64Array.from(start);
    this.far = far;
  }

  /**
   * Walks the tiles along the sight line at angle `t` to the first wall face that blocks it (see
   * above). Returns whether that face lies on a line of constant x (else constant z) and the line's
   * coordinate, or null when none is found within range.
   */
  private face(t: number): [boolean, number] | null {
    const m = this.maze;
    const dx = Math.cos(t);
    const dz = Math.sin(t);
    let i = m.tileAt(this.lx);
    let j = m.tileAt(this.lz);
    const si = dx > 0 ? 1 : -1;
    const sj = dz > 0 ? 1 : -1;
    const nextX = () => (dx === 0 ? Infinity : (this.line(si > 0 ? i + 1 : i) - this.lx) / dx);
    const nextZ = () => (dz === 0 ? Infinity : (this.line(sj > 0 ? j + 1 : j) - this.lz) / dz);
    let tx = nextX();
    let tz = nextZ();
    for (;;) {
      const alongX = tx < tz;
      const d = alongX ? tx : tz;
      if (!(d < this.range)) return null;
      const wasWall = this.wall(i, j);
      const wasOpen = this.bothSides && this.open(i, j);
      if (alongX) {
        const at = this.line(si > 0 ? i + 1 : i);
        i += si;
        if ((wasWall && this.open(i, j)) || (wasOpen && this.wall(i, j))) return [true, at];
        tx = nextX();
      } else {
        const at = this.line(sj > 0 ? j + 1 : j);
        j += sj;
        if ((wasWall && this.open(i, j)) || (wasOpen && this.wall(i, j))) return [false, at];
        tz = nextZ();
      }
      if (!m.inBounds(i, j)) return null;
    }
  }
}

/** Whether the disc (cx, cz, r) touches the triangle (ax, az), (bx, bz), (px, pz). */
function discMeetsTriangle(cx: number, cz: number, r: number, ax: number, az: number, bx: number, bz: number, px: number, pz: number): boolean {
  const s1 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const s2 = (px - bx) * (cz - bz) - (pz - bz) * (cx - bx);
  const s3 = (ax - px) * (cz - pz) - (az - pz) * (cx - px);
  if ((s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0)) return true;
  const r2 = r * r;
  return segDist2(cx, cz, ax, az, bx, bz) <= r2 || segDist2(cx, cz, bx, bz, px, pz) <= r2 || segDist2(cx, cz, px, pz, ax, az) <= r2;
}

function segDist2(cx: number, cz: number, ax: number, az: number, bx: number, bz: number): number {
  const ux = bx - ax;
  const uz = bz - az;
  const len2 = ux * ux + uz * uz;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((cx - ax) * ux + (cz - az) * uz) / len2)) : 0;
  const ex = ax + ux * t - cx;
  const ez = az + uz * t - cz;
  return ex * ex + ez * ez;
}
