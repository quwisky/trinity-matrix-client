// A sign-out cut short by a reload, against the real SessionStorageService: each `start` is a
// new page over the same stored state.
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { MockProvider } from 'ng-mocks';
import { NEVER, firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory @capacitor/preferences, hoisted so the vi.mock factory can see it.
const { prefs } = vi.hoisted(() => ({ prefs: new Map<string, string>() }));
vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({
      value: prefs.get(key) ?? null,
    }),
    set: async ({ key, value }: { key: string; value: string }) => {
      prefs.set(key, value);
    },
    remove: async ({ key }: { key: string }) => {
      prefs.delete(key);
    },
  },
}));

import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  LocalDataWipeService,
  SecureStorageService,
  SessionStorageService,
} from '@trinity/platform-native';
import {
  ACCOUNT_LIFECYCLE_PORT,
  type AccountLifecyclePort,
} from './account-lifecycle.port';
import { MatrixAccountRuntimeAdapter } from './matrix-account-runtime.adapter';

const ALICE = '@alice:hs';
const BOB = '@bob:hs';
const secrets = new Map<string, string>();

/** Open the app on what is stored. */
function start(matrix: Partial<MatrixClientService> = {}) {
  TestBed.resetTestingModule();
  const removeSecret = vi.fn(async (key: string) => {
    secrets.delete(key);
  });
  const lifecycle: Partial<AccountLifecyclePort> = {
    forgetPushHandoff: () => of(void 0),
    unregisterNotifications: () => of(void 0),
    forgetAccountPreferences: () => of(void 0),
    forgetMentionHistory: vi.fn(() => of(void 0)),
    releaseSharedCaches: () => undefined,
    clearDrafts: vi.fn(),
  };
  TestBed.configureTestingModule({
    providers: [
      MatrixAccountRuntimeAdapter,
      MockProvider(MatrixClientService, {
        activeUserId: signal<string | null>(null).asReadonly(),
        accountIds: signal<readonly string[]>([]).asReadonly(),
        reauthTargets: signal<readonly string[]>([]).asReadonly(),
        endedByServer: NEVER,
        clientFor: () => ({ logout: () => Promise.resolve({}) }) as never,
        remove: () => of(void 0),
        ...matrix,
      }),
      MockProvider(SecureStorageService, {
        get: async (key: string) => secrets.get(key) ?? null,
        read: async (key: string) => {
          const value = secrets.get(key);
          return value === undefined
            ? { kind: 'absent' as const }
            : { kind: 'present' as const, value };
        },
        remove: removeSecret,
      }),
      MockProvider(LocalDataWipeService, {
        wipeSharedFiles: () => Promise.resolve(true),
      }),
      { provide: ACCOUNT_LIFECYCLE_PORT, useValue: lifecycle },
    ],
  });
  return {
    adapter: TestBed.inject(MatrixAccountRuntimeAdapter),
    storage: TestBed.inject(SessionStorageService),
    lifecycle,
    removeSecret,
  };
}

/** What a start does before it restores any account. */
async function savedAccounts(adapter: MatrixAccountRuntimeAdapter) {
  await firstValueFrom(adapter.sweepOrphanedStores());
  return firstValueFrom(adapter.readSavedAccounts());
}

function store(...userIds: string[]): void {
  prefs.set(
    'matrix.accounts',
    JSON.stringify({
      activeUserId: userIds[0],
      accounts: userIds.map((userId) => ({
        userId,
        baseUrl: 'https://hs',
        deviceId: 'D',
      })),
    }),
  );
  for (const userId of userIds) {
    secrets.set(`matrix.accessToken:${userId}`, 'token');
  }
}

beforeEach(() => {
  prefs.clear();
  secrets.clear();
});

