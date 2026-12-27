import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClient, MatrixError } from 'matrix-js-sdk';
import { CryptoEvent } from 'matrix-js-sdk/lib/crypto-api';
import { MockProvider, ngMocks } from 'ng-mocks';
import { firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TrustDevicesService } from './trust-devices.service';
import {
  TRUST_PROVIDER_RECOVERY,
  type TrustProviderManagement,
} from './trust-provider-recovery.port';
import { MatrixClientService } from '@trinity/data-access/matrix-client';

/** A UIA 401 carrying a password flow + session, like a homeserver returns. */
function uia(session: string): MatrixError {
  return new MatrixError(
    {
      errcode: 'M_FORBIDDEN',
      error: 'auth required',
      flows: [{ stages: ['m.login.password'] }],
      session,
    },
    401,
  );
}

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    getUserId: vi.fn(() => '@me:hs'),
    getDeviceId: vi.fn(() => 'A'),
    getCrypto: vi.fn(() => ({
      getDeviceVerificationStatus: vi.fn(async (_uid: string, did: string) => ({
        crossSigningVerified: did === 'A',
      })),
    })),
    getDevices: vi.fn().mockResolvedValue({
      devices: [
        {
          device_id: 'A',
          display_name: 'Laptop',
          last_seen_ts: 200,
          last_seen_ip: '1.2.3.4',
        },
        { device_id: 'B', last_seen_ts: 100 },
      ],
    }),
    setDeviceDetails: vi.fn().mockResolvedValue({}),
    deleteDevice: vi.fn().mockResolvedValue({}),
    getFallbackAuthUrl: (stage: string, session: string) =>
      `https://hs/auth/${stage}/fallback/web?session=${session}`,
    // No dehydrated device on the account, as the server answers it.
    http: {
      authedRequest: vi
        .fn<(...args: unknown[]) => Promise<unknown>>()
        .mockRejectedValue(new MatrixError({ errcode: 'M_NOT_FOUND' }, 404)),
    },
    on: vi.fn(),
    off: vi.fn(),
    ...overrides,
  };
}

/** For a delete that must not need the browser. */
const NO_BROWSER = async () => false;

/** The 401 for an account without a password. */
const ssoOnly = () =>
  new MatrixError({ flows: [{ stages: ['m.login.sso'] }], session: 's' }, 401);

/** Writable so a test can drive an account switch; the projection re-wires off it. */
const activeUserId = signal<string | null>(null);

function setup(
  clientOverrides: Record<string, unknown> = {},
  management: TrustProviderManagement | null = null,
) {
  activeUserId.set('@me:hs');
  const client = fakeClient(clientOverrides);
  TestBed.configureTestingModule({
    providers: [
      TrustDevicesService,
      {
        provide: TRUST_PROVIDER_RECOVERY,
        useValue: { accountManagement: () => of(management) },
      },
      MockProvider(MatrixClientService, {
        isInitialized: true,
        instance: client as unknown as MatrixClient,
        clientFor: (id: string) =>
          id === '@me:hs' ? (client as unknown as MatrixClient) : null,
        activeUserId: activeUserId.asReadonly(),
      }),
    ],
  });
  const matrix = TestBed.inject(MatrixClientService);
  return { svc: TestBed.inject(TrustDevicesService), client, matrix };
}

