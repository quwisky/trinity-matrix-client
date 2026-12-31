import {
  ClientEvent,
  HttpApiEvent,
  SyncState,
  createClient,
} from 'matrix-js-sdk';
import { firstValueFrom, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { M_USER_LOCKED, M_USER_SUSPENDED } from '@trinity/util/matrix';
import { expectedClientStartFailure } from './account-start-failure';
import {
  SESSION,
  SESSION_B,
  fakeClient,
  setup,
  startAccount,
} from './matrix-client.spec-harness';

vi.mock('matrix-js-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('matrix-js-sdk')>()),
  createClient: vi.fn(),
  IndexedDBStore: class {
    startup = vi.fn().mockResolvedValue(undefined);
    destroy = vi.fn().mockResolvedValue(undefined);
  },
}));

type Client = ReturnType<typeof fakeClient>;

function listener(client: Client, event: string) {
  return client.on.mock.calls.find(([name]) => name === event)?.[1] as (
    ...args: unknown[]
  ) => void;
}

const lockedError = {
  errcode: M_USER_LOCKED,
  httpStatus: 401,
  data: { errcode: M_USER_LOCKED, soft_logout: true },
};

function syncFails(client: Client, error: unknown): void {
  listener(client, ClientEvent.Sync)(SyncState.Error, null, { error });
}

function syncSucceeds(client: Client): void {
  listener(client, ClientEvent.Sync)(SyncState.Syncing, SyncState.Error, {});
}

/** The `fetch` the service gave the `index`th client it created. */
function accountFetch(index = 0): typeof globalThis.fetch {
  return vi.mocked(createClient).mock.calls[index][0]
    .fetchFn as typeof globalThis.fetch;
}

function answer(status: number, body: unknown = {}): void {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  );
}

const SEND =
  'https://hs.example/_matrix/client/v3/rooms/!r:hs/send/m.room.message/1';

