import { Injectable, inject, signal } from '@angular/core';
import { MatrixError, Method, type Device } from 'matrix-js-sdk';
import { CryptoEvent } from 'matrix-js-sdk/lib/crypto-api';
import { Observable, catchError, defer, from, map, of, tap } from 'rxjs';
import {
  TrustCryptoPort,
  type TrustMatrixClient,
} from '@trinity/data-access/matrix-client';
import { withTimeout } from './with-timeout';
import {
  TrustOperationError,
  recoverTrustOperation,
} from './trust-operation-error';
import {
  holdsCrossSigningIdentity,
  readPublishedMasterKey,
} from './trust-snapshot';
import { visibleId } from './trust-display-text';
import {
  TRUST_PROVIDER_RECOVERY,
  providerActionUrl,
  type TrustBrowserConfirmation,
} from './trust-provider-recovery.port';
import {
  UiaCancelledError,
  UiaUnsupportedError,
  displayText,
  driveUia,
  type PasswordPrompt,
} from '@trinity/util/matrix';

/** Dehydrated devices (MSC3814) are still unstable-prefixed in Synapse and the SDK. */
const DEHYDRATED_DEVICE_PREFIX =
  '/_matrix/client/unstable/org.matrix.msc3814.v1';

/** How a provider names its sign-out page for one device: MSC4191's name, then its older one. */
const DEVICE_SIGN_OUT_ACTIONS = [
  'org.matrix.device_delete',
  'org.matrix.session_end',
];

/** A signed-in device (session) for the current user. */
export interface DeviceInfo {
  id: string;
  /** `display_name`, defaulted to the device id. */
  displayName: string;
  lastSeenTs: number | null;
  lastSeenIp: string | null;
  /** This session's own device. */
  isCurrent: boolean;
  /** Cross-signing verified (trusted). */
  isVerified: boolean;
}

/**
 * Lists and manages the current user's devices (sessions), wrapping the SDK so
 * components never touch matrix-js-sdk directly. Device removal drives the
 * password user-interactive-auth (UIA) flow the homeserver requires. Exposes the
 * list as a signal that rename/remove patch in place; {@link connect} keeps it
 * live as the device list changes elsewhere.
 */
@Injectable({ providedIn: 'root' })
export class TrustDevicesService {
  private readonly cryptoPort = inject(TrustCryptoPort);
  private readonly providerRecovery = inject(TRUST_PROVIDER_RECOVERY);

  private readonly _devices = signal<DeviceInfo[]>([]);
  readonly devices = this._devices.asReadonly();

  private readonly _canShareSecrets = signal(false);
  /**
   * This device caches all three private cross-signing keys and they match its identity,
   * so it can hand them to a device it links. Read with the device list and again whenever
   * trust changes. A local read: {@link holdsPublishedIdentity} asks the server at link time.
   */
  readonly canShareSecrets = this._canShareSecrets.asReadonly();

  /** Increments per load (and per mutation) so a stale reload can't clobber. */
  private loadGen = 0;
  /** Increments per key-cache read, so a slow read cannot overwrite a newer one. */
  private shareGen = 0;
  /** The newest key-cache read, which owns {@link canShareSecrets}. */
  private shareRead: Promise<boolean> = Promise.resolve(false);

  private readonly onTrustChanged = (): void => {
    if (this.cryptoPort.isAvailable()) {
      void this.readCanShareSecrets(this.cryptoPort.active().client);
    }
  };

  /** Refresh only when OUR session list could have changed — the event also fires
   * for other users we share encrypted rooms with (and on the initial fetch). */
  private readonly onDevicesUpdated = (
    users: string[],
    initialFetch?: boolean,
  ): void => {
    if (initialFetch || !this.cryptoPort.isAvailable()) {
      return;
    }
    const me = this.cryptoPort.active().client.getUserId();
    if (me && users.includes(me)) {
      void this.loadDevices().catch(() => undefined);
    }
  };