describe('TrustDevicesService', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('lists devices with verification + current flags, current first', async () => {
    const { svc } = setup();
    svc.connect();

    const devices = await firstValueFrom(svc.list());

    expect(devices.map((d) => d.id)).toEqual(['A', 'B']); // current first
    expect(devices[0]).toMatchObject({
      id: 'A',
      displayName: 'Laptop',
      isCurrent: true,
      isVerified: true,
      lastSeenIp: '1.2.3.4',
    });
    expect(devices[1]).toMatchObject({
      id: 'B',
      displayName: 'B', // falls back to the id
      isCurrent: false,
      isVerified: false,
    });
    expect(svc.devices()).toEqual(devices);
  });

  it('answers a list asked for while detached without keeping it for the next account', async () => {
    const { svc } = setup();

    const devices = await firstValueFrom(svc.list());

    expect(devices.map((d) => d.id)).toEqual(['A', 'B']);
    expect(svc.devices()).toEqual([]);
  });

  it('renames a device and patches the signal', async () => {
    const { svc, client } = setup();
    svc.connect();
    await firstValueFrom(svc.list());

    await firstValueFrom(svc.rename('@me:hs', 'B', '  Phone  '));

    expect(client.setDeviceDetails).toHaveBeenCalledWith('B', {
      display_name: 'Phone',
    });
    expect(svc.devices().find((d) => d.id === 'B')?.displayName).toBe('Phone');
  });

  it('deletes a device with no UIA and drops it from the signal', async () => {
    const { svc, client } = setup();
    await firstValueFrom(svc.list());

    await firstValueFrom(svc.delete('@me:hs', 'B', vi.fn(), NO_BROWSER));

    expect(client.deleteDevice).toHaveBeenCalledTimes(1);
    expect(svc.devices().find((d) => d.id === 'B')).toBeUndefined();
  });

  it('completes the password UIA when the server challenges', async () => {
    const { svc, client } = setup();
    await firstValueFrom(svc.list());
    client.deleteDevice
      .mockRejectedValueOnce(uia('sess1')) // unauthenticated probe → challenge
      .mockResolvedValueOnce({}); // with auth → success
    const prompt = vi.fn().mockResolvedValue('hunter2');

    await firstValueFrom(svc.delete('@me:hs', 'B', prompt, NO_BROWSER));

    expect(prompt).toHaveBeenCalledTimes(1);
    expect(client.deleteDevice).toHaveBeenCalledTimes(2);
    expect(client.deleteDevice.mock.calls[1][1]).toMatchObject({
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user: '@me:hs' },
      password: 'hunter2',
      session: 'sess1',
    });
    expect(svc.devices().find((d) => d.id === 'B')).toBeUndefined();
  });

  it('re-prompts and gives up after too many wrong passwords', async () => {
    const { svc, client } = setup();
    svc.connect();
    await firstValueFrom(svc.list());
    client.deleteDevice.mockRejectedValue(uia('sess')); // always challenges
    const prompt = vi.fn().mockResolvedValue('wrong');

    await expect(
      firstValueFrom(svc.delete('@me:hs', 'B', prompt, NO_BROWSER)),
    ).rejects.toMatchObject({
      operation: 'delete-device',
      kind: 'permission-denied',
      recovery: 'retry',
    });
    expect(prompt).toHaveBeenCalledTimes(3);
    // The device stays in the list since deletion never succeeded.
    expect(svc.devices().find((d) => d.id === 'B')).toBeDefined();
  });

  it('aborts silently (no error) when the password prompt is cancelled', async () => {
    const { svc, client } = setup();
    svc.connect();
    await firstValueFrom(svc.list());
    client.deleteDevice.mockRejectedValueOnce(uia('sess'));
    const prompt = vi.fn().mockResolvedValue(null);

    await expect(
      firstValueFrom(svc.delete('@me:hs', 'B', prompt, NO_BROWSER)),
    ).resolves.toBeUndefined();
    expect(svc.devices().find((d) => d.id === 'B')).toBeDefined(); // not removed
  });

  it('refuses to delete the current device (logout territory)', async () => {
    const { svc, client } = setup(); // current device is 'A'
    svc.connect();
    await firstValueFrom(svc.list());
    const prompt = vi.fn();

    await expect(
      firstValueFrom(svc.delete('@me:hs', 'A', prompt, NO_BROWSER)),
    ).rejects.toThrow(/remove this account/i);
    expect(client.deleteDevice).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(svc.devices().find((d) => d.id === 'A')).toBeDefined();
  });

  it('degrades to unverified when a status check fails, without failing the list', async () => {
    const { svc } = setup({
      getCrypto: vi.fn(() => ({
        getDeviceVerificationStatus: vi.fn(
          async (_uid: string, did: string) => {
            if (did === 'A') {
              throw new Error('transient store error');
            }
            return { crossSigningVerified: false };
          },
        ),
      })),
    });

    const devices = await firstValueFrom(svc.list());

    expect(devices).toHaveLength(2); // one status threw, list still resolves
    expect(devices.find((d) => d.id === 'A')?.isVerified).toBe(false);
  });

  it('shows a device trusted only locally as unverified', async () => {
    const { svc } = setup({
      getCrypto: vi.fn(() => ({
        getDeviceVerificationStatus: vi.fn(async () => ({
          isVerified: () => true,
          crossSigningVerified: false,
        })),
      })),
    });

    const devices = await firstValueFrom(svc.list());

    expect(devices.every((d) => !d.isVerified)).toBe(true);
  });

  it('propagates a non-UIA delete failure without prompting', async () => {
    const { svc, client } = setup();
    await firstValueFrom(svc.list());
    client.deleteDevice.mockRejectedValueOnce(new Error('network down'));
    const prompt = vi.fn();

    await expect(
      firstValueFrom(svc.delete('@me:hs', 'B', prompt, NO_BROWSER)),
    ).rejects.toMatchObject({
      operation: 'delete-device',
      kind: 'server-failure',
      recovery: 'retry',
    });
    expect(prompt).not.toHaveBeenCalled();
  });

  it('confirms in the browser when the account has no password, then signs the device out', async () => {
    const { svc, client } = setup();
    svc.connect();
    await firstValueFrom(svc.list());
    client.deleteDevice
      .mockRejectedValueOnce(ssoOnly())
      .mockRejectedValueOnce(ssoOnly()); // said done too early
    const prompt = vi.fn();
    const confirm = vi.fn().mockResolvedValue(true);

    await firstValueFrom(svc.delete('@me:hs', 'B', prompt, confirm));

    const url = 'https://hs/auth/m.login.sso/fallback/web?session=s';
    expect(confirm.mock.calls).toEqual([
      [{ url, pending: false }],
      [{ url, pending: true }],
    ]);
    expect(client.deleteDevice).toHaveBeenLastCalledWith('B', { session: 's' });
    expect(prompt).not.toHaveBeenCalled();
    expect(svc.devices().some((d) => d.id === 'B')).toBe(false);
  });

  it('drops a browser confirmation given after an account switch', async () => {
    const { svc, client } = setup();
    client.deleteDevice.mockRejectedValue(ssoOnly());

    await expect(
      firstValueFrom(
        svc.delete('@me:hs', 'B', vi.fn(), async () => {
          activeUserId.set('@other:hs');
          return true;
        }),
      ),
    ).rejects.toMatchObject({ kind: 'stale-state' });
    expect(client.deleteDevice).toHaveBeenCalledOnce();
  });

  it('points at the provider when the server does not sign out devices itself', async () => {
    const { svc, client } = setup();
    client.deleteDevice.mockRejectedValue(
      new MatrixError({ errcode: 'M_UNRECOGNIZED' }, 404),
    );

    await expect(
      firstValueFrom(svc.delete('@me:hs', 'B', vi.fn(), NO_BROWSER)),
    ).rejects.toMatchObject({
      operation: 'delete-device',
      kind: 'provider-action-required',
      recovery: 'open-provider',
    });
  });

  describe('providerPage', () => {
    const url = 'https://auth.example/account?tenant=acme';
    const page = (management: TrustProviderManagement | null) =>
      firstValueFrom(setup({}, management).svc.providerPage('@me:hs', 'B'));

    it.each(['org.matrix.device_delete', 'org.matrix.session_end'])(
      'opens the device by the %s action',
      async (action) => {
        expect(await page({ url, actionsSupported: [action] })).toBe(
          `${url}&action=${action}&device_id=B`,
        );
      },
    );

    it('falls back to the account page, and to null without a provider', async () => {
      expect(await page({ url, actionsSupported: [] })).toBe(url);
      TestBed.resetTestingModule();
      expect(await page(null)).toBeNull();
    });

    it('is null once another account is on screen', async () => {
      const { svc } = setup({}, { url, actionsSupported: [] });
      activeUserId.set('@other:hs');

      expect(await firstValueFrom(svc.providerPage('@me:hs', 'B'))).toBeNull();
    });
  });

  it('refetches only on the current user’s device change; disconnect detaches', async () => {
    const { svc, client } = setup();
    await firstValueFrom(svc.list());

    svc.connect();
    expect(client.on).toHaveBeenCalledWith(
      CryptoEvent.DevicesUpdated,
      expect.any(Function),
    );
    const handler = client.on.mock.calls.at(-1)?.[1] as (
      users: string[],
      initialFetch?: boolean,
    ) => void;

    client.getDevices.mockClear();
    handler(['@other:hs']); // a peer's devices changed → ignore
    expect(client.getDevices).not.toHaveBeenCalled();
    handler(['@me:hs'], true); // initial bulk fetch → ignore (list() already ran)
    expect(client.getDevices).not.toHaveBeenCalled();
    handler(['@me:hs']); // our own session list changed → refetch
    expect(client.getDevices).toHaveBeenCalled();

    svc.disconnect();
    expect(client.off).toHaveBeenCalledWith(
      CryptoEvent.DevicesUpdated,
      handler,
    );
  });

  it('a slow background reload cannot resurrect a just-removed device', async () => {
    const { svc, client } = setup();
    await firstValueFrom(svc.list()); // [A, B]
    svc.connect();
    const handler = client.on.mock.calls.at(-1)?.[1] as (u: string[]) => void;

    // The event-triggered reload is slow and would return the stale (pre-delete) list.
    let release!: (value: { devices: unknown[] }) => void;
    client.getDevices.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    handler(['@me:hs']); // starts the slow reload

    await firstValueFrom(svc.delete('@me:hs', 'B', vi.fn(), NO_BROWSER)); // removes B (bumps generation)
    expect(svc.devices().some((d) => d.id === 'B')).toBe(false);

    release({
      devices: [
        { device_id: 'A', display_name: 'Laptop', last_seen_ts: 200 },
        { device_id: 'B', last_seen_ts: 100 },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve)); // flush the stale reload

    expect(svc.devices().some((d) => d.id === 'B')).toBe(false); // not resurrected
  });

  it('rebinds the device listener onto the newly-active account on a switch', () => {
    // TrustDevicesService takes no rebuild from the projection — it has no read model to
    // re-seed — so the switch behaviour worth pinning is that the listener follows the
    // active client rather than staying on the previous account's.
    const { svc, client, matrix } = setup();
    activeUserId.set('@a:hs');
    svc.connect();
    TestBed.inject(ApplicationRef).tick(); // effect's first run: still A
    client.off.mockClear();

    const clientB = fakeClient();
    ngMocks.stubMember(matrix, 'instance', clientB as unknown as MatrixClient);
    activeUserId.set('@b:hs');
    TestBed.inject(ApplicationRef).tick();

    expect(client.off).toHaveBeenCalled(); // detached from A
    expect(clientB.on).toHaveBeenCalled(); // attached to B
  });

  describe('when another account becomes active', () => {
    /** Make `@b:hs` the active account, as a notification click or deep link does. */
    function switchToB(matrix: MatrixClientService) {
      const clientB = fakeClient({ getUserId: vi.fn(() => '@b:hs') });
      ngMocks.stubMember(
        matrix,
        'instance',
        clientB as unknown as MatrixClient,
      );
      activeUserId.set('@b:hs');
      return clientB;
    }

    it('does not rename the device on the account active since the prompt opened', async () => {
      const { svc, client, matrix } = setup();
      const clientB = switchToB(matrix);

      await expect(
        firstValueFrom(svc.rename('@me:hs', 'B', 'Phone')),
      ).rejects.toMatchObject({
        message:
          'Device not renamed: you switched account while this was open.',
      });

      expect(clientB.setDeviceDetails).not.toHaveBeenCalled();
      expect(client.setDeviceDetails).not.toHaveBeenCalled();
    });

    it('does not sign the device out, or ask for a password, on the account active since the confirmation opened', async () => {
      const { svc, client, matrix } = setup();
      const clientB = switchToB(matrix);
      clientB.deleteDevice.mockRejectedValue(uia('sessB'));
      const prompt = vi.fn().mockResolvedValue('hunter2');

      await expect(
        firstValueFrom(svc.delete('@me:hs', 'B', prompt, NO_BROWSER)),
      ).rejects.toMatchObject({
        message:
          'Device not signed out: you switched account while this was open.',
      });

      expect(clientB.deleteDevice).not.toHaveBeenCalled();
      expect(client.deleteDevice).not.toHaveBeenCalled();
      expect(prompt).not.toHaveBeenCalled();
    });

    it('does not ask for a password once the account it is for is no longer shown', async () => {
      const { svc, client, matrix } = setup();
      let challenge!: (err: MatrixError) => void;
      client.deleteDevice.mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          challenge = reject;
        }),
      );
      const prompt = vi.fn().mockResolvedValue('hunter2');

      const deleted = firstValueFrom(
        svc.delete('@me:hs', 'B', prompt, NO_BROWSER),
      );
      await Promise.resolve();
      const clientB = switchToB(matrix);
      challenge(uia('sess1'));

      await expect(deleted).rejects.toMatchObject({
        message:
          'Device not signed out: you switched account while this was open.',
      });
      expect(prompt).not.toHaveBeenCalled();
      expect(client.deleteDevice).toHaveBeenCalledTimes(1);
      expect(clientB.deleteDevice).not.toHaveBeenCalled();
    });

    it('discards a password typed after another account became active while the prompt was open', async () => {
      const { svc, client, matrix } = setup();
      client.deleteDevice.mockRejectedValue(uia('sess1'));
      let answer!: (password: string | null) => void;
      const prompt = vi.fn(
        () =>
          new Promise<string | null>((resolve) => {
            answer = resolve;
          }),
      );

      const deleted = firstValueFrom(
        svc.delete('@me:hs', 'B', prompt, NO_BROWSER),
      );
      await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
      const clientB = switchToB(matrix);
      answer('password-of-b');

      await expect(deleted).rejects.toMatchObject({
        message:
          'Device not signed out: you switched account while this was open.',
      });
      // Only the probe: the typed password reached neither homeserver.
      expect(client.deleteDevice).toHaveBeenCalledTimes(1);
      expect(client.deleteDevice).toHaveBeenCalledWith('B', undefined);
      expect(clientB.deleteDevice).not.toHaveBeenCalled();
    });

    it('keeps the new account’s device list when the old account’s rename answers late', async () => {
      const { svc, client, matrix } = setup();
      svc.connect();
      TestBed.inject(ApplicationRef).tick();
      await firstValueFrom(svc.list());
      let renamed!: (value: object) => void;
      client.setDeviceDetails.mockReturnValueOnce(
        new Promise((resolve) => {
          renamed = resolve;
        }),
      );
      const rename = firstValueFrom(svc.rename('@me:hs', 'B', 'Phone'));

      const clientB = switchToB(matrix);
      let listed!: (value: { devices: unknown[] }) => void;
      clientB.getDevices.mockReturnValueOnce(
        new Promise((resolve) => {
          listed = resolve;
        }),
      );
      TestBed.inject(ApplicationRef).tick(); // the switch starts B's load
      renamed({});
      await rename;
      listed({ devices: [{ device_id: 'Z', display_name: 'B’s tablet' }] });
      await new Promise((resolve) => setTimeout(resolve));

      expect(svc.devices().map((d) => d.id)).toEqual(['Z']);
    });
  });

  const ALL = { masterKey: true, selfSigningKey: true, userSigningKey: true };

  /** A client whose crypto reports `cached` private keys and the given identity reads. */
  function withKeys(
    cached: Record<string, boolean>,
    {
      ready = true,
      local = 'MASTER',
      published = 'MASTER' as string | null,
    } = {},
  ) {
    const crypto = {
      getDeviceVerificationStatus: vi.fn(async () => ({
        crossSigningVerified: true,
      })),
      getCrossSigningStatus: vi.fn(async () => ({
        publicKeysOnDevice: true,
        privateKeysInSecretStorage: false,
        privateKeysCachedLocally: { ...cached },
      })),
      isCrossSigningReady: vi.fn(async () => ready),
      getCrossSigningKeyId: vi.fn(async () => local),
    };
    return {
      crypto,
      getCrypto: vi.fn(() => crypto),
      downloadKeysForUsers: vi.fn(async () => ({
        master_keys: published
          ? { '@me:hs': { keys: { ['ed25519:' + published]: published } } }
          : {},
      })),
    };
  }

  function onKeysChanged(client: { on: ReturnType<typeof vi.fn> }) {
    return client.on.mock.calls.find(
      ([event]) => event === CryptoEvent.KeysChanged,
    )?.[1] as () => void;
  }

  describe('canShareSecrets', () => {
    it('is true once all three private cross-signing keys are cached here', async () => {
      const { svc } = setup(withKeys(ALL));
      expect(svc.canShareSecrets()).toBe(false);

      await firstValueFrom(svc.list());

      await vi.waitFor(() => expect(svc.canShareSecrets()).toBe(true));
    });

    it('stays false while any one of the three is missing', async () => {
      const { svc } = setup(withKeys({ ...ALL, userSigningKey: false }));

      await firstValueFrom(svc.list());
      await new Promise((resolve) => setTimeout(resolve));

      expect(svc.canShareSecrets()).toBe(false);
    });

    it('stays false when the cached keys do not match the identity', async () => {
      const { svc } = setup(withKeys(ALL, { ready: false }));

      await firstValueFrom(svc.list());
      await new Promise((resolve) => setTimeout(resolve));

      expect(svc.canShareSecrets()).toBe(false);
    });

    it('refreshes when this account’s trust changes', async () => {
      const keys = withKeys({ ...ALL, masterKey: false });
      const { svc, client } = setup(keys);
      await firstValueFrom(svc.list());
      svc.connect();

      for (const event of [
        CryptoEvent.KeysChanged,
        CryptoEvent.UserTrustStatusChanged,
      ]) {
        expect(client.on).toHaveBeenCalledWith(event, expect.any(Function));
      }
      keys.crypto.getCrossSigningStatus.mockResolvedValue({
        publicKeysOnDevice: true,
        privateKeysInSecretStorage: false,
        privateKeysCachedLocally: ALL,
      });
      onKeysChanged(client)();

      await vi.waitFor(() => expect(svc.canShareSecrets()).toBe(true));
    });

    it('keeps the newest read when an older one answers last', async () => {
      const keys = withKeys(ALL);
      const { svc, client } = setup(keys);
      let answerOld!: (value: unknown) => void;
      keys.crypto.getCrossSigningStatus.mockReturnValueOnce(
        new Promise((resolve) => (answerOld = resolve)) as never,
      );
      await firstValueFrom(svc.list()); // starts the slow, older read
      svc.connect();
      onKeysChanged(client)(); // the newer read: all three cached
      await vi.waitFor(() => expect(svc.canShareSecrets()).toBe(true));

      answerOld({
        publicKeysOnDevice: true,
        privateKeysInSecretStorage: false,
        privateKeysCachedLocally: { ...ALL, masterKey: false },
      });
      await new Promise((resolve) => setTimeout(resolve));

      expect(svc.canShareSecrets()).toBe(true);
    });

    it('answers a refresh with the newest read when a trust change overtakes it', async () => {
      const keys = withKeys(ALL);
      const { svc, client } = setup(keys);
      await firstValueFrom(svc.list());
      svc.connect();
      let answerRefresh!: (value: unknown) => void;
      keys.crypto.getCrossSigningStatus.mockReturnValueOnce(
        new Promise((resolve) => (answerRefresh = resolve)) as never,
      );
      const refreshed = firstValueFrom(svc.refreshCanShareSecrets());
      onKeysChanged(client)(); // the import's own trust change: all three cached
      answerRefresh({
        publicKeysOnDevice: true,
        privateKeysInSecretStorage: false,
        privateKeysCachedLocally: { ...ALL, masterKey: false },
      });

      await expect(refreshed).resolves.toBe(true);
      expect(svc.canShareSecrets()).toBe(true);
    });

    it('resets on an account switch', async () => {
      const { svc, matrix } = setup(withKeys(ALL));
      activeUserId.set('@a:hs');
      svc.connect();
      TestBed.inject(ApplicationRef).tick();
      await vi.waitFor(() => expect(svc.canShareSecrets()).toBe(true));

      // The next account's key read never answers, so only the reset can clear it.
      const next = withKeys(ALL);
      next.crypto.getCrossSigningStatus.mockReturnValue(
        new Promise(() => undefined) as never,
      );
      ngMocks.stubMember(
        matrix,
        'instance',
        fakeClient(next) as unknown as MatrixClient,
      );
      activeUserId.set('@b:hs');
      TestBed.inject(ApplicationRef).tick();

      expect(svc.canShareSecrets()).toBe(false);
    });
  });

  describe('holdsPublishedIdentity', () => {
    it('is true when the cached keys are the published identity', async () => {
      const keys = withKeys(ALL);
      const { svc, client } = setup(keys);

      expect(
        await firstValueFrom(svc.holdsPublishedIdentity(client as never)),
      ).toBe(true);
      expect(keys.downloadKeysForUsers).toHaveBeenCalledWith(['@me:hs']);
    });

    it.each([
      ['a local master key the server never published', { local: 'ROTATED' }],
      ['an account with no published identity', { published: null }],
      ['keys that do not match the identity', { ready: false }],
    ])('is false for %s', async (_case, options) => {
      const { svc, client } = setup(withKeys(ALL, options));

      expect(
        await firstValueFrom(svc.holdsPublishedIdentity(client as never)),
      ).toBe(false);
    });
  });
});

