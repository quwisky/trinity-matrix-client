import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  ServerAdminAccessService,
  ServerAdminError,
  ServerAdminRoomsService,
  ServerAdminUsersService,
  type AdminRoomSummary,
  type AdminUser,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen, within } from '@trinity/testing';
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
  of,
  throwError,
  type Observable,
} from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { UserRoomsStore } from './user-rooms-store';
import { UserRoomsPage } from './user-rooms.page';

const ME = '@me:one.example';
const OTHER_ME = '@other:one.example';
const DEALS = '@deals:one.example';
const BOB = '@bob:one.example';
const LOUNGE = '!lounge:one.example';
const COINS = '!coins:one.example';
const BOBS_ROOM = '!bob:one.example';

const SUMMARIES: Record<string, Partial<AdminRoomSummary>> = {
  [LOUNGE]: { name: 'Lounge', members: 26, encrypted: true },
  [COINS]: { name: 'Free coins 4 u', members: 312 },
};

const failing = (error: unknown): Observable<never> => throwError(() => error);
const summaryOf = (roomId: string): AdminRoomSummary => ({
  roomId,
  name: null,
  alias: null,
  members: 1,
  encrypted: false,
  ...SUMMARIES[roomId],
});
const manyRooms = (count: number) =>
  Array.from({ length: count }, (_, i) => `!room${i}:one.example`);

async function openRooms(
  ids: readonly string[],
  options: {
    /** Answers the request for the IDs in place of `ids`. */
    readonly answer?: Observable<readonly string[]>;
    readonly user?: Observable<AdminUser>;
    readonly summary?: (roomId: string) => Observable<AdminRoomSummary>;
  } = {},
) {
  const joinedRooms = vi.fn(
    (_accountId: string, userId: string): Observable<readonly string[]> =>
      options.answer ?? of(userId === DEALS ? ids : [BOBS_ROOM]),
  );
  const user = vi.fn(
    (_accountId: string, userId: string): Observable<AdminUser> =>
      options.user ??
      of({
        userId,
        displayName: userId === DEALS ? 'Crypto Deals' : 'Bob',
      } as AdminUser),
  );
  const summary = vi.fn((_accountId: string, roomId: string) =>
    options.summary ? options.summary(roomId) : of(summaryOf(roomId)),
  );
  const openItem = vi.fn();
  const itemTitle = signal<string | null>(null);
  const accountId = signal(ME);
  const address = (userId: string) =>
    convertToParamMap({ user: encodeRoomSegment(userId) });
  const params$ = new BehaviorSubject(address(DEALS));
  const view = await render(UserRoomsPage, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      UserRoomsStore,
      MockProvider(ActivatedRoute, { paramMap: params$ }),
      MockProvider(ServerAdminNavigation, {
        accountId,
        returnedFrom: signal(null),
        itemTitle,
        openItem,
      }),
      MockProvider(ServerAdminAccessService, {
        access: signal(
          new Map<string, ServerAdminAccess>([
            [ME, 'admin'],
            [OTHER_ME, 'admin'],
          ]),
        ),
      }),
      MockProvider(ServerAdminUsersService, { joinedRooms, user }),
      MockProvider(ServerAdminRoomsService, { summary }),
    ],
  });
  const settle = () => view.fixture.whenStable();
  await settle();
  return {
    ...view,
    joinedRooms,
    user,
    summary,
    openItem,
    itemTitle,
    accountId,
    settle,
    moveTo: async (userId: string) => {
      params$.next(address(userId));
      await settle();
    },
  };
}

const rows = () => screen.queryAllByTestId('server-admin-user-room');
const loadMore = () => screen.queryByRole('button', { name: 'Load more' });
const tryAgain = () => screen.getByRole('button', { name: 'Try again' });

