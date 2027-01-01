import { describe, expect, it } from 'vitest';
import {
  MAX_SCALE,
  REST_VIEW,
  clampScale,
  wheelScale,
  zoomAbout,
} from './zoom-view';

describe('zoom view', () => {
  it('clamps zoom between rest and the maximum', () => {
    expect(clampScale(0.4)).toBe(1);
    expect(clampScale(9)).toBe(MAX_SCALE);
    expect(clampScale(2)).toBe(2);
  });

  it('keeps the point under the focal position fixed when zooming', () => {
    const focal = { x: 100, y: -60 };
    const next = zoomAbout(REST_VIEW, 2, focal);
    // The image point under the finger is (focal - translate) / scale, before and after.
    expect((focal.x - next.x) / next.scale).toBeCloseTo(focal.x);
    expect((focal.y - next.y) / next.scale).toBeCloseTo(focal.y);
  });

  it('zooms with the wheel within the limits, and a scroll back undoes it', () => {
    expect(wheelScale(1, -100)).toBeGreaterThan(1);
    expect(wheelScale(2, 100)).toBeLessThan(2);
    expect(wheelScale(1, 500)).toBe(1);
    expect(wheelScale(MAX_SCALE, -500)).toBe(MAX_SCALE);
    expect(wheelScale(wheelScale(2, -50), 50)).toBeCloseTo(2);
  });
});
