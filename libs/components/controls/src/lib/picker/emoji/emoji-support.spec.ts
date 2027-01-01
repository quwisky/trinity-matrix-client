import { describe, expect, it } from 'vitest';
import { drawsEmoji, unsupportedVersions } from './emoji-support';

describe('unsupportedVersions', () => {
  it('leaves out versions this system cannot draw', () => {
    const samples = new Map([
      [17, 'b'],
      [16, 'a'],
      [18, 'c'],
    ]);

    const unsupported = (drawn: (char: string) => boolean) =>
      [...unsupportedVersions(samples, drawn)].sort();

    expect(unsupported((c) => c !== 'c')).toEqual([18]);
    expect(unsupported((c) => c !== 'a')).toEqual([16]);
    expect(unsupported((c) => c === '😀')).toEqual([16, 17, 18]);
    expect(unsupported(() => true)).toEqual([]);
    // Canvas blocked: hide nothing.
    expect(unsupported(() => false)).toEqual([]);
  });
});

describe('drawsEmoji', () => {
  it('cannot tell without a canvas', () => {
    expect(drawsEmoji('😀')).toBe(false);
  });
});
