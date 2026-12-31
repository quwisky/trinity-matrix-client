import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnDialogRef, TrnToastService } from '@trinity/components/overlay';
import {
  IdentityService,
  type OwnTimeZone,
} from '@trinity/data-access/identity';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { type Observable, Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { OwnTimeZoneState } from './own-time-zone-state';
import { TimeZoneSheetComponent } from './time-zone-sheet.component';

const DEVICE_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** A real zone that is never the test runner's own. */
const OTHER_ZONE =
  DEVICE_ZONE === 'Pacific/Auckland' ? 'Asia/Tokyo' : 'Pacific/Auckland';

const sharing = (timeZone: string | null): Observable<OwnTimeZone> =>
  of({ timeZone, hasUnreadableValue: false });
const sharingUnreadable = (): Observable<OwnTimeZone> =>
  of({ timeZone: null, hasUnreadableValue: true });

async function renderSheet(
  options: {
    shared?: Observable<OwnTimeZone>;
    canChange?: boolean;
    presentation?: 'dialog' | 'sheet';
  } = {},
) {
  const close = vi.fn();
  const showToast = vi.fn();
  const result = await render(TimeZoneSheetComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      OwnTimeZoneState,
      MockProvider(TrnDialogRef, {
        close,
        titleId: 'title',
        presentation: options.presentation ?? 'dialog',
      }),
      MockProvider(TrnToastService, { show: showToast }),
      MockProvider(IdentityService, {
        activeUserId: signal('@me:hs').asReadonly(),
        supportsTimeZone: () => of(true),
        lookupOwnTimeZone: vi.fn(() => options.shared ?? sharing(null)),
        canChangeTimeZone: () => of(options.canChange ?? true),
        shareTimeZone: vi.fn((timeZone: string) => sharing(timeZone)),
        stopSharingTimeZone: vi.fn(() => sharing(null)),
      }),
    ],
  });
  const find = (id: string) =>
    result.container.querySelector<HTMLElement>(`[data-testid=${id}]`);
  const click = (id: string) => {
    find(id)?.click();
    result.fixture.detectChanges();
  };
  const pickZone = async (zone: string) => {
    // jsdom has no scrollIntoView, which Brain calls when an option becomes active.
    Element.prototype.scrollIntoView = vi.fn();
    screen.getByRole('combobox', { name: 'Time zone to share' }).click();
    result.fixture.detectChanges();
    const name = zone.replaceAll('_', ' ');
    (await screen.findByRole('option', { name })).click();
    result.fixture.detectChanges();
  };
  return {
    ...result,
    find,
    click,
    pickZone,
    isChosen: (id: string) => find(id)?.dataset['state'] === 'selected',
    save: () => click('time-zone-save'),
    identity: TestBed.inject(IdentityService),
    state: TestBed.inject(OwnTimeZoneState),
    close,
    showToast,
  };
}

