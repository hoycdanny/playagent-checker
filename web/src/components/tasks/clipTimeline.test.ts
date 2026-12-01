import { describe, expect, test } from 'vitest';
import { clipCursorBefore, locateClip, mergeClips, type ClipSeg } from './clipTimeline.ts';

const seg = (t: number): ClipSeg => ({ name: `s${t}.mp4`, t, url: `https://x/${t}` });
const list = [seg(1_700_000_000_000), seg(1_700_000_002_400), seg(1_700_000_004_800)];

describe('clipTimeline', () => {
  test('cursor before t is a valid 13-digit segment name, never negative', () => {
    expect(clipCursorBefore(1_700_000_012_000)).toBe('s1700000002000.mp4');
    expect(clipCursorBefore(5_000)).toBe('s0000000000000.mp4');
    expect(clipCursorBefore(0)).toMatch(/^s\d{13}\.mp4$/);
  });

  test('locate: inside a segment, before the first, after the last, empty', () => {
    expect(locateClip(list, 1_700_000_003_000)).toEqual({ idx: 1, offsetSec: 0.6 });
    expect(locateClip(list, 1_700_000_002_400)).toEqual({ idx: 1, offsetSec: 0 });
    expect(locateClip(list, 1_600_000_000_000)).toEqual({ idx: 0, offsetSec: 0 });
    expect(locateClip(list, 1_700_000_006_000)).toEqual({ idx: 2, offsetSec: 1.2 });
    expect(locateClip([], 1)).toBeNull();
  });

  test('merge dedupes by name, keeps time order, newer url wins', () => {
    const fresh = { ...list[1]!, url: 'https://x/new' };
    const m = mergeClips([list[2]!, list[1]!], [fresh, list[0]!]);
    expect(m.map((s) => s.t)).toEqual(list.map((s) => s.t));
    expect(m[1]!.url).toBe('https://x/new');
  });
});
