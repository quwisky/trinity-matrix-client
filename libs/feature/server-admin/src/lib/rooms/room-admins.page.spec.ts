import { inspect } from 'node:util';
import { Component, signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  ServerAdminAccessService,
  ServerAdminError,
  ServerAdminRoomAdminsService,
  type RoomAdmins,
  type RoomPerson,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen, within } from '@trinity/testing';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import {
  BehaviorSubject,
  NEVER,
  Subject,
  of,
  throwError,
  type Observable,
} from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ServerAdminNavigation,
  type HeadingAction,
} from '../server-admin-navigation';
import { RoomAdminsStore } from './room-admins-store';
import { RoomAdminsPage } from './room-admins.page';

const ME = '@me:one.example';
const PROJECT = '!project:one.example';
const LOUNGE = '!lounge:one.example';

const person = (
  userId: string,
  displayName: string | null = null,
  isInRoom = true,
): RoomPerson => ({
  userId,
  displayName,
  avatarMxc: null,
  isInRoom,
  isLocal: userId.endsWith(':one.example'),
});
const people = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) =>
    person(`@${prefix}${i}:one.example`, `Person ${i}`),
  );

const TOM = person('@tom:one.example', 'Tom');
const ANNA = person('@anna:one.example', 'Anna');
const VIK = person('@vik:other.example', 'Vik');

const reading = (changes: Partial<RoomAdmins> = {}): RoomAdmins => ({
  roomId: PROJECT,
  name: 'Project X',
  alias: null,
  admins: [TOM],
  candidates: [ANNA],
  handover: { kind: 'possible', by: TOM },
  ...changes,
});

const failing = (error: unknown): Observable<never> => throwError(() => error);

/** The store outlives the page, as in the area. */
@Component({
  template: `@if (isOpen()) {
    <trn-server-admin-room-admins />
  }`,
  imports: [RoomAdminsPage],
})
class HostComponent {
  readonly isOpen = signal(true);
}

async function openAdmins(answer: Observable<RoomAdmins> = of(reading())) {
  const read = vi.fn(
    (_accountId: string, _roomId: string): Observable<RoomAdmins> => answer,
  );
  const openItem = vi.fn();
  const itemTitle = signal<string | null>(null);
  const headingAction = signal<HeadingAction | null>(null);
  const address = (roomId: string) =>
    convertToParamMap({ room: encodeRoomSegment(roomId) });
  const params$ = new BehaviorSubject(address(PROJECT));
  const { fixture } = await render(HostComponent, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      RoomAdminsStore,
      MockProvider(ActivatedRoute, { paramMap: params$ }),
      MockProvider(ServerAdminNavigation, {
        accountId: signal(ME),
        path: signal(`rooms/${encodeRoomSegment(PROJECT)}/admins`),
        returnedFrom: signal(null),
        itemTitle,
        headingAction,
        openItem,
      }),
      MockProvider(ServerAdminAccessService, {
        access: signal(new Map<string, ServerAdminAccess>([[ME, 'admin']])),
      }),
      MockProvider(ServerAdminRoomAdminsService, { admins: read }),
    ],
  });
  const settle = () => fixture.whenStable();
  await settle();
  const show = (isOpen: boolean) =>
    fixture.componentInstance.isOpen.set(isOpen);
  const goTo = (roomId: string) => params$.next(address(roomId));
  const setOpen = async (isOpen: boolean) => {
    show(isOpen);
    await settle();
  };
  return {
    fixture,
    read,
    openItem,
    itemTitle,
    headingAction,
    settle,
    store: fixture.debugElement.injector.get(RoomAdminsStore),
    leave: () => setOpen(false),
    comeBack: () => setOpen(true),
    show,
    goTo,
    moveTo: async (roomId: string) => {
      goTo(roomId);
      await settle();
    },
  };
}

const rows = () => screen.queryAllByRole('listitem');
const madeText = () =>
  screen.getByTestId('server-admin-room-admins-made').textContent?.trim();
const note = () => screen.queryByTestId('server-admin-handover-note');
const press = (name: string) => screen.getByRole('button', { name }).click();

