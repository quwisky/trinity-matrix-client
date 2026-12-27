import {
  DeviceVerificationStatus,
  UserVerificationStatus,
} from 'matrix-js-sdk/lib/crypto-api';
import {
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
  const ready = { isCrossSigningReady: () => Promise.resolve(true) };
  const person = (is: boolean, was: boolean, replaced: boolean) =>
    new UserVerificationStatus(is, was, true, replaced);

  it('is so for a verified person with the same identity, once the own new one is verified', async () => {
    expect(
      await lostVerificationToOwnReset(ready, person(false, true, false)),
    ).toBe(true);
  });

  it.each([
    ['their identity was replaced', person(false, true, true)],
    ['they are verified', person(true, true, false)],
    ['nobody verified them', person(false, false, false)],
  ])('is not so when %s', async (_case, status) => {
    expect(await lostVerificationToOwnReset(ready, status)).toBe(false);
  });

  it.each([
    ['is not verified here', () => Promise.resolve(false)],
    ['cannot be read', () => Promise.reject(new Error('store closed'))],
  ])('is not so while the own identity %s', async (_case, isReady) => {
    expect(
      await lostVerificationToOwnReset(
        { isCrossSigningReady: isReady },
        person(false, true, false),
      ),
    ).toBe(false);
  });
});
