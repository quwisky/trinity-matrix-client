import type { MatrixClient, MatrixEvent, Room } from 'matrix-js-sdk';
import {
  AllDevicesIsolationMode,
  CryptoEvent,
  type CryptoApi,
} from 'matrix-js-sdk/lib/crypto-api';
import { DeviceVerification } from 'matrix-js-sdk/lib/models/device';
import { isWithheldDevice } from '@trinity/util/matrix';

/** Devices can keep turning up during a send; after this many refusals it fails instead. */
const MAX_ATTEMPTS = 5;

/** The encryption call of matrix-js-sdk's crypto backend, which `CryptoApi` leaves out. */
type RoomCrypto = CryptoApi & {
  encryptEvent(event: MatrixEvent, room: Room): Promise<void>;
};

/**
 * A send refused because the identity this Account verified, a member's or its own, was
 * replaced. Trying again cannot help until the person answers the room's banner.
 */
export class IdentityChangedError extends Error {
  constructor() {
    super('A verified identity in this room changed.');
    this.name = 'IdentityChangedError';
  }
}

/**
 * Keeps room keys from every device {@link isWithheldDevice} names, on all of a client's
 * sends. The SDK can only refuse the whole send over such a device, or share with it, so a
 * refused send blocks those devices and runs again. The refusal comes from inside the key
 * share, so a device that appears during a send is caught too.
 */
export function withholdFromUnsignedDevices(client: MatrixClient): void {
  const crypto = client.getCrypto() as RoomCrypto | undefined;
  if (!crypto) return;
  const encrypt = crypto.encryptEvent.bind(crypto);
  const queues = new Map<string, Promise<void>>();

  const devicesOf = async (userIds: readonly string[]) =>
    [...(await crypto.getUserDeviceInfo([...userIds]))].flatMap(
      ([userId, devices]) =>
        [...devices.values()].map(({ deviceId, verified }) => ({
          userId,
          deviceId,
          isBlocked: verified === DeviceVerification.Blocked,
        })),
    );

  /** Block the devices to leave out of a refused send; false when none explains the refusal. */
  // shortcut: reads every member's trust on a refused send; ask the SDK for the devices its
  // error names once it passes them on, if sends in very large rooms get slow.
  const blockWithheld = async (room: Room): Promise<boolean> => {
    const verified: string[] = [];
    for (const { userId } of await room.getEncryptionTargetMembers()) {
      const person = await crypto.getUserVerificationStatus(userId);
      if (person.isCrossSigningVerified()) verified.push(userId);
      else if (person.wasCrossSigningVerified()) {
        throw new IdentityChangedError();
      }
    }
    // One call per person: the SDK waits up to a second for each stale list, in turn.
    const devices = await Promise.all(verified.map((id) => devicesOf([id])));
    let found = false;
    for (const { userId, deviceId, isBlocked } of devices.flat()) {
      const isThisDevice =
        userId === client.getUserId() && deviceId === client.getDeviceId();
      if (isBlocked || isThisDevice) continue;
      if (!(await isWithheldDevice(crypto, userId, deviceId))) continue;
      await crypto.setDeviceBlocked(userId, deviceId);
      found = true;
    }
    return found;
  };

  /**
   * Lift the blocks that no longer hold: the owner signed the device, or this Account withdrew
   * the verification. Nothing else in Trinity blocks a device.
   */
  // shortcut: a change stored just before the app dies is not reported again, so that block
  // stays until the person's devices next change; sweep at start if it happens to people.
  const liftBlocks = async (userIds: readonly string[]): Promise<void> => {
    // One call for everybody: each reads the whole list of tracked users.
    for (const { userId, deviceId, isBlocked } of await devicesOf(userIds)) {
      if (!isBlocked) continue;
      try {
        if (await isWithheldDevice(crypto, userId, deviceId)) continue;
        await crypto.setDeviceBlocked(userId, deviceId, false);
      } catch (error) {
        warnRecheckFailed(error);
      }
    }
  };
  const recheck = (userIds: readonly string[]): void => {
    liftBlocks(userIds).catch(warnRecheckFailed);
  };

  const send = async (event: MatrixEvent, room: Room): Promise<void> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await encrypt(event, room);
      } catch (error) {
        if (!(await blockWithheld(room)) || attempt >= MAX_ATTEMPTS) {
          throw error;
        }
      }
    }
  };

  client.on(CryptoEvent.DevicesUpdated, recheck);
  client.on(CryptoEvent.UserTrustStatusChanged, (userId) =>
    // The Account's own identity decides who else counts as verified, and only it is reported.
    recheck(
      userId === client.getUserId()
        ? client.getUsers().map((user) => user.userId)
        : [userId],
    ),
  );
  // Refuses to share a key while a verified person has an unsigned device or a new identity.
  crypto.setDeviceIsolationMode(new AllDevicesIsolationMode(true));
  // One at a time per room: a send that has to run again must not fall behind the next one.
  crypto.encryptEvent = (event, room) => {
    const turn = (queues.get(room.roomId) ?? Promise.resolve()).then(() =>
      send(event, room),
    );
    queues.set(
      room.roomId,
      turn.catch(() => undefined),
    );
    return turn;
  };
}

function warnRecheckFailed(error: unknown): void {
  console.warn("Couldn't re-check devices left out of messages.", error);
}
