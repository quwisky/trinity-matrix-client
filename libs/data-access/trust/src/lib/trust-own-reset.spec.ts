import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import * as wasm from '@matrix-org/matrix-sdk-crypto-wasm';
import {
  MatrixClientService,
  type TrustMatrixClient,
} from '@trinity/data-access/matrix-client';
import { PreferenceStoreService } from '@trinity/runtime/preferences';
import { provideLocaleStub } from '@trinity/runtime/i18n-testing';
import { keysAtOwnReset } from '@trinity/util/matrix';
import { MatrixEvent } from 'matrix-js-sdk';
import { CryptoEvent } from 'matrix-js-sdk/lib/crypto-api';
import { RustCrypto } from 'matrix-js-sdk/lib/rust-crypto/rust-crypto';
import { MockProvider, ngMocks } from 'ng-mocks';
import { firstValueFrom } from 'rxjs';
import {
  KEYS_AT_OWN_RESET_PREFERENCE,
  TrustOwnResetService,
} from './trust-own-reset';
import { savedPreferences } from './trust.spec-harness';
import { TrustUsersService, type UserTrust } from './trust-users.service';

const ALICE = '@alice:example.org';
const BOB = '@bob:example.org';

const logger = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  getChild: () => logger,
};

const newMachine = (user: string) =>
  wasm.OlmMachine.initialize(
    new wasm.UserId(user),
    new wasm.DeviceId('DEVICE'),
  );

interface PublicKeys {
  readonly master_key: object;
  readonly self_signing_key: object;
}

/** The public keys of a new identity for Bob. */
async function newIdentity(): Promise<PublicKeys> {
  const machine = await newMachine(BOB);
  const { uploadSigningKeysRequest } =
    await machine.bootstrapCrossSigning(true);
  return JSON.parse(uploadSigningKeysRequest.body);
}

/** Alice's Account on a real crypto machine, with what her homeserver answers about Bob. */
async function setup(stored = new Map<string, string>()) {
  const machine = await newMachine(ALICE);
  await machine.bootstrapCrossSigning(true);
  const crypto = new RustCrypto(
    logger as never,
    machine,
    { authedRequest: async () => '{}' } as never,
    ALICE,
    'DEVICE',
    { getDefaultKeyId: async () => null } as never,
    {},
  );
  await machine.registerUserIdentityUpdatedCallback((user: wasm.UserId) =>
    crypto.onUserIdentityUpdated(user),
  );
  const client = {
    getUserId: () => ALICE,
    getCrypto: () => crypto,
    getAccountData: () =>
      new MatrixEvent({ type: 'm.direct', content: { [BOB]: ['!dm:hs'] } }),
    on: crypto.on.bind(crypto),
    off: crypto.off.bind(crypto),
  } as unknown as TrustMatrixClient;
  TestBed.configureTestingModule({
    providers: [
      provideLocaleStub(),
      savedPreferences(stored),
      MockProvider(MatrixClientService, {
        activeUserId: signal(ALICE).asReadonly(),
      }),
    ],
  });
  const matrix = TestBed.inject(MatrixClientService);
  ngMocks.stubMember(matrix, 'instance', client as never);
  ngMocks.stubMember(matrix, 'isInitialized', true);
  const users = TestBed.inject(TrustUsersService);
  users.runProjection().subscribe();

  const serve = async (keys: PublicKeys): Promise<void> => {
    const query = machine.queryKeysForUsers([new wasm.UserId(BOB)]);
    await machine.markRequestAsSent(
      query.id,
      query.type,
      JSON.stringify({
        device_keys: { [BOB]: {} },
        master_keys: { [BOB]: keys.master_key },
        self_signing_keys: { [BOB]: keys.self_signing_key },
      }),
    );
  };
  /** Verify the identity served last; answers its keys with Alice's signature. */
  const verify = async (keys: PublicKeys): Promise<PublicKeys> => {
    const identity = (await machine.getIdentity(
      new wasm.UserId(BOB),
    )) as wasm.OtherUserIdentity;
    const { body } = await identity.verify();
    const [master_key] = Object.values(
      JSON.parse(body)[BOB] as Record<string, object>,
    );
    const signed = { ...keys, master_key };
    await serve(signed);
    return signed;
  };
  const ownReset = TestBed.inject(TrustOwnResetService);
  /** What the app does around a reset of Alice's identity. */
  const resetOwnIdentity = async (): Promise<void> => {
    const keys = await ownReset.verifiedKeys(client);
    const reset = await machine.resetCrossSigning();
    await ownReset.record(client, keys);
    await reset.commit();
  };
  const rememberedKeys = () =>
    firstValueFrom(
      TestBed.inject(PreferenceStoreService).readSaved(
        KEYS_AT_OWN_RESET_PREFERENCE,
        { kind: 'account', accountId: ALICE },
      ),
    );
  /** The event says "changed" before the read that may soften it, so the answer has to last. */
  const settlesAt = async (trust: UserTrust): Promise<void> => {
    const expectTrust = () => expect(users.userTrust(BOB)()).toBe(trust);
    await vi.waitFor(expectTrust);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectTrust();
  };
  return {
    client,
    users,
    serve,
    verify,
    resetOwnIdentity,
    settlesAt,
    rememberedKeys,
  };
}