describe('TimeZoneSheetComponent', () => {
  it('shares nothing by default and says the value is public', async () => {
    const { find, isChosen, container, identity } = await renderSheet();

    expect(isChosen('time-zone-none')).toBe(true);
    expect(container).toHaveTextContent('Anyone on Matrix can read it');
    expect(find('time-zone-save')).toBeDisabled();
    expect(identity.shareTimeZone).not.toHaveBeenCalled();
  });

  it('names the choices and keeps Save in the footer', async () => {
    const { find } = await renderSheet();

    expect(
      screen.getByRole('radiogroup', { name: 'Time zone' }),
    ).toBeInTheDocument();
    expect(find('dialog-footer')).toContainElement(find('time-zone-save'));
  });

  it("shares this device's zone only once Save is pressed", async () => {
    const { click, save, identity, state, close } = await renderSheet();

    click('time-zone-device');
    expect(identity.shareTimeZone).not.toHaveBeenCalled();
    save();

    expect(identity.shareTimeZone).toHaveBeenCalledExactlyOnceWith(DEVICE_ZONE);
    expect(state.view()).toMatchObject({ timeZone: DEVICE_ZONE });
    expect(close).toHaveBeenCalledOnce();
  });

  it('shares a zone picked from the list', async () => {
    const { click, pickZone, save, find, identity, close } =
      await renderSheet();

    click('time-zone-specific');
    expect(find('time-zone-save')).toBeDisabled(); // no zone picked yet
    await pickZone(OTHER_ZONE);
    save();

    expect(identity.shareTimeZone).toHaveBeenCalledExactlyOnceWith(OTHER_ZONE);
    expect(close).toHaveBeenCalledOnce();
  });

  it('deletes the shared zone when "Don\'t share" is saved', async () => {
    const { click, save, isChosen, identity, state, close } = await renderSheet(
      { shared: sharing(DEVICE_ZONE) },
    );
    expect(isChosen('time-zone-device')).toBe(true);

    click('time-zone-none');
    save();

    expect(identity.stopSharingTimeZone).toHaveBeenCalledOnce();
    expect(state.view()).toMatchObject({ timeZone: null });
    expect(close).toHaveBeenCalledOnce();
  });

  it('shows progress and locks the choices while saving', async () => {
    const { click, save, find, identity } = await renderSheet();
    vi.mocked(identity.shareTimeZone).mockReturnValue(new Subject());

    click('time-zone-device');
    save();

    expect(find('time-zone-save')).toHaveAttribute('aria-busy', 'true');
    expect(find('time-zone-save')?.querySelector('trn-spinner')).not.toBeNull();
    expect(find('time-zone-none')?.querySelector('input')).toBeDisabled();
  });

  it('shows the zone still public when the server kept one after "Don\'t share"', async () => {
    const { find, click, save, isChosen, identity, close } = await renderSheet({
      shared: sharing(DEVICE_ZONE),
    });
    vi.mocked(identity.stopSharingTimeZone).mockReturnValue(
      sharing(OTHER_ZONE),
    );

    click('time-zone-none');
    save();

    expect(find('time-zone-error')).toHaveTextContent(
      'Your profile still shows a time zone your server doesn’t let you change.',
    );
    expect(isChosen('time-zone-specific')).toBe(true);
    expect(find('time-zone-select')).toHaveTextContent(
      OTHER_ZONE.replaceAll('_', ' '),
    );
    expect(close).not.toHaveBeenCalled();
  });

  it('selects the saved choice again when the server kept the same zone', async () => {
    const { click, save, isChosen, identity } = await renderSheet({
      shared: sharing(DEVICE_ZONE),
    });
    vi.mocked(identity.stopSharingTimeZone).mockReturnValue(
      sharing(DEVICE_ZONE),
    );

    click('time-zone-none');
    save();

    expect(isChosen('time-zone-device')).toBe(true);
  });

  it('selects the saved zone in the list again when the server kept it', async () => {
    const { find, pickZone, save, identity } = await renderSheet({
      shared: sharing(OTHER_ZONE),
    });
    vi.mocked(identity.shareTimeZone).mockReturnValue(sharing(OTHER_ZONE));

    await pickZone('Africa/Lagos');
    save();

    expect(identity.shareTimeZone).toHaveBeenCalledWith('Africa/Lagos');
    expect(find('time-zone-error')).not.toBeNull();
    expect(find('time-zone-select')).toHaveTextContent(
      OTHER_ZONE.replaceAll('_', ' '),
    );
  });

  it('keeps the choice and shows an error when saving fails', async () => {
    const { click, save, find, isChosen, identity, close } =
      await renderSheet();
    vi.mocked(identity.shareTimeZone).mockReturnValue(
      throwError(() => new Error('nope')),
    );

    click('time-zone-device');
    save();

    expect(find('time-zone-error')).toHaveTextContent('nope');
    expect(isChosen('time-zone-device')).toBe(true);
    expect(find('time-zone-save')).toBeEnabled();
    expect(close).not.toHaveBeenCalled();
  });

  it('keeps what was saved after the sheet was closed while saving', async () => {
    const write = new Subject<OwnTimeZone>();
    const { click, save, fixture, identity, state, showToast } =
      await renderSheet();
    vi.mocked(identity.shareTimeZone).mockReturnValue(write);

    click('time-zone-device');
    save();
    fixture.destroy();
    write.next({ timeZone: DEVICE_ZONE, hasUnreadableValue: false });
    write.complete();

    expect(state.view()).toMatchObject({ timeZone: DEVICE_ZONE });
    expect(showToast).not.toHaveBeenCalled();
  });

  it('lets a value this app cannot read be removed', async () => {
    const { find, save, isChosen, identity, close } = await renderSheet({
      shared: sharingUnreadable(),
    });

    expect(isChosen('time-zone-none')).toBe(true);
    expect(find('time-zone-unreadable')).toHaveTextContent("can't read");
    expect(find('time-zone-save')).toBeEnabled();

    save();

    expect(identity.stopSharingTimeZone).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it('drops the removal instruction once the server kept a value it cannot read', async () => {
    const { find, save, identity, close } = await renderSheet({
      shared: sharingUnreadable(),
    });
    expect(find('time-zone-unreadable')).toHaveTextContent('Save');
    vi.mocked(identity.stopSharingTimeZone).mockReturnValue(
      sharingUnreadable(),
    );

    save();

    expect(find('time-zone-error')).not.toBeNull();
    expect(find('time-zone-unreadable')).not.toHaveTextContent('Save');
    expect(close).not.toHaveBeenCalled();
  });

  it('shows the shared zone without controls when the server forbids changes', async () => {
    const { find } = await renderSheet({
      shared: sharing(OTHER_ZONE),
      canChange: false,
    });

    expect(find('time-zone-shared')).toHaveTextContent(
      OTHER_ZONE.replaceAll('_', ' '),
    );
    expect(find('time-zone-read-only')).toHaveTextContent(
      'Your server doesn’t let you change your time zone.',
    );
    expect(find('time-zone-none')).toBeNull();
    expect(find('time-zone-save')).toBeNull();
  });

  it('offers Cancel in a sheet, and Close when there is nothing to save', async () => {
    const editable = await renderSheet({ presentation: 'sheet' });
    expect(editable.find('dialog-close')).toHaveTextContent('Cancel');

    TestBed.resetTestingModule();
    const locked = await renderSheet({
      presentation: 'sheet',
      canChange: false,
    });
    expect(locked.find('dialog-close')).toHaveTextContent('Close');
  });

  it('says so when the server forbids sharing and nothing is shared', async () => {
    const { find } = await renderSheet({ canChange: false });

    expect(find('time-zone-read-only')).not.toBeNull();
    expect(find('time-zone-shared')).toBeNull();
    expect(find('time-zone-save')).toBeNull();
  });

  it('keeps the unreadable-value warning when the server forbids changes', async () => {
    const { find } = await renderSheet({
      shared: sharingUnreadable(),
      canChange: false,
    });

    expect(find('time-zone-unreadable')).toHaveTextContent(
      'other people can still see it.',
    );
    expect(find('time-zone-unreadable')).not.toHaveTextContent('Save');
    expect(find('time-zone-read-only')).not.toBeNull();
  });

  it('explains a failed read and reads again on Try again', async () => {
    const { find, click, isChosen, fixture, identity } = await renderSheet({
      shared: throwError(() => new Error('offline')),
    });
    expect(find('time-zone-load-failed')).toHaveAttribute('role', 'alert');
    expect(find('time-zone-none')).toBeNull();
    expect(find('time-zone-save')).toBeNull();

    const secondRead = new Subject<OwnTimeZone>();
    vi.mocked(identity.lookupOwnTimeZone).mockReturnValue(secondRead);
    click('time-zone-retry');
    expect(find('time-zone-retry')).toHaveAttribute('aria-busy', 'true');

    secondRead.next({ timeZone: OTHER_ZONE, hasUnreadableValue: false });
    secondRead.complete();
    fixture.detectChanges();

    expect(find('time-zone-load-failed')).toBeNull();
    expect(isChosen('time-zone-specific')).toBe(true);
    expect(find('time-zone-select')).toHaveTextContent(
      OTHER_ZONE.replaceAll('_', ' '),
    );
  });

  it.each([
    [
      'the current choice',
      true,
      () => screen.getByRole('radio', { checked: true }),
    ],
    ['the title', false, () => screen.getByRole('heading')],
  ])(
    'moves focus from Try again to %s once loaded',
    async (_target, canChange, target) => {
      const { find, click, identity } = await renderSheet({
        shared: throwError(() => new Error('offline')),
        canChange,
      });
      find('time-zone-retry')?.focus();
      vi.mocked(identity.lookupOwnTimeZone).mockReturnValue(
        sharing(DEVICE_ZONE),
      );

      click('time-zone-retry');

      expect(target()).toHaveFocus();
    },
  );
});