  /**
   * The projection. `onDevicesUpdated` is bound by hand because it reads the event's
   * arguments to decide whether OUR session list changed, so there is nothing to coalesce.
   *
   * Rebuild and reset are part of the Trust contract: an Account switch must never expose
   * the previous Account's sessions, and a detached projection must hold no stale device
   * identities or network metadata.
   */
  private readonly projection = this.cryptoPort.project({
    id: 'crypto.devices',
    bind: (client) => {
      client.on(CryptoEvent.KeysChanged, this.onTrustChanged);
      client.on(CryptoEvent.UserTrustStatusChanged, this.onTrustChanged);
      client.on(CryptoEvent.DevicesUpdated, this.onDevicesUpdated);
    },
    unbind: (client) => {
      client.off(CryptoEvent.KeysChanged, this.onTrustChanged);
      client.off(CryptoEvent.UserTrustStatusChanged, this.onTrustChanged);
      client.off(CryptoEvent.DevicesUpdated, this.onDevicesUpdated);
    },
    rebuild: (client) => void this.loadDevices(client).catch(() => undefined),
    reset: () => {
      this.loadGen++;
      this.shareGen++;
      this._devices.set([]);
      this._canShareSecrets.set(false);
    },
  });

  /** Subscribe to live device-list changes; pair with {@link disconnect}. */
  connect(): void {
    this.projection.connect();
  }

  disconnect(): void {
    this.projection.disconnect();
  }

  /** Fetch all devices with their verification status (current device first). */
  list(): Observable<DeviceInfo[]> {
    return defer(() => from(this.loadDevices())).pipe(
      recoverTrustOperation('list-devices'),
    );
  }

