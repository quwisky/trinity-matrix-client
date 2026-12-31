import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
  type ConfirmOptions,
  type PromptOptions,
} from '@trinity/components/overlay';
import {
  ChangeNotConfirmedError,
  ChangeNotSentError,
  ServerAdminAccessService,
  ServerAdminError,
  ServerAdminOfferService,
  ServerAdminRoomAdminsService,
  ServerAdminRoomsService,
  ServerAdminUserContentService,
  ServerAdminUsersService,
  type AdminDevice,
  type AdminPage,
  type AdminUser,
  type RoomAdmins,
  type AdminUserSummary,
  type PasswordResetAnswer,
  type ReactivationAnswer,
  type ServerAdminAccess,
  type ServerAdminOffer,
  type SignOutAnswer,
} from '@trinity/data-access/server-admin';
import { DateTimeFormatService } from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen, within } from '@trinity/testing';
import {
  ConnectionError,
  MatrixError,
  encodeRoomSegment,
} from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import {
  BehaviorSubject,
  NEVER,
  Subject,
  defer,
  of,
  throwError,
  type Observable,
} from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ServerAdminNavigation,
  type ItemIdentity,
} from '../server-admin-navigation';
import { RoomAdminsStore } from '../rooms/room-admins-store';
import { RoomMembersStore } from '../rooms/room-members-store';
import type { NewPassword } from './new-password-dialog.component';
import { UserRoomsStore } from './user-rooms-store';
import { UserPage } from './user.page';
import { UsersStore } from './users-store';

const ME = '@me:one.example';
const OTHER_ME = '@other:one.example';
const DEALS = '@deals:one.example';
const BOB = '@bob:one.example';

const USER: AdminUser = {
  userId: DEALS,
  displayName: 'Crypto Deals',
  avatarMxc: 'mxc://one.example/deals',
  admin: false,
  locked: false,
  deactivated: false,
  suspended: false,
  createdAt: 1_000,
  bridgeId: null,
  manageable: 'yes',
};
const PHONE: AdminDevice = {
  deviceId: 'PHONE',
  name: 'Element X Android',
  lastSeenAt: 3_000,
};
const NAMELESS: AdminDevice = {
  deviceId: 'NAMELESS',
  name: null,
  lastSeenAt: 2_000,
};

const failing = (error: unknown): Observable<never> => throwError(() => error);
const refusal = (errcode: string, status = 400) =>
  failing(new MatrixError({ errcode, error: 'no' }, status));

async function openUser(
  options: {
    readonly userId?: string;
    readonly user?: Partial<AdminUser>;
    readonly devices?: readonly AdminDevice[];
    readonly deviceList?: Observable<never>;
    /** The IDs of the rooms they are in. */
    readonly rooms?: readonly string[];
    readonly roomList?: Observable<never>;
    readonly returnedFrom?: string;
    /** Answers the request for the user in place of `user`. */
    readonly answer?: Observable<never>;
    /** Differs from a server that signs people in itself. */
    readonly offer?: Partial<ServerAdminOffer>;
    readonly accounts?: ServerAdminOffer['accounts'];
  } = {},
) {
  const shown = { ...USER, userId: options.userId ?? DEALS, ...options.user };
  const loadUsers = vi.fn((): Observable<AdminPage<AdminUserSummary>> =>
    of({ items: [shown, { ...USER, userId: BOB }], next: null }),
  );
  const loadUser = vi.fn(
    (_accountId: string, userId: string): Observable<AdminUser> =>
      options.answer ??
      of(userId === BOB ? { ...USER, userId, displayName: 'Bob' } : shown),
  );
  const loadDevices = vi.fn(
    (): Observable<readonly AdminDevice[]> =>
      options.deviceList ?? of(options.devices ?? [PHONE, NAMELESS]),
  );
  const loadRooms = vi.fn(
    (): Observable<readonly string[]> =>
      options.roomList ?? of(options.rooms ?? ['!a:one.example']),
  );
  const loadAdmins = vi.fn((): Observable<RoomAdmins> =>
    of({
      roomId: '!coins:one.example',
      name: null,
      alias: null,
      admins: [],
      candidates: [],
      handover: { kind: 'nobody' },
    }),
  );
  const succeed = () => vi.fn((): Observable<void> => of(undefined));
  const commands = {
    setSuspended: succeed(),
    setLocked: succeed(),
    signOutDevices: vi.fn((): Observable<SignOutAnswer> => of('signed-out')),
    resetPassword: vi.fn((): Observable<PasswordResetAnswer> => of('reset')),
    deactivate: succeed(),
    reactivate: vi.fn((): Observable<ReactivationAnswer> => of('reactivated')),
  };
  const offer = signal<ServerAdminOffer>({
    accounts: options.accounts ?? 'available',
    passwords: true,
    by: 'homeserver',
    ...options.offer,
  });
  const retry = vi.fn((_accountId: string): Observable<void> => of(undefined));
  const asked = vi.fn();
  const confirm$ = vi.fn((_options: ConfirmOptions) =>
    defer(() => {
      asked();
      return of(true);
    }),
  );
  const prompt$ = vi.fn((_options: PromptOptions): Observable<string | null> =>
    of(DEALS),
  );
  const password$ = new Subject<NewPassword | undefined>();
  const closeDialog = vi.fn();
  const openDialog = vi.fn((..._dialog: unknown[]) => ({
    closed: password$,
    close: closeDialog,
  }));
  const showToast = vi.fn();
  const openItem = vi.fn();
  const accountId = signal(ME);
  const access = signal(
    new Map<string, ServerAdminAccess>([
      [ME, 'admin'],
      [OTHER_ME, 'admin'],
    ]),
  );
  const itemTitle = signal<string | null>(null);
  const itemIdentity = signal<ItemIdentity | null>(null);
  const address = (userId: string) =>
    convertToParamMap({ user: encodeRoomSegment(userId) });
  const params$ = new BehaviorSubject(address(shown.userId));
  const view = await render(UserPage, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      UsersStore,
      RoomMembersStore,
      RoomAdminsStore,
      UserRoomsStore,
      MockProvider(ActivatedRoute, { paramMap: params$ }),
      MockProvider(ServerAdminNavigation, {
        accountId,
        path: signal(`users/${encodeRoomSegment(shown.userId)}`),
        returnedFrom: signal(options.returnedFrom ?? null),
        itemTitle,
        itemIdentity,
        openItem,
      }),
      MockProvider(ServerAdminAccessService, { access }),
      MockProvider(ServerAdminOfferService, {
        offerOf: () => offer(),
        retry,
      }),
      MockProvider(ServerAdminUsersService, {
        users: loadUsers,
        user: loadUser,
        devices: loadDevices,
        joinedRooms: loadRooms,
        ...commands,
      }),
      MockProvider(ServerAdminUserContentService, {
        latestMessageRemoval: () => of(null),
        fileCount: () => of(0),
      }),
      MockProvider(ServerAdminRoomAdminsService, { admins: loadAdmins }),
      MockProvider(ServerAdminRoomsService, {
        members: () => of([DEALS, BOB]),
        room: () => NEVER,
      }),
      MockProvider(TrnAlertService, { confirm$, prompt$ }),
      MockProvider(TrnSurfaceService, { open: openDialog as never }),
      MockProvider(TrnToastService, { show: showToast }),
    ],
  });
  const settle = () => view.fixture.whenStable();
  await settle();
  return {
    ...view,
    ...commands,
    shown,
    loadUsers,
    loadUser,
    loadDevices,
    loadRooms,
    loadAdmins,
    openItem,
    offer,
    retry,
    asked,
    confirm$,
    prompt$,
    password$,
    openDialog,
    closeDialog,
    showToast,
    access,
    accountId,
    itemTitle,
    itemIdentity,
    badges: () => itemIdentity()?.badges?.map(({ text }) => text),
    store: view.fixture.debugElement.injector.get(UsersStore),
    settle,
    /** The router keeps the page when only the user in its address changes. */
    moveTo: async (userId: string) => {
      params$.next(address(userId));
      await settle();
    },
    choose: async (control: HTMLElement) => {
      control.click();
      await settle();
    },
  };
}

const suspended = () => screen.getByRole('switch', { name: 'Suspended' });
const locked = () => screen.getByRole('switch', { name: 'Locked' });
const devices = () => screen.queryAllByTestId('server-admin-user-device');
const signOutAll = () => screen.queryByTestId('server-admin-user-sign-out-all');
const resetRow = () => screen.getByRole('button', { name: 'Reset password' });
const roomsRow = () => screen.queryByRole('button', { name: /^Rooms/ });
const deactivateRow = () =>
  screen.getByRole('button', { name: 'Deactivate account' });
const reactivateRow = () =>
  screen.getByRole('button', { name: 'Reactivate account' });
const removeRow = () =>
  screen.getByRole('button', { name: 'Remove messages and files' });
const tryAgain = () => screen.getByRole('button', { name: 'Try again' });
const unmanagedNote = () => screen.queryByTestId('server-admin-unmanaged');
const accountStatus = () =>
  within(screen.getByRole('region', { name: 'Account' })).getByRole('status');
