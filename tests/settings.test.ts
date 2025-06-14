import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, migrateSettings, type Settings } from '../src/ui/ui';

describe('settings', () => {
  it('maps quality names from older saves onto the current levels', () => {
    const old = (quality: string) => migrateSettings({ ...DEFAULT_SETTINGS, quality } as unknown as Settings).quality;
    expect(old('high')).toBe('normal');
    expect(old('medium')).toBe('normal');
    expect(old('low')).toBe('low');
    expect(old('photoreal')).toBe('photoreal');
    expect(old('nonsense')).toBe('normal');
  });

  it('keeps only the offered frame rate limits', () => {
    const cap = (fpsCap: unknown) => migrateSettings({ ...DEFAULT_SETTINGS, fpsCap } as unknown as Settings).fpsCap;
    expect(cap(30)).toBe(30);
    expect(cap('0')).toBe(0);
    expect(cap(undefined)).toBe(60);
    expect(cap(144)).toBe(60);
  });
});
