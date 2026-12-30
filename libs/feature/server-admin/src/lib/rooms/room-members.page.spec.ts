import { signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  ServerAdminAccessService,
  ServerAdminError,
  ServerAdminRoomsService,
  type AdminRoom,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen, within } from '@trinity/testing';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { BehaviorSubject, NEVER, of, throwError, type Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { RoomMembersPage } from './room-members.page';

const ME = '@me:one.example';
const COINS = '!coins:one.example';
const LOUNGE = '!lounge:one.example';

const failing = (error: unknown): Observable<never> => throwError(() => error);

async function openMembers(
  ids: readonly string[],
  options: {
    readonly answer?: Observable<never>;
    /** Answers the request for the room. */
    readonly room?: Observable<never>;
  } = {},
) {
  const members = vi.fn(
    (_accountId: string, roomId: string): Observable<readonly string[]> =>
      options.answer ?? of(roomId === COINS ? ids : ['@noor:one.example']),
  );
  const room = vi.fn(
    (_accountId: string, roomId: string): Observable<AdminRoom> =>
      options.room ??
      of({
        roomId,
        name: roomId === COINS ? 'Free coins 4 u' : 'Lounge',
      } as AdminRoom),
  );
  const openItem = vi.fn();
  const itemTitle = signal<string | null>(null);
  const address = (roomId: string) =>
    convertToParamMap({ room: encodeRoomSegment(roomId) });
  const params$ = new BehaviorSubject(address(COINS));
  const view = await render(RoomMembersPage, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      MockProvider(ActivatedRoute, { paramMap: params$ }),
      MockProvider(ServerAdminNavigation, {
        accountId: signal(ME),
        returnedFrom: signal(null),
        itemTitle,
        openItem,
      }),
      MockProvider(ServerAdminAccessService, {
        access: signal(new Map<string, ServerAdminAccess>([[ME, 'admin']])),
      }),
      MockProvider(ServerAdminRoomsService, { members, room }),
    ],
  });
  await view.fixture.whenStable();
  return {
    ...view,
    members,
    openItem,
    itemTitle,
    moveTo: async (roomId: string) => {
      params$.next(address(roomId));
      await view.fixture.whenStable();
    },
  };
}

const rows = () => screen.queryAllByRole('listitem');
const loadMore = () => screen.queryByRole('button', { name: 'Load more' });

describe('RoomMembersPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names the room whose members it lists', async () => {
    const page = await openMembers(['@ines:one.example']);

    expect(page.members).toHaveBeenCalledExactlyOnceWith(ME, COINS);
    expect(page.itemTitle()).toBe('Members');
    expect(screen.getByText('Free coins 4 u')).toBeVisible();
  });

  it("opens this server's members in Users", async () => {
    const page = await openMembers(['@ines:one.example']);

    within(rows()[0]).getByRole('button').click();

    expect(page.openItem).toHaveBeenCalledExactlyOnceWith(
      'users',
      encodeRoomSegment('@ines:one.example'),
    );
  });

  it('names the server of anyone else, who cannot be opened', async () => {
    await openMembers(['@sam:two.example:8448', '@jax:sub.one.example']);

    expect(rows()[0]).toHaveTextContent(
      /@sam:two\.example:8448\s*From two\.example:8448/,
    );
    expect(rows()[1]).toHaveTextContent(/From sub\.one\.example/);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows an ID that names no user as it is', async () => {
    const odd = ['', 'ines', 'ines:one.example', '@ines:', '\ud800'];
    await openMembers([...odd, '@ines:one.example']);

    expect(rows()).toHaveLength(6);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('draws 50 of 20,000 at a time, from one request', async () => {
    const page = await openMembers(
      Array.from({ length: 20_000 }, (_, i) => `@user${i}:one.example`),
    );
    expect(rows()).toHaveLength(50);

    loadMore()!.click();
    await page.fixture.whenStable();

    expect(rows()).toHaveLength(100);
    expect(rows()[99]).toHaveTextContent('@user99:one.example');
    expect(page.members).toHaveBeenCalledOnce();
  });

  it('offers no more after the last, and moves focus to the first new row', async () => {
    const page = await openMembers(
      Array.from({ length: 52 }, (_, i) => `@user${i}:two.example`),
    );
    document.body.append(page.fixture.nativeElement);

    loadMore()!.focus();
    loadMore()!.click();
    await page.fixture.whenStable();

    expect(rows()).toHaveLength(52);
    expect(loadMore()).toBeNull();
    expect(rows()[50]).toHaveFocus();
  });

  it('says that a room has no members', async () => {
    await openMembers([]);

    expect(screen.getByText('No members')).toBeVisible();
  });

  it('says why the members could not load, and tries again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page = await openMembers([], { answer: failing(new Error('x')) });
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't load the members.",
    );
    expect(page.itemTitle()).toBeNull();

    page.members.mockReturnValue(of(['@ines:one.example']));
    screen.getByRole('button', { name: 'Try again' }).click();
    await page.fixture.whenStable();

    expect(rows()).toHaveLength(1);
  });

  it('lists the members under the ID of a room whose name could not load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page = await openMembers(['@ines:one.example'], {
      room: failing(new Error('x')),
    });

    expect(page.itemTitle()).toBe('Members');
    expect(screen.getByText(COINS)).toBeVisible();
    expect(rows()).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('coins');
  });

  it.each(['room', 'answer'])(
    'only says so when the server does not have the room: %s',
    async (request) => {
      const warn = vi.spyOn(console, 'warn');
      const page = await openMembers(['@ines:one.example'], {
        [request]: failing(new ServerAdminError('not-found')),
      });

      expect(screen.getByRole('status')).toHaveTextContent(
        "This room isn't on the server.",
      );
      expect(page.itemTitle()).toBeNull();
      expect(rows()).toHaveLength(0);
      expect(screen.queryByRole('button')).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('shows only the members of the room it moved to', async () => {
    const page = await openMembers(['@ines:one.example', '@sam:one.example']);

    await page.moveTo(LOUNGE);

    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent('@noor:one.example');
    expect(screen.getByText('Lounge')).toBeVisible();
  });

  it('does not name the room it left while the next one loads', async () => {
    const page = await openMembers(['@ines:one.example']);
    page.members.mockReturnValue(NEVER);

    await page.moveTo(LOUNGE);

    expect(page.itemTitle()).toBeNull();
    expect(screen.queryByText('Free coins 4 u')).toBeNull();
    expect(rows()).toHaveLength(0);
  });
});
