import { describe, expect, it } from 'vitest';
import { drawsInColour, unsupportedFrom } from './emoji-support';

describe('unsupportedFrom', () => {
  it('leaves out versions this system cannot draw', () => {
    const samples = new Map([
      [17, 'b'],
      [16, 'a'],
      [18, 'c'],
    ]);

    expect(unsupportedFrom(samples, (c) => c !== 'c')).toBe(18);
    expect(unsupportedFrom(samples, (c) => c === '😀')).toBe(16);
    expect(unsupportedFrom(samples, () => true)).toBe(Infinity);
    // Canvas blocked: hide nothing.
    expect(unsupportedFrom(samples, () => false)).toBe(Infinity);
  });
});

describe('drawsInColour', () => {
  it('cannot tell without a canvas', () => {
    expect(drawsInColour('😀')).toBe(false);
  });
});
