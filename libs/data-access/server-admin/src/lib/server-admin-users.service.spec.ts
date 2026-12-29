import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import { ServerAdminUsersService } from './server-admin-users.service';

const ME = '@me:hs';
const DEALS = '@deals/x?:hs';
const DEALS_PATH = '%40deals%2Fx%3F%3Ahs';

const RAW_USER = {
  name: DEALS,
  displayname: 'Crypto Deals',
  avatar_url: 'mxc://hs/deals',
  admin: false,
  deactivated: false,
  locked: true,
  suspended: true,
  creation_ts: 1_700_000_000,
  appservice_id: 'irc',
};

function setup(answer: unknown = {}) {
  const get = vi.fn(() => of(answer));
  const send = vi.fn(() => of({}));
  TestBed.configureTestingModule({
    providers: [MockProvider(ServerAdminRequests, { get, send } as never)],
  });
  return { users: TestBed.inject(ServerAdminUsersService), get, send };
}

describe('ServerAdminUsersService', () => {
  it('reads one user, with the creation time in milliseconds', async () => {
    const { users, get } = setup(RAW_USER);

    expect(await firstValueFrom(users.user(ME, DEALS))).toEqual({
      userId: DEALS,
      displayName: 'Crypto Deals',
      avatarMxc: 'mxc://hs/deals',
      admin: false,
      locked: true,
      deactivated: false,
      suspended: true,
      createdAt: 1_700_000_000_000,
      bridgeId: 'irc',
    });
    expect(get).toHaveBeenCalledExactlyOnceWith(ME, `/v2/users/${DEALS_PATH}`);
  });

  it('tells what the server left out apart from "no"', async () => {
    const { users } = setup({ name: DEALS, displayname: '', admin: 0 });

    expect(await firstValueFrom(users.user(ME, DEALS))).toEqual({
      userId: DEALS,
      displayName: null,
      avatarMxc: null,
      admin: false,
      locked: false,
      deactivated: false,
      suspended: null,
      createdAt: null,
      bridgeId: null,
    });
  });

  it('suspends a user', async () => {
    const { users, send } = setup();

    expect(
      await firstValueFrom(users.setSuspended(ME, DEALS, true)),
    ).toBeUndefined();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      ME,
      'PUT',
      `/v1/suspend/${DEALS_PATH}`,
      { suspend: true },
    );
  });

  it('never suspends the acting account itself', async () => {
    const { users, send } = setup();

    await expect(
      firstValueFrom(users.setSuspended(ME, ME, true)),
    ).rejects.toEqual(new ServerAdminError('own-account'));
    expect(send).not.toHaveBeenCalled();
  });
});
