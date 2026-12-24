import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable, Subject, of, throwError } from 'rxjs';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, TIMERS_AND_DATE } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IdentityService,
  type OwnTimeZone,
} from '@trinity/data-access/identity';
import { ProfileTimeZoneComponent } from './profile-time-zone.component';

const DEVICE_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** A real zone that is never the test runner's own. */
const OTHER_ZONE =
  DEVICE_ZONE === 'Pacific/Auckland' ? 'Asia/Tokyo' : 'Pacific/Auckland';

const sharing = (timeZone: string | null): Observable<OwnTimeZone> =>
  of({ timeZone, hasUnreadableValue: false });

async function renderSetting(
  options: {
    isSupported?: boolean;
    shared?: Observable<OwnTimeZone>;
    canChange?: boolean;
  } = {},
) {
  const result = await render(ProfileTimeZoneComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(IdentityService, {
        activeUserId: signal('@me:hs').asReadonly(),
        supportsTimeZone: () => of(options.isSupported ?? true),
        lookupOwnTimeZone: vi.fn(() => options.shared ?? sharing(null)),
        canChangeTimeZone: () => of(options.canChange ?? true),
        shareTimeZone: vi.fn((timeZone: string) => sharing(timeZone)),
        stopSharingTimeZone: vi.fn(() => sharing(null)),
      }),
    ],
  });
  const find = (id: string) =>
    result.container.querySelector<HTMLElement>(`[data-testid=${id}]`);
  const isChosen = (id: string) => find(id)?.dataset['state'] === 'selected';
  const choose = (id: string) => {
    find(id)?.querySelector('input')?.click();
    result.fixture.detectChanges();
  };
  const save = () => {
    find('time-zone-save')?.click();
    result.fixture.detectChanges();
  };
  const identity = TestBed.inject(IdentityService);
  return { ...result, find, isChosen, choose, save, identity };
}

