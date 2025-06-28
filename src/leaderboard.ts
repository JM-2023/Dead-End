/**
 * The local leaderboard. Every finished run is kept on this machine under the name it was played
 * with; the board ranks each name by its best run: more levels escaped first, then the faster
 * total time, then whoever got there first.
 */

export interface RunRecord {
  name: string;
  /** Levels escaped in this run. */
  levels: number;
  /** Seconds of play over the whole run (pauses and menus do not count). */
  time: number;
  /** When the run ended (ms since 1970). */
  date: number;
}

export interface Standing extends RunRecord {
  rank: number;
  /** Runs played under this name. */
  runs: number;
}

export const DEFAULT_NAME = 'Nameless';
export const NAME_MAX = 16;
/** Runs kept in storage. Each name's best run is always kept. */
export const MAX_RUNS = 400;

/** Letters, digits, spaces and plain punctuation only, trimmed, at most NAME_MAX characters. */
export function cleanName(raw: string): string {
  const s = raw
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX)
    .trim();
  return s || DEFAULT_NAME;
}

const key = (name: string) => cleanName(name).toLowerCase();

/** Better runs sort first. */
export function compareRuns(a: RunRecord, b: RunRecord): number {
  return b.levels - a.levels || a.time - b.time || a.date - b.date;
}

/** Each name's best run, ranked. Names differing only in letter case are the same player. */
export function standings(runs: RunRecord[]): Standing[] {
  const best = new Map<string, RunRecord>();
  const count = new Map<string, number>();
  for (const r of runs) {
    const k = key(r.name);
    count.set(k, (count.get(k) ?? 0) + 1);
    const b = best.get(k);
    if (!b || compareRuns(r, b) < 0) best.set(k, r);
  }
  return [...best.entries()]
    .sort((a, b) => compareRuns(a[1], b[1]))
    .map(([k, r], i) => ({ ...r, name: cleanName(r.name), rank: i + 1, runs: count.get(k) ?? 1 }));
}

/**
 * Add a run; it is always the last entry of the result. When storage is full, the oldest runs
 * that are nobody's best go first.
 */
export function addRun(runs: RunRecord[], run: RunRecord): RunRecord[] {
  const added = { ...run, name: cleanName(run.name) };
  const all = [...runs, added];
  if (all.length <= MAX_RUNS) return all;
  const keep = new Set<RunRecord>([added]);
  const best = new Map<string, RunRecord>();
  for (const r of all) {
    const b = best.get(key(r.name));
    if (!b || compareRuns(r, b) < 0) best.set(key(r.name), r);
  }
  for (const r of best.values()) keep.add(r);
  const others = all.filter((r) => !keep.has(r)).sort((a, b) => b.date - a.date);
  for (const r of others) {
    if (keep.size >= MAX_RUNS) break;
    keep.add(r);
  }
  return all.filter((r) => keep.has(r));
}

/** The standing of one name, if it has played. */
export function standingOf(board: Standing[], name: string): Standing | undefined {
  const k = key(name);
  return board.find((s) => key(s.name) === k);
}

/** Rows to show: the top `limit`, plus the given name's row below them if it ranks lower. */
export function boardRows(board: Standing[], name: string, limit: number): (Standing | 'gap')[] {
  const rows: (Standing | 'gap')[] = board.slice(0, limit);
  const mine = standingOf(board, name);
  if (mine && mine.rank > limit) {
    if (mine.rank > limit + 1) rows.push('gap');
    rows.push(mine);
  }
  return rows;
}

/** Stored runs, tolerating anything malformed. */
export function parseRuns(raw: unknown): RunRecord[] {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { runs?: unknown }).runs)) return [];
  return ((raw as { runs: unknown[] }).runs).flatMap((r) => {
    if (!r || typeof r !== 'object') return [];
    const o = r as Record<string, unknown>;
    const levels = Number(o.levels);
    const time = Number(o.time);
    const date = Number(o.date);
    if (!Number.isFinite(levels) || !Number.isFinite(time) || levels < 0 || time < 0) return [];
    return [{ name: cleanName(String(o.name ?? '')), levels: Math.floor(levels), time, date: Number.isFinite(date) ? date : 0 }];
  });
}

export const fmtTime = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};
