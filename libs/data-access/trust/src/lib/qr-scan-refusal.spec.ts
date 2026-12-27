import * as wasm from '@matrix-org/matrix-sdk-crypto-wasm';
import { qrScanRefusal } from './qr-scan-refusal';

const ALICE = '@alice:example.org';

const newMachine = (device: string) =>
  wasm.OlmMachine.initialize(new wasm.UserId(ALICE), new wasm.DeviceId(device));

async function deviceKeys(machine: wasm.OlmMachine) {
  const upload = (await machine.outgoingRequests()).find(
    ({ type }) => type === wasm.RequestType.KeysUpload,
  ) as wasm.KeysUploadRequest;
  return JSON.parse(upload.body).device_keys;
}

/** A real crypto machine whose verification with Alice's other device waits for a method. */
async function readyToScan({ crossSigning = true } = {}) {
  const scanner = await newMachine('SCANNER');
  const other = await newMachine('OTHER');
  const identity = crossSigning
    ? JSON.parse(
        (await scanner.bootstrapCrossSigning(true)).uploadSigningKeysRequest
          .body,
      )
    : {};
  const query = scanner.queryKeysForUsers([new wasm.UserId(ALICE)]);
  await scanner.markRequestAsSent(
    query.id,
    query.type,
    JSON.stringify({
      device_keys: {
        [ALICE]: {
          SCANNER: await deviceKeys(scanner),
          OTHER: await deviceKeys(other),
        },
      },
      ...(crossSigning && {
        master_keys: { [ALICE]: identity.master_key },
        self_signing_keys: { [ALICE]: identity.self_signing_key },
        user_signing_keys: { [ALICE]: identity.user_signing_key },
      }),
    }),
  );
  const device = (await scanner.getDevice(
    new wasm.UserId(ALICE),
    new wasm.DeviceId('OTHER'),
  ))!;
  const [request] = device.requestVerification([
    wasm.VerificationMethod.QrCodeScanV1,
    wasm.VerificationMethod.ReciprocateV1,
  ]);
  await scanner.receiveSyncChanges(
    JSON.stringify([
      {
        type: 'm.key.verification.ready',
        sender: ALICE,
        content: {
          from_device: 'OTHER',
          methods: ['m.qr_code.show.v1', 'm.reciprocate.v1'],
          transaction_id: request.flowId,
        },
      },
    ]),
    new wasm.DeviceLists(),
    new Map(),
  );
  expect(request.isReady()).toBe(true);
  return {
    flowId: request.flowId,
    /** The refusal of a scan, made the way the SDK makes it. */
    refusal: async (bytes: Uint8Array): Promise<unknown> => {
      try {
        await request.scanQrCode(
          wasm.QrCodeScan.fromBytes(new Uint8ClampedArray(bytes)),
        );
      } catch (error) {
        return error;
      }
      throw new Error('the scan was taken');
    },
  };
}

/** A well-formed code for a verification between own devices, with keys of nobody involved. */
async function codeWithOtherKeys(flowId: string): Promise<Uint8Array> {
  const key = Buffer.from(
    (await newMachine('NOBODY')).identityKeys.ed25519.toBase64(),
    'base64',
  );
  const flow = Buffer.from(flowId);
  return Buffer.concat([
    Buffer.from('MATRIX'),
    Buffer.from([2, 1, flow.length >> 8, flow.length & 0xff]),
    flow,
    key,
    key,
    Buffer.alloc(32, 7),
  ]);
}

beforeAll(() => wasm.initAsync());

describe('why the installed crypto machine refused a scanned code', () => {
  it('knows a code that is not a verification code', async () => {
    const { refusal } = await readyToScan();

    const error = await refusal(Buffer.from('https://example.org'));

    expect(qrScanRefusal(error)).toBe('other-verification');
  });

  it('knows the code of another verification', async () => {
    const { refusal } = await readyToScan();

    const error = await refusal(await codeWithOtherKeys('another'));

    expect(qrScanRefusal(error)).toBe('other-verification');
  });

  it('knows keys that do not match', async () => {
    const { flowId, refusal } = await readyToScan();

    const error = await refusal(await codeWithOtherKeys(flowId));

    expect(qrScanRefusal(error)).toBe('mismatched-keys');
  });

  it('names no cause for a missing identity or a broken code', async () => {
    const { flowId, refusal } = await readyToScan({ crossSigning: false });
    const code = await codeWithOtherKeys(flowId);

    expect(qrScanRefusal(await refusal(code))).toBe('unknown');
    expect(qrScanRefusal(await refusal(code.subarray(0, 40)))).toBe('unknown');
  });
});

describe('why the phones’ crypto machine refused a scanned code', () => {
  it.each([
    ['KeyMismatch', 'mismatched-keys'],
    ['FlowIdMismatch', 'other-verification'],
    ['CryptoError', 'unknown'],
  ])('reads the code %s as %s', (code, expected) => {
    const error = Object.assign(new Error('native crypto failed'), { code });

    expect(qrScanRefusal(error)).toBe(expected);
  });
});
