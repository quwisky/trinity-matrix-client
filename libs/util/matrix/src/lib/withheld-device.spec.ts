import {
  DeviceVerificationStatus,
  UserVerificationStatus,
} from 'matrix-js-sdk/lib/crypto-api';
import {
  holdKeysAtOwnReset,
  isWithheldDevice,
  lostVerificationToOwnReset,
} from './withheld-device';

const reads = (
  verified: boolean,
  signedByOwner: boolean | null,
  wasVerified = verified,
) => ({
  getUserVerificationStatus: () =>
    Promise.resolve(new UserVerificationStatus(verified, wasVerified, true)),
  getDeviceVerificationStatus: () =>
    Promise.resolve(
      signedByOwner === null
        ? null
        : new DeviceVerificationStatus({ signedByOwner }),
    ),
});

describe('isWithheldDevice', () => {
  it.each([
    ['a verified person, a device they never signed', true, false, true],
    ['a verified person, a device the SDK does not know', true, null, true],
    ['a verified person, a device they signed', true, true, false],
    ['a person nobody verified, a device unsigned', false, false, false],
  ])('%s', async (_case, verified, signed, withheld) => {
    expect(await isWithheldDevice(reads(verified, signed), '@b:hs', 'D')).toBe(
      withheld,
    );
  });

  it('withholds every device of a person whose verified identity was replaced', async () => {
    expect(await isWithheldDevice(reads(false, true, true), '@b:hs', 'D')).toBe(
      true,
    );
  });
});

describe('lostVerificationToOwnReset', () => {
  const lost = new UserVerificationStatus(false, true, true);
  /** A crypto engine that has `now` as Bob's master key. */
  const engine = (now: string | null) => ({
    getUserCrossSigningKeys: async () =>
      now
        ? { master_key: { keys: { [`ed25519:${now}`]: now } } as never }
        : null,
  });
  const remembering = (now: string | null) => {
    const crypto = engine(now);
    holdKeysAtOwnReset(crypto, Promise.resolve({ '@b:hs': 'K' }));
    return crypto;
  };

  it('is so while the person has the key they were verified with', async () => {
    expect(
      await lostVerificationToOwnReset(remembering('K'), '@b:hs', lost),
    ).toBe(true);
  });

  it.each([
    ['has another key', remembering('L'), '@b:hs', lost],
    ['has no key', remembering(null), '@b:hs', lost],
    ['was not verified at the reset', remembering('K'), '@c:hs', lost],
    ['is not known from a reset', engine('K'), '@b:hs', lost],
    [
      'is verified',
      remembering('K'),
      '@b:hs',
      new UserVerificationStatus(true, true, true),
    ],
    [
      'was never verified',
      remembering('K'),
      '@b:hs',
      new UserVerificationStatus(false, false, true),
    ],
  ])('is not so when the person %s', async (_case, crypto, userId, person) => {
    expect(await lostVerificationToOwnReset(crypto, userId, person)).toBe(
      false,
    );
  });
});
