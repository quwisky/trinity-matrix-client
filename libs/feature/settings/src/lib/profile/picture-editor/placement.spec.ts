import { describe, expect, it } from 'vitest';
import {
  CENTRED,
  clampPlacement,
  coverSize,
  cropOf,
  turnRight,
  type Placement,
} from './placement';

const WIDE = { width: 4000, height: 2000 };
const TINY = { width: 1, height: 1 };
const STRIP = { width: 4000, height: 50 };

describe('coverSize', () => {
  it('covers the circle with the short edge', () => {
    expect(coverSize(WIDE)).toEqual({ width: 2, height: 1 });
    expect(coverSize({ width: 2000, height: 4000 })).toEqual({
      width: 1,
      height: 2,
    });
    expect(coverSize(TINY)).toEqual({ width: 1, height: 1 });
    expect(coverSize(STRIP)).toEqual({ width: 80, height: 1 });
  });
});

describe('clampPlacement', () => {
  it('stops where the circle would show an empty corner', () => {
    expect(clampPlacement({ scale: 1, x: 9, y: 9, turns: 0 }, WIDE)).toEqual({
      scale: 1,
      x: 0.5,
      y: 0,
      turns: 0,
    });
    expect(clampPlacement({ scale: 2, x: -9, y: -9, turns: 0 }, WIDE)).toEqual({
      scale: 2,
      x: -1.5,
      y: -0.5,
      turns: 0,
    });
  });

  it('lets a turned picture move along its long side, now upright', () => {
    expect(clampPlacement({ scale: 1, x: 9, y: 9, turns: 1 }, WIDE)).toEqual({
      scale: 1,
      x: 0,
      y: 0.5,
      turns: 1,
    });
  });
});

describe('cropOf', () => {
  it('cuts the centre square by default', () => {
    expect(cropOf(CENTRED, WIDE)).toEqual({
      centreX: 2000,
      centreY: 1000,
      side: 2000,
      turns: 0,
    });
  });

  it('cuts the left end when the picture is pulled right', () => {
    expect(cropOf({ scale: 1, x: 0.5, y: 0, turns: 0 }, WIDE)).toEqual({
      centreX: 1000,
      centreY: 1000,
      side: 2000,
      turns: 0,
    });
  });

  it('keeps the same part in the circle after each turn', () => {
    let placement: Placement = { scale: 2, x: 1.2, y: -0.3, turns: 0 };
    const before = cropOf(placement, WIDE);
    for (const turns of [1, 2, 3, 0]) {
      placement = turnRight(placement);
      expect(clampPlacement(placement, WIDE)).toEqual(placement);
      const after = cropOf(placement, WIDE);
      expect(after.turns).toBe(turns);
      expect(after.centreX).toBeCloseTo(before.centreX);
      expect(after.centreY).toBeCloseTo(before.centreY);
    }
  });

  it('cuts the picture itself from a 1 × 1 picture, and part of it zoomed', () => {
    expect(cropOf(CENTRED, TINY)).toEqual({
      centreX: 0.5,
      centreY: 0.5,
      side: 1,
      turns: 0,
    });
    const corner = clampPlacement({ scale: 4, x: 9, y: 9, turns: 0 }, TINY);
    expect(cropOf(corner, TINY)).toEqual({
      centreX: 0.125,
      centreY: 0.125,
      side: 0.25,
      turns: 0,
    });
  });

  it('reaches both ends of a 4000 × 50 picture and never past them', () => {
    const leftEnd = clampPlacement({ scale: 1, x: 99, y: 9, turns: 0 }, STRIP);
    expect(cropOf(leftEnd, STRIP)).toEqual({
      centreX: 25,
      centreY: 25,
      side: 50,
      turns: 0,
    });
    // Turned right, the left end is on top, so pushing the picture up shows the right one.
    const rightEnd = clampPlacement(
      { scale: 1, x: 9, y: -99, turns: 1 },
      STRIP,
    );
    expect(cropOf(rightEnd, STRIP)).toEqual({
      centreX: 3975,
      centreY: 25,
      side: 50,
      turns: 1,
    });
  });
});