  private async loadDevices(
    projectedClient?: TrustMatrixClient,
  ): Promise<DeviceInfo[]> {
    const gen = ++this.loadGen;
    const client = projectedClient ?? this.cryptoPort.active().client;
    const userId = client.getUserId() ?? '';
    const currentId = client.getDeviceId();
    const crypto = client.getCrypto();
    void this.readCanShareSecrets(client);
    const [{ devices: listed }, dehydratedId, known] = await Promise.all([
      client.getDevices(),
      dehydratedDeviceId(client),
      knownDevices(crypto, userId),
    ]);
    const listedIds = new Set(listed.map((d) => d.device_id));
    // The server's list can leave out a device it added, which could still be sent keys.
    const unlisted = [...known.values()]
      .filter((d) => !listedIds.has(d.deviceId))
      .map((d) => ({
        device_id: d.deviceId,
        display_name: displayText(d.displayName) ?? visibleId(d.deviceId),
        last_seen_ts: undefined,
        last_seen_ip: undefined,
      }));

    const read = await Promise.all(
      [...listed, ...unlisted].map(async (d): Promise<DeviceInfo | null> => {
        // Verification status is decorative — a transient crypto/store error on
        // one device must not fail the whole list, so degrade it to unverified.
        const status = crypto
          ? await crypto
              .getDeviceVerificationStatus(userId, d.device_id)
              .catch(() => null)
          : null;
        const knownDevice = known.get(d.device_id);
        // The server's word hides a device only until this device has its signed keys.
        const isDehydrated = knownDevice
          ? knownDevice.dehydrated && status?.signedByOwner
          : d.device_id === dehydratedId;
        if (isDehydrated) return null;
        return {
          id: d.device_id,
          displayName: d.display_name || d.device_id,
          lastSeenTs: d.last_seen_ts ?? null,
          lastSeenIp: d.last_seen_ip ?? null,
          isCurrent: d.device_id === currentId,
          // Not isVerified(): an emoji check's local trust outlives the owner's identity.
          isVerified: status?.crossSigningVerified ?? false,
        };
      }),
    );
    const result = read.filter((device) => device !== null);
    result.sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) {
        return a.isCurrent ? -1 : 1;
      }
      return (b.lastSeenTs ?? 0) - (a.lastSeenTs ?? 0);
    });
    // Drop a stale result if a newer load — or a mutation (rename/remove) — has
    // happened since this one began, so a slow reload can't resurrect a device.
    // Only a connected projection resets on an Account switch, so a detached read is
    // answered without being kept.
    if (
      gen === this.loadGen &&
      (projectedClient || this.projection.isConnected())
    ) {
      this._devices.set(result);
    }
    return result;
  }

  /** Re-read {@link canShareSecrets} now, after something changed this device's keys. */
  refreshCanShareSecrets(): Observable<boolean> {
    return defer(async () => {
      let read = this.readCanShareSecrets(this.cryptoPort.active().client);
      // A trust change during the read (the import itself fires one) starts a newer read;
      // wait for the newest, whose answer is the one the signal holds.
      for (;;) {
        await read;
        if (read === this.shareRead) {
          return this._canShareSecrets();
        }
        read = this.shareRead;
      }
    });
  }

  private readCanShareSecrets(client: TrustMatrixClient): Promise<boolean> {
    this.shareRead = this.readCanShareSecretsNow(client);
    return this.shareRead;
  }

  private async readCanShareSecretsNow(
    client: TrustMatrixClient,
  ): Promise<boolean> {
    const gen = ++this.shareGen;
    let canShare = false;
    try {
      const crypto = client.getCrypto();
      if (crypto) {
        const [status, crossSigningReady] = await Promise.all([
          crypto.getCrossSigningStatus(),
          crypto.isCrossSigningReady(),
        ]);
        canShare = holdsCrossSigningIdentity(status, crossSigningReady);
      }
    } catch {
      // An unreadable key cache offers nothing to share.
    }
    if (gen !== this.shareGen) {
      return false; // superseded: a newer read or an account switch owns the answer
    }
    this._canShareSecrets.set(canShare);
    return canShare;
  }

  /**
   * Whether this device caches the private keys of the identity the homeserver publishes.
   * Asks the server first: that query also makes the crypto machine drop cached keys that
   * differ from the published ones, such as those a cancelled reset leaves behind.
   */
  holdsPublishedIdentity(client: TrustMatrixClient): Observable<boolean> {
    return defer(async () => {
      const crypto = client.getCrypto();
      if (!crypto) return false;
      const published = await readPublishedMasterKey(client);
      const [status, crossSigningReady, local] = await Promise.all([
        crypto.getCrossSigningStatus(),
        crypto.isCrossSigningReady(),
        crypto.getCrossSigningKeyId(),
      ]);
      return (
        published !== null &&
        local === published &&
        holdsCrossSigningIdentity(status, crossSigningReady)
      );
    });
  }

  /** Rename a device of `accountId`, the Account its row was listed under. */
  rename(accountId: string, deviceId: string, name: string): Observable<void> {
    const trimmed = name.trim();
    return defer(() =>
      from(
        this.pinned(
          accountId,
          'rename-device',
          'Device not renamed',
        ).setDeviceDetails(deviceId, { display_name: trimmed }),
      ),
    ).pipe(
      tap(() => {
        if (this.shows(accountId)) {
          this.patch(deviceId, { displayName: trimmed || deviceId });
        }
      }),
      map(() => void 0),
      recoverTrustOperation('rename-device'),
    );
  }

  /**
   * Delete (sign out) a device of `accountId`, driving the UIA when the homeserver requires
   * it: `promptPassword` is asked for the account password and may be re-asked on a wrong
   * one; `confirmInBrowser` answers for an account without a password. Cancelling aborts.
   */
  delete(
    accountId: string,
    deviceId: string,
    promptPassword: PasswordPrompt,
    confirmInBrowser: TrustBrowserConfirmation,
  ): Observable<void> {
    return defer(() =>
      from(
        this.deleteWithUia(
          accountId,
          deviceId,
          promptPassword,
          confirmInBrowser,
        ),
      ),
    ).pipe(recoverTrustOperation('delete-device'));
  }

  /**
   * The identity provider's page for signing out a device, when it manages the devices of
   * `accountId`: the device's own page, or else its account page. Null without a provider, or
   * once another Account is on screen, whose provider the lookup reads.
   */
  providerPage(accountId: string, deviceId: string): Observable<string | null> {
    return defer(() =>
      this.shows(accountId)
        ? this.providerRecovery.accountManagement()
        : of(null),
    ).pipe(
      map((management) =>
        management && this.shows(accountId)
          ? (providerActionUrl(management, DEVICE_SIGN_OUT_ACTIONS, {
              device_id: deviceId,
            }) ?? management.url)
          : null,
      ),
      catchError(() => of(null)),
    );
  }

  private async deleteWithUia(
    accountId: string,
    deviceId: string,
    promptPassword: PasswordPrompt,
    confirmInBrowser: TrustBrowserConfirmation,
  ): Promise<void> {
    const client = this.pinned(
      accountId,
      'delete-device',
      'Device not signed out',
    );
    // Deleting the active session is logout (it revokes this token), not device
    // management — refuse here so an exported caller can't self-revoke.
    if (deviceId === client.getDeviceId()) {
      throw new TrustOperationError(
        'delete-device',
        'stale-state',
        'none',
        'To sign out the device you are using, remove this account from the account menu.',
        'trust.signOutCurrentDevice',
      );
    }
    // A prompt can outlive a switch: a password typed over another Account's screen is dropped
    // here, unsent.
    const asked = async <T>(ask: () => Promise<T>): Promise<T> => {
      this.pinned(accountId, 'delete-device', 'Device not signed out');
      const answer = await ask();
      this.pinned(accountId, 'delete-device', 'Device not signed out');
      return answer;
    };
    try {
      await driveUia(
        (auth) => client.deleteDevice(deviceId, auth ?? undefined),
        {
          password: { user: accountId, prompt: () => asked(promptPassword) },
          fallback: ({ stage, session, pending }) =>
            asked(() =>
              confirmInBrowser({
                url: client.getFallbackAuthUrl(stage, session),
                pending,
              }),
            ),
        },
      );
    } catch (err) {
      if (err instanceof UiaCancelledError) {
        return; // user cancelled the prompt — a silent no-op
      }
      // A server that leaves devices to its OAuth provider doesn't serve this request.
      if (err instanceof MatrixError && err.errcode === 'M_UNRECOGNIZED') {
        throw new UiaUnsupportedError();
      }
      throw err;
    }
    if (this.shows(accountId)) {
      this.removeLocal(deviceId);
    }
  }

  /** The list belongs to the active Account, so only its own changes may touch it. */
  private shows(accountId: string): boolean {
    return accountId === this.cryptoPort.activeAccountId();
  }

  /**
   * The client of the Account an action was started for. Refused once another Account is
   * active: a device id or a password must never reach an Account it was not meant for.
   */
  private pinned(
    accountId: string,
    operation: 'rename-device' | 'delete-device',
    refusal: string,
  ): TrustMatrixClient {
    const client = this.cryptoPort.forAccount(accountId)?.client;
    if (!client || !this.shows(accountId)) {
      throw new TrustOperationError(
        operation,
        'stale-state',
        'none',
        `${refusal}: you switched account while this was open.`,
        operation === 'rename-device'
          ? 'trust.renameWithdrawn'
          : 'trust.signOutWithdrawn',
      );
    }
    return client;
  }

  private removeLocal(deviceId: string): void {
    this.loadGen++; // invalidate any in-flight reload that predates this removal
    this._devices.set(this._devices().filter((d) => d.id !== deviceId));
  }

  private patch(deviceId: string, partial: Partial<DeviceInfo>): void {
    this.loadGen++; // invalidate any in-flight reload that predates this edit
    this._devices.set(
      this._devices().map((d) =>
        d.id === deviceId ? { ...d, ...partial } : d,
      ),
    );
  }
}