describe('TrustDevicesService and the dehydrated device', () => {
  beforeEach(() => TestBed.resetTestingModule());

  const withDevices = (ids: readonly string[]) =>
    vi.fn().mockResolvedValue({
      devices: ids.map((device_id) => ({ device_id })),
    });

  /** The server's answer to `GET …/dehydrated_device`. */
  const dehydrated = (answer: { device_id: string } | Error) => ({
    authedRequest: vi.fn(async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  });

  it('hides the device the server holds as dehydrated, even before this device learns of it', async () => {
    const { svc, client } = setup({
      getDevices: withDevices(['A', 'B', 'D1']),
      http: dehydrated({ device_id: 'D1' }),
    });

    const devices = await firstValueFrom(svc.list());

    expect(devices.map((d) => d.id)).toEqual(['A', 'B']);
    expect(client.http.authedRequest).toHaveBeenCalledWith(
      'GET',
      '/dehydrated_device',
      undefined,
      undefined,
      { prefix: '/_matrix/client/unstable/org.matrix.msc3814.v1' },
    );
  });

  /** What this device's own crypto store knows of the Account's devices. */
  const cryptoKnows = (
    known: Record<string, { signed: boolean; dehydrated?: boolean }>,
  ) => ({
    getCrypto: vi.fn(() => ({
      getUserDeviceInfo: vi.fn(async () => {
        const devices = Object.entries(known).map(
          ([deviceId, { dehydrated }]) =>
            [
              deviceId,
              { deviceId, displayName: `Name of ${deviceId}`, dehydrated },
            ] as const,
        );
        return new Map([['@me:hs', new Map(devices)]]);
      }),
      getDeviceVerificationStatus: vi.fn(async (_user: string, id: string) =>
        known[id]
          ? {
              crossSigningVerified: known[id].signed,
              signedByOwner: known[id].signed,
            }
          : null,
      ),
    })),
  });

  it('shows a device that can receive keys though the server leaves it out of the list', async () => {
    const { svc } = setup({
      ...cryptoKnows({ A: { signed: true }, GHOST: { signed: false } }),
      getDevices: withDevices(['A']),
    });

    expect(await firstValueFrom(svc.list())).toEqual([
      expect.objectContaining({ id: 'A', isVerified: true }),
      {
        id: 'GHOST',
        displayName: 'Name of GHOST',
        lastSeenTs: null,
        lastSeenIp: null,
        isCurrent: false,
        isVerified: false,
      },
    ]);
  });

  it('shows a device the server calls dehydrated when the device itself does not say so', async () => {
    const { svc } = setup({
      ...cryptoKnows({ A: { signed: true }, GHOST: { signed: false } }),
      getDevices: withDevices(['A', 'GHOST']),
      http: dehydrated({ device_id: 'GHOST' }),
    });

    const devices = await firstValueFrom(svc.list());

    expect(devices.map((d) => d.id)).toEqual(['A', 'GHOST']);
  });

  it('hides a dehydrated device only when the account signed it', async () => {
    const { svc } = setup({
      ...cryptoKnows({
        A: { signed: true },
        D1: { signed: true, dehydrated: true },
        GHOST: { signed: false, dehydrated: true },
      }),
      getDevices: withDevices(['A', 'D1']),
      http: dehydrated({ device_id: 'D1' }),
    });

    const devices = await firstValueFrom(svc.list());

    expect(devices.map((d) => d.id)).toEqual(['A', 'GHOST']);
  });

  it('shows every device when the account has no dehydrated device', async () => {
    const { svc } = setup({
      getDevices: withDevices(['A', 'B']),
      http: dehydrated(new MatrixError({ errcode: 'M_NOT_FOUND' }, 404)),
    });

    const devices = await firstValueFrom(svc.list());

    expect(devices.map((d) => d.id)).toEqual(['A', 'B']);
  });

  it('shows every device when the server cannot say', async () => {
    const { svc } = setup({
      getDevices: withDevices(['A', 'D1']),
      http: dehydrated(new Error('offline')),
    });

    const devices = await firstValueFrom(svc.list());

    expect(devices.map((d) => d.id).sort()).toEqual(['A', 'D1']);
  });

  it('shows the list after 3 seconds when the server does not answer which device it is', async () => {
    vi.useFakeTimers();
    try {
      const { svc } = setup({
        getDevices: withDevices(['A', 'D1']),
        http: { authedRequest: vi.fn(() => new Promise(() => undefined)) },
      });

      const listed = firstValueFrom(svc.list());
      await vi.advanceTimersByTimeAsync(3_000);

      expect((await listed).map((d) => d.id).sort()).toEqual(['A', 'D1']);
    } finally {
      vi.useRealTimers();
    }
  });
});
