import {
  EnvironmentInjector,
  createEnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  IdentityService,
  type OwnTimeZone,
} from '@trinity/data-access/identity';
import { TIMERS_AND_DATE } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { type Observable, Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OwnTimeZoneState } from './own-time-zone-state';

const sharing = (timeZone: string | null): Observable<OwnTimeZone> =>
  of({ timeZone, hasUnreadableValue: false });

function setup(
  options: {
    isSupported?: Observable<boolean>;
    shared?: Observable<OwnTimeZone>;
    canChange?: Observable<boolean>;
  } = {},
) {
  const supportsTimeZone = vi.fn(() => options.isSupported ?? of(true));
  const lookupOwnTimeZone = vi.fn(() => options.shared ?? sharing(null));
  const activeUserId = signal<string | null>('@alice:hs');
  TestBed.configureTestingModule({
    providers: [
      MockProvider(IdentityService, {
        activeUserId: activeUserId.asReadonly(),
        supportsTimeZone,
        lookupOwnTimeZone,
        canChangeTimeZone: () => options.canChange ?? of(true),
      }),
    ],
  });
  const page = createEnvironmentInjector(
    [OwnTimeZoneState],
    TestBed.inject(EnvironmentInjector),
  );
  return {
    state: page.get(OwnTimeZoneState),
    closePage: () => page.destroy(),
    activeUserId,
    supportsTimeZone,
    lookupOwnTimeZone,
  };
}

describe('OwnTimeZoneState', () => {
  it('is hidden and reads nothing on a server without profile fields', () => {
    const { state, lookupOwnTimeZone } = setup({ isSupported: of(false) });

    expect(state.view()).toEqual({ kind: 'hidden' });
    expect(state.loading()).toBe(false);
    expect(lookupOwnTimeZone).not.toHaveBeenCalled();
  });

  it('stays hidden until the zone and the server rule are known', () => {
    const shared = new Subject<OwnTimeZone>();
    const canChange = new Subject<boolean>();
    const { state } = setup({ shared, canChange });

    shared.next({ timeZone: 'Asia/Tokyo', hasUnreadableValue: false });
    shared.complete();
    expect(state.view()).toEqual({ kind: 'hidden' });
    expect(state.loading()).toBe(true);

    canChange.next(false);
    canChange.complete();
    expect(state.view()).toEqual({
      kind: 'loaded',
      timeZone: 'Asia/Tokyo',
      hasUnreadableValue: false,
      canChange: false,
    });
    expect(state.loading()).toBe(false);
  });

  it('stays hidden when the server cannot say whether it has profile fields', () => {
    const { state } = setup({
      isSupported: throwError(() => new Error('offline')),
    });

    expect(state.view()).toEqual({ kind: 'hidden' });
    expect(state.loading()).toBe(false);
  });

  it('is failed after a failed read, and loads again', () => {
    const { state, lookupOwnTimeZone } = setup({
      shared: throwError(() => new Error('offline')),
    });
    expect(state.view()).toEqual({ kind: 'failed' });
    expect(state.loading()).toBe(false);

    const secondRead = new Subject<OwnTimeZone>();
    lookupOwnTimeZone.mockReturnValue(secondRead);
    state.load();
    expect(state.view()).toEqual({ kind: 'failed' });
    expect(state.loading()).toBe(true);

    secondRead.next({ timeZone: 'Asia/Tokyo', hasUnreadableValue: false });
    secondRead.complete();
    expect(state.view()).toMatchObject({
      kind: 'loaded',
      timeZone: 'Asia/Tokyo',
    });
  });

  it('stays failed when loading again fails before the read', () => {
    const { state, supportsTimeZone } = setup({
      shared: throwError(() => new Error('offline')),
    });
    supportsTimeZone.mockReturnValue(throwError(() => new Error('offline')));

    state.load();

    expect(state.view()).toEqual({ kind: 'failed' });
    expect(state.loading()).toBe(false);
  });

  it('does not start a second read while one is running', () => {
    const { state, lookupOwnTimeZone } = setup({
      shared: new Subject<OwnTimeZone>(),
    });

    state.load();

    expect(lookupOwnTimeZone).toHaveBeenCalledTimes(1);
  });

  it('keeps the saved zone from apply', () => {
    const { state } = setup({ canChange: of(false) });

    state.apply({ timeZone: 'Asia/Tokyo', hasUnreadableValue: false });

    expect(state.view()).toEqual({
      kind: 'loaded',
      timeZone: 'Asia/Tokyo',
      hasUnreadableValue: false,
      canChange: false,
    });
  });

  it('hides the zone of an account that is no longer active', () => {
    const { state, activeUserId, lookupOwnTimeZone } = setup({
      shared: sharing('Asia/Tokyo'),
    });

    activeUserId.set('@bob:hs');
    expect(state.view()).toEqual({ kind: 'hidden' });
    expect(state.differingDeviceZone()).toBeNull();

    lookupOwnTimeZone.mockReturnValue(sharing('Asia/Kolkata'));
    state.load();
    expect(state.view()).toMatchObject({ timeZone: 'Asia/Kolkata' });
  });

  it('gives up a read for one account when it loads another', () => {
    const forAlice = new Subject<OwnTimeZone>();
    const { state, activeUserId, lookupOwnTimeZone } = setup({
      shared: forAlice,
    });

    activeUserId.set('@bob:hs');
    lookupOwnTimeZone.mockReturnValue(sharing(null));
    state.load();

    expect(forAlice.observed).toBe(false);
    expect(state.view()).toMatchObject({ kind: 'loaded', timeZone: null });
    expect(state.loading()).toBe(false);
  });

  it('ends a pending read when the page closes', () => {
    const read = new Subject<OwnTimeZone>();
    const { closePage } = setup({ shared: read });
    expect(read.observed).toBe(true);

    closePage();

    expect(read.observed).toBe(false);
  });

  describe('names the device zone only while the clocks differ', () => {
    beforeEach(() => {
      vi.useFakeTimers(TIMERS_AND_DATE);
      vi.setSystemTime(new Date('2026-01-15T12:00:00Z'));
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    const differingZone = (deviceZone: string, sharedZone: string | null) => {
      const real = Intl.DateTimeFormat.prototype.resolvedOptions;
      vi.spyOn(
        Intl.DateTimeFormat.prototype,
        'resolvedOptions',
      ).mockImplementation(function (this: Intl.DateTimeFormat) {
        return { ...real.call(this), timeZone: deviceZone };
      });
      return setup({ shared: sharing(sharedZone) }).state.differingDeviceZone();
    };

    it('names it for a zone with another time', () => {
      expect(differingZone('America/New_York', 'Asia/Tokyo')).toBe(
        'America/New York',
      );
    });

    it('is null for the same zone, and when none is shared', () => {
      expect(differingZone('Asia/Tokyo', 'Asia/Tokyo')).toBeNull();
      TestBed.resetTestingModule();
      expect(differingZone('Asia/Tokyo', null)).toBeNull();
    });

    it('is null for an alias of the same zone', () => {
      expect(differingZone('Asia/Kolkata', 'Asia/Calcutta')).toBeNull();
    });

    it('names it for a zone that only matches until the clocks change', () => {
      // Budapest and Lagos are both UTC+1 in January; Budapest is UTC+2 in July.
      expect(differingZone('Europe/Budapest', 'Africa/Lagos')).toBe(
        'Europe/Budapest',
      );
    });
  });
});
