import { EventEmitter } from 'node:events';
import type { MatrixClient, MatrixEvent, Room } from 'matrix-js-sdk';
import {
  AllDevicesIsolationMode,
  CryptoEvent,
  DeviceVerificationStatus,
  UserVerificationStatus,
  type DeviceIsolationMode,
} from 'matrix-js-sdk/lib/crypto-api';
import { DeviceVerification } from 'matrix-js-sdk/lib/models/device';
import { sendScheduler } from './matrix-client.service';
import {
  IdentityChangedError,
  withholdFromUnsignedDevices,
} from './unsigned-device-withholding';

const ME = '@me:hs';
const BOB = '@bob:hs';
const EVENT = {} as MatrixEvent;

interface FakeDevice {
  signed: boolean;
  blocked?: boolean;
}

/** Shares keys by the crate's `ErrorOnVerifiedUserProblem` and `AllDevices` rules. */
class FakeCrypto {
  readonly people = new Map<
    string,
    {
      trust: 'verified' | 'was-verified' | 'unverified';
      devices: Record<string, FakeDevice>;
    }
  >();
  readonly sharedWith: string[][] = [];
  failure: Error | null = null;
  attempts = 0;
  /** Runs inside a share, where a key query's answer can land. */
  beforeShare: () => void = () => undefined;
  private mode: DeviceIsolationMode = new AllDevicesIsolationMode(false);

  setDeviceIsolationMode(mode: DeviceIsolationMode): void {
    this.mode = mode;
  }

  encryptEvent(_event: MatrixEvent, room: Room): Promise<void> {
    const strict =
      this.mode instanceof AllDevicesIsolationMode &&
      this.mode.errorOnVerifiedUserProblems;
    return this.share(room, strict);
  }

  private async share(room: Room, strict: boolean): Promise<void> {
    this.attempts++;
    await Promise.resolve();
    this.beforeShare();
    if (this.failure) throw this.failure;
    const recipients: string[] = [];
    for (const { userId } of await room.getEncryptionTargetMembers()) {
      const person = this.people.get(userId)!;
      if (strict && person.trust === 'was-verified') {
        throw new Error('changed identity');
      }
      for (const [id, device] of Object.entries(person.devices)) {
        if (device.blocked || id === 'THIS') continue;
        if (strict && person.trust === 'verified' && !device.signed) {
          throw new Error('unsigned devices');
        }
        recipients.push(id);
      }
    }
    this.sharedWith.push(recipients);
  }

  getUserVerificationStatus(userId: string) {
    const trust = this.people.get(userId)?.trust;
    return Promise.resolve(
      new UserVerificationStatus(
        trust === 'verified',
        trust === 'verified' || trust === 'was-verified',
        true,
      ),
    );
  }

  getDeviceVerificationStatus(userId: string, deviceId: string) {
    const device = this.people.get(userId)?.devices[deviceId];
    return Promise.resolve(
      device
        ? new DeviceVerificationStatus({ signedByOwner: device.signed })
        : null,
    );
  }

  deviceReads = 0;

  getUserDeviceInfo(userIds: string[]) {
    this.deviceReads++;
    return Promise.resolve(
      new Map(
        userIds.map((userId) => [
          userId,
          new Map(
            Object.entries(this.people.get(userId)!.devices).map(
              ([deviceId, { blocked }]) => [
                deviceId,
                {
                  deviceId,
                  verified: blocked
                    ? DeviceVerification.Blocked
                    : DeviceVerification.Unverified,
                },
              ],
            ),
          ),
        ]),
      ),
    );
  }

  setDeviceBlocked(userId: string, deviceId: string, blocked = true) {
    const device = this.people.get(userId)?.devices[deviceId];
    if (!device) return Promise.reject(new Error('Unknown device'));
    device.blocked = blocked;
    return Promise.resolve();
  }
}

function setup() {
  const crypto = new FakeCrypto();
  crypto.people.set(ME, {
    trust: 'verified',
    devices: { THIS: { signed: true }, LAPTOP: { signed: true } },
  });
  crypto.people.set(BOB, {
    trust: 'verified',
    devices: { PHONE: { signed: true } },
  });
  const room = {
    roomId: '!r:hs',
    getEncryptionTargetMembers: () =>
      Promise.resolve([{ userId: ME }, { userId: BOB }]),
  } as unknown as Room;
  const events = new EventEmitter();
  withholdFromUnsignedDevices({
    on: events.on.bind(events),
    getCrypto: () => crypto,
    getUserId: () => ME,
    getDeviceId: () => 'THIS',
    getUsers: () => [...crypto.people.keys()].map((userId) => ({ userId })),
  } as unknown as MatrixClient);
  return {
    crypto,
    bob: crypto.people.get(BOB)!,
    me: crypto.people.get(ME)!,
    send: () => crypto.encryptEvent(EVENT, room),
    /** The SDK reports that a person's devices changed, and the answer has been taken in. */
    devicesUpdated: async (...userIds: string[]) => {
      events.emit(CryptoEvent.DevicesUpdated, userIds, false);
      await new Promise((resolve) => setTimeout(resolve));
    },
    trustChanged: async (userId: string) => {
      events.emit(CryptoEvent.UserTrustStatusChanged, userId);
      await new Promise((resolve) => setTimeout(resolve));
    },
  };
}

