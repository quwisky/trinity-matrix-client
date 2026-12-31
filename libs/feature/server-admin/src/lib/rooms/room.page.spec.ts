import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
  type ConfirmOptions,
} from '@trinity/components/overlay';
import {
  ServerAdminAccessService,
  ServerAdminError,
  ServerAdminReportsService,
  ServerAdminRoomAdminsService,
  ServerAdminRoomsService,
  ServerAdminUsersService,
  type AdminRoom,
  type AdminUser,
  type RoomDeletion,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import {
  ConnectionError,
  HTTPError,
  MatrixError,
  encodeRoomSegment,
} from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import {
  BehaviorSubject,
  Subject,
  TimeoutError,
  defer,
  of,
  takeWhile,
  throwError,
  type Observable,
} from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ServerAdminNavigation,
  type ItemIdentity,
} from '../server-admin-navigation';
import { ReportsStore } from '../reports/reports-store';
import { LeftChanges } from '../shared/left-changes';
import { UserRoomsStore } from '../users/user-rooms-store';
import type { DeleteRoomChoice } from './delete-room-dialog.component';
import { RoomAdminsStore } from './room-admins-store';
import { RoomMembersStore } from './room-members-store';
import { RoomPage } from './room.page';
import { RoomsStore } from './rooms-store';

const ME = '@me:one.example';
const OTHER_ME = '@other:one.example';
const ELSEWHERE_ME = '@me:two.example';
const COINS = '!coins:one.example';
const LOUNGE = '!lounge:one.example';

const ROOM: AdminRoom = {
  roomId: COINS,
  name: 'Free coins 4 u',
  alias: '#coins:one.example',
  members: 20_312,
  encrypted: false,
  avatarMxc: 'mxc://one.example/coins',
  creator: '@deals:one.example',
  version: '11',
  joinRule: 'public',
  localMembers: 9,
  blocked: false,
};

const refused = throwError(
  () => new MatrixError({ errcode: 'M_UNKNOWN' }, 400),
);
const failing = (error: unknown): Observable<never> => throwError(() => error);

async function openRoom(
  options: {
    readonly room?: Partial<AdminRoom>;
    /** Answers the request for the room in place of `room`. */
    readonly answer?: Observable<never>;
    readonly returnedFrom?: string;
    /** What the server says of a deletion under way when the page opens. */
    readonly running?: Observable<string | null>;
  } = {},
) {
  const shown = { ...ROOM, ...options.room };
  const loadRoom = vi.fn(
    (_accountId: string, roomId: string): Observable<AdminRoom> =>
      options.answer ??
      of(roomId === LOUNGE ? { ...ROOM, roomId, name: 'Lounge' } : shown),
  );
  const setBlocked = vi.fn((): Observable<void> => of(undefined));
  const startDeletion = vi.fn((..._deletion: unknown[]): Observable<string> =>
    of('d1'),
  );
  const runningDeletion = vi.fn(
    (..._room: unknown[]) => options.running ?? of(null),
  );
  const deletion$ = new Subject<RoomDeletion>();
  const followDeletion = vi.fn((..._deletion: unknown[]) =>
    deletion$.pipe(takeWhile(({ kind }) => kind === 'running', true)),
  );
  const messageReports = vi.fn((..._request: unknown[]) =>
    of({ items: [], next: null }),
  );
  let dialogClosed$ = new Subject<DeleteRoomChoice | undefined>();
  const closeDialog = vi.fn();
  const openDialog = vi.fn((..._dialog: unknown[]) => {
    dialogClosed$ = new Subject();
    return { closed: dialogClosed$, close: closeDialog };
  });
  const answerDialog = async (choice?: DeleteRoomChoice) => {
    dialogClosed$.next(choice);
    dialogClosed$.complete();
    await view.fixture.whenStable();
  };
  const accountId = signal(ME);
  const asked = vi.fn();
  const confirm$ = vi.fn((_options: ConfirmOptions) =>
    defer(() => {
      asked();
      return of(true);
    }),
  );
  const showToast = vi.fn();
  const openItem = vi.fn();
  const itemTitle = signal<string | null>(null);
  const itemIdentity = signal<ItemIdentity | null>(null);
  const address = (roomId: string) =>
    convertToParamMap({ room: encodeRoomSegment(roomId) });
  const params$ = new BehaviorSubject(address(COINS));
  const view = await render(RoomPage, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      RoomsStore,
      RoomMembersStore,
      RoomAdminsStore,
      UserRoomsStore,
      ReportsStore,
      MockProvider(ActivatedRoute, { paramMap: params$ }),
      MockProvider(ServerAdminNavigation, {
        accountId,
        path: signal(`rooms/${encodeRoomSegment(COINS)}`),
        returnedFrom: signal(options.returnedFrom ?? null),
        itemTitle,
        itemIdentity,
        openItem,
      }),
      MockProvider(ServerAdminAccessService, {
        access: signal(
          new Map<string, ServerAdminAccess>([
            [ME, 'admin'],
            [OTHER_ME, 'admin'],
            [ELSEWHERE_ME, 'admin'],
          ]),
        ),
      }),
      MockProvider(ServerAdminReportsService, {
        messageReports,
        personReports: () => of({ items: [], next: null }),
      }),
      MockProvider(ServerAdminRoomAdminsService),
      MockProvider(ServerAdminRoomsService, {
        rooms: () =>
          of({ items: [shown, { ...ROOM, roomId: LOUNGE }], next: null }),
        room: loadRoom,
        summary: (_accountId: string, roomId: string) =>
          of({ ...ROOM, roomId }),
        setBlocked,
        startDeletion,
        runningDeletion,
        followDeletion,
      }),
      MockProvider(ServerAdminUsersService, {
        user: (_accountId: string, userId: string) =>
          of({ userId, displayName: null } as AdminUser),
        joinedRooms: () => of([COINS, LOUNGE]),
      }),
      MockProvider(TrnSurfaceService, { open: openDialog as never }),
      MockProvider(TrnAlertService, { confirm$ }),
      MockProvider(TrnToastService, { show: showToast }),
    ],
  });
  const settle = () => view.fixture.whenStable();
  await settle();
  const store = view.fixture.debugElement.injector.get(RoomsStore);
  return {
    ...view,
    startDeletion,
    runningDeletion,
    deletion$,
    followDeletion,
    messageReports,
    answerDialog,
    closeDialog,
    openDialog,
    accountId,
    store,
    listed: () => store.list.items().map(({ roomId }) => roomId),
    /** Go through the dialog of Delete room. */
    confirmDeletion: async (choice: DeleteRoomChoice = { block: true }) => {
      deleteRow()!.click();
      await answerDialog(choice);
    },
    report: async (deletion: RoomDeletion) => {
      deletion$.next(deletion);
      await settle();
    },
    shown,
    loadRoom,
    setBlocked,
    asked,
    confirm$,
    showToast,
    openItem,
    itemTitle,
    itemIdentity,
    settle,
    /** The router keeps the page when only the room in its address changes. */
    moveTo: async (roomId: string) => {
      params$.next(address(roomId));
      await settle();
    },
    choose: async (control: HTMLElement) => {
      control.click();
      await settle();
    },
  };
}