beforeAll(() => wasm.initAsync());
beforeEach(() => TestBed.resetTestingModule());

describe('a verified person who no longer counts as verified', () => {
  it('needs verifying again after the own reset, whatever identity was seen first', async () => {
    const alice = await setup();
    await alice.serve(await newIdentity());
    const bob = await newIdentity();
    await alice.serve(bob);
    await alice.verify(bob);
    await alice.settlesAt('verified');

    await alice.resetOwnIdentity();

    await alice.settlesAt('needs-reverification');
  });

  it('counts as changed when the identity seen before the verified one comes back', async () => {
    const alice = await setup();
    const first = await newIdentity();
    await alice.serve(first);
    const bob = await newIdentity();
    await alice.serve(bob);
    await alice.verify(bob);
    await alice.settlesAt('verified');

    await alice.serve(first);
    await alice.settlesAt('verified-identity-changed');
    await alice.resetOwnIdentity();

    await alice.settlesAt('verified-identity-changed');
  });

  it('counts as changed when their identity is replaced after the own reset', async () => {
    const alice = await setup();
    const first = await newIdentity();
    await alice.serve(first);
    const bob = await newIdentity();
    await alice.serve(bob);
    await alice.verify(bob);
    await alice.resetOwnIdentity();
    await alice.settlesAt('needs-reverification');

    await alice.serve(first);

    await alice.settlesAt('verified-identity-changed');
  });

  it('counts as changed when only the own signature on them is missing', async () => {
    const alice = await setup();
    const bob = await newIdentity();
    await alice.serve(bob);
    await alice.verify(bob);
    await alice.settlesAt('verified');

    await alice.serve(bob);

    await alice.settlesAt('verified-identity-changed');
  });

  it('counts as changed when the signature goes missing after they were verified again', async () => {
    const alice = await setup();
    const bob = await newIdentity();
    await alice.serve(bob);
    await alice.verify(bob);
    await alice.resetOwnIdentity();
    await alice.settlesAt('needs-reverification');
    await alice.verify(bob);
    await alice.settlesAt('verified');

    await alice.serve(bob);

    await alice.settlesAt('verified-identity-changed');
  });

  it('is still known after a reload, until the Account leaves this device', async () => {
    const stored = new Map<string, string>();
    const alice = await setup(stored);
    const bob = await newIdentity();
    await alice.serve(bob);
    await alice.verify(bob);
    await alice.settlesAt('verified');
    await alice.resetOwnIdentity();

    TestBed.resetTestingModule();
    const reloaded = {};
    const client = {
      ...alice.client,
      getCrypto: () => reloaded,
    } as unknown as TrustMatrixClient;
    TestBed.configureTestingModule({ providers: [savedPreferences(stored)] });
    TestBed.inject(TrustOwnResetService).load(client);

    await expect(keysAtOwnReset(reloaded)).resolves.toHaveProperty([BOB]);

    await firstValueFrom(
      TestBed.inject(TrustOwnResetService).forgetAccount(ALICE),
    );
    expect([...stored.values()].join()).not.toContain(BOB);
  });

  it('is forgotten when they were verified again without the app being told', async () => {
    const alice = await setup();
    const bob = await newIdentity();
    await alice.serve(bob);
    await alice.verify(bob);
    await alice.resetOwnIdentity();
    await alice.settlesAt('needs-reverification');
    const crypto = alice.client.getCrypto() as unknown as RustCrypto;
    crypto.removeAllListeners(CryptoEvent.UserTrustStatusChanged);
    await alice.verify(bob);
    await expect(alice.rememberedKeys()).resolves.toHaveProperty([BOB]);

    crypto.emit(CryptoEvent.KeysChanged, {});

    await alice.settlesAt('verified');
    await expect(alice.rememberedKeys()).resolves.toEqual({});
  });

  it('is forgotten once the verification is withdrawn', async () => {
    const alice = await setup();
    const bob = await newIdentity();
    await alice.serve(bob);
    await alice.verify(bob);
    await alice.resetOwnIdentity();
    await alice.settlesAt('needs-reverification');

    await firstValueFrom(alice.users.withdrawVerification(BOB));

    await alice.settlesAt('unverified');
    await expect(alice.rememberedKeys()).resolves.toEqual({});
  });
});
