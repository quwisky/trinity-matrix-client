import {
  DeviceVerificationStatus,
  UserVerificationStatus,
} from 'matrix-js-sdk/lib/crypto-api';
import { isWithheldDevice } from './withheld-device';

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
