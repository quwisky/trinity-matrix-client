import { Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { AdminSignInService } from '@trinity/data-access/auth';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  ChangeNotConfirmedError,
  ServerAdminAccessService,
  ServerAdminOfferService,
  ServerAdminReportsService,
  ServerAdminRoomsService,
  ServerAdminSessionsService,
  ServerAdminUsersService,
  type AdminRoom,
  type AdminRoomSummary,
  type AdminUser,
  type AdminUserSummary,
  type MessageReport,
  type ServerAdminAccess,
  type ServerAdminOffer,
} from '@trinity/data-access/server-admin';
import { FeatureFlagsService } from '@trinity/platform-native';
import {
  provideI18nTesting,
  sourceMessage,
} from '@trinity/runtime/i18n-testing';
import { fireEvent, screen, waitFor, within } from '@trinity/testing';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { EMPTY, Subject, of, type Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ServerAdminNavigation,
  type HeadingAction,
} from './server-admin-navigation';
import { ServerAdminPage } from './server-admin.page';
import { serverAdminRoutes } from './server-admin.routes';
import { UserPage } from './users/user.page';

@Component({ template: '' })
class BlankComponent {}

/** Settings, open over the area. */
@Component({ template: '<button data-testid="in-dialog">Try again</button>' })
class DialogComponent {}

const ALICE = '@alice:one.example';
const BOB = '@bob:two.example';
const CAROL = '@carol:one.example';

const report = (id: number): MessageReport => ({
  id,
  receivedAt: 0,
  roomId: '!room:one.example',
  eventId: `$${id}`,
  roomName: 'Lounge',
  senderId: '@deals:one.example',
  reporterId: '@sam:one.example',
  reason: null,
});

const user = (name: string): AdminUserSummary => ({
  userId: `@${name}:one.example`,
  displayName: name,
  avatarMxc: null,
  admin: false,
  locked: false,
  deactivated: false,
});

const COINS = '!coins:one.example';
const LOUNGE = '!lounge:one.example';

const summaryOf = (roomId: string): AdminRoomSummary => ({
  roomId,
  name: roomId,
  alias: null,
  members: 1,
  encrypted: false,
});

const originalWidth = window.innerWidth;