describe('a sign-out cut short by a reload', () => {
  it.each([
    ['while the server logs the account out', { logout: NEVER }],
    ['while its stores are being deleted', { remove: NEVER }],
  ])('is finished by the next start, %s', async (_name, stuck) => {
    store(ALICE);
    const logout = vi.fn(
      () => new Promise((resolve) => !('logout' in stuck) && resolve({})),
    );
    const remove = vi.fn(() => ('remove' in stuck ? stuck.remove : of(void 0)));
    const { adapter } = start({
      clientFor: () => ({ logout }) as never,
      remove,
    });
    adapter.signOutAccount(ALICE).subscribe();
    await vi.waitFor(() =>
      expect('remove' in stuck ? remove : logout).toHaveBeenCalled(),
    );

    const next = start();

    await expect(savedAccounts(next.adapter)).resolves.toEqual({
      kind: 'available',
      activeAccountId: null,
      accountIds: [],
    });
    expect([...secrets.keys()]).toEqual([]);
    expect(next.lifecycle.clearDrafts).toHaveBeenCalledWith(ALICE);
    expect(next.lifecycle.forgetMentionHistory).toHaveBeenCalledWith(ALICE);
  });

  it('is finished for an account its server deleted', async () => {
    store(ALICE);
    const remove = vi.fn(() => NEVER);
    const { adapter } = start({ remove });
    adapter.removeDeletedAccount(ALICE).subscribe();
    await vi.waitFor(() => expect(remove).toHaveBeenCalled());

    await expect(savedAccounts(start().adapter)).resolves.toMatchObject({
      accountIds: [],
    });
  });

  it('opens the other account', async () => {
    store(ALICE, BOB);
    const remove = vi.fn(() => NEVER);
    const { adapter } = start({ remove });
    adapter.signOutAccount(ALICE).subscribe();
    await vi.waitFor(() => expect(remove).toHaveBeenCalled());

    await expect(savedAccounts(start().adapter)).resolves.toEqual({
      kind: 'available',
      activeAccountId: BOB,
      accountIds: [BOB],
    });
    expect([...secrets.keys()]).toEqual([`matrix.accessToken:${BOB}`]);
  });

  it('stays hidden while its secrets cannot be removed, and goes once they can', async () => {
    store(ALICE, BOB);
    await firstValueFrom(start().storage.markRemoving(ALICE));

    const locked = start();
    locked.removeSecret.mockRejectedValue(new Error('keyring locked'));
    await expect(savedAccounts(locked.adapter)).resolves.toEqual({
      kind: 'available',
      activeAccountId: BOB,
      accountIds: [BOB],
    });
    // Still listed, so the token left behind is not forgotten.
    await expect(firstValueFrom(locked.storage.list())).resolves.toHaveLength(
      2,
    );

    const unlocked = start();
    await savedAccounts(unlocked.adapter);
    await expect(firstValueFrom(unlocked.storage.list())).resolves.toHaveLength(
      1,
    );
    expect(secrets.has(`matrix.accessToken:${ALICE}`)).toBe(false);
  });

  it('leaves an account whose sign-out never began', async () => {
    store(ALICE);

    await expect(savedAccounts(start().adapter)).resolves.toMatchObject({
      activeAccountId: ALICE,
      accountIds: [ALICE],
    });
    expect(secrets.size).toBe(1);
  });

  it.each([
    ['with a sign-in id', { lineage: 'first' }],
    ['saved before sign-ins had an id', {}],
  ])(
    'does not touch an account an older version signed in again: %s',
    async (_name, saved) => {
      store(ALICE);
      const rewrite = (change: object) => {
        const registry = JSON.parse(prefs.get('matrix.accounts') ?? '');
        Object.assign(registry.accounts[0], change);
        prefs.set('matrix.accounts', JSON.stringify(registry));
      };
      rewrite(saved);
      await firstValueFrom(start().storage.markRemoving(ALICE));
      // It keeps the fields it does not know and gives the record a new sign-in id.
      rewrite({ lineage: 'second' });

      await expect(savedAccounts(start().adapter)).resolves.toMatchObject({
        activeAccountId: ALICE,
        accountIds: [ALICE],
      });
      expect(secrets.size).toBe(1);
    },
  );

  it('does not touch an account signed in again on the same device', async () => {
    store(ALICE);
    const { storage } = start();
    await firstValueFrom(storage.markRemoving(ALICE));
    await firstValueFrom(
      storage.persistForEstablishment(
        {
          userId: ALICE,
          baseUrl: 'https://hs',
          deviceId: 'D',
          accessToken: 'new',
        },
        'upsert',
      ),
    );

    await expect(savedAccounts(start().adapter)).resolves.toMatchObject({
      accountIds: [ALICE],
    });
  });
});
