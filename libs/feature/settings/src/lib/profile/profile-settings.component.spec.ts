import { computed, signal, type Injector, type Type } from '@angular/core';
import { By } from '@angular/platform-browser';
import { AvatarComponent } from '@trinity/components/generic-content';
import {
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  IdentityPresenceService,
  IdentityService,
  type IdentityProfile,
  type OwnTimeZone,
} from '@trinity/data-access/identity';
import {
  MediaPickerService,
  PrivacySettingsService,
} from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { type PresenceState } from '@trinity/util/matrix';
import { MockComponent, MockProvider } from 'ng-mocks';
import { type Observable, Subject, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChoiceSheetComponent } from '../shared/choice-sheet/choice-sheet.component';
import { NameSheetComponent } from './name-sheet/name-sheet.component';
import { OwnPresenceEditor } from './own-presence-editor';
import { PictureEditorComponent } from './picture-editor/picture-editor.component';
import {
  PictureSourceComponent,
  type PickedPicture,
} from './picture-source/picture-source.component';
import { ProfilePictureActions } from './profile-picture-actions';
import { ProfileSettingsComponent } from './profile-settings.component';
import { StatusSheetComponent } from './status-sheet/status-sheet.component';
import { OwnTimeZoneState } from './time-zone/own-time-zone-state';
import { TimeZoneSheetComponent } from './time-zone/time-zone-sheet.component';

const ALICE: IdentityProfile = {
  userId: '@alice:hs',
  displayName: 'Alice',
  avatarMxc: 'mxc://hs/alice',
};
const NAMELESS: IdentityProfile = {
  userId: '@alice:hs',
  displayName: '',
  avatarMxc: null,
};
const BOB: IdentityProfile = {
  userId: '@bob:hs',
  displayName: 'Bob',
  avatarMxc: null,
};
const DEVICE_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Always keeps another clock than the test runner. */
const OTHER_ZONE =
  DEVICE_ZONE === 'Pacific/Auckland' ? 'Asia/Tokyo' : 'Pacific/Auckland';
const sharing = (timeZone: string | null): Observable<OwnTimeZone> =>
  of({ timeZone, hasUnreadableValue: false });
const TAKE = { text: 'Take a photo', testId: 'picture-take' };
const CHOOSE = { text: 'Choose a picture', testId: 'picture-choose' };
const REMOVE = {
  text: 'Remove picture',
  testId: 'picture-remove',
  variant: 'danger',
};
const CANCEL = { text: 'Cancel', role: 'cancel' };
const PICKED: PickedPicture = {
  file: new File([new Uint8Array([1])], 'me.png', { type: 'image/png' }),
  from: 'file',
};