const REACHED = 'Accounts and sign-up codes can be managed now.';
/** A server whose accounts are kept by a sign-in service (MAS). */
const BY_SERVICE = { by: 'sign-in-service' } as const;
const NOT_REFRESHED =
  "The change was made, but this page couldn't be refreshed.";
const uncertain = (change: string) =>
  `It isn't certain whether ${change}, because your server didn't answer clearly.`;
const alertText = () => screen.getByRole('alert').textContent?.trim();

/** Use every action of the page; the messages of the questions they ask. */
async function askEverything(
  page: Awaited<ReturnType<typeof openUser>>,
): Promise<string[]> {
  for (const control of [suspended(), locked(), devices()[0], signOutAll()!]) {
    await page.choose(control);
  }
  await page.choose(deactivateRow());
  await page.choose(resetRow());
  page.password$.complete();
  await page.settle();
  await page.choose(removeRow());
  const dialogs = page.openDialog.mock.calls as unknown as readonly [
    unknown,
    { inputs: { question: { message: string } } },
  ][];
  return [
    ...page.confirm$.mock.calls.map(([{ message }]) => message ?? ''),
    page.prompt$.mock.calls[0][0].message ?? '',
    ...dialogs.map(([, { inputs }]) => inputs.question.message),
  ];
}

