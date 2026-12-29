import { signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  TrnAlertService,
  TrnToastService,
  type ConfirmOptions,
} from '@trinity/components/overlay';
import {
  ServerAdminError,
  ServerAdminRoomsService,
  type AdminRoom,
} from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import {
  BehaviorSubject,
  Subject,
  defer,
  of,
  throwError,
  type Observable,
} from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ServerAdminNavigation,
  type ItemIdentity,
} from '../server-admin-navigation';
import { RoomPage } from './room.page';

const ME = '@me:one.example';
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

const failing = (error: unknown): Observable<never> => throwError(() => error);

async function openRoom(
  options: {
    readonly room?: Partial<AdminRoom>;
    /** Answers the request for the room in place of `room`. */
    readonly answer?: Observable<never>;
    readonly returnedFrom?: string;
  } = {},
) {
  const shown = { ...ROOM, ...options.room };
  const loadRoom = vi.fn(
    (_accountId: string, roomId: string): Observable<AdminRoom> =>
      options.answer ??
      of(roomId === LOUNGE ? { ...ROOM, roomId, name: 'Lounge' } : shown),
  );
  const setBlocked = vi.fn((): Observable<void> => of(undefined));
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
      MockProvider(ActivatedRoute, { paramMap: params$ }),
      MockProvider(ServerAdminNavigation, {
        accountId: signal(ME),
        path: signal(`rooms/${encodeRoomSegment(COINS)}`),
        returnedFrom: signal(options.returnedFrom ?? null),
        itemTitle,
        itemIdentity,
        openItem,
      }),
      MockProvider(ServerAdminRoomsService, { room: loadRoom, setBlocked }),
      MockProvider(TrnAlertService, { confirm$ }),
      MockProvider(TrnToastService, { show: showToast }),
    ],
  });
  const settle = () => view.fixture.whenStable();
  await settle();
  return {
    ...view,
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
const detailsRow = () => screen.getByRole('button', { name: 'Room details' });
const alertText = () => screen.getByRole('alert').textContent?.trim();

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

  it('leads to the details', async () => {
    const page = await openRoom();

    detailsRow().click();

    expect(page.openItem).toHaveBeenCalledExactlyOnceWith(
      'rooms',
      encodeRoomSegment(COINS),
      'details',
    );
  });

  it('marks the row of the page just left, to take focus', async () => {
    await openRoom({
      returnedFrom: `rooms/${encodeRoomSegment(COINS)}/details`,
    });

    expect(detailsRow()).toHaveAttribute('data-route-focus');
    expect(membersRow()).not.toHaveAttribute('data-route-focus');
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
  });

  describe('moved to another room', () => {
    it('acts on that room, and names the first by its ID if its change fails', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openRoom();
      const response$ = new Subject<void>();
      page.setBlocked.mockReturnValueOnce(response$);
      await page.choose(blocked());

      await page.moveTo(LOUNGE);
      response$.error(new Error('x'));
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