describe('ProfileTimeZoneComponent', () => {
  it('is hidden on a homeserver without profile fields, and reads nothing', async () => {
    const { find, identity } = await renderSetting({ isSupported: false });

    expect(find('profile-time-zone')).toBeNull();
    expect(identity.lookupOwnTimeZone).not.toHaveBeenCalled();
  });

  it('shows the shared zone without controls when the server forbids changes', async () => {
    const { find } = await renderSetting({
      shared: sharing(OTHER_ZONE),
      canChange: false,
    });

    expect(find('time-zone-shared')?.textContent).toContain(
      OTHER_ZONE.replaceAll('_', ' '),
    );
    expect(find('time-zone-read-only')?.textContent).toContain(
      'Your server doesn’t let you change your time zone.',
    );
    expect(find('time-zone-none')).toBeNull();
    expect(find('time-zone-save')).toBeNull();
    expect(find('time-zone-use-device')).toBeNull();
  });

  it('says so when the server forbids sharing and nothing is shared', async () => {
    const { find } = await renderSetting({ canChange: false });

    expect(find('time-zone-read-only')).not.toBeNull();
    expect(find('time-zone-shared')).toBeNull();
    expect(find('time-zone-save')).toBeNull();
  });

  it('keeps the unreadable-value warning when the server forbids changes', async () => {
    const { find } = await renderSetting({
      shared: of({ timeZone: null, hasUnreadableValue: true }),
      canChange: false,
    });

    expect(find('time-zone-unreadable')?.textContent).toContain(
      'other people can still see it.',
    );
    expect(find('time-zone-unreadable')?.textContent).not.toContain('Save');
    expect(find('time-zone-read-only')).not.toBeNull();
  });

  it('offers no control until the server rule and the shared zone are known', async () => {
    const { find } = await renderSetting({
      shared: new Subject<OwnTimeZone>(),
    });

    expect(find('profile-time-zone')).not.toBeNull();
    expect(find('time-zone-none')).toBeNull();
    expect(find('time-zone-save')).toBeNull();
    expect(find('time-zone-read-only')).toBeNull();
  });

  it('shows the zone still public when the server kept one after "Don\'t share"', async () => {
    const { find, choose, save, isChosen, identity } = await renderSetting({
      shared: sharing(DEVICE_ZONE),
    });
    vi.mocked(identity.stopSharingTimeZone).mockReturnValue(
      sharing(OTHER_ZONE),
    );

    choose('time-zone-none');
    save();

    expect(find('time-zone-error')?.textContent).toContain(
      'Your profile still shows a time zone your server doesn’t let you change.',
    );
    expect(isChosen('time-zone-specific')).toBe(true);
  });

  it('drops the removal instruction once the server kept a value it cannot read', async () => {
    const { find, choose, save, identity } = await renderSetting({
      shared: of({ timeZone: null, hasUnreadableValue: true }),
    });
    expect(find('time-zone-unreadable')?.textContent).toContain('Save');
    vi.mocked(identity.stopSharingTimeZone).mockReturnValue(
      of({ timeZone: null, hasUnreadableValue: true }),
    );

    choose('time-zone-device');
    choose('time-zone-none');
    save();

    expect(find('time-zone-error')).not.toBeNull();
    expect(find('time-zone-unreadable')?.textContent).not.toContain('Save');
  });

  it('explains a failed read and reads again on Try again', async () => {
    let attempt = 0;
    const { find, fixture, isChosen } = await renderSetting({
      shared: new Observable<OwnTimeZone>((subscriber) => {
        attempt += 1;
        if (attempt === 1) {
          subscriber.error(new Error('offline'));
        } else {
          subscriber.next({ timeZone: DEVICE_ZONE, hasUnreadableValue: false });
          subscriber.complete();
        }
      }),
    });

    expect(find('profile-time-zone')).not.toBeNull();
    expect(find('time-zone-load-failed')).not.toBeNull();
    expect(find('time-zone-save')).toBeNull(); // no choice is offered as if it were known

    find('time-zone-retry')?.click();
    fixture.detectChanges();

    expect(find('time-zone-load-failed')).toBeNull();
    expect(isChosen('time-zone-device')).toBe(true);
  });

  it('lets a value this app cannot read be removed', async () => {
    const { find, save, isChosen, container, identity } = await renderSetting({
      shared: of({ timeZone: null, hasUnreadableValue: true }),
    });

    expect(isChosen('time-zone-none')).toBe(true);
    expect(find('time-zone-unreadable')).not.toBeNull();
    expect(container.textContent).toContain("can't read");
    expect(find('time-zone-save')).toBeEnabled();

    save();

    expect(identity.stopSharingTimeZone).toHaveBeenCalledTimes(1);
    expect(find('time-zone-unreadable')).toBeNull();
    expect(find('time-zone-save')).toBeDisabled();
  });

  it('shares nothing by default and says the value is public', async () => {
    const { find, isChosen, container, identity } = await renderSetting();

    expect(isChosen('time-zone-none')).toBe(true);
    expect(container.textContent).toContain('Anyone on Matrix can read it');
    expect(find('time-zone-save')).toBeDisabled();
    expect(identity.shareTimeZone).not.toHaveBeenCalled();
  });

  it("shares this device's zone only once Save is pressed", async () => {
    const { choose, save, isChosen, identity } = await renderSetting();

    choose('time-zone-device');
    expect(identity.shareTimeZone).not.toHaveBeenCalled();
    save();

    expect(identity.shareTimeZone).toHaveBeenCalledWith(DEVICE_ZONE);
    expect(isChosen('time-zone-device')).toBe(true);
  });

  it('shares a zone picked from the list', async () => {
    const { choose, save, find, fixture, identity } = await renderSetting();

    choose('time-zone-specific');
    expect(find('time-zone-select')).not.toBeNull();
    expect(find('time-zone-save')).toBeDisabled(); // no zone picked yet
    fixture.componentInstance.onSpecificChange(OTHER_ZONE);
    fixture.detectChanges();
    save();

    expect(identity.shareTimeZone).toHaveBeenCalledWith(OTHER_ZONE);
  });

  it('deletes the shared zone when "Don\'t share" is saved', async () => {
    const { choose, save, isChosen, identity } = await renderSetting({
      shared: sharing(DEVICE_ZONE),
    });
    expect(isChosen('time-zone-device')).toBe(true);

    choose('time-zone-none');
    save();

    expect(identity.stopSharingTimeZone).toHaveBeenCalledTimes(1);
    expect(isChosen('time-zone-none')).toBe(true);
  });

  it('offers to update, without writing, when the device has moved zones', async () => {
    const { find, isChosen, identity } = await renderSetting({
      shared: sharing(OTHER_ZONE),
    });

    expect(isChosen('time-zone-specific')).toBe(true);
    expect(find('time-zone-outdated')).not.toBeNull();
    expect(identity.shareTimeZone).not.toHaveBeenCalled();

    find('time-zone-use-device')?.click();

    expect(identity.shareTimeZone).toHaveBeenCalledWith(DEVICE_ZONE);
  });

  it('keeps the previous choice shared and shows an error when saving fails', async () => {
    const { choose, save, find, identity } = await renderSetting();
    vi.mocked(identity.shareTimeZone).mockReturnValue(
      throwError(() => new Error('nope')),
    );

    choose('time-zone-device');
    save();

    expect(find('time-zone-error')).not.toBeNull();
    expect(find('time-zone-save')).toBeEnabled();
    expect(find('time-zone-outdated')).toBeNull();
  });

  describe('when the shared zone is spelled differently from the device zone', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    const renderOnDevice = (deviceZone: string, sharedZone: string) => {
      vi.useFakeTimers(TIMERS_AND_DATE);
      vi.setSystemTime(new Date('2026-01-15T12:00:00Z'));
      const real = Intl.DateTimeFormat.prototype.resolvedOptions;
      vi.spyOn(
        Intl.DateTimeFormat.prototype,
        'resolvedOptions',
      ).mockImplementation(function (this: Intl.DateTimeFormat) {
        return { ...real.call(this), timeZone: deviceZone };
      });
      return renderSetting({ shared: sharing(sharedZone) });
    };

    it('shows no hint for an alias of the same zone', async () => {
      const { find } = await renderOnDevice('Asia/Kolkata', 'Asia/Calcutta');

      expect(find('time-zone-outdated')).toBeNull();
    });

    it('shows the hint for a zone that only matches until the clocks change', async () => {
      // Budapest and Lagos are both UTC+1 in January; Budapest is UTC+2 in July.
      const { find } = await renderOnDevice('Europe/Budapest', 'Africa/Lagos');

      expect(find('time-zone-outdated')).not.toBeNull();
    });
  });

  it('ends a pending read when the setting is torn down', async () => {
    const read = new Subject<OwnTimeZone>();
    const { fixture } = await renderSetting({ shared: read });
    expect(read.observed).toBe(true);

    fixture.destroy();

    expect(read.observed).toBe(false);
  });

  it('ends a pending save when the setting is torn down', async () => {
    const write = new Subject<OwnTimeZone>();
    const { fixture, choose, save, identity } = await renderSetting();
    vi.mocked(identity.shareTimeZone).mockReturnValue(write);
    choose('time-zone-device');
    save();
    expect(write.observed).toBe(true);

    fixture.destroy();

    expect(write.observed).toBe(false);
  });
});