describe('RoomAdminsPage', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('names the room whose admins it lists', async () => {
    const page = await openAdmins();

    expect(page.read).toHaveBeenCalledExactlyOnceWith(ME, PROJECT);
    expect(page.itemTitle()).toBe('Room admins');
    expect(screen.getByText('Project X')).toBeVisible();
    expect(note()).toBeNull();
  });

  it('shows who they are, and who has left the room', async () => {
    await openAdmins(
      of(
        reading({
          admins: [
            TOM,
            person('@noname:one.example'),
            person('@gone:one.example', 'Gone', false),
            person('@away:other.example', null, false),
          ],
        }),
      ),
    );

    expect(rows()[0]).toHaveTextContent(/^\W*T\s*Tom\s*@tom:one\.example$/);
    expect(within(rows()[1]).getAllByText('@noname:one.example')).toHaveLength(
      1,
    );
    expect(
      rows().map(
        (row) =>
          within(row).queryByTestId('server-admin-room-admin-left') !== null,
      ),
    ).toEqual([false, false, true, true]);
    expect(within(rows()[2]).getByText('Left the room')).toHaveAttribute(
      'data-variant',
      'warning',
    );
  });

  it("opens this server's admins in Users, and names the server of others", async () => {
    const page = await openAdmins(of(reading({ admins: [TOM, VIK] })));

    within(rows()[0]).getByRole('button').click();

    expect(page.openItem).toHaveBeenCalledExactlyOnceWith(
      'users',
      encodeRoomSegment(TOM.userId),
    );
    expect(rows()[1]).toHaveTextContent(
      /Vik\s*@vik:other\.example\s*From other\.example/,
    );
    expect(within(rows()[1]).queryByRole('button')).toBeNull();
  });

  describe('Add admin', () => {
    it('leads to choosing one', async () => {
      const page = await openAdmins();
      expect(page.headingAction()).toMatchObject({
        text: 'Add admin',
        icon: 'user-plus',
        testId: 'server-admin-room-admins-add',
      });

      page.headingAction()!.run();

      expect(page.openItem).toHaveBeenCalledExactlyOnceWith(
        'rooms',
        encodeRoomSegment(PROJECT),
        'admins',
        'add',
      );
    });

    it('is not there while the admins load, or after a failure', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const answer$ = new Subject<RoomAdmins>();
      const page = await openAdmins(answer$);
      expect(page.headingAction()).toBeNull();

      answer$.error(new Error('x'));
      await page.settle();

      expect(page.headingAction()).toBeNull();
    });

    it.each<[string, Partial<RoomAdmins>, string]>([
      [
        'nobody can',
        { handover: { kind: 'nobody' } },
        'Nobody in the room can make someone an admin Your server can only do this through an admin who is still in the room. If you need the room, start a new one and invite its members.',
      ],
      [
        'only others elsewhere can',
        { handover: { kind: 'elsewhere', ask: VIK } },
        "Your server can't choose an admin for this room Its admins are on other servers. Ask one of them, such as Vik, to do it.",
      ],
      [
        'only a nameless person elsewhere can',
        {
          handover: { kind: 'elsewhere', ask: person('@vik:other.example') },
        },
        "Your server can't choose an admin for this room Its admins are on other servers. Ask one of them, such as @vik:other.example, to do it.",
      ],
    ])('gives way to a note when %s', async (_case, changes, text) => {
      const page = await openAdmins(of(reading(changes)));

      expect(page.headingAction()).toBeNull();
      expect(note()).toHaveTextContent(text);
    });
  });

  it('draws 50 at a time, from one request', async () => {
    const page = await openAdmins(
      of(reading({ admins: people(120, 'admin') })),
    );
    expect(rows()).toHaveLength(50);

    press('Load more');
    await page.settle();

    expect(rows()).toHaveLength(100);
    expect(page.read).toHaveBeenCalledOnce();
  });

  describe('says who was made an admin', () => {
    const madeRegion = () =>
      screen.getByTestId('server-admin-room-admins-made');

    /** Anna is made an admin while another page is open. */
    async function makeAnna() {
      const page = await openAdmins();
      await page.leave();
      page.store.accept(
        { accountId: ME, roomId: PROJECT },
        reading({ admins: [ANNA, TOM], candidates: [] }),
        'Anna',
      );
      await page.settle();
      vi.useFakeTimers();
      return page;
    }

    it('once, a moment after the region is there', async () => {
      const page = await makeAnna();

      page.show(true);
      await vi.advanceTimersByTimeAsync(50);
      const region = madeRegion();
      expect(region).toHaveAttribute('role', 'status');
      expect(madeText()).toBe('');
      expect(rows()).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(100);
      expect(madeRegion()).toBe(region);
      expect(madeText()).toBe('Anna is now an admin of this room.');
      expect(page.read).toHaveBeenCalledOnce();

      page.show(false);
      await vi.advanceTimersByTimeAsync(50);
      page.show(true);
      await vi.advanceTimersByTimeAsync(200);
      expect(madeText()).toBe('');
    });

    it('not on a later visit when the page was left before that', async () => {
      const page = await makeAnna();

      page.show(true);
      await vi.advanceTimersByTimeAsync(50);
      page.show(false);
      await vi.advanceTimersByTimeAsync(200);
      page.show(true);
      await vi.advanceTimersByTimeAsync(200);

      expect(madeText()).toBe('');
    });

    it.each([
      ['before', 50],
      ['after', 200],
    ])('not about another room opened %s that', async (_case, shownFor) => {
      const page = await makeAnna();
      page.show(true);
      await vi.advanceTimersByTimeAsync(shownFor);

      page.goTo(LOUNGE);
      await vi.advanceTimersByTimeAsync(200);

      expect(madeText()).toBe('');
    });
  });

  it('only says so when the server does not have the room', async () => {
    const warn = vi.spyOn(console, 'warn');
    const page = await openAdmins(failing(new ServerAdminError('not-found')));

    expect(screen.getByText("This room isn't on the server.")).toBeVisible();
    expect(page.itemTitle()).toBeNull();
    expect(page.headingAction()).toBeNull();
    expect(rows()).toHaveLength(0);
    expect(screen.queryByRole('button')).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('says why the admins could not load, and tries again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page = await openAdmins(
      failing(new Error(`No state for ${PROJECT}`)),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't load the room's admins.",
    );
    expect(page.itemTitle()).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    expect(inspect(warn.mock.calls, { depth: null })).not.toContain('project');

    page.read.mockReturnValue(of(reading()));
    press('Try again');
    await page.settle();

    expect(rows()).toHaveLength(1);
    expect(page.itemTitle()).toBe('Room admins');
  });

  it('says when the server does not tell', async () => {
    const warn = vi.spyOn(console, 'warn');
    await openAdmins(failing(new ServerAdminError('unsupported')));

    expect(
      screen.getByText("This server doesn't say who the admins of a room are."),
    ).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads the admins again only for another room', async () => {
    const page = await openAdmins();

    await page.leave();
    await page.comeBack();
    expect(rows()).toHaveLength(1);
    expect(page.read).toHaveBeenCalledOnce();

    page.read.mockReturnValue(NEVER);
    await page.moveTo(LOUNGE);
    expect(page.read).toHaveBeenLastCalledWith(ME, LOUNGE);
    expect(rows()).toHaveLength(0);
    expect(page.itemTitle()).toBeNull();
    expect(page.headingAction()).toBeNull();
    expect(screen.queryByText('Project X')).toBeNull();
  });
});

