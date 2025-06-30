import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pickTake, takesOf } from '../src/systems/audio';

const files = readdirSync(new URL('../assets/audio/', import.meta.url))
  .filter((f) => f.endsWith('.mp3'))
  .map((f) => f.slice(0, -4));

describe('sound takes', () => {
  it('groups the takes of a sound, the reference take first', () => {
    expect(takesOf('growl_lurk', ['growl_lurk_3', 'growl_lurk', 'growl_lurker', 'growl_lurk_2', 'growl_search'])).toEqual(['growl_lurk', 'growl_lurk_2', 'growl_lurk_3']);
    expect(takesOf('hurt', ['hurt', 'heartbeat'])).toEqual(['hurt']);
  });

  it('every creature voice has several takes on disk', () => {
    for (const voice of ['roar_spot', 'roar_far', 'growl_ambush', 'growl_lurk', 'growl_search', 'growl_warn', 'bite', 'growl_feed']) {
      expect(takesOf(voice, files).length, voice).toBeGreaterThanOrEqual(2);
    }
  });

  it('never plays the same take twice in a row, and uses them all', () => {
    const takes = ['a', 'a_2', 'a_3', 'a_4'];
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let last: string | undefined;
    const used = new Set<string>();
    for (let i = 0; i < 400; i++) {
      const t = pickTake(takes, last, rnd);
      expect(t).not.toBe(last);
      used.add(t);
      last = t;
    }
    expect(used.size).toBe(4);
    expect(pickTake(['only'], 'only', rnd)).toBe('only');
  });
});