describe('UserPage', () => {
  beforeEach(() => {
    const prototype = DateTimeFormatService.prototype;
    vi.spyOn(prototype, 'dateOnly').mockImplementation((ts) => `day ${ts}`);
    vi.spyOn(prototype, 'dateTime').mockImplementation((ts) => `time ${ts}`);
  });
  afterEach(() => vi.restoreAllMocks());

  describe('shows', () => {
    it('who the user is, when they joined and were last seen', async () => {
      const page = await openUser({
        user: { admin: true, locked: true, suspended: true, bridgeId: 'irc' },
      });

      expect(page.loadUser).toHaveBeenCalledExactlyOnceWith(ME, DEALS);
      expect(page.itemTitle()).toBe('Crypto Deals');
      expect(page.itemIdentity()).toMatchObject({
        id: DEALS,
        avatarMxc: 'mxc://one.example/deals',
      });
      expect(page.badges()).toEqual(['Admin', 'Suspended', 'Locked', 'Bridge']);
      expect(screen.getByTestId('server-admin-user-times')).toHaveTextContent(
        'Joined day 1000 · Last seen time 3000',
      );
      expect(suspended()).toBeChecked();
      expect(locked()).toBeChecked();
    });

    it('the ID of a user without a name, and only the times it knows', async () => {
      const page = await openUser({
        user: { displayName: null, createdAt: null },
        devices: [{ ...PHONE, lastSeenAt: null }],
      });

      expect(page.itemTitle()).toBe(DEALS);
      expect(page.badges()).toEqual([]);
      expect(screen.queryByTestId('server-admin-user-times')).toBeNull();
      expect(devices()[0].textContent?.trim()).toBe('Element X Android');
    });

    it('each device by its name or ID, with its last use', async () => {
      await openUser();

      expect(devices()).toHaveLength(2);
      expect(devices()[0]).toHaveTextContent(
        /Element X Android\s*Last seen time 3000/,
      );
      expect(devices()[1]).toHaveTextContent(/NAMELESS\s*Last seen time 2000/);
    });

    it('that there are no devices, with nothing to sign out', async () => {
      await openUser({ devices: [] });

      expect(screen.getByText('No devices')).toBeVisible();
      expect(signOutAll()).toBeNull();
    });

    it('the user when only the devices could not load', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await openUser({ deviceList: failing(new Error('x')) });

      expect(screen.getByText("Couldn't load the devices.")).toBeVisible();
      expect(suspended()).toBeVisible();
      expect(signOutAll()).toBeNull();
    });

    it('that the user is not on the server', async () => {
      const warn = vi.spyOn(console, 'warn');
      const page = await openUser({
        answer: failing(new ServerAdminError('not-found')),
        deviceList: failing(new ServerAdminError('not-found')),
      });

      expect(screen.getByText("This user isn't on the server.")).toBeVisible();
      expect(page.itemTitle()).toBeNull();
      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.queryByRole('button')).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    });

    it('why the user could not load, and tries again', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openUser({ answer: failing(new Error('x')) });
      expect(alertText()).toContain("Couldn't load the user.");

      page.loadUser.mockReturnValue(of(page.shown));
      await page.choose(screen.getByRole('button', { name: 'Try again' }));

      expect(page.itemTitle()).toBe('Crypto Deals');
    });
  });

  describe('has little to act with', () => {
    it("on the acting account's own page", async () => {
      await openUser({ userId: ME });

      expect(
        screen.getByText('Manage your own account in Settings.'),
      ).toBeVisible();
      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.getAllByRole('button')).toEqual([roomsRow()]);
      expect(devices()).toHaveLength(2);
    });

    it('for a deactivated user', async () => {
      const page = await openUser({ user: { deactivated: true } });

      expect(page.badges()).toEqual(['Deactivated']);
      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.getAllByRole('button')).toEqual([
        reactivateRow(),
        removeRow(),
      ]);
    });
  });

  describe('Rooms', () => {
    it('leads to the rooms, with how many there are', async () => {
      const page = await openUser({
        rooms: ['!a:one.example', '!b:one.example'],
      });
      expect(page.loadRooms).toHaveBeenCalledExactlyOnceWith(ME, DEALS);
      expect(roomsRow()).toHaveTextContent(/Rooms\s*2/);

      roomsRow()!.click();

      expect(page.openItem).toHaveBeenCalledExactlyOnceWith(
        'users',
        encodeRoomSegment(DEALS),
        'rooms',
      );
    });

    it('is not there for a user in no rooms', async () => {
      await openUser({ rooms: [] });

      expect(suspended()).toBeVisible();
      expect(roomsRow()).toBeNull();
    });

    it('has no number when that could not load', async () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      await openUser({ roomList: failing(new Error('x')) });

      expect(roomsRow()?.textContent?.trim()).toBe('Rooms');
      expect(suspended()).toBeVisible();
      expect(devices()).toHaveLength(2);
      expect(warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('deals');
    });

    it('goes at once with a deactivation, also while the server still counts rooms', async () => {
      const page = await openUser();
      const reloaded$ = new Subject<AdminUser>();
      page.loadUser.mockReturnValue(reloaded$);

      await page.choose(deactivateRow());
      expect(roomsRow()).toBeNull();

      reloaded$.next({ ...page.shown, deactivated: true });
      reloaded$.complete();
      await page.settle();
      expect(page.loadRooms).toHaveBeenCalledTimes(2);
      expect(roomsRow()).toBeNull();
    });

    it.each([
      ['takes focus on return from its page', '/rooms', true],
      ['leaves focus alone on return from elsewhere', '/other', false],
    ])('%s', async (_case, left, isMarked) => {
      await openUser({
        returnedFrom: `users/${encodeRoomSegment(DEALS)}${left}`,
      });

      expect(roomsRow()!.hasAttribute('data-route-focus')).toBe(isMarked);
    });

    it('forgets the rooms read before, so its page reads them anew', async () => {
      const page = await openUser();
      const store = page.fixture.debugElement.injector.get(UserRoomsStore);
      const forget = vi.spyOn(store, 'forget');

      TestBed.createComponent(UserPage);

      expect(forget).toHaveBeenCalledOnce();
    });
  });

  it('offers no suspension on a server that does not tell', async () => {
    await openUser({ user: { suspended: null } });

    expect(screen.queryByRole('switch', { name: 'Suspended' })).toBeNull();
    expect(locked()).toBeVisible();
  });

  describe('when accounts cannot be managed', () => {
    const controls = () => screen.getAllByRole('button');

    it('says so in place of what changes the account', async () => {
      const page = await openUser({
        accounts: 'unreachable',
        user: { locked: true },
        devices: [],
      });

      expect(unmanagedNote()).toHaveTextContent(
        "Accounts and sign-up codes can't be managed here",
      );
      expect(suspended()).toBeVisible();
      expect(screen.queryByRole('switch', { name: 'Locked' })).toBeNull();
      expect(controls()).toEqual([roomsRow(), tryAgain(), removeRow()]);
      expect(page.badges()).toEqual(['Locked']);

      await page.choose(removeRow());
      expect(page.openDialog).toHaveBeenCalledOnce();
    });

    it('says so for a deactivated user too', async () => {
      const page = await openUser({
        accounts: 'unreachable',
        user: { deactivated: true },
      });

      expect(unmanagedNote()).toBeVisible();
      expect(controls()).toEqual([tryAgain(), removeRow()]);
      expect(page.badges()).toEqual(['Deactivated']);
    });

    it('says nothing while that is being checked', async () => {
      await openUser({ accounts: 'checking', devices: [] });

      expect(unmanagedNote()).toBeNull();
      expect(screen.queryByRole('switch', { name: 'Locked' })).toBeNull();
      expect(controls()).toEqual([roomsRow(), removeRow()]);
    });

    it('announces what can be managed once that is known', async () => {
      const page = await openUser({
        offer: { ...BY_SERVICE, accounts: 'checking' },
      });
      const region = accountStatus();
      expect(region).toBeEmptyDOMElement();

      page.offer.set({ ...page.offer(), accounts: 'available' });
      await page.settle();

      expect(locked()).toBeVisible();
      expect(accountStatus()).toBe(region);
      expect(region).toHaveTextContent(REACHED);
    });

    it.each(['sign-in-service', 'homeserver'] as const)(
      'announces nothing that was known when the page opened: %s',
      async (by) => {
        const page = await openUser({ offer: { by } });
        page.loadUser.mockReturnValue(of({ ...page.shown, locked: true }));
        await page.choose(locked());

        expect(locked()).toBeChecked();
        expect(accountStatus()).toBeEmptyDOMElement();
      },
    );

    it('announces nothing for another acting account', async () => {
      const page = await openUser({
        offer: { ...BY_SERVICE, accounts: 'unreachable' },
      });
      const user$ = new Subject<AdminUser>();
      page.loadUser.mockReturnValue(user$);

      page.accountId.set(OTHER_ME);
      page.offer.set({ ...page.offer(), accounts: 'available' });
      await page.settle();
      user$.next(page.shown);
      user$.complete();
      await page.settle();

      expect(locked()).toBeVisible();
      expect(accountStatus()).toBeEmptyDOMElement();
    });

    it('repeats nothing while another action runs', async () => {
      const page = await openUser({
        offer: { ...BY_SERVICE, accounts: 'unreachable' },
      });
      page.setSuspended.mockReturnValue(NEVER);
      const text = accountStatus().textContent;

      await page.choose(suspended());

      expect(accountStatus().textContent).toBe(text);
      expect(tryAgain()).toHaveAttribute('aria-disabled', 'true');
      await page.choose(tryAgain());
      expect(page.retry).not.toHaveBeenCalled();
    });

    it("says nothing on the acting account's own page", async () => {
      await openUser({ accounts: 'unreachable', userId: ME });

      expect(unmanagedNote()).toBeNull();
    });

    describe('asks again on Try again', () => {
      const openUnreachable = async () => {
        const page = await openUser({
          offer: { ...BY_SERVICE, accounts: 'unreachable' },
          user: { manageable: 'unreachable' },
        });
        document.body.append(page.fixture.nativeElement);
        const answer$ = new Subject<void>();
        page.retry.mockReturnValue(answer$);
        const button = tryAgain();
        button.focus();
        await page.choose(button);
        return { page, answer$, button };
      };

      it('as the acting account, once, and keeps focus while it waits', async () => {
        const { page, button } = await openUnreachable();
        await page.choose(button);

        expect(page.retry).toHaveBeenCalledExactlyOnceWith(ME);
        expect(tryAgain()).toBe(button);
        expect(button).toHaveFocus();
        expect(button).toHaveAttribute('aria-disabled', 'true');
        expect(button).toHaveAttribute('aria-description', 'Working…');
      });

      it('then shows and announces what can be managed', async () => {
        const { page, answer$ } = await openUnreachable();
        const region = unmanagedNote()!.closest('[role="status"]')!;
        page.loadUser.mockReturnValue(of({ ...page.shown, manageable: 'yes' }));

        page.offer.set({ ...page.offer(), accounts: 'available' });
        answer$.next();
        answer$.complete();
        await page.settle();

        expect(unmanagedNote()).toBeNull();
        expect(locked()).toBeVisible();
        expect(resetRow()).toBeVisible();
        expect(deactivateRow()).toBeVisible();
        expect(region.isConnected).toBe(true);
        expect(region).toHaveTextContent(REACHED);
        expect(screen.getByTestId('server-admin-user-page')).toHaveFocus();
      });

      it('and can be asked once more when that did not help', async () => {
        const { page, answer$, button } = await openUnreachable();
        const region = unmanagedNote()!.closest('[role="status"]')!;
        // The change of its text is what announces the same answer again.
        expect(region).not.toHaveTextContent("Trinity Chat can't reach");

        answer$.next();
        answer$.complete();
        await page.settle();

        expect(region).toHaveTextContent("Trinity Chat can't reach");
        expect(button).toHaveFocus();
        expect(button).not.toHaveAttribute('aria-disabled');
        expect(screen.queryByRole('alert')).toBeNull();
        await page.choose(button);
        expect(page.retry).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('a user the sign-in service', () => {
    const UNKNOWN =
      "Your server's sign-in service doesn't know this account, so it can't be locked, deactivated or given a password here.";
    const unknownNote = () =>
      screen.queryByTestId('server-admin-user-unknown-account');

    it.each([false, true])(
      'does not know can still be suspended, signed out and cleaned up after; deactivated: %s',
      async (deactivated) => {
        const page = await openUser({
          offer: BY_SERVICE,
          user: { manageable: 'unknown', deactivated },
        });

        expect(unknownNote()).toHaveTextContent(UNKNOWN);
        expect(unmanagedNote()).toBeNull();
        expect(screen.queryByRole('switch', { name: 'Locked' })).toBeNull();
        expect(
          screen.queryByRole('button', { name: /password|activate/ }),
        ).toBeNull();
        await page.choose(removeRow());
        expect(page.openDialog).toHaveBeenCalledOnce();
        page.password$.complete();
        await page.settle();
        if (deactivated) return;
        await page.choose(suspended());
        expect(page.setSuspended).toHaveBeenCalledOnce();
        await page.choose(devices()[0]);
        expect(page.signOutDevices).toHaveBeenCalledOnce();
      },
    );

    it('could not be asked about has the note, with a way to ask again', async () => {
      const page = await openUser({
        offer: BY_SERVICE,
        user: { manageable: 'unreachable' },
      });
      expect(unmanagedNote()).toBeVisible();
      expect(unknownNote()).toBeNull();
      expect(screen.queryByRole('switch', { name: 'Locked' })).toBeNull();

      page.loadUser.mockReturnValue(of({ ...page.shown, manageable: 'yes' }));
      await page.choose(tryAgain());

      expect(unmanagedNote()).toBeNull();
      expect(locked()).toBeVisible();
    });

    it.each(['unknown', 'unreachable'] as const)(
      'is not needed for where the homeserver keeps the accounts: %s',
      async (manageable) => {
        await openUser({ user: { manageable } });

        expect(unknownNote()).toBeNull();
        expect(unmanagedNote()).toBeNull();
        expect(locked()).toBeVisible();
        expect(resetRow()).toBeVisible();
      },
    );
  });

  describe('the question to remove messages and files', () => {
    const CAN_POST = 'They can still post more while this runs.';
    const SUSPENDED =
      "Some servers can't remove messages while someone is suspended. To be sure, lift the suspension first.";
    const cannotBeLocked: [
      string,
      Partial<ServerAdminOffer>,
      Partial<AdminUser>,
    ][] = [
      ['unknown to the sign-in service', BY_SERVICE, { manageable: 'unknown' }],
      [
        'the service did not answer about',
        BY_SERVICE,
        { manageable: 'unreachable' },
      ],
      [
        'on a service out of reach',
        { ...BY_SERVICE, accounts: 'unreachable' },
        {},
      ],
      [
        'on a service still being asked',
        { ...BY_SERVICE, accounts: 'checking' },
        {},
      ],
    ];
    const askedAbout = async (
      offer: Partial<ServerAdminOffer>,
      user: Partial<AdminUser>,
    ) => {
      const page = await openUser({ offer, user });
      await page.choose(removeRow());
      const [, { inputs }] = page.openDialog.mock.calls[0] as unknown as [
        unknown,
        { inputs: { question: { message: string } } },
      ];
      return inputs.question.message.split('\n\n');
    };

    it.each(cannotBeLocked)(
      'does not advise to lock a person %s',
      async (_case, offer, user) => {
        const message = await askedAbout(offer, user);

        expect(message).toContain(CAN_POST);
        expect(message.join()).not.toMatch(/\block\b/);
      },
    );

    it.each(cannotBeLocked)(
      'advises only to lift the suspension of a person %s',
      async (_case, offer, user) => {
        const message = await askedAbout(offer, { ...user, suspended: true });

        expect(message).toContain(SUSPENDED);
        expect(message.join()).not.toMatch(/\block\b/);
      },
    );

    it('still advises to lock a person who can be locked', async () => {
      expect(await askedAbout(BY_SERVICE, {})).toContain(
        'They can still post more: lock them first to stop that.',
      );
    });
  });

  describe('Locked', () => {
    const DELAY =
      "It can take two minutes to start. Their apps may sign them out, and they may then lose encrypted history if they don't have a key backup.";

    it.each([
      ['sign-in-service', false, true],
      ['sign-in-service', true, false],
      ['homeserver', false, false],
    ] as const)(
      'warns of the delay only before a sign-in service locks: %s, locked before: %s',
      async (by, isLocked, warns) => {
        const page = await openUser({
          offer: { by },
          user: { locked: isLocked },
        });

        await page.choose(locked());

        const { message } = page.confirm$.mock.calls[0][0];
        expect(message?.split('\n\n').includes(DELAY)).toBe(warns);
      },
    );
  });

  describe('on a server without passwords', () => {
    const offer = { ...BY_SERVICE, passwords: false };

    it('has no Reset password', async () => {
      await openUser({ offer });

      expect(screen.getAllByRole('button').slice(-2)).toEqual([
        removeRow(),
        deactivateRow(),
      ]);
      expect(
        screen.queryByRole('button', { name: 'Reset password' }),
      ).toBeNull();
    });

    it('reactivates after a question without a field', async () => {
      const page = await openUser({ offer, user: { deactivated: true } });

      await page.choose(reactivateRow());

      expect(page.openDialog).not.toHaveBeenCalled();
      expect(page.confirm$).toHaveBeenCalledOnce();
      const { header, message } = page.confirm$.mock.calls[0][0];
      expect(header).toBe('Reactivate Crypto Deals?');
      expect(message).toBe(
        "Their user ID: @deals:one.example\n\nThey sign in through the server's sign-in page.\n\nThey aren't put back into their rooms, and may not be able to read their older encrypted messages.",
      );
      expect(page.reactivate).toHaveBeenCalledExactlyOnceWith(ME, DEALS, null);
      expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
        'The account was reactivated.',
        { variant: 'success' },
      );
    });

    it('sends nothing when the answer is no', async () => {
      const page = await openUser({ offer, user: { deactivated: true } });
      page.confirm$.mockReturnValue(of(false));

      await page.choose(reactivateRow());

      expect(page.reactivate).not.toHaveBeenCalled();
    });

    it('speaks of no password when the account was active already', async () => {
      const page = await openUser({ offer, user: { deactivated: true } });
      page.reactivate.mockReturnValue(of('already-active'));

      await page.choose(reactivateRow());

      expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
        'This account is already active. Nothing was changed.',
        { variant: 'warning', duration: 0 },
      );
    });
  });

  describe('Suspended and Locked', () => {
    it.each([
      [suspended, 'setSuspended', 'suspended', 'Suspend Crypto Deals?'],
      [locked, 'setLocked', 'locked', 'Lock Crypto Deals?'],
    ] as const)(
      'ask, then load the user again: %o',
      async (control, command, field, question) => {
        const page = await openUser();
        page.loadUser.mockReturnValue(of({ ...page.shown, [field]: true }));

        await page.choose(control());

        expect(page.confirm$.mock.calls[0][0].header).toBe(question);
        expect(page[command]).toHaveBeenCalledExactlyOnceWith(ME, DEALS, true);
        expect(page.loadUser).toHaveBeenCalledTimes(2);
        expect(control()).toBeChecked();
      },
    );

    it.each([
      [suspended, 'setSuspended', 'Lift the suspension of Crypto Deals?'],
      [locked, 'setLocked', 'Unlock Crypto Deals?'],
    ] as const)('are taken back: %o', async (control, command, question) => {
      const page = await openUser({ user: { suspended: true, locked: true } });

      await page.choose(control());

      expect(page.confirm$.mock.calls[0][0].header).toBe(question);
      expect(page[command]).toHaveBeenCalledExactlyOnceWith(ME, DEALS, false);
    });

    it('go back when the answer is no', async () => {
      const page = await openUser();
      page.confirm$.mockReturnValue(of(false));

      await page.choose(locked());

      expect(locked()).not.toBeChecked();
      expect(page.setLocked).not.toHaveBeenCalled();
    });

    it('send one request, whatever else is tapped while it runs', async () => {
      const page = await openUser();
      page.setLocked.mockReturnValue(new Subject());

      await page.choose(locked());
      await page.choose(locked());
      await page.choose(suspended());
      await page.choose(devices()[0]);
      await page.choose(deactivateRow());

      expect(page.asked).toHaveBeenCalledOnce();
      expect(page.setLocked).toHaveBeenCalledOnce();
      expect(page.prompt$).not.toHaveBeenCalled();
      expect(locked()).toHaveAttribute('aria-disabled', 'true');
    });

    it('say why one failed and leave the rest working', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openUser();
      page.setLocked.mockReturnValue(
        failing(new ServerAdminError('unsupported')),
      );

      await page.choose(locked());
      expect(alertText()).toBe("Couldn't change the lock.");
      expect(locked()).not.toBeChecked();
      expect(page.store.list.items()[0].locked).toBe(false);

      await page.choose(suspended());
      expect(page.setSuspended).toHaveBeenCalledOnce();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it.each([
      ['Locked', locked, 'setLocked'],
      ['Suspended', suspended, 'setSuspended'],
    ] as const)(
      'keep the person and show the change when they cannot be loaded again: %s',
      async (badge, control, command) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openUser();
        page.loadUser.mockReturnValueOnce(failing(new Error('x')));

        await page.choose(control());

        expect(alertText()).toBe(NOT_REFRESHED);
        expect(page.itemTitle()).toBe('Crypto Deals');
        expect(page.itemIdentity()?.avatarMxc).toBe('mxc://one.example/deals');
        expect(page.badges()).toEqual([badge]);
        expect(control()).toBeChecked();

        await page.choose(control());
        expect(page[command]).toHaveBeenLastCalledWith(ME, DEALS, false);
        expect(screen.queryByRole('alert')).toBeNull();
      },
    );
  });

  describe('a device', () => {
    it('is signed out alone, after a question', async () => {
      const page = await openUser({
        devices: [{ ...PHONE, deviceId: '..' }, NAMELESS],
      });

      await page.choose(devices()[0]);

      expect(page.confirm$.mock.calls[0][0]).toMatchObject({
        header: 'Sign Crypto Deals out of Element X Android?',
        message: `Their user ID: ${DEALS}\n\nThey may lose encrypted history if they don't have a key backup.`,
      });
      expect(page.signOutDevices).toHaveBeenCalledExactlyOnceWith(ME, DEALS, [
        '..',
      ]);
      expect(page.loadDevices).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['it', () => devices()[0], ['NAMELESS']],
      ['any', () => signOutAll()!, []],
    ])(
      'does not list %s once signed out when the page cannot be refreshed',
      async (_case, control, left) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openUser();
        page.loadUser.mockReturnValue(failing(new Error('x')));

        await page.choose(control());

        expect(alertText()).toBe(NOT_REFRESHED);
        expect(devices()).toHaveLength(left.length);
        for (const id of left) expect(screen.getByText(id)).toBeVisible();
      },
    );

    it('is signed out with all the others', async () => {
      const page = await openUser();

      await page.choose(signOutAll()!);

      expect(page.confirm$.mock.calls[0][0].header).toBe(
        'Sign Crypto Deals out of all devices?',
      );
      expect(page.signOutDevices).toHaveBeenCalledExactlyOnceWith(ME, DEALS, [
        'PHONE',
        'NAMELESS',
      ]);
    });
  });

  describe('devices that may come back', () => {
    const MAY_RETURN =
      "The devices were signed out, but your server's sign-in service may still have sessions for them, so they may come back.";

    it.each([
      ['one', () => devices()[0], 1],
      ['all', () => signOutAll()!, 0],
    ])(
      'are said to be, and are read again: %s',
      async (_case, control, left) => {
        const page = await openUser({ offer: BY_SERVICE });
        page.signOutDevices.mockReturnValue(of('may-return'));
        page.loadDevices.mockReturnValue(of([PHONE].slice(0, left)));

        await page.choose(control());

        expect(alertText()).toBe(MAY_RETURN);
        expect(page.showToast).not.toHaveBeenCalled();
        expect(page.loadDevices).toHaveBeenCalledTimes(2);
        expect(devices()).toHaveLength(left);
      },
    );

    it('are said to be in a toast once the page was left', async () => {
      const page = await openUser({ offer: BY_SERVICE });
      const response$ = new Subject<SignOutAnswer>();
      page.signOutDevices.mockReturnValue(response$);
      await page.choose(signOutAll()!);

      await page.moveTo(BOB);
      response$.next('may-return');
      response$.complete();
      await page.settle();

      expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
        `About ${DEALS}: ${MAY_RETURN}`,
        { variant: 'danger', duration: 0 },
      );
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  describe('keeps focus on the page', () => {
    const focusAndChoose = async (
      page: Awaited<ReturnType<typeof openUser>>,
      control: HTMLElement,
    ) => {
      document.body.append(page.fixture.nativeElement);
      control.focus();
      await page.choose(control);
      expect(control.isConnected).toBe(false);
      expect(screen.getByTestId('server-admin-user-page')).toHaveFocus();
    };

    it('when one of several devices is signed out', async () => {
      const page = await openUser();
      page.loadDevices.mockReturnValue(of([NAMELESS]));
      await focusAndChoose(page, devices()[0]);
    });

    it('when the last device is signed out', async () => {
      const page = await openUser({ devices: [PHONE] });
      page.loadDevices.mockReturnValue(of([]));
      await focusAndChoose(page, devices()[0]);
    });

    it('when somebody else deactivated the user before a suspension', async () => {
      const page = await openUser();
      page.loadUser.mockReturnValue(of({ ...page.shown, deactivated: true }));
      await focusAndChoose(page, suspended());
    });

    it('when another try finds no such user', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openUser({ answer: failing(new Error('x')) });
      page.loadUser.mockReturnValue(failing(new ServerAdminError('not-found')));
      await focusAndChoose(
        page,
        screen.getByRole('button', { name: 'Try again' }),
      );
    });

    it('when the user is deactivated', async () => {
      const page = await openUser();
      page.loadUser.mockReturnValue(of({ ...page.shown, deactivated: true }));
      await focusAndChoose(page, deactivateRow());
    });

    it('when the user is reactivated', async () => {
      const page = await openUser({ user: { deactivated: true } });
      page.loadUser.mockReturnValue(of({ ...page.shown, deactivated: false }));
      document.body.append(page.fixture.nativeElement);
      const row = reactivateRow();
      row.focus();

      await page.choose(row);
      page.password$.next({ newPassword: 'hunter2', signOutDevices: false });
      await page.settle();

      expect(row.isConnected).toBe(false);
      expect(screen.getByTestId('server-admin-user-page')).toHaveFocus();
    });
  });

  describe('Reset password', () => {
    const DEVICES_REMAIN =
      'The password was reset, but not all of their devices could be signed out for good.';

    it('sends the new password, then loads the user again', async () => {
      const page = await openUser({ user: { admin: true } });
      await page.choose(resetRow());

      const [, dialog] = page.openDialog.mock.calls[0];
      expect(dialog).toMatchObject({
        inputs: {
          question: {
            header: 'Reset the password of Crypto Deals?',
            message: expect.stringMatching(
              /\n\nThis person is a server admin\.$/,
            ),
          },
        },
      });
      expect(page.resetPassword).not.toHaveBeenCalled();

      const change = { newPassword: 'hunter2', signOutDevices: true };
      page.password$.next(change);
      page.password$.complete();
      await page.settle();

      expect(page.resetPassword).toHaveBeenCalledExactlyOnceWith(
        ME,
        DEALS,
        change,
      );
      expect(page.loadDevices).toHaveBeenCalledTimes(2);
      expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
        'The password was reset.',
        { variant: 'success' },
      );
    });

    it.each([
      ['no device after signing them out', true, 0],
      ['the devices it left signed in', false, 2],
    ])(
      'lists %s when the page cannot be refreshed',
      async (_case, signOutDevices, count) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openUser();
        page.loadUser.mockReturnValue(failing(new Error('x')));

        await page.choose(resetRow());
        page.password$.next({ newPassword: 'hunter2', signOutDevices });
        await page.settle();

        expect(alertText()).toBe(NOT_REFRESHED);
        expect(devices()).toHaveLength(count);
      },
    );

    it.each<[string, ServerAdminAccess, string]>([
      [
        'an account that is still an admin',
        'admin',
        "This server doesn't let you set passwords here.",
      ],
      [
        'one that no longer is',
        'not-admin',
        'You do not have permission to do that.',
      ],
    ])('says what a 403 means for %s', async (_case, access, text) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openUser();
      page.resetPassword.mockReturnValue(refusal('M_FORBIDDEN', 403));
      page.access.set(new Map([[ME, access]]));

      await page.choose(resetRow());
      page.password$.next({ newPassword: 'hunter2', signOutDevices: true });
      await page.settle();

      expect(alertText()).toBe(text);
    });

    it('sends nothing when the dialog is dismissed', async () => {
      const page = await openUser();
      await page.choose(resetRow());

      page.password$.next(undefined);
      page.password$.complete();

      expect(page.resetPassword).not.toHaveBeenCalled();
    });

    it.each([
      [
        'M_WEAK_PASSWORD',
        'Your server refused that password. Try a longer one.',
      ],
      [
        'M_PASSWORD_TOO_SHORT',
        'Your server refused that password. Try a longer one.',
      ],
      ['M_INVALID_PARAM', "Couldn't reset the password."],
    ])('says what %s means, and logs no password', async (errcode, text) => {
      const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
        (level) => vi.spyOn(console, level).mockImplementation(() => undefined),
      );
      const page = await openUser();
      page.resetPassword.mockReturnValue(refusal(errcode));

      await page.choose(resetRow());
      page.password$.next({ newPassword: 'hunter2', signOutDevices: true });
      await page.settle();

      expect(alertText()).toBe(text);
      const logged = JSON.stringify(logs.map((log) => log.mock.calls));
      expect(logged).toContain(errcode);
      expect(logged).not.toContain('hunter2');
      expect(logged).not.toContain(DEALS);
    });

    it('keeps the devices shown when they could not be signed out', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openUser();
      page.resetPassword.mockReturnValue(of('devices-remain'));
      page.loadUser.mockReturnValue(failing(new Error('x')));
      await page.choose(resetRow());

      page.password$.next({ newPassword: 'hunter2', signOutDevices: true });
      await page.settle();

      expect(devices()).toHaveLength(2);
      expect(alertText()).toBe(DEVICES_REMAIN);
    });

    it('says that their devices are still signed in, and shows them as they are', async () => {
      const page = await openUser({ offer: BY_SERVICE });
      page.resetPassword.mockReturnValue(of('devices-remain'));
      page.loadDevices.mockReturnValue(of([NAMELESS]));
      await page.choose(resetRow());

      page.password$.next({ newPassword: 'hunter2', signOutDevices: true });
      await page.settle();

      expect(alertText()).toBe(DEVICES_REMAIN);
      expect(page.showToast).not.toHaveBeenCalled();
      expect(page.loadDevices).toHaveBeenCalledTimes(2);
      expect(devices()).toHaveLength(1);
    });

    it('says so in a toast once the page was left', async () => {
      const page = await openUser({ offer: BY_SERVICE });
      const response$ = new Subject<PasswordResetAnswer>();
      page.resetPassword.mockReturnValue(response$);
      await page.choose(resetRow());
      page.password$.next({ newPassword: 'hunter2', signOutDevices: true });

      await page.moveTo(BOB);
      response$.next('devices-remain');
      response$.complete();
      await page.settle();

      expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
        `About ${DEALS}: ${DEVICES_REMAIN}`,
        { variant: 'danger', duration: 0 },
      );
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('says that a sign-in service found the password too weak', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openUser({ offer: BY_SERVICE });
      page.resetPassword.mockReturnValue(
        failing(new ServerAdminError('weak-password')),
      );
      await page.choose(resetRow());

      page.password$.next({ newPassword: 'hunter2', signOutDevices: true });
      await page.settle();

      expect(alertText()).toBe(
        'Your server refused that password. Try a longer one.',
      );
    });

    it('says that it was the reset that was refused once the page has moved on', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openUser();
      const response$ = new Subject<PasswordResetAnswer>();
      page.resetPassword.mockReturnValue(response$);
      await page.choose(resetRow());
      page.password$.next({ newPassword: 'hunter2', signOutDevices: true });

      await page.moveTo(BOB);
      refusal('M_WEAK_PASSWORD').subscribe(response$);

      expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
        "About @deals:one.example: Couldn't reset the password. Your server refused that password. Try a longer one.",
        { variant: 'danger', duration: 0 },
      );
    });

    it('closes the dialog when the page moves to another user', async () => {
      const page = await openUser();
      await page.choose(resetRow());

      await page.moveTo(BOB);
      expect(page.closeDialog).toHaveBeenCalledOnce();
      page.password$.next({ newPassword: 'hunter2', signOutDevices: true });

      expect(page.resetPassword).not.toHaveBeenCalled();
    });
  });

  describe('Reactivate account', () => {
    const ALREADY_ACTIVE =
      'This account is already active. Nothing was changed, and its password is still the old one.';
    const openDeactivated = (user: Partial<AdminUser> = {}) =>
      openUser({ user: { ...user, deactivated: true }, devices: [] });
    const UNDER_WAY =
      "Trinity Chat is still waiting for your server's answer about this account. Try again once it has come.";
    type Page = Awaited<ReturnType<typeof openUser>>;
    const chooseAndAnswer = async (page: Page) => {
      await page.choose(reactivateRow());
      page.password$.next({ newPassword: 'hunter2', signOutDevices: false });
      await page.settle();
    };

    it('is not there for an active user', async () => {
      await openUser();

      expect(
        screen.queryByRole('button', { name: 'Reactivate account' }),
      ).toBeNull();
    });

    it('brings the account back with a new password, then shows it as the server does', async () => {
      const page = await openDeactivated();
      page.loadUser.mockReturnValue(
        of({
          ...page.shown,
          deactivated: false,
          locked: true,
          suspended: true,
          displayName: 'Read again',
        }),
      );
      page.loadRooms.mockReturnValue(of(['!a:one.example', '!b:one.example']));

      await page.choose(reactivateRow());
      expect(page.reactivate).not.toHaveBeenCalled();
      page.password$.next({ newPassword: 'hunter2', signOutDevices: false });
      await page.settle();

      expect(page.reactivate).toHaveBeenCalledExactlyOnceWith(
        ME,
        DEALS,
        'hunter2',
      );
      expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
        'The account was reactivated.',
        { variant: 'success' },
      );
      expect(page.itemTitle()).toBe('Read again');
      expect(page.badges()).toEqual(['Suspended', 'Locked']);
      expect(suspended()).toBeChecked();
      expect(locked()).toBeChecked();
      expect(roomsRow()).toHaveTextContent(/Rooms\s*2/);
      expect(screen.getAllByRole('button')).toEqual([
        roomsRow(),
        resetRow(),
        removeRow(),
        deactivateRow(),
      ]);
    });

    it('shows the account as active when the user cannot be loaded again', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openDeactivated();
      page.loadUser.mockReturnValue(failing(new Error('x')));

      await chooseAndAnswer(page);

      expect(alertText()).toBe(NOT_REFRESHED);
      expect(page.badges()).toEqual([]);
      expect(deactivateRow()).toBeVisible();
    });

    it.each<[string, Partial<AdminUser>, readonly string[]]>([
      ['nothing more', {}, []],
      ['nothing about an unknown suspension', { suspended: null }, []],
      [
        'that a lock stays',
        { locked: true },
        ['The account is locked and stays locked until you unlock it.'],
      ],
      [
        'that a suspension stays',
        { suspended: true },
        ['The account is suspended and stays suspended until you lift that.'],
      ],
      [
        'that it is an admin',
        { admin: true },
        ['This person is a server admin.'],
      ],
      [
        "that it is a bridge's",
        { bridgeId: 'irc' },
        ['A bridge manages this account.'],
      ],
    ])(
      'asks for a password alone, and says %s',
      async (_case, user, warnings) => {
        const page = await openDeactivated(user);

        await page.choose(reactivateRow());

        expect(page.openDialog.mock.calls[0][1]).toMatchObject({
          inputs: {
            offersSignOut: false,
            question: {
              header: 'Reactivate Crypto Deals?',
              message: [
                `Their user ID: ${DEALS}`,
                "They can sign in again with the new password, so pass it on to them. They aren't put back into their rooms, and may not be able to read their older encrypted messages.",
                ...warnings,
              ].join('\n\n'),
              confirmText: 'Reactivate',
            },
          },
        });
      },
    );

    it('sends nothing when the dialog is dismissed', async () => {
      const page = await openDeactivated();
      await page.choose(reactivateRow());

      page.password$.next(undefined);
      page.password$.complete();

      expect(page.reactivate).not.toHaveBeenCalled();
    });

    it('says that the old password still counts when the account was active already', async () => {
      const page = await openDeactivated();
      page.reactivate.mockReturnValue(of('already-active'));
      page.loadUser.mockReturnValue(
        of({ ...page.shown, deactivated: false, displayName: 'Read again' }),
      );

      await chooseAndAnswer(page);

      expect(page.showToast).toHaveBeenCalledExactlyOnceWith(ALREADY_ACTIVE, {
        variant: 'warning',
        duration: 0,
      });
      expect(page.itemTitle()).toBe('Read again');
      expect(page.badges()).toEqual([]);
    });

    it('claims no change when the account was active already, though the user cannot be loaded again', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openDeactivated();
      page.reactivate.mockReturnValue(of('already-active'));
      page.loadUser.mockReturnValue(failing(new Error('x')));

      await chooseAndAnswer(page);

      expect(page.loadUser).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(page.badges()).toEqual(['Deactivated']);
    });

    it('claims no change either once the page was left and returned to', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openDeactivated();
      const answer$ = new Subject<'already-active'>();
      page.reactivate.mockReturnValue(answer$);
      await chooseAndAnswer(page);
      await page.moveTo(BOB);
      await page.moveTo(DEALS);
      page.loadUser.mockClear().mockReturnValue(failing(new Error('x')));

      answer$.next('already-active');
      answer$.complete();
      await page.settle();

      expect(page.loadUser).toHaveBeenCalledOnce();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(page.badges()).toEqual(['Deactivated']);
    });

    it('says after a return that the first request is still under way, and claims no change', async () => {
      const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
        (level) => vi.spyOn(console, level).mockImplementation(() => undefined),
      );
      const page = await openDeactivated();
      page.reactivate.mockReturnValue(NEVER);
      await chooseAndAnswer(page);
      await page.moveTo(BOB);
      await page.moveTo(DEALS);
      page.loadUser.mockClear();
      page.reactivate.mockReturnValue(of('under-way'));

      await chooseAndAnswer(page);

      expect(alertText()).toBe(UNDER_WAY);
      expect(page.badges()).toEqual(['Deactivated']);
      expect(page.showToast).not.toHaveBeenCalled();
      expect(page.loadUser).not.toHaveBeenCalled();
      expect(logs.flatMap((log) => log.mock.calls)).toEqual([]);
    });

    it.each([
      ['under-way', [`About ${DEALS}: ${UNDER_WAY}`]],
      ['already-active', [`About ${DEALS}: ${ALREADY_ACTIVE}`]],
      ['reactivated', []],
    ] as const)(
      'says once the page was left only what the admin must know: %s',
      async (answer, texts) => {
        const page = await openDeactivated();
        const answer$ = new Subject<ReactivationAnswer>();
        page.reactivate.mockReturnValue(answer$);
        await chooseAndAnswer(page);

        await page.moveTo(BOB);
        answer$.next(answer);
        answer$.complete();

        expect(page.showToast.mock.calls.map(([text]) => text)).toEqual(texts);
      },
    );

    it('is uncertain after a lost answer, and shows what the server says by then', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openDeactivated();
      page.reactivate.mockReturnValue(failing(new ConnectionError('offline')));
      page.loadUser.mockReturnValue(of({ ...page.shown, deactivated: false }));

      await chooseAndAnswer(page);

      expect(alertText()).toBe(uncertain('the account was reactivated'));
      expect(page.loadUser).toHaveBeenCalledTimes(2);
      expect(page.badges()).toEqual([]);
      expect(page.showToast).not.toHaveBeenCalled();
    });

    it.each([
      [
        'refused',
        new ServerAdminError('refused'),
        "Couldn't reactivate the account.",
      ],
      [
        'did not confirm',
        new ChangeNotConfirmedError(),
        uncertain('the account was reactivated'),
      ],
    ])('says what a sign-in service %s', async (_case, error, text) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openDeactivated();
      page.reactivate.mockReturnValue(failing(error));

      await chooseAndAnswer(page);

      expect(alertText()).toBe(text);
      expect(page.showToast).not.toHaveBeenCalled();
    });

    it('is certain that nothing changed when the request was never sent', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openDeactivated();
      page.reactivate.mockReturnValue(
        failing(new ChangeNotSentError(new ConnectionError('offline'))),
      );

      await chooseAndAnswer(page);

      expect(alertText()).toBe('Check your connection and try again.');
      expect(page.loadUser).toHaveBeenCalledOnce();
      expect(page.badges()).toEqual(['Deactivated']);
    });

    it.each([
      [
        'M_WEAK_PASSWORD',
        400,
        'Your server refused that password. Try a longer one.',
      ],
      ['M_FORBIDDEN', 403, "This server doesn't let you set passwords here."],
      ['M_UNKNOWN', 400, "Couldn't reactivate the account."],
    ])(
      'says what %s means, and logs neither who nor the password',
      async (errcode, status, text) => {
        const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
          (level) =>
            vi.spyOn(console, level).mockImplementation(() => undefined),
        );
        const page = await openDeactivated();
        page.reactivate.mockReturnValue(refusal(errcode, status));

        await chooseAndAnswer(page);

        expect(alertText()).toBe(text);
        const logged = JSON.stringify(logs.map((log) => log.mock.calls));
        expect(logged).toContain(errcode);
        expect(logged).not.toContain('hunter2');
        expect(logged).not.toContain(DEALS);
      },
    );
  });

  describe('Deactivate account', () => {
    it('says what it does, and goes ahead once the ID is typed', async () => {
      const page = await openUser();
      page.loadUser.mockReturnValue(
        of({ ...page.shown, deactivated: true, displayName: null }),
      );

      await page.choose(deactivateRow());

      expect(page.prompt$.mock.calls[0][0]).toMatchObject({
        header: 'Deactivate Crypto Deals?',
        message: `This signs them out and removes them from all rooms. You can reactivate the account later, but not bring back its rooms or devices.\n\nDo these first, if you need them: choose another admin for rooms where they are the only one, and remove their messages. Afterwards it may not be possible.\n\nTo go on, type their user ID: ${DEALS}`,
        inputLabel: 'User ID',
        variant: 'danger',
      });
      expect(page.deactivate).toHaveBeenCalledExactlyOnceWith(ME, DEALS);
      expect(page.badges()).toEqual(['Deactivated']);
      expect(screen.getAllByRole('button')).toEqual([
        reactivateRow(),
        removeRow(),
      ]);
    });

    it('shows the account as deactivated when the user cannot be loaded again', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openUser();
      page.loadUser.mockReturnValue(failing(new Error('x')));

      await page.choose(deactivateRow());

      expect(alertText()).toBe(NOT_REFRESHED);
      expect(page.itemTitle()).toBe('Crypto Deals');
      expect(page.badges()).toEqual(['Deactivated']);
      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.getAllByRole('button')).toEqual([
        reactivateRow(),
        removeRow(),
      ]);
      expect(devices()).toHaveLength(0);
    });

    it.each(['', 'Crypto Deals', '@deals:one.example ', '@Deals:one.example'])(
      'sends nothing when "%s" is typed',
      async (typed) => {
        const page = await openUser();
        page.prompt$.mockReturnValue(of(typed));

        await page.choose(deactivateRow());

        expect(page.deactivate).not.toHaveBeenCalled();
        expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
          "That didn't match. Nothing was changed.",
        );
      },
    );

    it('says nothing when it is cancelled', async () => {
      const page = await openUser();
      page.prompt$.mockReturnValue(of(null));

      await page.choose(deactivateRow());

      expect(page.deactivate).not.toHaveBeenCalled();
      expect(page.showToast).not.toHaveBeenCalled();
    });
  });

  describe('after an answer that got lost', () => {
    it.each([
      ['the suspension was changed', suspended, 'setSuspended'],
      ['the lock was changed', locked, 'setLocked'],
      ['they were signed out', () => signOutAll()!, 'signOutDevices'],
      ['the account was deactivated', deactivateRow, 'deactivate'],
      ['the password was reset', resetRow, 'resetPassword'],
    ] as const)(
      'is uncertain whether %s, and shows what the server says by then',
      async (change, control, command) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openUser();
        page[command].mockReturnValue(failing(new TypeError('x')));
        page.loadUser.mockReturnValue(
          of({ ...page.shown, displayName: 'Read again' }),
        );

        await page.choose(control());
        page.password$.next({ newPassword: 'hunter2', signOutDevices: true });
        await page.settle();

        expect(alertText()).toBe(uncertain(change));
        expect(page.itemTitle()).toBe('Read again');
        expect(page.showToast).not.toHaveBeenCalled();
      },
    );

    it('keeps the page as it was when that fails too', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openUser();
      page.setLocked.mockReturnValue(failing(new TypeError('x')));
      page.loadUser.mockReturnValue(failing(new TypeError('x')));

      await page.choose(locked());

      expect(alertText()).toBe(uncertain('the lock was changed'));
      expect(locked()).not.toBeChecked();
      expect(devices()).toHaveLength(2);
    });

    it('names the change in a toast once the page was left', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openUser();
      const lock$ = new Subject<void>();
      page.setLocked.mockReturnValue(lock$);
      await page.choose(locked());

      await page.moveTo(BOB);
      lock$.error(new TypeError('x'));

      expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
        `About ${DEALS}: ${uncertain('the lock was changed')}`,
        { variant: 'danger', duration: 0 },
      );
    });
  });

  describe('left during a change and returned to before the answer', () => {
    const CHANGES = [
      ['suspension', suspended, 'setSuspended', { suspended: true }],
      ['lock', locked, 'setLocked', { locked: true }],
      ['deactivation', deactivateRow, 'deactivate', { deactivated: true }],
      ['sign-out', () => signOutAll()!, 'signOutDevices', {}],
      ['reset', resetRow, 'resetPassword', {}],
    ] as const;
    type Command = (typeof CHANGES)[number][2];

    const leaveAndReturn = async (
      control: () => HTMLElement,
      command: Command,
    ) => {
      const page = await openUser();
      const response$ = new Subject<never>();
      page[command].mockReturnValueOnce(response$);
      await page.choose(control());
      page.password$.next({ newPassword: 'hunter2', signOutDevices: true });
      await page.moveTo(BOB);
      await page.moveTo(DEALS);
      return {
        page,
        accept: async () => {
          response$.next('reset' as never);
          response$.complete();
          await page.settle();
        },
      };
    };

    it.each(CHANGES)(
      'shows it as the server says once accepted: %s',
      async (_case, control, command, change) => {
        const { page, accept } = await leaveAndReturn(control, command);
        page.loadUser.mockReturnValue(
          of({ ...page.shown, ...change, displayName: 'Read again' }),
        );

        await accept();

        expect(page.itemTitle()).toBe('Read again');
        expect(screen.queryByRole('alert')).toBeNull();
      },
    );

    it.each([
      ['suspension', suspended, 'setSuspended', ['Suspended'], 2],
      ['lock', locked, 'setLocked', ['Locked'], 2],
      ['deactivation', deactivateRow, 'deactivate', ['Deactivated'], 0],
      ['sign-out', () => signOutAll()!, 'signOutDevices', [], 0],
      ['reset', resetRow, 'resetPassword', [], 0],
    ] as const)(
      'shows it, and that it could not refresh, when the user cannot be read: %s',
      async (_case, control, command, badges, count) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { page, accept } = await leaveAndReturn(control, command);
        page.loadUser.mockReturnValue(failing(new Error('x')));

        await accept();

        expect(alertText()).toBe(NOT_REFRESHED);
        expect(page.badges()).toEqual(badges);
        expect(devices()).toHaveLength(count);
      },
    );

    it('shows it when the user was being read before it was accepted', async () => {
      const page = await openUser();
      const lock$ = new Subject<void>();
      const before$ = new Subject<AdminUser>();
      page.setLocked.mockReturnValueOnce(lock$);
      await page.choose(locked());
      await page.moveTo(BOB);
      page.loadUser.mockReturnValueOnce(before$);
      await page.moveTo(DEALS);

      page.loadUser.mockReturnValue(of({ ...page.shown, locked: true }));
      lock$.next();
      lock$.complete();
      before$.next(page.shown);
      before$.complete();
      await page.settle();

      expect(locked()).toBeChecked();
    });
  });

  it('names the person by their ID in every question, whatever they call themselves', async () => {
    const page = await openUser({ user: { displayName: BOB } });

    const messages = await askEverything(page);

    expect(messages).toHaveLength(7);
    for (const message of messages.slice(0, -1)) {
      expect(message.split(DEALS)).toHaveLength(2);
    }
    // The last dialog asks for the ID itself, so its message leaves it out.
    expect(page.openDialog.mock.lastCall![1]).toMatchObject({
      inputs: { user: { userId: DEALS } },
    });
  });

  it('does not repeat the ID of a person without a name', async () => {
    const page = await openUser({ user: { displayName: null } });

    await page.choose(locked());

    expect(page.confirm$.mock.calls[0][0]).toMatchObject({
      header: `Lock ${DEALS}?`,
      message: "They can't use the account at all until you unlock it.",
    });
  });

  describe('warns in every question', () => {
    it.each([
      ['another admin', { admin: true }, 'This person is a server admin.'],
      [
        "a bridge's account",
        { bridgeId: 'irc' },
        'A bridge manages this account.',
      ],
    ])('about %s', async (_case, user, warning) => {
      const page = await openUser({ user });

      const messages = await askEverything(page);

      expect(messages).toHaveLength(7);
      for (const message of messages) expect(message).toContain(warning);
    });
  });

  describe('the list of users', () => {
    const row = (page: Awaited<ReturnType<typeof openUser>>) =>
      page.store.list.items().find(({ userId }) => userId === DEALS);

    it('shows the lock, also when the page was left before the answer', async () => {
      const page = await openUser();
      const lock$ = new Subject<void>();
      page.setLocked.mockReturnValue(lock$);
      await page.choose(locked());

      page.fixture.destroy();
      lock$.next();
      lock$.complete();

      expect(row(page)?.locked).toBe(true);
      expect(page.store.list.items()).toHaveLength(2);
      expect(page.showToast).not.toHaveBeenCalled();
    });

    it.each([
      ['lock', locked, 'setLocked', { locked: true }],
      ['deactivation', deactivateRow, 'deactivate', { deactivated: true }],
    ] as const)(
      'shows what the server says after a lost answer: %s',
      async (_case, control, command, change) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openUser();
        page.store.deactivated.set(true);
        await page.settle();
        page[command].mockReturnValue(failing(new TypeError('x')));
        page.loadUser.mockReturnValue(of({ ...page.shown, ...change }));

        await page.choose(control());

        expect(row(page)).toMatchObject(change);
      },
    );

    it('stays as it is after a lost answer when the server cannot be asked', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openUser();
      page.setLocked.mockReturnValue(failing(new TypeError('x')));
      page.loadUser.mockReturnValue(failing(new TypeError('x')));

      await page.choose(locked());

      expect(row(page)?.locked).toBe(false);
    });

    it('drops a deactivated user while it hides them', async () => {
      const page = await openUser();

      await page.choose(deactivateRow());

      expect(row(page)).toBeUndefined();
      expect(page.store.list.items()).toHaveLength(1);
    });

    it('marks a deactivated user while it shows them', async () => {
      const page = await openUser();
      page.store.deactivated.set(true);
      await page.settle();
      page.loadUser.mockReturnValue(of({ ...page.shown, deactivated: true }));

      await page.choose(deactivateRow());

      expect(row(page)?.deactivated).toBe(true);
    });

    it('keeps a deactivation when an earlier lock answers after it', async () => {
      const page = await openUser();
      page.store.deactivated.set(true);
      const lock$ = new Subject<void>();
      page.setLocked.mockReturnValue(lock$);
      await page.choose(locked());
      await page.moveTo(BOB);
      await page.moveTo(DEALS);
      page.loadUser.mockReturnValue(of({ ...page.shown, deactivated: true }));
      await page.choose(deactivateRow());

      page.loadUser.mockReturnValue(new Subject());
      lock$.next();
      lock$.complete();

      expect(row(page)).toMatchObject({ deactivated: true, locked: true });
    });

    describe('after a reactivation', () => {
      const openAndReactivate = async () => {
        const page = await openUser({ user: { deactivated: true } });
        const answer$ = new Subject<'reactivated'>();
        page.reactivate.mockReturnValue(answer$);
        await page.choose(reactivateRow());
        page.password$.next({ newPassword: 'hunter2', signOutDevices: false });
        return {
          page,
          accept: async () => {
            answer$.next('reactivated');
            answer$.complete();
            await page.settle();
          },
        };
      };

      it('changes the row of the user, without reading the list again', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { page, accept } = await openAndReactivate();
        page.loadUser.mockReturnValue(failing(new Error('x')));
        page.loadUsers.mockClear();

        await accept();

        expect(row(page)?.deactivated).toBe(false);
        expect(page.loadUsers).not.toHaveBeenCalled();
      });

      it('stays as it is when an earlier request is still under way', async () => {
        const page = await openUser({ user: { deactivated: true } });
        page.reactivate.mockReturnValue(of('under-way'));
        await page.choose(reactivateRow());

        page.password$.next({ newPassword: 'hunter2', signOutDevices: false });
        await page.settle();

        expect(row(page)?.deactivated).toBe(true);
      });

      it('is read again when it has no row for the user', async () => {
        const { page, accept } = await openAndReactivate();
        page.store.list.remove(DEALS);
        const read$ = new Subject<AdminPage<AdminUserSummary>>();
        page.loadUsers.mockClear().mockReturnValue(read$);

        await accept();
        expect(page.loadUsers).toHaveBeenCalledOnce();
        expect(page.store.list.items()).toHaveLength(1);

        read$.next({ items: [USER, { ...USER, userId: BOB }], next: null });
        expect(row(page)?.deactivated).toBe(false);
      });

      it("is not read again when it is another account's by then", async () => {
        const { page, accept } = await openAndReactivate();
        page.loadUsers.mockReturnValue(
          of({ items: [{ ...USER, userId: BOB }], next: null }),
        );
        page.accountId.set(OTHER_ME);
        await page.settle();
        page.loadUsers.mockClear();

        await accept();

        expect(page.loadUsers).not.toHaveBeenCalled();
      });
    });

    it("is left alone when it is another account's by then", async () => {
      const page = await openUser();
      const lock$ = new Subject<void>();
      page.setLocked.mockReturnValue(lock$);
      await page.choose(locked());

      page.accountId.set(OTHER_ME);
      await page.settle();
      lock$.next();
      lock$.complete();

      expect(row(page)?.locked).toBe(false);
    });
  });

  describe('the members of a room', () => {
    const openWithMembers = async () => {
      const page = await openUser();
      const members = page.fixture.debugElement.injector.get(RoomMembersStore);
      members.open({ accountId: ME, roomId: '!coins:one.example' });
      await page.settle();
      expect(members.userIds()).toEqual([DEALS, BOB]);
      return { page, members };
    };

    it('lose a deactivated user, though the user cannot be read again', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { page, members } = await openWithMembers();
      page.loadUser.mockReturnValue(failing(new Error('x')));

      await page.choose(deactivateRow());

      expect(members.userIds()).toEqual([BOB]);
    });

    it.each([
      [true, [BOB]],
      [false, [DEALS, BOB]],
    ])(
      'follow what the server says after a lost answer: deactivated %s',
      async (deactivated, left) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { page, members } = await openWithMembers();
        page.deactivate.mockReturnValue(failing(new TypeError('x')));
        page.loadUser.mockReturnValue(of({ ...page.shown, deactivated }));

        await page.choose(deactivateRow());

        expect(members.userIds()).toEqual(left);
      },
    );
  });

  describe('the admins of a room', () => {
    const address = { accountId: ME, roomId: '!coins:one.example' };
    const openWithAdmins = async () => {
      const page = await openUser();
      const admins = page.fixture.debugElement.injector.get(RoomAdminsStore);
      admins.open(address);
      await page.settle();
      page.loadAdmins.mockClear();
      /** As the page of the room's admins does, on coming back to it. */
      const comeBack = async () => {
        admins.open(address);
        await page.settle();
      };
      return { page, comeBack };
    };

    it('are read again after a deactivation', async () => {
      const { page, comeBack } = await openWithAdmins();

      await page.choose(deactivateRow());
      await comeBack();

      expect(page.loadAdmins).toHaveBeenCalledOnce();
    });

    it('are read again after a deactivation answered to a page that was left', async () => {
      const { page, comeBack } = await openWithAdmins();
      const deactivation$ = new Subject<void>();
      page.deactivate.mockReturnValue(deactivation$);
      await page.choose(deactivateRow());

      page.fixture.destroy();
      deactivation$.next();
      deactivation$.complete();
      await comeBack();

      expect(page.loadAdmins).toHaveBeenCalledOnce();
    });

    it('are read again when a lost answer turns out to be a deactivation', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { page, comeBack } = await openWithAdmins();
      page.deactivate.mockReturnValue(failing(new TypeError('x')));
      page.loadUser.mockReturnValue(of({ ...page.shown, deactivated: true }));

      await page.choose(deactivateRow());
      await comeBack();

      expect(page.loadAdmins).toHaveBeenCalledOnce();
    });

    it('are kept when the server refuses the deactivation', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { page, comeBack } = await openWithAdmins();
      page.deactivate.mockReturnValue(refusal('M_UNKNOWN'));

      await page.choose(deactivateRow());
      await comeBack();

      expect(page.loadAdmins).not.toHaveBeenCalled();
    });
  });

  describe('moved to another user', () => {
    it('acts on that user, not on the one it showed', async () => {
      const page = await openUser();
      const lock$ = new Subject<void>();
      page.setLocked.mockReturnValueOnce(lock$);
      await page.choose(locked());

      await page.moveTo(BOB);
      lock$.next();
      lock$.complete();
      await page.settle();
      expect(page.itemTitle()).toBe('Bob');

      await page.choose(locked());
      expect(page.setLocked).toHaveBeenLastCalledWith(ME, BOB, true);
    });

    it('offers nothing to act with until that user is there', async () => {
      const page = await openUser();
      const bob$ = new Subject<AdminUser>();
      page.loadUser.mockReturnValue(bob$);

      await page.moveTo(BOB);
      expect(page.itemTitle()).toBeNull();
      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.queryByRole('button')).toBeNull();

      bob$.next({ ...USER, userId: BOB, displayName: 'Bob' });
      bob$.complete();
      await page.settle();
      expect(page.itemTitle()).toBe('Bob');
    });

    it('ignores a tap that comes before the page has caught up', async () => {
      const page = await openUser();
      const control = locked();

      page.accountId.set(OTHER_ME);
      control.click();

      expect(page.confirm$).not.toHaveBeenCalled();
    });

    it('withdraws the question to deactivate', async () => {
      const page = await openUser();
      const typed$ = new Subject<string | null>();
      page.prompt$.mockReturnValue(typed$);
      await page.choose(deactivateRow());
      const withdrawn = vi.fn();
      page.prompt$.mock.calls[0][0].closeWhen!.subscribe(withdrawn);

      await page.moveTo(BOB);
      expect(withdrawn).toHaveBeenCalledOnce();
      typed$.next(DEALS);

      expect(page.deactivate).not.toHaveBeenCalled();
    });
  });

  it('tells the admin of a deactivation that failed after the page was left', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page = await openUser();
    const deactivation$ = new Subject<void>();
    page.deactivate.mockReturnValue(deactivation$);
    await page.choose(deactivateRow());

    page.fixture.destroy();
    refusal('M_UNKNOWN').subscribe(deactivation$);

    expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
      "About @deals:one.example: Couldn't deactivate the account.",
      { variant: 'danger', duration: 0 },
    );
    expect(page.store.list.items()).toHaveLength(2);
  });
});
