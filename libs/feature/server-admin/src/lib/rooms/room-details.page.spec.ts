import { signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  ServerAdminError,
  ServerAdminRoomsService,
  type AdminRoom,
} from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { of, throwError, type Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { RoomDetailsPage } from './room-details.page';

const ROOM: AdminRoom = {
  roomId: '!coins:one.example',
  name: 'Free coins 4 u',
  alias: '#coins:one.example',
  members: 312,
  encrypted: true,
  avatarMxc: null,
  creator: '@deals:one.example',
  version: '11',
  joinRule: 'knock',
  localMembers: 9,
  blocked: null,
};

async function openDetails(answer: Observable<AdminRoom>) {
  const itemTitle = signal<string | null>(null);
  const room = vi.fn(() => answer);
  const { fixture } = await render(RoomDetailsPage, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      MockProvider(ActivatedRoute, {
        paramMap: of(
          convertToParamMap({ room: encodeRoomSegment(ROOM.roomId) }),
        ),
      }),
      MockProvider(ServerAdminNavigation, {
        accountId: signal('@me:one.example'),
        itemTitle,
      }),
      MockProvider(ServerAdminRoomsService, { room }),
    ],
  });
  return { itemTitle, room, fixture };
}

/** Each term with its value. */
const details = () =>
  screen
    .getAllByRole('term')
    .map((term) => [
      term.textContent?.trim(),
      term.nextElementSibling?.textContent?.trim(),
    ]);

describe('RoomDetailsPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lists what the server knows of the room', async () => {
    const { itemTitle } = await openDetails(of(ROOM));

    expect(itemTitle()).toBe('Room details');
    expect(screen.getByText('Free coins 4 u')).toBeVisible();
    expect(details()).toEqual([
      ['Room ID', '!coins:one.example'],
      ['Created by', '@deals:one.example'],
      ['Room version', '11'],
      ['Access', 'People can ask to join'],
      ['Encryption', 'Encrypted'],
    ]);
  });

  it('says what is not known', async () => {
    await openDetails(
      of({
        ...ROOM,
        encrypted: false,
        creator: null,
        version: null,
        joinRule: 'org.example.odd',
      }),
    );

    expect(details().slice(1)).toEqual([
      ['Created by', 'Unknown'],
      ['Room version', 'Unknown'],
      ['Access', 'Unknown'],
      ['Encryption', 'Not encrypted'],
    ]);
  });

  it('says that the room is not on the server', async () => {
    const { itemTitle } = await openDetails(
      throwError(() => new ServerAdminError('not-found')),
    );

    expect(screen.getByText("This room isn't on the server.")).toBeVisible();
    expect(itemTitle()).toBeNull();
  });

  it('keeps focus on the page when the room is gone after trying again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page = await openDetails(throwError(() => new Error('x')));
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    expect(tryAgain).toHaveFocus();

    page.room.mockReturnValue(
      throwError(() => new ServerAdminError('not-found')),
    );
    tryAgain.click();
    await page.fixture.whenStable();

    expect(screen.getByText("This room isn't on the server.")).toBeVisible();
    expect(
      screen.getByTestId('server-admin-room-details-status'),
    ).toHaveFocus();
  });
});