async function setup(
  options: {
    profile?: IdentityProfile;
    /** False until the test adds the profile to `profiles`. */
    hasProfile?: boolean;
    load?: () => Observable<IdentityProfile>;
    status?: string;
    supportsTimeZone?: boolean;
    timeZone?: Observable<OwnTimeZone>;
    presenceFailed?: boolean;
    canTakePhoto?: boolean;
    prefersSheet?: boolean;
  } = {},
) {
  const first = options.profile ?? ALICE;
  const activeUserId = signal<string | null>(first.userId);
  const profiles = signal(options.hasProfile === false ? [] : [first, BOB]);
  const load = vi.fn(options.load ?? (() => of(first)));
  const lookupOwnTimeZone = vi.fn(() => options.timeZone ?? sharing(null));
  const myPresence = signal<PresenceState>('online');
  const presenceWrite = new Subject<void>();
  const setOwnPresence = vi.fn(
    (_state: PresenceState, _status: string) => presenceWrite,
  );
  const pictureWrite = new Subject<void>();
  const setAvatar = vi.fn((_file: File) => pictureWrite.asObservable());
  const removeAvatar = vi.fn(() => pictureWrite.asObservable());
  const close = vi.fn();
  const sheetClosed = new Subject<unknown>();
  const open = vi.fn(
    (
      _sheet: Type<unknown>,
      _options?: {
        injector?: Injector;
        inputs?: Record<string, unknown>;
        kind?: string;
        autoFocus?: string;
      },
    ) => ({ close, closed: sheetClosed.asObservable() }),
  );
  const openActions = vi.fn(
    (
      _data: {
        header: string;
        buttons: { testId?: string; handler?: () => void }[];
      },
      _options: { anchor: HTMLElement },
    ) => ({ close }),
  );
  const showToast = vi.fn();
  const { fixture, container } = await render(ProfileSettingsComponent, {
    imports: [MockComponent(AvatarComponent)],
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrnSurfaceService, {
        open: open as unknown as TrnSurfaceService['open'],
        openActions: openActions as unknown as TrnSurfaceService['openActions'],
        prefersSheet: () => options.prefersSheet ?? false,
      }),
      MockProvider(MediaPickerService, {
        captureSupported: options.canTakePhoto ?? false,
      }),
      MockProvider(PrivacySettingsService),
      MockProvider(TrnToastService, { show: showToast }),
      MockProvider(IdentityService, {
        activeUserId: activeUserId.asReadonly(),
        profile: computed(
          () =>
            profiles().find(({ userId }) => userId === activeUserId()) ?? null,
        ),
        load,
        setAvatar,
        removeAvatar,
        supportsTimeZone: () => of(options.supportsTimeZone ?? true),
        lookupOwnTimeZone,
        canChangeTimeZone: () => of(true),
      }),
      MockProvider(IdentityPresenceService, {
        myPresence: myPresence.asReadonly(),
        myStatusMessage: signal(options.status ?? '').asReadonly(),
        presenceFailed: signal(options.presenceFailed ?? false).asReadonly(),
        setOwnPresence,
      }),
    ],
  });
  const source: PictureSourceComponent = fixture.debugElement.query(
    By.directive(PictureSourceComponent),
  ).componentInstance;
  const openChooser = vi
    .spyOn(source, 'choose')
    .mockImplementation(() => undefined);
  const takePhoto = vi
    .spyOn(source, 'takePhoto')
    .mockImplementation(() => undefined);
  const detectChanges = () => fixture.detectChanges();
  const click = (testId: string) => {
    fireEvent.click(screen.getByTestId(testId));
    detectChanges();
  };
  const chooseAction = (testId: string) => {
    click('profile-picture');
    const { buttons } = openActions.mock.lastCall![0];
    buttons.find((button) => button.testId === testId)?.handler?.();
    detectChanges();
  };
  const pick = (picture: PickedPicture) => {
    source.picked.emit(picture);
    detectChanges();
  };
  return {
    fixture,
    container,
    openChooser,
    takePhoto,
    detectChanges,
    click,
    activeUserId,
    profiles,
    load,
    lookupOwnTimeZone,
    presenceWrite,
    setOwnPresence,
    sheetClosed,
    pictureWrite,
    setAvatar,
    removeAvatar,
    close,
    open,
    openActions,
    showToast,
    pick,
    chooseAction,
  };
}

const row = (testId: string) => screen.getByTestId(testId);