describe('RoomAdminsStore', () => {
  afterEach(() => vi.restoreAllMocks());

  const idsOf = (items: readonly RoomPerson[]) =>
    items.map(({ userId }) => userId);

  // A deactivation can answer after the admin has come back here from the user's page.
  it('reads them again when the store forgets them while they are shown', async () => {
    const page = await openAdmins();

    page.store.forget();
    await page.settle();

    expect(page.read).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Project X')).toBeVisible();
  });

  it('pages and searches those who can be made an admin, without a request', async () => {
    const { store, read, settle } = await openAdmins(
      of(reading({ candidates: [...people(120, 'user'), ANNA] })),
    );
    expect(store.candidates.items()).toHaveLength(50);

    for (const search of [' aNNa ', '@ANNA:']) {
      store.search.set(search);
      await settle();
      expect(idsOf(store.candidates.items())).toEqual([ANNA.userId]);
    }
    store.search.set('nobody');
    await settle();

    expect(store.candidates.items()).toEqual([]);
    expect(store.hasCandidates()).toBe(true);
    expect(read).toHaveBeenCalledOnce();
  });

  it('keeps what it has while it reads again, but not after a failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { store, read, settle } = await openAdmins();
    const answer$ = new Subject<RoomAdmins>();
    read.mockReturnValue(answer$);

    store.reload();
    await settle();
    expect(store.isLoaded()).toBe(true);
    expect(idsOf(store.admins.items())).toEqual([TOM.userId]);
    expect(idsOf(store.candidates.items())).toEqual([ANNA.userId]);

    answer$.error(new Error('x'));
    await settle();
    expect(store.isLoaded()).toBe(false);
    expect(store.failure()).toBe("Couldn't load the room's admins.");
    expect(store.admins.items()).toEqual([]);
    expect(store.candidates.items()).toEqual([]);
  });

  it('takes a newer reading in place of one on its way', async () => {
    const { store, read, settle } = await openAdmins();
    const older$ = new Subject<RoomAdmins>();
    read.mockReturnValue(older$);
    store.reload();

    store.accept(
      { accountId: ME, roomId: PROJECT },
      reading({ admins: [ANNA, TOM], candidates: [] }),
      null,
    );
    await settle();

    expect(older$.observed).toBe(false);
    expect(idsOf(store.admins.items())).toEqual([ANNA.userId, TOM.userId]);
    expect(store.hasCandidates()).toBe(false);
    expect(store.takeMade()).toBeNull();
  });

  it('takes nothing about a room that is not open any more', async () => {
    const { store, read, settle, moveTo } = await openAdmins();
    const late$ = new Subject<RoomAdmins>();
    read.mockReturnValue(late$);
    store.reload();
    store.open({ accountId: ME, roomId: LOUNGE });
    late$.next(reading({ admins: [VIK] }));
    expect(store.isLoaded()).toBe(false);
    read.mockReturnValue(of(reading({ roomId: LOUNGE, name: 'Lounge' })));
    await moveTo(LOUNGE);

    store.accept(
      { accountId: ME, roomId: PROJECT },
      reading({ admins: [ANNA] }),
      'Anna',
    );
    await settle();

    expect(store.roomName()).toBe('Lounge');
    expect(idsOf(store.admins.items())).toEqual([TOM.userId]);
    expect(store.takeMade()).toBeNull();
  });
});