async function openArea(
  options: {
    readonly answers?: Readonly<Record<string, ServerAdminAccess>>;
    readonly accountIds?: readonly string[];
    /** The accounts with a separate admin access. */
    readonly sessions?: readonly string[];
    /** What each account can manage; `available` unless named, as without a separate access. */
    readonly offers?: Readonly<Record<string, ServerAdminOffer['accounts']>>;
    readonly wide?: boolean;
    readonly path?: string;
    /** The page of a user, which is blank unless a test needs the real one. */
    readonly userPage?: typeof UserPage;
  } = {},
) {
  window.innerWidth = (options.wide ?? true) ? 1280 : 390;
  const accountIds = signal(options.accountIds ?? [ALICE]);
  const answers = signal<Readonly<Record<string, ServerAdminAccess>>>(
    options.answers ?? { [ALICE]: 'admin' },
  );
  const serverAdmin = signal(true);
  const sessions = signal<ReadonlySet<string>>(new Set(options.sessions ?? []));
  // As the real services do: ending an access asks for another sign-in at once.
  const end = vi.fn((accountId: string) => {
    sessions.set(new Set([...sessions()].filter((id) => id !== accountId)));
    answers.update((held) => ({ ...held, [accountId]: 'sign-in-needed' }));
  });
  const endedByServer = signal<ReadonlySet<string>>(new Set());
  const offers = signal<Readonly<Record<string, ServerAdminOffer['accounts']>>>(
    options.offers ?? {},
  );
  const loadOffer = vi.fn((_accountId: string) => of(undefined));
  const loadAll = vi.fn(() => of(undefined));
  const refresh = vi.fn(() => of(undefined));
  const openSurface = vi.fn(() => EMPTY);
  const setLocked = vi.fn((): Observable<void> => of(undefined));
  const messageReports = vi.fn(() =>
    of({ items: [report(13), report(12)], next: null }),
  );
  const users = vi.fn((..._query: unknown[]) =>
    of({ items: [user('ines'), user('sam')], next: null }),
  );
  const members = vi.fn((_accountId: string, roomId: string) =>
    of(
      roomId === COINS
        ? Array.from({ length: 120 }, (_, i) => `@user${i}:one.example`)
        : ['@noor:one.example'],
    ),
  );
  const summary = vi.fn(
    (_accountId: string, roomId: string): Observable<AdminRoomSummary> =>
      of(summaryOf(roomId)),
  );
  TestBed.configureTestingModule({
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      provideRouter([
        { path: 'rooms', component: BlankComponent },
        {
          path: 'admin',
          // Blank item pages, in place of the real ones.
          children: serverAdminRoutes.map((route) => ({
            ...route,
            children: [
              { path: 'reports/:kind/:id', component: BlankComponent },
              {
                path: 'users/:user',
                component: options.userPage ?? BlankComponent,
              },
              ...(route.children ?? []),
            ],
          })),
        },
      ]),
      MockProvider(MatrixClientService, {
        accountIds,
        activeUserId: signal(ALICE),
        restarting: signal<ReadonlySet<string>>(new Set()),
      }),
      MockProvider(AccountRuntimeService, {
        restoringAccountIds: signal<ReadonlySet<string>>(new Set()),
      }),
      MockProvider(AccountIdentitiesService, {
        identityOf: (userId: string) => ({
          userId,
          displayName: userId,
          avatarMxc: null,
        }),
      }),
      MockProvider(ServerAdminSessionsService, {
        clientFor: () => null,
        sessionOf: (accountId: string) =>
          sessions().has(accountId)
            ? ({} as ReturnType<ServerAdminSessionsService['sessionOf']>)
            : null,
        endedByServer,
        end,
      }),
      MockProvider(ServerAdminOfferService, {
        offerOf: (accountId: string) => ({
          accounts: offers()[accountId] ?? 'available',
          passwords: true,
          by: 'homeserver',
        }),
        load: loadOffer,
      }),
      MockProvider(AdminSignInService),
      MockProvider(ServerAdminAccessService, {
        access: computed<ReadonlyMap<string, ServerAdminAccess>>(
          () => new Map(Object.entries(answers())),
        ),
        loadAll,
        refresh,
        refreshAll: refresh,
      }),
      MockProvider(ServerAdminReportsService, {
        messageReports,
        personReports: () => of({ items: [], next: null }),
      }),
      MockProvider(ServerAdminUsersService, {
        users,
        user: (_accountId: string, userId: string) =>
          of({ userId, displayName: null } as AdminUser),
        devices: () => of([]),
        joinedRooms: () => of([COINS, LOUNGE]),
        setLocked,
      }),
      MockProvider(ServerAdminRoomsService, {
        rooms: () => of({ items: [], next: null }),
        room: (_accountId: string, roomId: string) =>
          of({ roomId, name: roomId } as AdminRoom),
        runningDeletion: () => of(null),
        members,
        summary,
      }),
      MockProvider(FeatureFlagsService, { serverAdmin }),
      MockProvider(WorkspaceApplicationSurfaceService, { open: openSurface }),
    ],
  });
  const harness = await RouterTestingHarness.create('/rooms');
  // Focus moves only inside the document.
  document.body.append(harness.fixture.nativeElement as HTMLElement);
  const router = TestBed.inject(Router);
  router.setUpLocationChangeListener();
  const account = encodeURIComponent(ALICE);
  await router.navigateByUrl(`${options.path ?? '/admin'}?account=${account}`);
  await harness.fixture.whenStable();
  return {
    router,
    accountIds,
    answers,
    sessions,
    end,
    endedByServer,
    serverAdmin,
    loadAll,
    offers,
    loadOffer,
    refresh,
    openSurface,
    setLocked,
    messageReports,
    users,
    members,
    summary,
    nav: harness.routeDebugElement!.injector.get(ServerAdminNavigation),
    page: harness.routeDebugElement!.componentInstance as ServerAdminPage,
    outlet: () =>
      harness.routeNativeElement?.querySelector('router-outlet') ?? null,
    settle: async () => {
      // The router starts a history step in a task of its own.
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    },
  };
}

const heading = () => screen.getByRole('heading', { level: 1 });