describe('MatrixClientService account standing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps a locked account: session, token and stores stay, and it is listed as locked', async () => {
    const client = fakeClient();
    const { svc, storage } = setup(client);
    await firstValueFrom(startAccount(svc, SESSION));

    listener(client, HttpApiEvent.SessionLoggedOut)(lockedError);
    syncFails(client, lockedError);

    expect(svc.locked()).toEqual(['@me:hs']);
    // The homeserver answered, so this is not a lost connection.
    expect(svc.connectivity()).toBe('online');
    expect(svc.accountIds()).toEqual(['@me:hs']);
    expect(svc.activeUserId()).toBe('@me:hs');
    expect(svc.softLoggedOut()).toEqual([]);
    expect(client.stopClient).not.toHaveBeenCalled();
    expect(client.clearStores).not.toHaveBeenCalled();
    expect(storage.invalidateToken).not.toHaveBeenCalled();
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it('unlocks once a sync with the homeserver succeeds again', async () => {
    const client = fakeClient();
    const { svc } = setup(client);
    await firstValueFrom(startAccount(svc, SESSION));
    syncFails(client, lockedError);

    // Another failure, and the sync cache's replay, prove nothing about the lock.
    syncFails(client, new Error('offline'));
    listener(client, ClientEvent.Sync)(SyncState.Prepared, null, {
      fromCache: true,
    });
    expect(svc.locked()).toEqual(['@me:hs']);

    syncSucceeds(client);

    expect(svc.locked()).toEqual([]);
    expect(client.stopClient).not.toHaveBeenCalled();
  });

  it('leaves the other account alone when one is locked', async () => {
    const a = fakeClient();
    const b = fakeClient('https://other.example');
    const { svc } = setup(a, b);
    await firstValueFrom(startAccount(svc, SESSION));
    await firstValueFrom(startAccount(svc, SESSION_B));

    syncFails(a, lockedError);

    expect(svc.locked()).toEqual(['@me:hs']);
    expect(svc.accountIds()).toEqual(['@me:hs', '@you:other']);
    expect(svc.activeUserId()).toBe('@you:other');
    expect(b.stopClient).not.toHaveBeenCalled();
  });

  it('still soft-logs-out an unknown token that is not a lock', async () => {
    const client = fakeClient();
    const { svc, storage } = setup(client);
    vi.mocked(storage.invalidateToken).mockReturnValue(of(undefined));
    await firstValueFrom(startAccount(svc, SESSION));

    listener(
      client,
      HttpApiEvent.SessionLoggedOut,
    )({ errcode: 'M_UNKNOWN_TOKEN', data: { soft_logout: true } });

    expect(svc.softLoggedOut()).toEqual(['@me:hs']);
    expect(svc.locked()).toEqual([]);
    expect(client.clearStores).not.toHaveBeenCalled();
  });

  it('still wipes on a hard unknown token', async () => {
    const client = fakeClient();
    const { svc, storage } = setup(client);
    vi.mocked(storage.remove).mockReturnValue(of(undefined));
    await firstValueFrom(startAccount(svc, SESSION));

    listener(
      client,
      HttpApiEvent.SessionLoggedOut,
    )({ errcode: 'M_UNKNOWN_TOKEN', data: { soft_logout: false } });

    expect(client.clearStores).toHaveBeenCalledOnce();
    expect(storage.remove).toHaveBeenCalledWith('@me:hs');
  });

  it('keeps the stores when a locked account’s token dies, and asks it to sign in again', async () => {
    const client = fakeClient();
    const { svc, storage } = setup(client);
    vi.mocked(storage.invalidateToken).mockReturnValue(of(undefined));
    await firstValueFrom(startAccount(svc, SESSION));
    syncFails(client, lockedError);

    listener(
      client,
      HttpApiEvent.SessionLoggedOut,
    )({ errcode: 'M_UNKNOWN_TOKEN', data: { soft_logout: false } });

    expect(client.clearStores).not.toHaveBeenCalled();
    expect(storage.remove).not.toHaveBeenCalled();
    expect(svc.softLoggedOut()).toEqual(['@me:hs']);
    expect(svc.locked()).toEqual([]);
  });

  it('does not take a lock at the start for a session to sign in again', () => {
    expect(expectedClientStartFailure(lockedError)).toBeNull();
  });

  it('sends a password account’s requests through the global fetch', async () => {
    const { svc } = setup(fakeClient());
    await firstValueFrom(startAccount(svc, SESSION));
    answer(200);

    await accountFetch()(SEND, { method: 'PUT' });

    expect(globalThis.fetch).toHaveBeenCalledWith(SEND, { method: 'PUT' });
  });

  it('ignores a suspension another server reports', async () => {
    const { svc } = setup(fakeClient());
    await firstValueFrom(startAccount(svc, SESSION));
    answer(403, { errcode: M_USER_SUSPENDED });

    await accountFetch()(
      'https://identity.example/_matrix/client/v3/rooms/!r:hs/send/m.room.message/1',
      { method: 'PUT' },
    );
    // A host that only starts with the homeserver's name is another server.
    await accountFetch()(
      'https://hs.example.evil.example/_matrix/client/v3/rooms/!r:hs/send/m.room.message/1',
      { method: 'PUT' },
    );

    expect(svc.suspended()).toEqual([]);
  });

  it('ignores a suspension the admin interface reports, which is about someone else', async () => {
    const { svc } = setup(fakeClient());
    await firstValueFrom(startAccount(svc, SESSION));
    answer(403, { errcode: M_USER_SUSPENDED });

    const response = await accountFetch()(
      'https://hs.example/_synapse/admin/v1/rooms/!r:hs/make_room_admin',
      { method: 'POST' },
    );

    expect(svc.suspended()).toEqual([]);
    expect(await response.json()).toEqual({ errcode: M_USER_SUSPENDED });
  });

  it('ignores the admin interface of a homeserver whose address has a path', async () => {
    const baseUrl = 'https://example.org/matrix';
    const { svc } = setup(fakeClient(baseUrl));
    await firstValueFrom(startAccount(svc, { ...SESSION, baseUrl }));
    answer(403, { errcode: M_USER_SUSPENDED });

    await accountFetch()(
      `${baseUrl}/_synapse/admin/v1/rooms/!r:hs/make_room_admin`,
      { method: 'POST' },
    );

    expect(svc.suspended()).toEqual([]);
  });

  it('is not misled by the admin interface’s path in a request’s query', async () => {
    const { svc } = setup(fakeClient());
    await firstValueFrom(startAccount(svc, SESSION));
    answer(403, { errcode: M_USER_SUSPENDED });

    await accountFetch()(`${SEND}?q=/_synapse/admin/`, { method: 'PUT' });

    expect(svc.suspended()).toEqual(['@me:hs']);
  });

  it('lists an account as suspended when a request is refused for it, and passes the answer on', async () => {
    const { svc } = setup(fakeClient());
    await firstValueFrom(startAccount(svc, SESSION));
    answer(403, { errcode: M_USER_SUSPENDED });

    const response = await accountFetch()(SEND, { method: 'PUT' });

    expect(svc.suspended()).toEqual(['@me:hs']);
    expect(await response.json()).toEqual({ errcode: M_USER_SUSPENDED });
  });

  it('is no longer suspended once the homeserver accepts an event', async () => {
    const { svc } = setup(fakeClient());
    await firstValueFrom(startAccount(svc, SESSION));
    answer(403, { errcode: M_USER_SUSPENDED });
    await accountFetch()(SEND, { method: 'PUT' });

    // A suspended account may still read and mark as read.
    answer(200);
    await accountFetch()('https://hs.example/_matrix/client/v3/sync');
    await accountFetch()(
      'https://hs.example/_matrix/client/v3/rooms/!r:hs/receipt/m.read/$e',
      { method: 'POST' },
    );
    expect(svc.suspended()).toEqual(['@me:hs']);

    await accountFetch()(SEND, { method: 'PUT' });

    expect(svc.suspended()).toEqual([]);
  });

  it('stays suspended when the account’s client is restarted', async () => {
    const { svc } = setup(fakeClient());
    await firstValueFrom(startAccount(svc, SESSION));
    answer(403, { errcode: M_USER_SUSPENDED });
    await accountFetch()(SEND, { method: 'PUT' });

    await firstValueFrom(svc.restorePersisted(SESSION, 'activate'));

    expect(svc.suspended()).toEqual(['@me:hs']);
  });

  it('does not take another refusal for a suspension', async () => {
    const { svc } = setup(fakeClient());
    await firstValueFrom(startAccount(svc, SESSION));
    answer(403, { errcode: 'M_FORBIDDEN' });

    await accountFetch()(SEND, { method: 'PUT' });

    expect(svc.suspended()).toEqual([]);
  });

  it('suspends only the account whose request was refused, until asked to check again', async () => {
    const { svc } = setup(fakeClient(), fakeClient('https://other.example'));
    await firstValueFrom(startAccount(svc, SESSION));
    await firstValueFrom(startAccount(svc, SESSION_B));
    answer(403, { errcode: M_USER_SUSPENDED });

    await accountFetch(0)(SEND, { method: 'PUT' });

    expect(svc.suspended()).toEqual(['@me:hs']);

    svc.recheckSuspension('@me:hs');

    expect(svc.suspended()).toEqual([]);
  });

  it('passes answers on in a browser without URL.canParse', async () => {
    vi.spyOn(URL, 'canParse').mockImplementation(() => {
      throw new TypeError('URL.canParse is not a function');
    });
    const { svc } = setup(fakeClient());
    await firstValueFrom(startAccount(svc, SESSION));
    answer(403, { errcode: M_USER_SUSPENDED });

    const response = await accountFetch()(SEND, { method: 'PUT' });

    expect(response.status).toBe(403);
    expect(svc.suspended()).toEqual(['@me:hs']);
  });
});
