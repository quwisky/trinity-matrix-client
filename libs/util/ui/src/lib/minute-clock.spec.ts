import { Component, DestroyRef, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TIMERS_AND_DATE } from '@trinity/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { minuteClock } from './minute-clock';

@Component({ selector: 'trn-minute-clock-host', template: '' })
class MinuteClockHostComponent {
  readonly now = minuteClock(inject(DestroyRef));
}

describe('minuteClock', () => {
  beforeEach(() => {
    vi.useFakeTimers(TIMERS_AND_DATE);
    vi.setSystemTime(new Date('2026-01-15T01:05:20Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('moves when the minute turns, and stops with its owner', () => {
    const fixture = TestBed.createComponent(MinuteClockHostComponent);
    const time = () => new Date(fixture.componentInstance.now()).toISOString();
    expect(time()).toBe('2026-01-15T01:05:20.000Z');

    vi.advanceTimersByTime(39_999);
    expect(time()).toBe('2026-01-15T01:05:20.000Z');
    vi.advanceTimersByTime(1);
    expect(time()).toBe('2026-01-15T01:06:00.000Z');
    vi.advanceTimersByTime(60_000);
    expect(time()).toBe('2026-01-15T01:07:00.000Z');

    fixture.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});