describe('ServerAdminPage', () => {
  afterEach(() => {
    window.innerWidth = originalWidth;
  });

  it('shows the directory and the open section to an admin', async () => {
    const area = await openArea();

    expect(area.loadAll).toHaveBeenCalledOnce();
    expect(area.outlet()).not.toBeNull();
    expect(screen.getByTestId('server-admin-tab-reports')).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(heading()).toHaveTextContent('Reports');
    expect(screen.getByTestId('server-admin-tab-codes')).toHaveTextContent(
      'Sign-up codes',
    );
    expect(screen.queryByTestId('server-admin-message')).toBeNull();
  });

  it('checks an account that signs in while the area is open', async () => {
    const area = await openArea();

    area.accountIds.set([ALICE, BOB]);
    await area.settle();

    expect(area.loadAll).toHaveBeenCalledTimes(2);
  });

  it('checks an account that gets an admin access while the area is open', async () => {
    const area = await openArea({ answers: { [ALICE]: 'sign-in-needed' } });
    expect(area.loadAll).toHaveBeenCalledOnce();

    area.sessions.set(new Set([ALICE]));
    await area.settle();

    expect(area.loadAll).toHaveBeenCalledTimes(2);
  });

  describe('what the account can manage', () => {
    const CHECKING = { [ALICE]: 'checking' } as const;

    it.each([
      undefined,
      'not-admin',
      'sign-in-needed',
      'separate-sign-in',
      'unavailable',
      'unreachable',
    ] as const)(
      'is asked for only once it is an admin, not while its access is %s',
      async (access) => {
        const area = await openArea({
          answers: access ? { [ALICE]: access } : {},
          offers: CHECKING,
        });
        expect(area.loadOffer).not.toHaveBeenCalled();

        area.answers.set({ [ALICE]: 'admin' });
        await area.settle();

        expect(area.loadOffer).toHaveBeenCalledExactlyOnceWith(ALICE);
      },
    );

    it('is never asked for without a separate admin access', async () => {
      const area = await openArea();

      expect(area.outlet()).not.toBeNull();
      expect(area.loadOffer).not.toHaveBeenCalled();
    });

    it('is asked for once with each admin access', async () => {
      const area = await openArea({ sessions: [ALICE], offers: CHECKING });

      area.offers.set({ [ALICE]: 'unreachable' });
      await area.settle();
      area.offers.set({ [ALICE]: 'available' });
      await area.settle();
      expect(area.loadOffer).toHaveBeenCalledExactlyOnceWith(ALICE);

      // As with an access that has not asked yet.
      area.offers.set(CHECKING);
      await area.settle();
      expect(area.loadOffer).toHaveBeenCalledTimes(2);
    });

    it('is asked for as the account that was changed to', async () => {
      const area = await openArea({
        accountIds: [ALICE, BOB],
        answers: { [ALICE]: 'admin', [BOB]: 'admin' },
        offers: { ...CHECKING, [BOB]: 'checking' },
      });
      expect(area.loadOffer).toHaveBeenCalledExactlyOnceWith(ALICE);

      await area.router.navigateByUrl(
        `/admin?account=${encodeURIComponent(BOB)}`,
      );
      await area.settle();

      expect(area.loadOffer).toHaveBeenLastCalledWith(BOB);
    });
  });

  it('tells only in a toast how a change ended once the admin access is over', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const area = await openArea({
      sessions: [ALICE],
      path: `/admin/users/${encodeRoomSegment('@sam:one.example')}`,
      userPage: UserPage,
    });
    const showToast = vi.spyOn(TestBed.inject(TrnToastService), 'show');
    vi.spyOn(TestBed.inject(TrnAlertService), 'confirm$').mockReturnValue(
      of(true),
    );
    const answer$ = new Subject<void>();
    area.setLocked.mockReturnValue(answer$);
    screen.getByRole('switch', { name: 'Locked' }).click();
    await area.settle();

    area.end(ALICE);
    await area.settle();
    answer$.error(new ChangeNotConfirmedError());
    await area.settle();

    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      "About @sam:one.example: It isn't certain whether the lock was changed, because your server didn't answer clearly.",
      { variant: 'danger', duration: 0 },
    );
    expect(screen.getByTestId('server-admin-sign-in')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('server-admin-user-error')).toBeNull();
  });

  describe('when an admin sign-in is needed', () => {
    it.each([
      ['wide', true],
      ['on a phone', false],
    ])('shows its page in place of the sections, %s', async (_case, wide) => {
      const area = await openArea({
        answers: { [ALICE]: 'sign-in-needed' },
        wide,
      });

      expect(heading()).toHaveTextContent('Server admin');
      expect(screen.getByTestId('server-admin-detail')).toContainElement(
        screen.getByTestId('server-admin-sign-in'),
      );
      expect(screen.getByTestId('server-admin-close')).toBeVisible();
      expect(screen.queryByTestId('server-admin-back-to-settings')).toBeNull();
      expect(screen.queryByTestId('server-admin-tab-reports')).toBeNull();
      expect(area.outlet()).toBeNull();
    });

    const LEAD =
      "On one.example, admin access has its own sign-in. Your server's sign-in page opens and asks whether Trinity Chat may manage the server. It only lets admins through.";

    it('announces it in the element that said Checking…', async () => {
      const area = await openArea({ answers: {} });
      const region = screen.getByRole('status');
      const message = screen.getByTestId('server-admin-message');
      expect(region).toHaveTextContent(/^Checking…$/);

      // Only another account's access was ended by its server.
      area.endedByServer.set(new Set([BOB]));
      area.answers.set({ [ALICE]: 'sign-in-needed' });
      await area.settle();

      expect(screen.getByRole('status')).toBe(region);
      expect(region.textContent?.trim()).toBe(LEAD);
      expect(screen.getByText(LEAD)).toBe(message);
      expect(message).toBeVisible();
      expect(message).not.toHaveClass('sr-only');
      expect(message.closest('[aria-hidden]')).toBeNull();
    });

    it('announces first that the server ended the access, in an element that was there before', async () => {
      const area = await openArea({ sessions: [ALICE] });
      const region = screen
        .getAllByRole('status')
        .find((element) => element.textContent?.trim() === '')!;

      area.endedByServer.set(new Set([ALICE]));
      area.sessions.set(new Set());
      area.answers.set({ [ALICE]: 'sign-in-needed' });
      await area.settle();

      const ended = screen.getByTestId('server-admin-sign-in-ended');
      expect(ended).toHaveTextContent(
        /^Your admin access has ended Your server no longer accepts it\. If a change was still running, check whether it was made\.$/,
      );
      expect(ended).toBeVisible();
      expect(ended.closest('[aria-hidden]')).toBeNull();
      expect(ended.nextElementSibling).toBe(screen.getByText(LEAD));
      expect(region).toContainElement(ended);
      expect(region).toContainElement(screen.getByText(LEAD));
      expect(screen.getAllByText('Your admin access has ended')).toHaveLength(
        1,
      );
      expect(heading()).toHaveFocus();
    });
  });

  it('opens nothing for a row it does not know', async () => {
    const area = await openArea({ path: '/admin/users' });

    area.page['openSection']('unknown');
    await area.settle();

    expect(area.nav.path()).toBe('users');
  });

  describe('End admin access', () => {
    const row = () => screen.queryByTestId('server-admin-end-access');

    it('is there only with a separate admin access', async () => {
      await openArea();

      expect(row()).toBeNull();
    });

    it.each([
      ['beside a section', true, '/admin/users'],
      ['in the directory of a phone', false, '/admin'],
    ])(
      'ends the access at once and stays at the address, %s',
      async (_case, wide, path) => {
        const area = await openArea({ sessions: [ALICE], wide, path });
        const url = area.router.url;
        expect(row()).toHaveTextContent('End admin access');
        expect(row()).not.toHaveAttribute('aria-current');
        expect(
          screen
            .getByTestId('server-admin-tab-codes')
            .compareDocumentPosition(row()!),
        ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        row()!.focus();

        row()!.click();
        await area.settle();

        expect(area.end).toHaveBeenCalledExactlyOnceWith(ALICE);
        // Once more than on opening, which the answer kept by the service serves: a refresh would ask.
        expect(area.loadAll).toHaveBeenCalledTimes(2);
        expect(area.refresh).not.toHaveBeenCalled();
        expect(TestBed.inject(TrnSurfaceService).hasOpen()).toBe(false);
        expect(area.router.url).toBe(url);
        expect(screen.getByTestId('server-admin-sign-in')).toBeVisible();
        expect(row()).toBeNull();
        expect(heading()).toHaveTextContent('Server admin');
        expect(heading()).toHaveFocus();
      },
    );

    it.each([true, false])(
      'can be used too when the check failed that needs the access, wide: %s',
      async (wide) => {
        const area = await openArea({
          answers: { [ALICE]: 'unreachable' },
          sessions: [ALICE],
          wide,
        });
        screen.getByRole('button', { name: 'Back to server settings' }).click();
        expect(area.openSurface).toHaveBeenCalledOnce();
        row()!.focus();

        row()!.click();
        await area.settle();

        expect(area.end).toHaveBeenCalledExactlyOnceWith(ALICE);
        expect(screen.getByTestId('server-admin-sign-in')).toBeVisible();
        expect(row()).toBeNull();
        expect(heading()).toHaveFocus();
      },
    );

    it('leaves the account out of the ones to pick from', async () => {
      const area = await openArea({
        accountIds: [ALICE, BOB],
        answers: { [ALICE]: 'admin', [BOB]: 'admin' },
        sessions: [ALICE],
      });
      await area.router.navigateByUrl(
        `/admin/users?account=${encodeURIComponent(BOB)}`,
      );
      await area.settle();
      expect(row()).toBeNull();
      expect(screen.getByTestId('server-admin-account-picker')).toBeVisible();

      area.answers.set({ [ALICE]: 'sign-in-needed', [BOB]: 'admin' });
      await area.settle();

      expect(screen.queryByTestId('server-admin-account-picker')).toBeNull();
    });
  });

  it.each([
    ['not-admin', 'notAdmin'],
    ['separate-sign-in', 'separateSignIn'],
    ['unavailable', 'unavailable'],
    ['unreachable', 'unreachable'],
  ] as const)(
    'says what %s means, as Settings does, with a way back there',
    async (answer, settingsKey) => {
      const area = await openArea({ answers: { [ALICE]: answer } });

      expect(screen.getByTestId('server-admin-message')).toHaveTextContent(
        sourceMessage('settings', `server.admin.${settingsKey}`)!,
      );
      expect(area.outlet()).toBeNull();
      expect(screen.queryByTestId('server-admin-tab-reports')).toBeNull();

      screen.getByRole('button', { name: 'Back to server settings' }).click();
      expect(area.openSurface).toHaveBeenCalledExactlyOnceWith({
        surface: { kind: 'settings', section: 'server' },
      });
    },
  );

  it('shows the message on a phone too, in place of the directory', async () => {
    await openArea({ answers: { [ALICE]: 'not-admin' }, wide: false });

    expect(screen.getByTestId('server-admin-message')).toBeVisible();
    expect(screen.getByTestId('server-admin-detail')).not.toHaveClass(
      'settings-pane--hidden',
    );
  });

  it('only says that it is checking until the answer is there', async () => {
    const area = await openArea({ answers: {} });

    expect(screen.getByTestId('server-admin-message')).toHaveTextContent(
      'Checking…',
    );
    expect(area.outlet()).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Back to server settings' }),
    ).toBeNull();
  });

  it('takes the pages away once the account is no longer an admin', async () => {
    const area = await openArea();

    area.answers.set({ [ALICE]: 'not-admin' });
    await area.settle();

    expect(area.outlet()).toBeNull();
    expect(screen.getByTestId('server-admin-message')).toHaveTextContent(
      'Not an admin on this server',
    );
    expect(heading()).toHaveFocus();
  });

  it('leaves for the rooms when server administration is turned off', async () => {
    const area = await openArea();

    area.serverAdmin.set(false);
    await area.settle();

    expect(area.router.url).toBe('/rooms');
  });

  describe('the account', () => {
    it('is plain text while there is no other to change to', async () => {
      await openArea({
        accountIds: [ALICE, BOB],
        answers: { [ALICE]: 'admin', [BOB]: 'not-admin' },
      });

      expect(screen.getByTestId('server-admin-account')).toHaveTextContent(
        /one\.example\s*@alice:one\.example/,
      );
      expect(screen.queryByTestId('server-admin-account-picker')).toBeNull();
    });

    it('is picked among the accounts that are admins', async () => {
      const area = await openArea({
        accountIds: [ALICE, BOB, '@carol:three.example'],
        answers: {
          [ALICE]: 'admin',
          [BOB]: 'admin',
          '@carol:three.example': 'not-admin',
        },
      });

      screen
        .getByRole('button', { name: /Change account.*one\.example/ })
        .click();
      await area.settle();
      const choices = within(screen.getByRole('menu')).getAllByRole(
        'menuitemradio',
      );
      expect(choices.map((choice) => choice.textContent)).toEqual([
        expect.stringContaining(ALICE),
        expect.stringContaining(BOB),
      ]);
      expect(choices[0]).toHaveAttribute('aria-checked', 'true');

      choices[1].click();
      expect(area.openSurface).toHaveBeenCalledExactlyOnceWith({
        surface: { kind: 'server-admin', section: 'reports', accountId: BOB },
      });
    });

    it('can still be changed to an admin when this one is not', async () => {
      await openArea({
        accountIds: [ALICE, BOB],
        answers: { [ALICE]: 'not-admin', [BOB]: 'admin' },
      });

      expect(
        screen.getByTestId('server-admin-account-picker'),
      ).toHaveTextContent(ALICE);
    });

    it('can be changed on a phone too when this one is not an admin', async () => {
      const area = await openArea({
        accountIds: [ALICE, BOB],
        answers: { [ALICE]: 'not-admin', [BOB]: 'admin' },
        wide: false,
      });
      expect(
        screen.getByRole('button', { name: 'Back to server settings' }),
      ).toBeVisible();
      const picker = screen.getByTestId('server-admin-account-picker');
      expect(screen.getByTestId('server-admin-detail')).toContainElement(
        picker,
      );

      picker.click();
      await area.settle();
      screen.getByRole('menuitemradio', { name: new RegExp(BOB) }).click();
      expect(area.openSurface).toHaveBeenCalledExactlyOnceWith({
        surface: { kind: 'server-admin', section: null, accountId: BOB },
      });
    });

    it('leaves focus on the heading once a phone shows the directory again', async () => {
      const area = await openArea({
        answers: { [ALICE]: 'not-admin' },
        wide: false,
      });

      area.answers.set({ [ALICE]: 'admin' });
      await area.settle();

      expect(screen.queryByTestId('server-admin-message')).toBeNull();
      expect(heading()).toHaveTextContent('Server admin');
      expect(heading()).toHaveFocus();
    });

    it('is only named on a phone when there is no other to change to', async () => {
      await openArea({ answers: { [ALICE]: 'not-admin' }, wide: false });

      expect(screen.getByTestId('server-admin-context')).toHaveTextContent(
        'one.example · @alice',
      );
      expect(screen.queryByTestId('server-admin-account-picker')).toBeNull();
    });

    it('is named beside Back above a section on a phone', async () => {
      await openArea({ wide: false, path: '/admin/reports' });

      const context = screen.getByTestId('server-admin-context');
      expect(context).toHaveTextContent('one.example · @alice');
      expect(context.previousElementSibling).toBe(
        screen.getByTestId('server-admin-mobile-back'),
      );
    });
  });

  describe('the heading', () => {
    it('names the open item, and takes focus when it changes', async () => {
      const area = await openArea();
      expect(heading()).toHaveFocus();
      heading().blur();

      area.nav.itemTitle.set('Crypto Deals');
      await area.settle();

      expect(heading()).toHaveTextContent('Crypto Deals');
      expect(heading()).toHaveFocus();
    });

    it("shows the open item's picture and ID beside its name", async () => {
      const area = await openArea({ path: '/admin/reports/message/12' });
      expect(screen.queryByTestId('server-admin-item-id')).toBeNull();

      area.nav.itemTitle.set('Crypto Deals');
      area.nav.itemIdentity.set({ id: '@deals:one.example', avatarMxc: null });
      await area.settle();
      expect(screen.getByTestId('server-admin-item-avatar')).toBeVisible();
      expect(screen.getByTestId('server-admin-item-id')).toHaveTextContent(
        '@deals:one.example',
      );
      expect(screen.queryByTestId('server-admin-item-badges')).toBeNull();

      area.nav.itemIdentity.set({
        id: '@deals:one.example',
        avatarMxc: null,
        badges: [{ text: 'Suspended', variant: 'warning' }],
      });
      await area.settle();
      const badges = screen.getByTestId('server-admin-item-badges');
      expect(badges).toHaveTextContent('Suspended');
      expect(heading()).toHaveAccessibleName('Crypto Deals');
      // The picture and badges sit in the heading, not in the page below it.
      expect(heading().nextElementSibling).toBe(badges);
      expect(
        screen.getByTestId('server-admin-item-avatar').nextElementSibling,
      ).toContainElement(heading());

      // Without a name the ID is the heading, and is not said twice.
      area.nav.itemTitle.set('@deals:one.example');
      await area.settle();
      expect(screen.getByTestId('server-admin-item-avatar')).toBeVisible();
      expect(screen.queryByTestId('server-admin-item-id')).toBeNull();

      screen.getByTestId('server-admin-back').click();
      await area.settle();
      expect(screen.queryByTestId('server-admin-item-avatar')).toBeNull();
    });

    it('shows a room in its shape, with its address in place of its ID', async () => {
      const area = await openArea({ path: '/admin/reports/message/12' });

      area.nav.itemTitle.set('Lounge');
      area.nav.itemIdentity.set({
        id: '!lounge:one.example',
        detail: '#lounge:one.example',
        shape: 'place',
        avatarMxc: null,
      });
      await area.settle();

      expect(screen.getByTestId('server-admin-item-avatar')).toHaveAttribute(
        'data-shape',
        'place',
      );
      expect(screen.getByTestId('server-admin-item-id')).toHaveTextContent(
        /^#lounge:one\.example$/,
      );
    });

    it('waits for an open dialog to close before it takes focus', async () => {
      const area = await openArea({ answers: { [ALICE]: 'unreachable' } });
      screen.getByTestId('server-admin-back-to-settings').focus();
      const dialog = TestBed.inject(TrnSurfaceService).open(DialogComponent);
      await area.settle();
      screen.getByTestId('in-dialog').focus();

      area.answers.set({ [ALICE]: 'admin' });
      await area.settle();
      expect(area.outlet()).not.toBeNull();
      expect(screen.getByTestId('in-dialog')).toHaveFocus();

      // The button that opened the dialog is gone, so focus can't return to it.
      dialog.close();
      await area.settle();
      expect(heading()).toHaveTextContent('Reports');
      expect(heading()).toHaveFocus();
    });

    it('leaves focus to the opener of a dialog that changed nothing', async () => {
      const area = await openArea({ answers: { [ALICE]: 'unreachable' } });
      const opener = screen.getByTestId('server-admin-back-to-settings');
      opener.focus();
      const dialog = TestBed.inject(TrnSurfaceService).open(DialogComponent);
      await area.settle();

      dialog.close();
      await area.settle();

      expect(opener).toHaveFocus();
    });
  });

  describe('the button beside the heading', () => {
    const button = () => screen.queryByTestId('server-admin-users-new');
    const newAccount = (run = vi.fn()): HeadingAction => ({
      text: 'New account',
      icon: 'user-plus',
      testId: 'server-admin-users-new',
      run,
    });

    it.each([
      ['wide', true],
      ['on a phone', false],
    ])('is the one the section sets, %s', async (_case, wide) => {
      const area = await openArea({ path: '/admin/reports', wide });
      expect(button()).toBeNull();
      const run = vi.fn();

      area.nav.headingAction.set(newAccount(run));
      await area.settle();
      expect(button()).toHaveAccessibleName('New account');
      expect(button()!.parentElement).toContainElement(heading());
      expect(button()!.parentElement).not.toContainElement(
        screen.getByTestId('server-admin-close'),
      );

      button()!.click();
      expect(run).toHaveBeenCalledOnce();
    });

    it('stays the same element when its text changes', async () => {
      const area = await openArea();
      area.nav.headingAction.set(newAccount());
      await area.settle();
      const before = button();

      area.nav.headingAction.set({ ...newAccount(), text: 'Új fiók' });
      await area.settle();

      expect(button()).toHaveTextContent('Új fiók');
      expect(button()).toBe(before);
    });

    it('waits, with a reason and its focus, while it is busy', async () => {
      const area = await openArea();
      const run = vi.fn();
      area.nav.headingAction.set(newAccount(run));
      await area.settle();
      expect(button()).not.toHaveAttribute('aria-disabled');
      button()!.focus();

      area.nav.headingAction.set({ ...newAccount(run), busy: true });
      await area.settle();
      expect(button()).toHaveAttribute('aria-disabled', 'true');
      expect(button()).toHaveAccessibleDescription('Working…');
      expect(button()).toHaveFocus();
      button()!.click();
      expect(run).not.toHaveBeenCalled();

      area.nav.headingAction.set({ ...newAccount(run), busy: false });
      await area.settle();
      expect(button()).toHaveFocus();
      button()!.click();
      expect(run).toHaveBeenCalledOnce();
    });

    it('goes with its section, for an item as for the directory', async () => {
      const area = await openArea({ path: '/admin/reports', wide: false });
      area.nav.headingAction.set(newAccount());
      await area.settle();

      screen.getAllByTestId('server-admin-report')[0].click();
      await area.settle();
      expect(area.nav.itemOpen()).toBe(true);
      expect(button()).toBeNull();

      area.nav.headingAction.set(newAccount());
      screen.getByTestId('server-admin-mobile-back').click();
      await area.settle();
      screen.getByTestId('server-admin-mobile-back').click();
      await area.settle();
      expect(area.nav.path()).toBe('');
      expect(button()).toBeNull();
    });

    it('is gone once a user is opened from the list that set it', async () => {
      const area = await openArea({ path: '/admin/users' });
      expect(button()).toBeVisible();

      screen.getAllByTestId('server-admin-user')[0].click();
      await area.settle();

      expect(area.nav.itemOpen()).toBe(true);
      expect(button()).toBeNull();
    });

    it('takes focus back when New account is cancelled', async () => {
      const area = await openArea({ path: '/admin/users' });
      button()!.focus();
      button()!.click();
      await area.settle();
      expect(screen.getByLabelText('Username')).toHaveFocus();

      screen.getByTestId('server-admin-new-account-cancel').click();
      await area.settle();

      expect(screen.queryByLabelText('Username')).toBeNull();
      expect(button()).toHaveFocus();
    });

    it('is not there for an account that is no admin', async () => {
      const area = await openArea();
      area.nav.headingAction.set(newAccount());
      area.answers.set({ [ALICE]: 'not-admin' });
      await area.settle();

      expect(button()).toBeNull();
    });
  });

  describe('a list, on return from an item', () => {
    const rows = () => screen.getAllByTestId('server-admin-report');

    it.each([
      ['whose name was shown', 'Crypto Deals'],
      ['whose name never loaded', null],
    ])(
      'keeps its rows and focuses the one that was opened, %s',
      async (_case, title) => {
        const area = await openArea();
        rows()[1].click();
        await area.settle();
        expect(area.nav.path()).toBe('reports/message/12');
        area.nav.itemTitle.set(title);
        await area.settle();

        screen.getByTestId('server-admin-back').click();
        await area.settle();

        expect(rows()).toHaveLength(2);
        expect(area.messageReports).toHaveBeenCalledOnce();
        expect(rows()[1]).toHaveFocus();
        // The app moves focus once more, to what the page marks.
        expect(rows()[1]).toHaveAttribute('data-route-focus');
        expect(rows()[0]).not.toHaveAttribute('data-route-focus');
      },
    );

    it('keeps the search, the filter and the users found', async () => {
      const area = await openArea({ path: '/admin/users' });
      expect(area.messageReports).not.toHaveBeenCalled();
      const found = () => screen.getAllByTestId('server-admin-user');
      const field = () => screen.getByRole('searchbox');
      const filter = () => screen.getByTestId('server-admin-users-deactivated');
      filter().click();
      fireEvent.input(field(), { target: { value: 'example' } });
      await waitFor(() =>
        expect(area.users).toHaveBeenLastCalledWith(
          ALICE,
          expect.objectContaining({ search: 'example', deactivated: true }),
        ),
      );
      await area.settle();
      area.users.mockClear();

      found()[1].click();
      await area.settle();
      expect(area.nav.path()).toBe(
        `users/${encodeRoomSegment('@sam:one.example')}`,
      );
      screen.getByRole('button', { name: 'Back to Users' }).click();
      await area.settle();

      expect(field()).toHaveValue('example');
      expect(filter()).toHaveAttribute('aria-pressed', 'true');
      expect(found()[1]).toHaveFocus();
      expect(area.users).not.toHaveBeenCalled();
    });

    it.each([
      ['the only one', LOUNGE, 0],
      ['one of many', COINS, 30],
    ])('focuses the member that was opened, %s', async (_case, room, index) => {
      const area = await openArea({
        path: `/admin/rooms/${encodeRoomSegment(room)}/members`,
      });
      const members = () => screen.getAllByTestId('server-admin-room-member');
      members()[index].click();
      await area.settle();
      expect(area.nav.section()).toBe('users');

      screen.getByTestId('server-admin-back').click();
      await area.settle();

      expect(heading()).toHaveTextContent('Members');
      expect(members()[index]).toHaveFocus();
    });

    describe("focuses the room that was opened from a user's rooms", () => {
      const rows = () => screen.queryAllByTestId('server-admin-user-room');
      const openRoom = async () => {
        const area = await openArea({
          path: `/admin/users/${encodeRoomSegment('@sam:one.example')}/rooms`,
          userPage: UserPage,
        });
        rows()[1].click();
        await area.settle();
        expect(area.nav.path()).toBe(`rooms/${encodeRoomSegment(LOUNGE)}`);
        area.summary.mockClear();
        return area;
      };

      it('with the rows it kept', async () => {
        const area = await openRoom();

        screen.getByTestId('server-admin-back').click();
        await area.settle();

        expect(area.summary).not.toHaveBeenCalled();
        expect(rows()[1]).toHaveFocus();
      });

      it("with rows read again, after a member's page ended the list", async () => {
        const area = await openRoom();
        screen.getByTestId('server-admin-room-members').click();
        await area.settle();
        screen.getByTestId('server-admin-room-member').click();
        await area.settle();
        expect(screen.getByTestId('server-admin-user-page')).toBeVisible();
        const lounge$ = new Subject<AdminRoomSummary>();
        area.summary.mockImplementation((_accountId, roomId) =>
          roomId === LOUNGE ? lounge$ : of(summaryOf(roomId)),
        );

        for (let step = 0; step < 3; step++) {
          screen.getByTestId('server-admin-back').click();
          await area.settle();
        }
        expect(area.summary).toHaveBeenCalledTimes(2);
        expect(rows()).toHaveLength(0);

        lounge$.next(summaryOf(LOUNGE));
        lounge$.complete();
        await area.settle();

        expect(heading()).toHaveTextContent('Rooms');
        expect(rows()[1]).toHaveFocus();
      });
    });

    it('leaves focus to the heading when the row is not there', async () => {
      const area = await openArea({ path: '/admin/reports/message/99' });

      screen.getByTestId('server-admin-back').click();
      await area.settle();

      expect(heading()).toHaveFocus();
    });
  });

  describe('the members of a room', () => {
    const rows = () => screen.queryAllByTestId('server-admin-room-member');
    const membersOf = (roomId: string) =>
      `/admin/rooms/${encodeRoomSegment(roomId)}/members`;

    /** Shows 100 members, then opens the page of one. */
    async function openMember(area: Awaited<ReturnType<typeof openArea>>) {
      screen.getByTestId('server-admin-members-load-more').click();
      await area.settle();
      expect(rows()).toHaveLength(100);
      rows()[70].click();
      await area.settle();
      expect(area.nav.section()).toBe('users');
    }

    it("stay as they were on return from a member's page", async () => {
      const area = await openArea({ path: membersOf(COINS) });
      await openMember(area);

      screen.getByTestId('server-admin-back').click();
      await area.settle();

      expect(rows()).toHaveLength(100);
      expect(heading()).toHaveTextContent('Members');
      expect(area.members).toHaveBeenCalledOnce();
    });

    it("are read anew when opened from the room's page again", async () => {
      const area = await openArea({
        path: `/admin/rooms/${encodeRoomSegment(COINS)}`,
      });
      screen.getByTestId('server-admin-room-members').click();
      await area.settle();
      await openMember(area);
      screen.getByTestId('server-admin-back').click();
      await area.settle();
      screen.getByTestId('server-admin-back').click();
      await area.settle();
      expect(area.members).toHaveBeenCalledOnce();

      screen.getByTestId('server-admin-room-members').click();
      await area.settle();

      expect(rows()).toHaveLength(50);
      expect(area.members).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['another room', LOUNGE, ALICE, 1],
      ['another account', COINS, CAROL, 50],
    ])(
      "are read anew for %s after a member's page",
      async (_case, roomId, accountId, shown) => {
        const area = await openArea({
          path: membersOf(COINS),
          accountIds: [ALICE, CAROL],
          answers: { [ALICE]: 'admin', [CAROL]: 'admin' },
        });
        await openMember(area);

        await area.router.navigateByUrl(
          `${membersOf(roomId)}?account=${encodeURIComponent(accountId)}`,
        );
        await area.settle();

        expect(rows()).toHaveLength(shown);
        expect(area.members).toHaveBeenCalledTimes(2);
        expect(area.members).toHaveBeenLastCalledWith(accountId, roomId);
      },
    );

    it("are not asked for as another account while a member's page is open", async () => {
      const area = await openArea({
        path: membersOf(COINS),
        accountIds: [ALICE, CAROL],
        answers: { [ALICE]: 'admin', [CAROL]: 'admin' },
      });
      await openMember(area);

      await area.router.navigateByUrl(
        `/admin/users?account=${encodeURIComponent(CAROL)}`,
      );
      await area.settle();

      expect(area.members).toHaveBeenCalledOnce();
    });
  });

  it('leads back from an open item to its section beside the directory', async () => {
    const area = await openArea({ path: '/admin/reports/message/1' });

    screen.getByRole('button', { name: 'Back to Reports' }).click();
    await area.settle();

    expect(area.nav.itemOpen()).toBe(false);
    expect(screen.queryByTestId('server-admin-back')).toBeNull();
  });

  it('names no list on Back when it leads to another item', async () => {
    const area = await openArea({ path: '/admin/reports/message/12' });
    area.nav.openItem('users', encodeRoomSegment('@sam:one.example'));
    await area.settle();

    screen.getByRole('button', { name: 'Back' }).click();
    await area.settle();

    expect(area.nav.path()).toBe('reports/message/12');
    expect(
      screen.getByRole('button', { name: 'Back to Reports' }),
    ).toBeVisible();
  });

  it('opens a section from the directory on a phone and steps back to it', async () => {
    const area = await openArea({ wide: false });
    expect(heading()).toHaveTextContent('Server admin');

    screen.getByTestId('server-admin-tab-reports').click();
    await area.settle();
    expect(area.nav.section()).toBe('reports');
    expect(heading()).toHaveTextContent('Reports');

    screen.getByTestId('server-admin-mobile-back').click();
    await area.settle();
    expect(area.nav.section()).toBeNull();
  });
});