describe('withholdFromUnsignedDevices', () => {
  it('leaves an unsigned device of a verified person out and still sends to the others', async () => {
    const { crypto, bob, send } = setup();
    bob.devices['GHOST'] = { signed: false };
    await send();
    expect(crypto.sharedWith).toEqual([['LAPTOP', 'PHONE']]);
  });

  it("leaves an unsigned device of the person's own account out", async () => {
    const { crypto, me, send } = setup();
    me.devices['GHOST'] = { signed: false };
    await send();
    expect(crypto.sharedWith).toEqual([['LAPTOP', 'PHONE']]);
  });

  it('shares with every device of a person nobody verified', async () => {
    const { crypto, bob, send } = setup();
    bob.trust = 'unverified';
    bob.devices['NEW'] = { signed: false };
    await send();
    expect(crypto.sharedWith).toEqual([['LAPTOP', 'PHONE', 'NEW']]);
    expect(crypto.attempts).toBe(1);
  });

  it('shares with a device once its owner has signed it', async () => {
    const { crypto, bob, send, devicesUpdated } = setup();
    bob.devices['NEW'] = { signed: false };
    await send();
    bob.devices['NEW'].signed = true;
    await devicesUpdated(BOB);
    await send();
    expect(crypto.sharedWith.at(-1)).toEqual(['LAPTOP', 'PHONE', 'NEW']);
  });

  it('shares with every device again once the verification is withdrawn', async () => {
    const { crypto, bob, send, trustChanged } = setup();
    bob.devices['NEW'] = { signed: false };
    await send();
    bob.trust = 'unverified';
    await trustChanged(BOB);
    await send();
    expect(crypto.sharedWith.at(-1)).toEqual(['LAPTOP', 'PHONE', 'NEW']);
  });

  it('keeps sending after a blocked device is gone', async () => {
    const { crypto, bob, send, devicesUpdated } = setup();
    bob.devices['GHOST'] = { signed: false };
    await send();
    delete bob.devices['GHOST'];
    await devicesUpdated(BOB);
    await send();
    expect(crypto.sharedWith).toHaveLength(2);
  });

  // Bob's own change was reported while he still counted as changed; nothing names him again.
  it("shares with a signed device again once the Account's own identity is settled", async () => {
    const { crypto, bob, send, trustChanged } = setup();
    bob.devices['NEW'] = { signed: false };
    await send();
    bob.devices['NEW'].signed = true;
    await trustChanged(ME);
    await send();
    expect(crypto.sharedWith.at(-1)).toEqual(['LAPTOP', 'PHONE', 'NEW']);
  });

  it('reads the devices of everybody in one update at once', async () => {
    const { crypto, devicesUpdated } = setup();
    await devicesUpdated(ME, BOB);
    expect(crypto.deviceReads).toBe(1);
  });

  it('lifts the other blocks when one device cannot be updated', async () => {
    const { crypto, bob, send, devicesUpdated } = setup();
    bob.devices['GONE'] = { signed: false };
    bob.devices['NEW'] = { signed: false };
    await send();
    bob.devices['GONE'].signed = bob.devices['NEW'].signed = true;
    const setBlocked = crypto.setDeviceBlocked.bind(crypto);
    crypto.setDeviceBlocked = (userId, deviceId, blocked) =>
      deviceId === 'GONE'
        ? Promise.reject(new Error('Unknown device'))
        : setBlocked(userId, deviceId, blocked);
    await devicesUpdated(BOB);
    expect(bob.devices['NEW'].blocked).toBe(false);
  });

  it('leaves out a device that turns up while the message is being encrypted', async () => {
    const { crypto, bob, send } = setup();
    crypto.beforeShare = () => {
      if (crypto.attempts === 2) bob.devices['LATE'] = { signed: false };
    };
    bob.devices['GHOST'] = { signed: false };
    await send();
    expect(crypto.sharedWith).toEqual([['LAPTOP', 'PHONE']]);
  });

  it.each([
    ['a verified member', BOB],
    ["the person's own account", ME],
  ])(
    'refuses to send, once and for good, while the identity of %s is a new one',
    async (_who, userId) => {
      const { crypto, bob, send, devicesUpdated } = setup();
      bob.devices['GHOST'] = { signed: false };
      await send();
      crypto.people.get(userId)!.trust = 'was-verified';
      await devicesUpdated(BOB);

      const error: unknown = await send().catch((e: unknown) => e);

      expect(error).toBeInstanceOf(IdentityChangedError);
      expect(sendScheduler().retryAlgorithm(null, 1, error as never)).toBe(-1);
      expect(crypto.sharedWith).toHaveLength(1);
      if (userId === BOB) expect(bob.devices['GHOST'].blocked).toBe(true);
    },
  );

  it('reports any other failure once, without trying again', async () => {
    const { crypto, send } = setup();
    crypto.failure = new Error('offline');
    await expect(send()).rejects.toThrow('offline');
    expect(crypto.attempts).toBe(1);
  });

  it('encrypts messages of a room in the order they were sent', async () => {
    const { crypto, bob, send } = setup();
    bob.devices['GHOST'] = { signed: false };
    const done: string[] = [];
    await Promise.all([
      send().then(() => done.push('first')),
      send().then(() => done.push('second')),
    ]);
    expect(done).toEqual(['first', 'second']);
    // The first message found the device; the second one was not refused again.
    expect(crypto.attempts).toBe(3);
  });
});
