import * as wasm from '@matrix-org/matrix-sdk-crypto-wasm';
import { RustCrypto } from 'matrix-js-sdk/lib/rust-crypto/rust-crypto';

const ALICE = '@alice:example.org';
const BOB = '@bob:example.org';
const CAROL = '@carol:example.org';
const ROOM = '!shared:example.org';

const logger = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  getChild: () => logger,
};

const newMachine = (user: string, device: string) =>
  wasm.OlmMachine.initialize(new wasm.UserId(user), new wasm.DeviceId(device));

/** An Olm-encrypted message from `sender` to Alice's machine, as her homeserver delivers it. */
async function olmMessage(sender: string, alice: wasm.OlmMachine) {
  const machine = await newMachine(sender, 'SENDER');
  const upload = (await alice.outgoingRequests()).find(
    ({ type }) => type === wasm.RequestType.KeysUpload,
  ) as wasm.KeysUploadRequest;
  const { device_keys, one_time_keys } = JSON.parse(upload.body);
  await machine.receiveSyncChanges('[]', new wasm.DeviceLists(), new Map());
  const query = machine.queryKeysForUsers([new wasm.UserId(ALICE)]);
  await machine.markRequestAsSent(
    query.id,
    query.type,
    JSON.stringify({ device_keys: { [ALICE]: { ALICE: device_keys } } }),
  );
  const claim = (await machine.getMissingSessions([new wasm.UserId(ALICE)]))!;
  const [keyId] = Object.keys(one_time_keys);
  await machine.markRequestAsSent(
    claim.id,
    claim.type,
    JSON.stringify({
      one_time_keys: { [ALICE]: { ALICE: { [keyId]: one_time_keys[keyId] } } },
    }),
  );
  const device = (await machine.getDevice(
    new wasm.UserId(ALICE),
    new wasm.DeviceId('ALICE'),
  ))!;
  const content = JSON.parse(
    await device.encryptToDeviceEvent(
      'm.dummy',
      {},
      wasm.CollectStrategy.deviceBasedStrategy(false, false),
    ),
  );
  return { type: 'm.room.encrypted', sender, content };
}

/** matrix-js-sdk's crypto, as patched, on a real crypto machine and a fake homeserver. */
async function setup() {
  const machine = await newMachine(ALICE, 'ALICE');
  const crypto = new RustCrypto(
    logger as never,
    machine,
    { authedRequest: async () => '{}' } as never,
    ALICE,
    'ALICE',
    {} as never,
    {},
  );
  const bundleAsked = vi.spyOn(machine, 'getReceivedRoomKeyBundleData');
  /** The sync delivers a message the push's catch-up already decrypted. */
  const syncAfterPush = async (sender: string) => {
    const message = await olmMessage(sender, machine);
    const [first] = await machine.receiveSyncChanges(
      JSON.stringify([message]),
      new wasm.DeviceLists(),
      new Map(),
    );
    expect(first.type).toBe(wasm.ProcessedToDeviceEventType.Decrypted);
    return crypto.processSyncChanges({ toDeviceEvents: [message] as never });
  };
  return { crypto, bundleAsked, syncAfterPush };
}

beforeAll(() => wasm.initAsync());
afterEach(() => vi.restoreAllMocks());

describe('the matrix-js-sdk patch for a key bundle another reader took first', () => {
  it('looks for the bundle when a message from the inviter cannot be decrypted', async () => {
    const { crypto, bundleAsked, syncAfterPush } = await setup();
    await crypto.markRoomAsPendingKeyBundle(ROOM, BOB);

    await expect(syncAfterPush(BOB)).resolves.toEqual([]);

    await vi.waitFor(() => expect(bundleAsked).toHaveBeenCalledOnce());
    expect(bundleAsked.mock.calls[0].map(String)).toEqual([ROOM, BOB]);
  });

  it('does not look for messages of other people, or once the invite is a day old', async () => {
    const { crypto, bundleAsked, syncAfterPush } = await setup();
    await crypto.markRoomAsPendingKeyBundle(ROOM, BOB);

    await syncAfterPush(CAROL);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
    await syncAfterPush(BOB);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(bundleAsked).not.toHaveBeenCalled();
  });
});