describe('UserRoomsPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('says whose rooms it lists, and how many there are', async () => {
    const page = await openRooms([LOUNGE, COINS]);

    expect(page.joinedRooms).toHaveBeenCalledExactlyOnceWith(ME, DEALS);
    expect(page.itemTitle()).toBe('Rooms');
    expect(screen.getByText('Crypto Deals is in 2 rooms.')).toBeVisible();
  });

  it('names the user by their ID until the name is there', async () => {
    const user$ = new Subject<AdminUser>();
    const page = await openRooms([LOUNGE], { user: user$ });
    expect(screen.getByText(`${DEALS} is in 1 room.`)).toBeVisible();
    expect(rows()).toHaveLength(1);

    user$.next({ userId: DEALS, displayName: 'Crypto Deals' } as AdminUser);
    await page.settle();

    expect(screen.getByText('Crypto Deals is in 1 room.')).toBeVisible();
  });

  it('takes its title, with which focus moves, only with the first rooms', async () => {
    const answer$ = new Subject<AdminRoomSummary>();
    const page = await openRooms([LOUNGE], { summary: () => answer$ });
    expect(page.itemTitle()).toBeNull();
    expect(screen.queryByText(/is in/)).toBeNull();

    answer$.next(summaryOf(LOUNGE));
    answer$.complete();
    await page.settle();

    expect(page.itemTitle()).toBe('Rooms');
    expect(screen.getByText('Crypto Deals is in 1 room.')).toBeVisible();
    expect(rows()).toHaveLength(1);
  });

  it('opens a room from its row, which says what the room is', async () => {
    const page = await openRooms([LOUNGE, COINS]);
    expect(rows()[0]).toHaveTextContent(/Lounge\s*Encrypted\s*26 members/);
    expect(rows()[1]).toHaveTextContent(/Free coins 4 u\s*312 members/);
    expect(rows()[1]).not.toHaveTextContent('Encrypted');

    rows()[0].click();

    expect(page.openItem).toHaveBeenCalledExactlyOnceWith(
      'rooms',
      encodeRoomSegment(LOUNGE),
    );
  });

  it('draws 20 of 300 at a time, asking about 4 at once', async () => {
    const ids = manyRooms(300);
    const unanswered = new Map<string, Subject<AdminRoomSummary>>();
    const page = await openRooms(ids, {
      summary: (roomId) => {
        const answer$ = new Subject<AdminRoomSummary>();
        unanswered.set(roomId, answer$);
        return answer$;
      },
    });
    let mostAtOnce = 0;
    /** The latest question first, so that the answers come out of order. */
    const answerAll = async () => {
      while (unanswered.size) {
        mostAtOnce = Math.max(mostAtOnce, unanswered.size);
        const [roomId, answer$] = [...unanswered].at(-1)!;
        unanswered.delete(roomId);
        answer$.next(summaryOf(roomId));
        answer$.complete();
      }
      await page.settle();
    };

    await answerAll();
    expect(
      rows().map((row) => within(row).getByText(/^!room/).textContent),
    ).toEqual(ids.slice(0, 20));
    expect(page.summary).toHaveBeenCalledTimes(20);
    expect(screen.getByText('Crypto Deals is in 300 rooms.')).toBeVisible();

    loadMore()!.click();
    await answerAll();

    expect(rows()).toHaveLength(40);
    expect(page.summary).toHaveBeenCalledTimes(40);
    expect(mostAtOnce).toBe(4);
    expect(page.joinedRooms).toHaveBeenCalledOnce();
  });

  it('offers no more after the last, and moves focus to the first new row', async () => {
    const page = await openRooms(manyRooms(22));
    document.body.append(page.fixture.nativeElement);

    loadMore()!.focus();
    loadMore()!.click();
    await page.settle();

    expect(rows()).toHaveLength(22);
    expect(loadMore()).toBeNull();
    expect(rows()[20]).toHaveFocus();
  });

  describe('a room the server does not describe', () => {
    it('shows its ID in its place', async () => {
      const warn = vi.spyOn(console, 'warn');
      const gone = '!gone:one.example';
      await openRooms([LOUNGE, gone, COINS], {
        summary: (roomId) =>
          roomId === gone
            ? failing(new ServerAdminError('not-found'))
            : of(summaryOf(roomId)),
      });

      expect(rows()).toHaveLength(3);
      expect(rows()[1]).toHaveTextContent(gone);
      expect(rows()[1]).not.toHaveTextContent('member');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([
      ['refuses', new MatrixError({ errcode: 'M_FORBIDDEN' }, 403)],
      [
        'fails over that room each time',
        new MatrixError({ errcode: 'M_UNKNOWN' }, 500),
      ],
    ])('is logged without its ID when the server %s', async (_case, error) => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      await openRooms([LOUNGE, COINS], {
        summary: (roomId) =>
          roomId === COINS ? failing(error) : of(summaryOf(roomId)),
      });

      expect(rows()[0]).toHaveTextContent('Lounge');
      expect(rows()[1]).toHaveTextContent(COINS);
      expect(warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('coins');
    });
  });

  it.each([
    ['the connection is lost', new ConnectionError('offline')],
    [
      'the server wants fewer requests',
      new MatrixError({ errcode: 'M_LIMIT_EXCEEDED' }, 429),
    ],
    [
      'the sign-in has expired',
      new MatrixError({ errcode: 'M_UNKNOWN_TOKEN' }, 401),
    ],
    ['the account is signed out', new ServerAdminError('not-signed-in')],
    ['a proxy answers', new HTTPError('unavailable', 503)],
  ])(
    'fails when %s while it reads the rooms, and tries again',
    async (_case, error) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openRooms([LOUNGE, COINS], {
        summary: (roomId) =>
          roomId === COINS ? failing(error) : of(summaryOf(roomId)),
      });
      expect(screen.getByRole('alert')).toBeVisible();
      expect(page.itemTitle()).toBe('Rooms');
      expect(rows()).toHaveLength(0);

      page.summary.mockImplementation((_accountId, roomId) =>
        of(summaryOf(roomId)),
      );
      tryAgain().click();
      await page.settle();

      expect(rows()).toHaveLength(2);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('says why the rooms could not load, and tries again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page = await openRooms([], { answer: failing(new Error('x')) });
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't load the rooms.",
    );
    expect(page.itemTitle()).toBeNull();

    page.joinedRooms.mockReturnValue(of([LOUNGE]));
    tryAgain().click();
    await page.settle();

    expect(rows()).toHaveLength(1);
  });

  it('says that the user is in no rooms', async () => {
    await openRooms([]);

    expect(screen.getByText('Not in any rooms')).toBeVisible();
    expect(screen.queryByText(/is in/)).toBeNull();
  });

  it('says that the server has no such list', async () => {
    const warn = vi.spyOn(console, 'warn');
    await openRooms([], {
      answer: failing(new ServerAdminError('unsupported')),
    });

    expect(
      screen.getByText("This server doesn't offer a list of a person's rooms."),
    ).toBeVisible();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['user', 'answer'])(
    'only says so when the user is not on the server: %s',
    async (request) => {
      const warn = vi.spyOn(console, 'warn');
      const page = await openRooms([LOUNGE], {
        [request]: failing(new ServerAdminError('not-found')),
      });

      expect(screen.getByRole('status')).toHaveTextContent(
        "This user isn't on the server.",
      );
      expect(page.itemTitle()).toBeNull();
      expect(rows()).toHaveLength(0);
      expect(screen.queryByRole('button')).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('keeps its rows while the page of a room is open', async () => {
    const page = await openRooms(manyRooms(30));
    loadMore()!.click();
    await page.settle();

    page.fixture.destroy();
    const returned = TestBed.createComponent(UserRoomsPage);
    await returned.whenStable();

    expect(
      within(returned.nativeElement).getAllByTestId('server-admin-user-room'),
    ).toHaveLength(30);
    expect(page.itemTitle()).toBe('Rooms');
    expect(page.joinedRooms).toHaveBeenCalledOnce();
    expect(page.user).toHaveBeenCalledOnce();
    expect(page.summary).toHaveBeenCalledTimes(30);
  });

  it('reads the rooms anew once they were forgotten', async () => {
    const page = await openRooms([LOUNGE]);
    page.fixture.destroy();

    TestBed.inject(UserRoomsStore).forget();
    TestBed.tick();
    await TestBed.createComponent(UserRoomsPage).whenStable();

    expect(page.joinedRooms).toHaveBeenCalledTimes(2);
  });

  it('shows only the rooms of the user it moved to', async () => {
    const late$ = new Subject<readonly string[]>();
    const page = await openRooms([], { answer: late$ });
    page.joinedRooms.mockReturnValue(of([BOBS_ROOM]));

    await page.moveTo(BOB);
    late$.next([LOUNGE, COINS]);
    late$.complete();
    await page.settle();

    expect(screen.getByText('Bob is in 1 room.')).toBeVisible();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent(BOBS_ROOM);
  });

  it('loads anew as another account', async () => {
    const page = await openRooms([LOUNGE, COINS]);
    const answer$ = new Subject<readonly string[]>();
    page.joinedRooms.mockReturnValue(answer$);

    page.accountId.set(OTHER_ME);
    await page.settle();
    expect(rows()).toHaveLength(0);
    expect(page.itemTitle()).toBeNull();
    expect(page.joinedRooms).toHaveBeenLastCalledWith(OTHER_ME, DEALS);

    answer$.next([COINS]);
    answer$.complete();
    await page.settle();
    expect(rows()).toHaveLength(1);
    expect(page.summary).toHaveBeenLastCalledWith(OTHER_ME, COINS);
  });

  it('skips no room after one is gone, and leaves the list of another account', async () => {
    const page = await openRooms(manyRooms(22));
    const store = TestBed.inject(UserRoomsStore);

    store.remove(OTHER_ME, '!room3:one.example');
    expect(store.rooms()).toHaveLength(20);
    store.remove(ME, '!room3:one.example');
    await page.settle();
    expect(rows()).toHaveLength(19);
    expect(screen.getByText('Crypto Deals is in 21 rooms.')).toBeVisible();

    loadMore()!.click();
    await page.settle();
    expect(rows()).toHaveLength(21);
    expect(loadMore()).toBeNull();
  });
});