describe('ProfileSettingsComponent', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows the saved values in its rows', async () => {
    await setup({ status: 'Back on Monday', timeZone: sharing(DEVICE_ZONE) });

    expect(row('profile-name')).toHaveAccessibleName('Display name Alice');
    expect(row('profile-time-zone')).toHaveAccessibleName(
      `Time zone ${DEVICE_ZONE.replaceAll('_', ' ')}`,
    );
    expect(row('profile-user-id')).toHaveAccessibleName(
      'User ID @alice:hs Copy',
    );
    expect(row('profile-availability')).toHaveAccessibleName(
      'Availability Online',
    );
    expect(row('profile-status-message')).toHaveAccessibleName(
      'Status message Back on Monday',
    );
  });

  it('says "Not set" and "Not shared" when there is nothing', async () => {
    await setup({ profile: NAMELESS });

    expect(row('profile-name')).toHaveTextContent('Not set');
    expect(row('profile-time-zone')).toHaveTextContent('Not shared');
    expect(row('profile-status-message')).toHaveTextContent('Not set');
  });

  it('shows the saved values on the card', async () => {
    await setup({ status: 'Back on Monday', timeZone: sharing('Asia/Tokyo') });

    expect(screen.getByTestId('profile-display-name')).toHaveTextContent(
      'Alice',
    );
    expect(screen.getByTestId('profile-local-time')).toHaveTextContent('GMT+9');
    expect(screen.getByTestId('profile-status')).toHaveTextContent(
      'Back on Monday',
    );
  });

  it.each([
    ['profile-name', NameSheetComponent],
    ['profile-time-zone', TimeZoneSheetComponent],
    ['profile-availability', ChoiceSheetComponent],
    ['profile-status-message', StatusSheetComponent],
  ])('opens the right sheet from %s', async (testId, sheet) => {
    const { click, open } = await setup();

    click(testId);

    expect(open).toHaveBeenCalledExactlyOnceWith(sheet, expect.anything());
    const injector = open.mock.lastCall![1]!.injector!;
    expect(injector.get(OwnPresenceEditor)).toBeInstanceOf(OwnPresenceEditor);
    expect(injector.get(OwnTimeZoneState)).toBeInstanceOf(OwnTimeZoneState);
  });

  it('gives the name sheet the saved name', async () => {
    const { click, open } = await setup();

    click('profile-name');

    expect(open.mock.lastCall![1]!.inputs).toEqual({ name: 'Alice' });
  });

  it.each([
    {
      when: 'a camera and no picture',
      options: { profile: NAMELESS, canTakePhoto: true },
      rows: [TAKE, CHOOSE, CANCEL],
    },
    {
      when: 'a camera and a picture',
      options: { canTakePhoto: true },
      rows: [TAKE, CHOOSE, REMOVE, CANCEL],
    },
    {
      when: 'a picture and no camera',
      options: {},
      rows: [CHOOSE, REMOVE, CANCEL],
    },
  ])('opens a menu with $when', async ({ options, rows }) => {
    const { click, openActions, openChooser } = await setup(options);

    click('profile-picture');

    expect(openActions).toHaveBeenCalledExactlyOnceWith(
      {
        header: 'Profile picture',
        buttons: rows.map((button) => expect.objectContaining(button)),
      },
      { anchor: row('profile-picture') },
    );
    expect(openChooser).not.toHaveBeenCalled();
  });

  it('opens the file chooser directly without a picture and a camera', async () => {
    const { click, openActions, openChooser } = await setup({
      profile: NAMELESS,
    });

    click('profile-picture');

    expect(openChooser).toHaveBeenCalledOnce();
    expect(openActions).not.toHaveBeenCalled();
    expect(row('profile-picture')).toHaveFocus(); // the editor hands focus back to it
  });

  it('runs what was chosen in the menu', async () => {
    const { chooseAction, takePhoto, openChooser, removeAvatar } = await setup({
      canTakePhoto: true,
    });

    chooseAction('picture-take');
    expect(takePhoto).toHaveBeenCalledOnce();

    chooseAction('picture-choose');
    expect(openChooser).toHaveBeenCalledOnce();

    chooseAction('picture-remove');
    expect(removeAvatar).toHaveBeenCalledOnce();
  });

  it.each([
    { prefersSheet: true, kind: 'fullscreen' },
    { prefersSheet: false, kind: 'auto' },
  ])(
    'opens the editor as $kind and uploads nothing yet',
    async ({ prefersSheet, kind }) => {
      const { fixture, pick, open, setAvatar } = await setup({ prefersSheet });

      pick(PICKED);

      expect(open).toHaveBeenCalledExactlyOnceWith(
        PictureEditorComponent,
        expect.objectContaining({
          inputs: { first: PICKED },
          kind,
          autoFocus: '[data-autofocus]',
        }),
      );
      expect(open.mock.lastCall![1]!.injector!.get(ProfilePictureActions)).toBe(
        fixture.debugElement.injector.get(ProfilePictureActions),
      );
      expect(setAvatar).not.toHaveBeenCalled();
    },
  );

  it('closes the editor when the active account changes', async () => {
    const { pick, close, activeUserId, detectChanges } = await setup();
    pick(PICKED);
    expect(close).not.toHaveBeenCalled();

    activeUserId.set(BOB.userId);
    detectChanges();

    expect(close).toHaveBeenCalledOnce();
  });

  it('closes a sheet opened while the picture was chosen before it opens the editor', async () => {
    const { click, pick, open, close } = await setup();
    click('profile-name');
    open.mockClear();

    pick(PICKED);

    expect(close).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledBefore(open);
  });

  it('says on the button that an upload from the editor runs', async () => {
    const { fixture, pictureWrite, detectChanges } = await setup();

    fixture.debugElement.injector
      .get(ProfilePictureActions)
      .save(() => Promise.resolve(PICKED.file))
      .subscribe();
    detectChanges();

    expect(row('profile-picture')).toHaveAccessibleName('Uploading…');
    pictureWrite.complete();
  });

  it('reports a failed removal as a toast', async () => {
    const { chooseAction, pictureWrite, showToast, detectChanges } =
      await setup();

    chooseAction('picture-remove');
    expect(row('profile-picture')).toHaveAccessibleName('Removing…');
    pictureWrite.error(new Error('The server said no'));
    detectChanges();

    expect(showToast).toHaveBeenCalledExactlyOnceWith('The server said no', {
      variant: 'danger',
    });
    expect(row('profile-picture')).toHaveAccessibleName('Change picture');
  });

  it('says nothing about a picture of an account that is no longer active', async () => {
    const {
      chooseAction,
      pictureWrite,
      activeUserId,
      detectChanges,
      showToast,
    } = await setup();
    chooseAction('picture-remove');

    activeUserId.set(BOB.userId);
    detectChanges();
    expect(row('profile-picture')).toHaveAccessibleName('Add picture');
    expect(row('profile-picture')).not.toHaveAttribute('aria-disabled');

    pictureWrite.error(new Error('The server said no'));
    expect(showToast).not.toHaveBeenCalled();
  });

  it('copies the user ID', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { click, showToast } = await setup();

    click('profile-user-id');

    expect(writeText).toHaveBeenCalledExactlyOnceWith('@alice:hs');
    await vi.waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        'User ID copied.',
        expect.anything(),
      ),
    );
  });

  it('leaves Time zone out on a server without profile fields', async () => {
    await setup({ supportsTimeZone: false });

    expect(screen.queryByTestId('profile-time-zone')).toBeNull();
    expect(row('profile-user-id')).toBeInTheDocument();
  });

  it('names the device’s zone when it differs', async () => {
    await setup({ timeZone: sharing(OTHER_ZONE) });

    expect(row('profile-time-zone')).toHaveAccessibleDescription(
      `This device is set to ${DEVICE_ZONE.replaceAll('_', ' ')}.`,
    );
  });

  it.each([
    ["Couldn't load", throwError(() => new Error('offline'))],
    ["Can't be read", of({ timeZone: null, hasUnreadableValue: true })],
  ])('says "%s" about a time zone it cannot show', async (text, timeZone) => {
    await setup({ timeZone });

    expect(row('profile-time-zone')).toHaveAccessibleName(`Time zone ${text}`);
  });

  it('offers each availability, with the selected one as the current', async () => {
    const { click, fixture, open } = await setup();
    fixture.debugElement.injector.get(OwnPresenceEditor).choose('unavailable');

    click('profile-availability');

    expect(open.mock.lastCall![1]!.inputs).toEqual({
      title: 'Availability',
      choices: [
        {
          value: 'online',
          label: 'Online',
          description: 'Shown as active.',
          dotClass: 'bg-success',
          testId: 'presence-online',
        },
        {
          value: 'unavailable',
          label: 'Away',
          description: 'Shown as idle.',
          dotClass: 'bg-warning',
          testId: 'presence-unavailable',
        },
        {
          value: 'offline',
          label: 'Offline',
          description: 'You still get messages.',
          dotClass: 'border-2 border-solid border-muted-foreground',
          testId: 'presence-offline',
        },
      ],
      current: 'unavailable',
    });
  });

  it('changes availability with the chosen value', async () => {
    const { click, setOwnPresence, sheetClosed } = await setup();
    click('profile-availability');

    sheetClosed.next('offline');

    expect(setOwnPresence).toHaveBeenCalledExactlyOnceWith('offline', '');
  });

  it.each([
    ['the current one is chosen', 'online'],
    ['the sheet is dismissed', undefined],
  ])('changes nothing when %s', async (_when, closedWith) => {
    const { click, fixture, setOwnPresence, sheetClosed } = await setup();
    const choose = vi.spyOn(
      fixture.debugElement.injector.get(OwnPresenceEditor),
      'choose',
    );
    click('profile-availability');

    sheetClosed.next(closedWith);

    expect(choose).not.toHaveBeenCalled();
    expect(setOwnPresence).not.toHaveBeenCalled();
  });

  it('shows the chosen availability at once in the row, and only the published one on the card', async () => {
    const { fixture, detectChanges } = await setup();
    const avatar = () =>
      fixture.debugElement.query(
        (node) => node.componentInstance instanceof AvatarComponent,
      ).componentInstance as AvatarComponent;

    fixture.debugElement.injector.get(OwnPresenceEditor).choose('unavailable');
    detectChanges();

    expect(row('profile-availability')).toHaveTextContent('Away');
    expect(avatar().presence()).toBe('online');
  });

  it('warns when presence has failed', async () => {
    await setup({ presenceFailed: true });

    expect(screen.getByTestId('presence-not-working')).toHaveTextContent(
      "Presence isn't working right now",
    );
  });

  it('always shows the note about homeservers', async () => {
    const { container } = await setup();

    expect(screen.queryByTestId('presence-not-working')).toBeNull();
    expect(container).toHaveTextContent(
      'Some homeservers disable or rate-limit presence',
    );
  });

  it('says on the page when the profile cannot be loaded', async () => {
    const { container } = await setup({
      load: () => throwError(() => new Error('The server said no')),
    });

    expect(container).toHaveTextContent('The server said no');
  });

  it('offers Presence, and holds the places of the rows above it, while nothing has loaded', async () => {
    const profile = new Subject<IdentityProfile>();
    const zone = new Subject<OwnTimeZone>();
    const page = await setup({
      hasProfile: false,
      load: () => profile,
      timeZone: zone,
    });

    page.click('profile-availability');
    page.click('profile-status-message');
    expect(page.open).toHaveBeenCalledTimes(2);

    expect(screen.getByText('Loading profile…')).toBeInTheDocument();
    const waiting = [
      ['profile-picture', 'Change picture'],
      ['profile-name', 'Display name'],
      ['profile-time-zone', 'Time zone'],
    ] as const;
    for (const [testId, label] of waiting) {
      expect(row(testId)).toHaveAccessibleName(label);
      expect(row(testId)).toHaveAttribute('aria-disabled', 'true');
      page.click(testId);
    }
    expect(page.open).toHaveBeenCalledTimes(2);
    expect(page.openChooser).not.toHaveBeenCalled();
    expect(row('profile-user-id')).toHaveTextContent('@alice:hs');

    const nameRow = row('profile-name');
    page.profiles.set([ALICE]);
    profile.complete();
    page.detectChanges();
    expect(row('profile-name')).toBe(nameRow); // keeps its focus
    expect(nameRow).toHaveAccessibleName('Display name Alice');
    expect(nameRow).not.toHaveAttribute('aria-disabled');
    expect(row('profile-time-zone')).toHaveAttribute('aria-disabled', 'true');

    zone.next({ timeZone: null, hasUnreadableValue: false });
    zone.complete();
    page.detectChanges();
    expect(row('profile-time-zone')).toHaveAccessibleName(
      'Time zone Not shared',
    );
    expect(row('profile-time-zone')).not.toHaveAttribute('aria-disabled');
  });

  it('keeps Presence, and drops the rows, when the profile cannot be loaded', async () => {
    await setup({
      hasProfile: false,
      load: () => throwError(() => new Error('The server said no')),
    });

    expect(screen.queryByTestId('profile-name')).toBeNull();
    expect(row('profile-availability')).toBeInTheDocument();
  });

  it('closes the open sheet and loads the page again when the active account changes', async () => {
    const { click, close, activeUserId, load, detectChanges, ...page } =
      await setup({ timeZone: sharing('Asia/Tokyo') });
    click('profile-name');
    expect(close).not.toHaveBeenCalled();

    page.lookupOwnTimeZone.mockReturnValue(sharing(null));
    activeUserId.set(BOB.userId);
    detectChanges();

    expect(close).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledTimes(2);
    expect(row('profile-name')).toHaveTextContent('Bob');
    expect(row('profile-time-zone')).toHaveTextContent('Not shared');
  });

  it('closes an open picture list and empties the page without the new profile', async () => {
    const { click, close, activeUserId, profiles, detectChanges } =
      await setup();
    click('profile-picture');

    profiles.set([ALICE]);
    activeUserId.set(BOB.userId);
    detectChanges();

    expect(close).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('profile-card')).toBeNull();
    expect(screen.queryByTestId('profile-name')).toBeNull();
  });
});
