import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError, type Observable } from 'rxjs';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { describe, expect, it, vi } from 'vitest';
import { IdentityService } from '@trinity/data-access/identity';
import { ProfileTimeZoneComponent } from './profile-time-zone.component';

const DEVICE_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** A real zone that is never the test runner's own. */
const OTHER_ZONE =
  DEVICE_ZONE === 'Pacific/Auckland' ? 'Asia/Tokyo' : 'Pacific/Auckland';

async function renderSetting(
  options: {
    isSupported?: boolean;
    shared?: Observable<string | null>;
  } = {},
) {
  const result = await render(ProfileTimeZoneComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(IdentityService, {
        activeUserId: signal('@me:hs').asReadonly(),
        supportsTimeZone: () => of(options.isSupported ?? true),
        lookupTimeZone: vi.fn(() => options.shared ?? of(null)),
        shareTimeZone: vi.fn(() => of(undefined)),
        stopSharingTimeZone: vi.fn(() => of(undefined)),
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
    expect(identity.lookupTimeZone).not.toHaveBeenCalled();
  });

  it('is hidden when the current value cannot be read', async () => {
    const { find } = await renderSetting({
      shared: throwError(() => new Error('offline')),
    });

    expect(find('profile-time-zone')).toBeNull();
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
      shared: of(DEVICE_ZONE),
    });
    expect(isChosen('time-zone-device')).toBe(true);

    choose('time-zone-none');
    save();

    expect(identity.stopSharingTimeZone).toHaveBeenCalledTimes(1);
    expect(isChosen('time-zone-none')).toBe(true);
  });

  it('offers to update, without writing, when the device has moved zones', async () => {
    const { find, isChosen, identity } = await renderSetting({
      shared: of(OTHER_ZONE),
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
});