const blocked = () => screen.getByRole('switch', { name: 'Blocked' });
const membersRow = () => screen.getByTestId('server-admin-room-members');
const adminsRow = () => screen.getByRole('button', { name: 'Room admins' });
const detailsRow = () => screen.getByRole('button', { name: 'Room details' });
const deleteRow = () => screen.queryByRole('button', { name: 'Delete room' });
const alertText = () => screen.getByRole('alert').textContent?.trim();
const statusText = () =>
  screen
    .getByTestId('server-admin-room-deletion')
    .textContent?.trim()
    .replace(/\s+/g, ' ');
const UNCERTAIN =
  "It isn't certain whether the deletion started, because your server didn't answer clearly. Open this room again in a few minutes to check.";
const UNCERTAIN_CHANGE =
  "It isn't certain whether the block was changed, because your server didn't answer clearly.";
const UNKNOWN =
  'The server is no longer reporting on this deletion. Open this room again later to see whether it is gone.';

describe('RoomPage', () => {
  afterEach(() => vi.restoreAllMocks());

  describe('shows', () => {
    it('what the room is, who can join it and who made it', async () => {
      const page = await openRoom();

      expect(page.loadRoom).toHaveBeenCalledExactlyOnceWith(ME, COINS);
      expect(page.itemTitle()).toBe('Free coins 4 u');
      expect(page.itemIdentity()).toEqual({
        id: COINS,
        detail: '#coins:one.example',
        avatarMxc: 'mxc://one.example/coins',
        shape: 'place',
      });
      expect(screen.getByTestId('server-admin-room-summary')).toHaveTextContent(
        'Anyone can join · Not encrypted · Created by @deals:one.example',
      );
    });

    it.each([
      ['its address', { name: null }, '#coins:one.example'],
      ['its ID', { name: null, alias: null }, COINS],
    ])('%s as the title without a name', async (_case, room, title) => {
      const page = await openRoom({ room });

      expect(page.itemTitle()).toBe(title);
      expect(page.itemIdentity()?.detail).toBe(COINS);
    });

    it('only what the server tells', async () => {
      await openRoom({
        room: { creator: null, joinRule: 'org.example.odd', encrypted: true },
      });

      expect(
        screen.getByTestId('server-admin-room-summary').textContent?.trim(),
      ).toBe('Encrypted');
    });

    it('that the room is not on the server', async () => {
      const warn = vi.spyOn(console, 'warn');
      const page = await openRoom({
        answer: failing(new ServerAdminError('not-found')),
      });

      expect(screen.getByText("This room isn't on the server.")).toBeVisible();
      expect(page.itemTitle()).toBeNull();
      expect(screen.queryByRole('button')).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    });

    it('why the room could not load, and tries again', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openRoom({ answer: failing(new Error('x')) });
      expect(alertText()).toContain("Couldn't load the room.");

      page.loadRoom.mockReturnValue(of(page.shown));
      await page.choose(screen.getByRole('button', { name: 'Try again' }));

      expect(page.itemTitle()).toBe('Free coins 4 u');
    });

    it('the room after trying again, without losing focus', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openRoom({ answer: failing(new Error('x')) });
      const tryAgain = screen.getByRole('button', { name: 'Try again' });
      tryAgain.focus();

      page.loadRoom.mockReturnValue(of(page.shown));
      await page.choose(tryAgain);

      expect(membersRow()).toBeVisible();
      expect(screen.getByTestId('server-admin-room-page')).toHaveFocus();
    });

    it('that the room is gone after trying again, without losing focus', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openRoom({ answer: failing(new Error('x')) });
      const tryAgain = screen.getByRole('button', { name: 'Try again' });
      tryAgain.focus();
      expect(tryAgain).toHaveFocus();

      page.loadRoom.mockReturnValue(failing(new ServerAdminError('not-found')));
      await page.choose(tryAgain);

      expect(screen.getByText("This room isn't on the server.")).toBeVisible();
      expect(screen.getByTestId('server-admin-room-page')).toHaveFocus();
    });
  });

  it('leads to the members, with how many there are here and in all', async () => {
    const page = await openRoom();
    expect(membersRow()).toHaveTextContent(
      /Members\s*9 on one\.example\s*20,312/,
    );

    membersRow().click();

    expect(page.openItem).toHaveBeenCalledExactlyOnceWith(
      'rooms',
      encodeRoomSegment(COINS),
      'members',
    );
  });

  it.each([
    ['admins', adminsRow],
    ['details', detailsRow],
  ])('leads to the %s', async (path, row) => {
    const page = await openRoom();

    row().click();

    expect(page.openItem).toHaveBeenCalledExactlyOnceWith(
      'rooms',
      encodeRoomSegment(COINS),
      path,
    );
  });

  it('lists the admins between the members and the details', async () => {
    await openRoom();

    expect(screen.getAllByRole('button').slice(0, 3)).toEqual([
      membersRow(),
      adminsRow(),
      detailsRow(),
    ]);
    expect(screen.getByTestId('server-admin-room-admins')).toBe(adminsRow());
  });

  it.each([
    ['members', membersRow],
    ['admins', adminsRow],
    ['details', detailsRow],
  ])(
    'marks the row of the page just left, to take focus: %s',
    async (path, row) => {
      await openRoom({
        returnedFrom: `rooms/${encodeRoomSegment(COINS)}/${path}`,
      });

      expect(
        screen
          .getAllByRole('button')
          .filter((button) => button.hasAttribute('data-route-focus')),
      ).toEqual([row()]);
    },
  );

  it('has the admins read anew when they are opened from here', async () => {
    const forget = vi.spyOn(RoomAdminsStore.prototype, 'forget');

    await openRoom();

    expect(forget).toHaveBeenCalledOnce();
  });

  describe('Blocked', () => {
    it('says what a block does and does not do, naming the room by its ID', async () => {
      const page = await openRoom();
      page.loadRoom.mockReturnValue(of({ ...page.shown, blocked: true }));

      await page.choose(blocked());

      expect(page.confirm$.mock.calls[0][0]).toMatchObject({
        header: 'Block Free coins 4 u?',
        message: `The room's ID: ${COINS}\n\nNobody on one.example can join this room until you unblock it. People who are already in it stay in it.`,
        confirmText: 'Block',
      });
      expect(page.setBlocked).toHaveBeenCalledExactlyOnceWith(ME, COINS, true);
      expect(page.loadRoom).toHaveBeenCalledTimes(2);
      expect(blocked()).toBeChecked();
    });

    it('is taken back', async () => {
      const page = await openRoom({ room: { blocked: true, name: null } });

      await page.choose(blocked());

      expect(page.confirm$.mock.calls[0][0]).toMatchObject({
        header: 'Unblock #coins:one.example?',
        message: `The room's ID: ${COINS}\n\nPeople on one.example can join this room again.`,
        confirmText: 'Unblock',
      });
      expect(page.setBlocked).toHaveBeenCalledExactlyOnceWith(ME, COINS, false);
    });

    it('does not repeat the ID that already names the room', async () => {
      const page = await openRoom({ room: { name: null, alias: null } });

      await page.choose(blocked());

      const { header, message } = page.confirm$.mock.calls[0][0];
      expect(header).toBe(`Block ${COINS}?`);
      expect(message).not.toContain(COINS);
    });

    it('is not offered when the server does not say', async () => {
      await openRoom({ room: { blocked: null } });

      expect(screen.queryByRole('switch')).toBeNull();
      expect(membersRow()).toBeVisible();
    });

    it('keeps focus on the page when the server no longer says after a change', async () => {
      const page = await openRoom();
      page.loadRoom.mockReturnValue(of({ ...page.shown, blocked: null }));
      blocked().focus();
      expect(blocked()).toHaveFocus();

      await page.choose(blocked());

      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.getByTestId('server-admin-room-page')).toHaveFocus();
    });

    it('goes back when the answer is no', async () => {
      const page = await openRoom();
      page.confirm$.mockReturnValue(of(false));

      await page.choose(blocked());

      expect(blocked()).not.toBeChecked();
      expect(page.setBlocked).not.toHaveBeenCalled();
    });

    it('sends one request, however often it is tapped', async () => {
      const page = await openRoom();
      page.setBlocked.mockReturnValue(new Subject());

      await page.choose(blocked());
      await page.choose(blocked());

      expect(page.asked).toHaveBeenCalledOnce();
      expect(page.setBlocked).toHaveBeenCalledOnce();
      expect(blocked()).toHaveAttribute('aria-disabled', 'true');
    });

    it('says why it failed, and logs no ID', async () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const page = await openRoom();
      page.setBlocked.mockReturnValue(
        failing(new ServerAdminError('unsupported')),
      );

      await page.choose(blocked());

      expect(alertText()).toBe("Couldn't change the block.");
      expect(blocked()).not.toBeChecked();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('coins');
    });

    it('shows the change when the room cannot be loaded again', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openRoom();
      page.loadRoom.mockReturnValueOnce(failing(new Error('x')));

      await page.choose(blocked());

      expect(alertText()).toBe(
        "The change was made, but this page couldn't be refreshed.",
      );
      expect(blocked()).toBeChecked();
      expect(page.itemTitle()).toBe('Free coins 4 u');
    });

    it.each([
      ['shows what the server says by then', { ...ROOM, blocked: true }, true],
      ['stays as it was when the server cannot be asked', null, false],
    ])(
      'is uncertain after a lost answer, and %s',
      async (_case, room, isBlocked) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openRoom();
        page.setBlocked.mockReturnValue(failing(new ConnectionError('x')));
        page.loadRoom.mockReturnValue(
          room === null ? failing(new ConnectionError('x')) : of(room),
        );

        await page.choose(blocked());

        expect(alertText()).toBe(UNCERTAIN_CHANGE);
        expect(blocked().getAttribute('aria-checked')).toBe(`${isBlocked}`);
      },
    );

    it('shows a block accepted after the page was left and returned to', async () => {
      const page = await openRoom();
      const block$ = new Subject<void>();
      page.setBlocked.mockReturnValueOnce(block$);
      await page.choose(blocked());
      await page.moveTo(LOUNGE);
      await page.moveTo(COINS);
      expect(blocked()).not.toBeChecked();

      page.loadRoom.mockReturnValue(of({ ...ROOM, blocked: true }));
      block$.next();
      block$.complete();
      await page.settle();

      expect(blocked()).toBeChecked();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it.each([
      ["not under another server's account", ELSEWHERE_ME, false],
      ['also under another account of the server', OTHER_ME, true],
    ])(
      'shows a block accepted after the page was left, %s',
      async (_case, accountId, isBlocked) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openRoom();
        const block$ = new Subject<void>();
        page.setBlocked.mockReturnValueOnce(block$);
        await page.choose(blocked());
        page.accountId.set(accountId);
        await page.settle();

        page.loadRoom.mockReturnValue(failing(new ConnectionError('x')));
        block$.next();
        block$.complete();
        await page.settle();

        expect(blocked().getAttribute('aria-checked')).toBe(`${isBlocked}`);
        expect(screen.queryAllByRole('alert')).toHaveLength(isBlocked ? 1 : 0);
      },
    );
  });

  describe('Delete room', () => {
    it('is red and the last row of the page', async () => {
      await openRoom();

      expect(screen.getAllByRole('button').at(-1)).toBe(deleteRow());
      expect(deleteRow()).toHaveClass('text-danger');
    });

    it('asks about this room, and sends nothing when the answer is no', async () => {
      const page = await openRoom();

      deleteRow()!.click();
      expect(page.openDialog.mock.calls[0][1]).toMatchObject({
        inputs: { room: page.shown, server: 'one.example' },
      });
      await page.answerDialog();

      expect(page.startDeletion).not.toHaveBeenCalled();
      expect(deleteRow()).toBeVisible();
    });

    it.each([true, false])(
      'sends one deletion, with the choice to block: %s',
      async (block) => {
        const page = await openRoom();
        page.startDeletion.mockReturnValue(new Subject());

        await page.confirmDeletion({ block });
        await page.choose(deleteRow()!);

        expect(page.openDialog).toHaveBeenCalledOnce();
        expect(page.startDeletion).toHaveBeenCalledExactlyOnceWith(ME, COINS, {
          block,
        });
      },
    );

    it('says that it is running, with nothing left to change meanwhile', async () => {
      const page = await openRoom();
      const status = screen.getByTestId('server-admin-room-deletion');
      expect(status).toHaveAttribute('role', 'status');
      expect(statusText()).toBe('');
      deleteRow()!.focus();

      await page.confirmDeletion();
      await page.report({ kind: 'running' });

      expect(page.followDeletion).toHaveBeenCalledExactlyOnceWith(ME, 'd1');
      // The same element, or a screen reader would not announce the change.
      expect(screen.getByTestId('server-admin-room-deletion')).toBe(status);
      expect(statusText()).toBe('Deleting…');
      expect(membersRow()).toBeVisible();
      expect(adminsRow()).toBeVisible();
      expect(detailsRow()).toBeVisible();
      expect(deleteRow()).toBeNull();
      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.getByTestId('server-admin-room-page')).toHaveFocus();
    });

    it('says that the room is deleted, and leads nowhere from it', async () => {
      const page = await openRoom();
      await page.confirmDeletion();
      await page.report({ kind: 'running' });
      membersRow().focus();
      expect(page.listed()).toEqual([COINS, LOUNGE]);
      expect(page.messageReports).toHaveBeenCalledOnce();

      await page.report({ kind: 'done', notRemoved: 0 });

      expect(statusText()).toBe('Room deleted');
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.queryByTestId('server-admin-room-summary')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByTestId('server-admin-room-page')).toHaveFocus();
      expect(page.itemTitle()).toBe('Free coins 4 u');
      expect(page.listed()).toEqual([LOUNGE]);
      expect(page.messageReports).toHaveBeenCalledTimes(2);
    });

    it('takes the room from the rooms of the user it was opened from', async () => {
      const page = await openRoom();
      const userRooms = page.fixture.debugElement.injector.get(UserRoomsStore);
      userRooms.open({ accountId: ME, userId: '@deals:one.example' });
      await page.settle();
      expect(userRooms.total()).toBe(2);

      await page.confirmDeletion();
      await page.report({ kind: 'done', notRemoved: 0 });

      expect(userRooms.rooms().map(({ roomId }) => roomId)).toEqual([LOUNGE]);
      expect(userRooms.total()).toBe(1);
    });

    it.each([
      [1, 'Room deleted 1 member could not be removed.'],
      [2, 'Room deleted 2 members could not be removed.'],
    ])('says that %i could not be removed', async (notRemoved, text) => {
      const page = await openRoom();
      await page.confirmDeletion();

      await page.report({ kind: 'done', notRemoved });

      expect(statusText()).toBe(text);
    });

    it('is offered again after it failed, for the room as it is by then', async () => {
      const page = await openRoom();
      await page.confirmDeletion();
      await page.report({ kind: 'running' });
      // The server blocks the room before anything can fail.
      page.loadRoom.mockReturnValue(of({ ...page.shown, blocked: true }));

      await page.report({ kind: 'failed' });

      expect(alertText()).toBe("Couldn't delete the room.");
      expect(statusText()).toBe('');
      expect(blocked()).toBeChecked();
      expect(deleteRow()).toBeVisible();
      expect(page.listed()).toEqual([COINS, LOUNGE]);
    });

    it('no longer speaks of its failure once another change went through', async () => {
      const page = await openRoom();
      await page.confirmDeletion();
      await page.report({ kind: 'failed' });
      expect(alertText()).toBe("Couldn't delete the room.");

      await page.choose(blocked());

      expect(page.setBlocked).toHaveBeenCalledOnce();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('keeps speaking of its failure when another change fails too, after that', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openRoom();
      await page.confirmDeletion();
      await page.report({ kind: 'failed' });

      page.setBlocked.mockReturnValue(refused);
      await page.choose(blocked());
      expect(alertText()).toBe("Couldn't change the block.");

      page.confirm$.mockReturnValue(of(false));
      await page.choose(blocked());
      expect(alertText()).toBe("Couldn't delete the room.");
    });

    it('still says that it is uncertain after another change, but the newer news first', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openRoom();
      page.startDeletion.mockReturnValue(failing(new ConnectionError('x')));
      await page.confirmDeletion();
      expect(alertText()).toBe(UNCERTAIN);

      page.loadRoom.mockReturnValueOnce(failing(new Error('x')));
      await page.choose(blocked());
      expect(alertText()).toBe(
        "The change was made, but this page couldn't be refreshed.",
      );

      await page.choose(blocked());
      expect(alertText()).toBe(UNCERTAIN);
    });

    it('says when the server no longer knows of it', async () => {
      const page = await openRoom();
      await page.confirmDeletion();

      await page.report({ kind: 'unknown' });

      expect(alertText()).toBe(UNKNOWN);
      expect(page.loadRoom).toHaveBeenCalledTimes(2);
    });

    it('does not say that it failed when only asking about it did', async () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const page = await openRoom();
      await page.confirmDeletion();

      page.deletion$.error(new MatrixError({ errcode: 'M_FORBIDDEN' }, 403));
      await page.settle();

      expect(alertText()).toBe(UNKNOWN);
      expect(warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('coins');
    });

    describe('left', () => {
      it('during the question, withdraws it', async () => {
        const page = await openRoom();
        deleteRow()!.click();

        await page.moveTo(LOUNGE);

        expect(page.closeDialog).toHaveBeenCalledOnce();
      });

      it('while it runs, asks no more about it and shows none of it elsewhere', async () => {
        const page = await openRoom();
        await page.confirmDeletion();
        await page.report({ kind: 'running' });

        await page.moveTo(LOUNGE);

        expect(page.deletion$.observed).toBe(false);
        expect(page.startDeletion).toHaveBeenCalledOnce();
        expect(page.itemTitle()).toBe('Lounge');
        expect(statusText()).toBe('');
        expect(deleteRow()).toBeVisible();
      });

      it('before it has started, does not follow it', async () => {
        const page = await openRoom();
        const answer$ = new Subject<string>();
        page.startDeletion.mockReturnValue(answer$);
        await page.confirmDeletion();

        await page.moveTo(LOUNGE);
        answer$.next('d1');
        answer$.complete();
        await page.settle();

        expect(page.followDeletion).not.toHaveBeenCalled();
        expect(page.showToast).not.toHaveBeenCalled();
      });

      it('before it has started, follows it once returned to', async () => {
        const page = await openRoom();
        const answer$ = new Subject<string>();
        page.startDeletion.mockReturnValue(answer$);
        await page.confirmDeletion();
        await page.moveTo(LOUNGE);
        await page.moveTo(COINS);
        expect(statusText()).toBe('');

        page.runningDeletion.mockReturnValue(of('d1'));
        answer$.next('d1');
        answer$.complete();
        await page.settle();
        await page.report({ kind: 'running' });

        expect(page.followDeletion).toHaveBeenCalledExactlyOnceWith(ME, 'd1');
        expect(statusText()).toBe('Deleting…');
        expect(deleteRow()).toBeNull();
      });

      it('before the answer was lost, says so in a toast and asks nothing', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openRoom();
        const answer$ = new Subject<string>();
        page.startDeletion.mockReturnValue(answer$);
        await page.confirmDeletion();
        await page.moveTo(LOUNGE);
        page.runningDeletion.mockClear();

        answer$.error(new ConnectionError('x'));
        await page.settle();

        expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
          `About ${COINS}: ${UNCERTAIN}`,
          { variant: 'danger', duration: 0 },
        );
        expect(page.runningDeletion).not.toHaveBeenCalled();
        expect(screen.queryByRole('alert')).toBeNull();
      });
    });

    describe('already running when the page opens', () => {
      it('is followed to its end', async () => {
        const page = await openRoom({ running: of('d0') });
        expect(page.runningDeletion).toHaveBeenCalledExactlyOnceWith(ME, COINS);
        expect(page.followDeletion).toHaveBeenCalledExactlyOnceWith(ME, 'd0');

        await page.report({ kind: 'running' });
        expect(statusText()).toBe('Deleting…');
        expect(deleteRow()).toBeNull();
        expect(screen.queryByRole('switch')).toBeNull();

        await page.report({ kind: 'done', notRemoved: 0 });
        expect(statusText()).toBe('Room deleted');
        expect(page.listed()).toEqual([LOUNGE]);
      });

      it('leaves nothing to change while the server still lists it, though asking failed', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openRoom({ running: of('d0') });

        page.deletion$.error(new MatrixError({ errcode: 'M_UNKNOWN' }, 400));
        await page.settle();

        expect(alertText()).toBe(UNKNOWN);
        expect(membersRow()).toBeVisible();
        expect(deleteRow()).toBeNull();
        expect(screen.queryByRole('switch')).toBeNull();
      });

      it.each<[RoomDeletion, () => void]>([
        [
          { kind: 'done', notRemoved: 0 },
          () => expect(statusText()).toBe('Room deleted'),
        ],
        [
          { kind: 'failed' },
          () => expect(alertText()).toBe("Couldn't delete the room."),
        ],
        [{ kind: 'unknown' }, () => expect(alertText()).toBe(UNKNOWN)],
      ])(
        'is followed to its end though a later reading does not list it: %o',
        async (end, expectResult) => {
          const page = await openRoom({ running: of('d0') });
          await page.report({ kind: 'running' });

          page.runningDeletion.mockReturnValue(of(null));
          TestBed.inject(LeftChanges).made$.next({
            accountId: ME,
            id: COINS,
            change: null,
          });
          await page.settle();
          expect(page.loadRoom).toHaveBeenCalledTimes(2);
          expect(statusText()).toBe('Deleting…');
          expect(deleteRow()).toBeNull();

          await page.report(end);
          expect(page.followDeletion).toHaveBeenCalledOnce();
          expect(statusText()).not.toContain('Deleting…');
          expectResult();
        },
      );

      it('has ended when the room is gone, which leaves the lists too', async () => {
        const page = await openRoom({
          answer: failing(new ServerAdminError('not-found')),
        });

        expect(
          screen.getByText("This room isn't on the server."),
        ).toBeVisible();
        expect(page.listed()).toEqual([LOUNGE]);
        expect(page.messageReports).toHaveBeenCalledTimes(2);
      });

      it('is no longer asked about once the page is left', async () => {
        const page = await openRoom({ running: of('d0') });
        page.runningDeletion.mockReturnValue(of(null));

        await page.moveTo(LOUNGE);

        expect(page.deletion$.observed).toBe(false);
        expect(deleteRow()).toBeVisible();
      });

      it.each([
        ['cannot tell', new ServerAdminError('unsupported'), 0],
        ['fails to tell', new MatrixError({ errcode: 'M_UNKNOWN' }, 500), 1],
      ])(
        'does not keep the room from opening when the server %s',
        async (_case, error, logged) => {
          const warn = vi
            .spyOn(console, 'warn')
            .mockImplementation(() => undefined);
          await openRoom({ running: failing(error) });

          expect(membersRow()).toBeVisible();
          expect(deleteRow()).toBeVisible();
          expect(warn).toHaveBeenCalledTimes(logged);
        },
      );
    });

    describe.each([
      ['a dropped connection', new ConnectionError('x')],
      ['a timeout', Object.assign(new Error('x'), { name: 'AbortError' })],
      ['a server that never answers', new TimeoutError()],
      ['a failing server', new MatrixError({ errcode: 'M_UNKNOWN' }, 502)],
      ['an unreadable answer', new SyntaxError('x')],
      ["a proxy's refusal", new HTTPError('x', 403)],
    ])('whose answer was lost to %s', (_case, error) => {
      async function loseAnswer() {
        const warn = vi
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const page = await openRoom();
        page.startDeletion.mockReturnValue(failing(error));
        return { ...page, warn };
      }

      it('is followed when the server is at it', async () => {
        const page = await loseAnswer();
        page.runningDeletion.mockReturnValue(of('d2'));

        await page.confirmDeletion();
        await page.report({ kind: 'running' });

        expect(page.followDeletion).toHaveBeenCalledExactlyOnceWith(ME, 'd2');
        expect(statusText()).toBe('Deleting…');
        expect(screen.queryByRole('alert')).toBeNull();
        expect(page.startDeletion).toHaveBeenCalledOnce();
      });

      it('is said to be uncertain when the server shows none', async () => {
        const page = await loseAnswer();

        await page.confirmDeletion();

        expect(page.runningDeletion).toHaveBeenCalledTimes(2);
        expect(page.loadRoom).toHaveBeenCalledTimes(2);
        expect(alertText()).toBe(UNCERTAIN);
        expect(deleteRow()).toBeVisible();
        expect(page.warn).toHaveBeenCalledOnce();
        expect(JSON.stringify(page.warn.mock.calls)).not.toContain('coins');
      });
    });

    it('is not offered after a lost answer until the room was read again', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openRoom();
      page.startDeletion.mockReturnValue(failing(new ConnectionError('x')));
      page.loadRoom.mockReturnValue(failing(new ConnectionError('x')));

      await page.confirmDeletion();

      expect(screen.getAllByRole('alert')[0]).toHaveTextContent(UNCERTAIN);
      expect(deleteRow()).toBeNull();

      page.loadRoom.mockReturnValue(of(page.shown));
      page.runningDeletion.mockReturnValue(of('d2'));
      await page.choose(screen.getByRole('button', { name: 'Try again' }));
      await page.report({ kind: 'running' });
      expect(statusText()).toBe('Deleting…');
    });

    it('is over when the room is gone after a lost answer', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openRoom();
      page.startDeletion.mockReturnValue(failing(new ConnectionError('x')));
      page.loadRoom.mockReturnValue(failing(new ServerAdminError('not-found')));

      await page.confirmDeletion();

      expect(screen.getByText("This room isn't on the server.")).toBeVisible();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(page.listed()).toEqual([LOUNGE]);
      expect(page.messageReports).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['is gone', new ServerAdminError('not-found')],
      ['cannot be read', new ConnectionError('x')],
    ])(
      'keeps focus on the page when the room %s after a lost answer',
      async (_case, error) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openRoom();
        page.startDeletion.mockReturnValue(failing(new ConnectionError('x')));
        page.loadRoom.mockReturnValue(failing(error));
        deleteRow()!.focus();

        await page.confirmDeletion();

        expect(deleteRow()).toBeNull();
        expect(screen.getByTestId('server-admin-room-page')).toHaveFocus();
      },
    );

    it('is a plain failure when the server refuses', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openRoom();
      page.startDeletion.mockReturnValue(
        failing(new MatrixError({ errcode: 'M_FORBIDDEN' }, 403)),
      );

      await page.confirmDeletion();

      expect(alertText()).toBe('You do not have permission to do that.');
      expect(deleteRow()).toBeVisible();
      expect(page.runningDeletion).toHaveBeenCalledOnce();
      expect(page.loadRoom).toHaveBeenCalledOnce();
    });

    describe('refused as a bad request', () => {
      const badRequest = () =>
        failing(new MatrixError({ errcode: 'M_UNKNOWN' }, 400));
      const BLOCK_IN_DOUBT =
        'A deletion of this room was already running, so your choice about blocking it may not have been applied.';

      async function openRefusing() {
        const warn = vi
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const page = await openRoom();
        page.startDeletion.mockReturnValue(badRequest());
        return { ...page, warn };
      }

      it.each([true, false])(
        'is followed when one runs already, with the choice to block in doubt: %s',
        async (block) => {
          const page = await openRefusing();
          page.runningDeletion.mockReturnValue(of('d0'));

          await page.confirmDeletion({ block });
          await page.report({ kind: 'running' });

          expect(page.followDeletion).toHaveBeenCalledExactlyOnceWith(ME, 'd0');
          expect(statusText()).toBe(`Deleting… ${BLOCK_IN_DOUBT}`);
          expect(screen.queryByRole('alert')).toBeNull();

          await page.report({ kind: 'done', notRemoved: 0 });
          expect(statusText()).toBe(`Room deleted ${BLOCK_IN_DOUBT}`);
        },
      );

      it('keeps the choice in doubt when the page finds the same deletion by itself', async () => {
        const page = await openRefusing();
        page.runningDeletion.mockReturnValue(of('d0'));
        await page.confirmDeletion();
        await page.report({ kind: 'unknown' });
        expect(alertText()).toBe(UNKNOWN);
        expect(statusText()).toBe(BLOCK_IN_DOUBT);

        await page.report({ kind: 'running' });

        expect(page.followDeletion).toHaveBeenCalledTimes(2);
        expect(page.followDeletion).toHaveBeenLastCalledWith(ME, 'd0');
        expect(statusText()).toBe(`Deleting… ${BLOCK_IN_DOUBT}`);
      });

      it('leaves the choice in doubt here when another room is shown', async () => {
        const page = await openRefusing();
        page.runningDeletion.mockReturnValueOnce(of('d0'));
        await page.confirmDeletion();
        await page.report({ kind: 'running' });

        await page.moveTo(LOUNGE);

        expect(page.itemTitle()).toBe('Lounge');
        expect(statusText()).toBe('');
      });

      it('puts the choice in doubt, no more, when the one running may be their own', async () => {
        const page = await openRefusing();
        page.startDeletion.mockReturnValueOnce(
          failing(new ConnectionError('x')),
        );
        await page.confirmDeletion({ block: true });
        expect(alertText()).toBe(UNCERTAIN);

        // The server did begin the first one, but did not list it at once.
        page.runningDeletion.mockReturnValue(of('d1'));
        await page.confirmDeletion({ block: false });
        await page.report({ kind: 'running' });

        expect(page.startDeletion).toHaveBeenCalledTimes(2);
        expect(page.followDeletion).toHaveBeenCalledExactlyOnceWith(ME, 'd1');
        expect(statusText()).toBe(`Deleting… ${BLOCK_IN_DOUBT}`);
      });

      it('says nothing of the block of an earlier try', async () => {
        const page = await openRefusing();
        page.runningDeletion.mockReturnValueOnce(of('d0'));
        await page.confirmDeletion({ block: true });
        await page.report({ kind: 'failed' });
        expect(alertText()).toBe("Couldn't delete the room.");
        expect(statusText()).toBe(BLOCK_IN_DOUBT);

        page.startDeletion.mockReturnValue(of('d1'));
        await page.confirmDeletion({ block: true });
        await page.report({ kind: 'running' });

        expect(page.followDeletion).toHaveBeenLastCalledWith(ME, 'd1');
        expect(statusText()).toBe('Deleting…');
      });

      it('no longer doubts the choice once the switch made another', async () => {
        const page = await openRefusing();
        await page.confirmDeletion({ block: true });
        expect(alertText()).toBe("Couldn't delete the room.");

        page.runningDeletion.mockReturnValue(of('d2'));
        await page.choose(blocked());
        await page.report({ kind: 'running' });

        expect(page.followDeletion).toHaveBeenCalledExactlyOnceWith(ME, 'd2');
        expect(statusText()).toBe('Deleting…');
      });

      it('takes the old failure away for the next try, so that the next is announced', async () => {
        const page = await openRefusing();
        await page.confirmDeletion();
        const answer$ = new Subject<string>();
        page.startDeletion.mockReturnValue(answer$);

        await page.confirmDeletion();
        expect(screen.queryByRole('alert')).toBeNull();

        answer$.error(new MatrixError({ errcode: 'M_UNKNOWN' }, 400));
        await page.settle();
        expect(alertText()).toBe("Couldn't delete the room.");
      });

      it('keeps what it said when the next try is cancelled', async () => {
        const page = await openRefusing();
        page.startDeletion.mockReturnValue(failing(new ConnectionError('x')));
        await page.confirmDeletion();

        deleteRow()!.click();
        await page.answerDialog();

        expect(alertText()).toBe(UNCERTAIN);
      });

      it('has failed when no other one runs', async () => {
        const page = await openRefusing();

        await page.confirmDeletion();

        expect(alertText()).toBe("Couldn't delete the room.");
        expect(statusText()).toBe(BLOCK_IN_DOUBT);
        expect(page.loadRoom).toHaveBeenCalledTimes(2);
        expect(deleteRow()).toBeVisible();
        expect(page.warn).toHaveBeenCalledOnce();
        expect(JSON.stringify(page.warn.mock.calls)).not.toContain('coins');
      });

      it('is over when the other one has just deleted the room', async () => {
        const page = await openRefusing();
        page.loadRoom.mockReturnValue(
          failing(new ServerAdminError('not-found')),
        );

        await page.confirmDeletion();

        expect(
          screen.getByText("This room isn't on the server."),
        ).toBeVisible();
        expect(statusText()).toBe(BLOCK_IN_DOUBT);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(page.listed()).toEqual([LOUNGE]);
      });

      it('is uncertain when the server does not say whether another one runs', async () => {
        const page = await openRefusing();
        page.runningDeletion.mockReturnValueOnce(
          failing(new ConnectionError('x')),
        );

        await page.confirmDeletion();

        expect(alertText()).toBe(UNCERTAIN);
        expect(page.warn).toHaveBeenCalledTimes(2);
      });

      it('puts the choice in doubt in a toast once the page was left, and asks nothing', async () => {
        const page = await openRefusing();
        const answer$ = new Subject<string>();
        page.startDeletion.mockReturnValue(answer$);
        await page.confirmDeletion();
        await page.moveTo(LOUNGE);
        page.runningDeletion.mockClear();

        answer$.error(new MatrixError({ errcode: 'M_UNKNOWN' }, 400));
        await page.settle();

        expect(page.runningDeletion).not.toHaveBeenCalled();
        expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
          `About ${COINS}: ${BLOCK_IN_DOUBT}`,
          { variant: 'danger', duration: 0 },
        );
      });
    });

    it("leaves another account's lists alone", async () => {
      const page = await openRoom();
      const reports = page.fixture.debugElement.injector.get(ReportsStore);

      page.store.remove(OTHER_ME, COINS);
      reports.reloadMessages(OTHER_ME);

      expect(page.listed()).toEqual([COINS, LOUNGE]);
      expect(page.messageReports).toHaveBeenCalledOnce();
    });
  });

  describe('moved to another room', () => {
    it('acts on that room, and names the first by its ID if its change fails', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openRoom();
      const response$ = new Subject<void>();
      page.setBlocked.mockReturnValueOnce(response$);
      await page.choose(blocked());

      await page.moveTo(LOUNGE);
      refused.subscribe(response$);
      await page.settle();

      expect(page.itemTitle()).toBe('Lounge');
      expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
        `About ${COINS}: Couldn't change the block.`,
        { variant: 'danger', duration: 0 },
      );
      await page.choose(blocked());
      expect(page.setBlocked).toHaveBeenLastCalledWith(ME, LOUNGE, true);
    });

    it('offers nothing until that room is there', async () => {
      const page = await openRoom();
      page.loadRoom.mockReturnValue(new Subject());

      await page.moveTo(LOUNGE);

      expect(page.itemTitle()).toBeNull();
      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.queryByRole('button')).toBeNull();
    });
  });
});