/** The Account's devices as this device's crypto holds them; empty when it cannot say. */
async function knownDevices(
  crypto: ReturnType<TrustMatrixClient['getCrypto']>,
  userId: string,
): Promise<ReadonlyMap<string, Device>> {
  try {
    return (
      (await crypto?.getUserDeviceInfo([userId]))?.get(userId) ?? new Map()
    );
  } catch {
    return new Map();
  }
}

/**
 * The Account's dehydrated device, which Synapse lists among its sessions. Asked of the
 * server, not the local device list, which learns of a new one only after a key query.
 * Unlike other users' lists, which hide every device flagged dehydrated, this hides only
 * the one device the server holds. Nothing is hidden when the server cannot say.
 */
async function dehydratedDeviceId(
  client: TrustMatrixClient,
): Promise<string | null> {
  try {
    const { device_id } = await withTimeout(
      client.http.authedRequest<{ device_id: string }>(
        Method.Get,
        '/dehydrated_device',
        undefined,
        undefined,
        { prefix: DEHYDRATED_DEVICE_PREFIX },
      ),
      3_000, // the list waits on this; a slow answer only means nothing is hidden
    );
    return device_id;
  } catch {
    return null; // none (M_NOT_FOUND), unsupported (M_UNRECOGNIZED) or unreachable
  }
}
