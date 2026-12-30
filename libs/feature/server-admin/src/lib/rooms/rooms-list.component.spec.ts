import { signal } from '@angular/core';
import {
  ServerAdminAccessService,
  ServerAdminRoomsService,
  type AdminPage,
  type AdminRoomSummary,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen, within } from '@trinity/testing';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { RoomsListComponent } from './rooms-list.component';
import { RoomsStore } from './rooms-store';

const ALICE = '@alice:one.example';
const BOB = '@bob:two.example';

const LOUNGE: AdminRoomSummary = {
  roomId: '!lounge:one.example',
  name: 'Lounge',
  alias: '#lounge:one.example',
  members: 48,
  encrypted: true,
};
const ALIASED: AdminRoomSummary = {
  roomId: '!help:one.example',
  name: null,
  alias: '#help:one.example',
  members: 1,
  encrypted: false,
};
const NAMELESS: AdminRoomSummary = {
  ...ALIASED,
  roomId: '!x:one.example',
  alias: null,
};

async function renderList() {
  const requests: Subject<AdminPage<AdminRoomSummary>>[] = [];
  const rooms = vi.fn(
    (..._query: unknown[]): Observable<AdminPage<AdminRoomSummary>> => {
      const request = new Subject<AdminPage<AdminRoomSummary>>();
      requests.push(request);
      return request;
    },
  );
  const accountId = signal(ALICE);
  const openItem = vi.fn();
  const view = await render(RoomsListComponent, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      RoomsStore,
      MockProvider(ServerAdminNavigation, {
        accountId,
        returnedFrom: signal(null),
        openItem,
      }),
      MockProvider(ServerAdminAccessService, {
        access: signal(
          new Map<string, ServerAdminAccess>([
            [ALICE, 'admin'],
            [BOB, 'admin'],
          ]),
        ),
      }),
      MockProvider(ServerAdminRoomsService, { rooms }),
    ],
  });
  const settle = () => view.fixture.whenStable();
  return {
    rooms,
    requests,
    accountId,
    openItem,
    settle,
    answer: async (
      request: Subject<AdminPage<AdminRoomSummary>>,
      items: readonly AdminRoomSummary[],
      next: string | null = null,
    ) => {
      request.next({ items, next });
      await settle();
    },
    /** Type, and wait until the list asks for it. */
    search: async (text: string) => {
      const asked = requests.length;
      fireEvent.input(field(), { target: { value: text } });
      await vi.waitFor(() => expect(requests).toHaveLength(asked + 1));
      await settle();
    },
  };
}

const field = () =>
  screen.getByRole<HTMLInputElement>('searchbox', {
    name: 'Search by name, address or ID',
  });
const rows = () => screen.queryAllByTestId('server-admin-room');

describe('RoomsListComponent', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names each room, by its address or ID when it has no name', async () => {
    const { rooms, requests, answer } = await renderList();
    expect(rooms).toHaveBeenCalledExactlyOnceWith(ALICE, {
      search: '',
      from: null,
    });
    expect(screen.getByTestId('server-admin-rooms-loading')).toBeVisible();

    await answer(requests[0], [LOUNGE, ALIASED, NAMELESS]);

    const [lounge, aliased, nameless] = rows();
    expect(lounge).toHaveTextContent(/Lounge\s*Encrypted\s*48 members/);
    expect(aliased).toHaveTextContent(/#help:one\.example\s*1 member$/);
    expect(aliased).not.toHaveTextContent('Encrypted');
    expect(nameless).toHaveTextContent('!x:one.example');
  });

  it('shows pictures in the shape rooms have', async () => {
    const { requests, answer } = await renderList();
    await answer(requests[0], [LOUNGE]);

    expect(rows()[0].querySelector('trn-avatar')).toHaveAttribute(
      'data-shape',
      'place',
    );
  });

  it('opens a room from anywhere in its row, the only button there', async () => {
    const { requests, answer, openItem } = await renderList();
    await answer(requests[0], [LOUNGE]);

    expect(within(screen.getByRole('list')).getAllByRole('button')).toEqual(
      rows(),
    );
    screen.getByText('48 members').click();

    expect(openItem).toHaveBeenCalledExactlyOnceWith(
      'rooms',
      encodeRoomSegment(LOUNGE.roomId),
    );
  });

  it('searches, and says how many it found', async () => {
    const { rooms, requests, answer, search } = await renderList();
    await answer(requests[0], [LOUNGE, ALIASED], '50');
    const announced = screen.getByTestId('server-admin-rooms-status');
    expect(announced).toHaveTextContent('Showing the first 2 rooms');

    await search(' lounge ');
    expect(rooms).toHaveBeenLastCalledWith(ALICE, {
      search: 'lounge',
      from: null,
    });
    await answer(requests[1], [LOUNGE]);
    expect(announced).toHaveTextContent('1 room found');

    await search('nowhere');
    await answer(requests[2], []);
    expect(announced).toHaveTextContent('No rooms found');
    expect(screen.getByTestId('server-admin-rooms-empty')).toBeVisible();
  });

  it('keeps the rows, marked as busy, until a search is answered', async () => {
    const { requests, answer, search } = await renderList();
    await answer(requests[0], [LOUNGE, ALIASED]);

    await search('lounge');

    expect(rows()).toHaveLength(2);
    expect(screen.getByRole('list')).toHaveAttribute('aria-busy', 'true');
    await answer(requests[1], [LOUNGE]);
    expect(rows()).toHaveLength(1);
    expect(screen.getByRole('list')).toHaveAttribute('aria-busy', 'false');
  });

  it('loads more from where the last page ended', async () => {
    const { rooms, requests, answer } = await renderList();
    await answer(requests[0], [LOUNGE], '50');

    screen.getByRole('button', { name: 'Load more' }).click();
    await answer(requests[1], [ALIASED]);

    expect(rooms).toHaveBeenLastCalledWith(ALICE, { search: '', from: '50' });
    expect(rows()).toHaveLength(2);
  });

  it('goes on from a page without a match, which is not the end', async () => {
    const { rooms, requests, answer, search } = await renderList();
    await search('#lounge:one.example');
    await answer(requests[1], [], '250');

    const announced = screen.getByTestId('server-admin-rooms-status');
    expect(announced).toHaveTextContent('Nothing found so far');
    expect(screen.queryByText('No rooms found')).toBeNull();
    const more = screen.getByRole('button', { name: 'Load more' });
    more.focus();
    more.click();
    await answer(requests[2], [LOUNGE]);

    expect(rooms).toHaveBeenLastCalledWith(ALICE, {
      search: '#lounge:one.example',
      from: '250',
    });
    expect(rows()).toHaveLength(1);
    expect(announced).toHaveTextContent('1 room found');
    expect(document.body).not.toHaveFocus();
  });

  it('starts over for another account, which is never sent the search text', async () => {
    const { rooms, requests, accountId, answer, search, settle } =
      await renderList();
    await search('lounge');
    await answer(requests[1], [LOUNGE]);

    accountId.set(BOB);
    await settle();

    expect(rows()).toEqual([]);
    expect(field()).toHaveValue('');
    expect(rooms).toHaveBeenLastCalledWith(BOB, { search: '', from: null });
  });

  it('says that the list could not load', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { requests, settle } = await renderList();

    requests[0].error(new Error('https://one.example'));
    await settle();

    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't load the rooms.",
    );
  });
});
