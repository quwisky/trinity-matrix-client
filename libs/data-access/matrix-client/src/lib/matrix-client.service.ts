import {
  Injectable,
  Signal,
  WritableSignal,
  computed,
  signal,
  inject,
} from '@angular/core';
import {
  createClient,
  IndexedDBStore,
  MatrixClient,
  MatrixScheduler,
  ClientEvent,
  EventStatus,
  HttpApiEvent,
  RoomEvent,
  SyncState,
  type MatrixError,
  type MatrixEvent,
  type Room,
  type SyncStateData,
} from 'matrix-js-sdk';
import type { SlidingSync } from 'matrix-js-sdk/lib/sliding-sync';
import {
  Observable,
  Subject,
  catchError,
  defer,
  finalize,
  firstValueFrom,
  from,
  lastValueFrom,
  map,
  of,
  shareReplay,
  switchMap,
  tap,
  throwError,
  timeout,
} from 'rxjs';
import {
  CryptoStoreKeyService,
  FeatureFlagsService,
  HostNetworkPolicyService,
  NativeTokenBridge,
  SessionStorageService,
  deleteDatabase,
  deleteNativeCryptoStore,
  nativeCryptoHost,
  pushTag,
} from '@trinity/platform-native';
import {
  ProjectionRuntime,
  type ProjectionLease,
} from '@trinity/runtime/projection';
import {
  MatrixSession,
  preloadCryptoWasm,
  rustCryptoStoreDbNames,
  slidingSyncSnapshotDbName,
  syncStoreDbName,
  syncStoreIndexedDbName,
  trackEncryptedNonMessages,
} from '@trinity/util/matrix';
import { holdsUnsavedRoomKeys } from './room-key-backup';
import { isAccountLocked, watchSuspension } from './account-standing';
import { SecretStorageKeyHolder } from './secret-storage-key-holder';
import { focusedRoom, focusRoom as focusSlidingSyncRoom } from './sliding-sync';
import type {
  SlidingSyncSnapshotStore,
  SyncStartRecord,
} from './sliding-sync-snapshot-store';
import {
  SlidingSyncStart,
  closeSnapshot,
  deleteSnapshotDatabase,
  type SyncStart,
} from './sliding-sync-start';
import { roomEncryptionRepair } from './room-encryption-repair';
import { repairStaleMembership } from './stale-membership-repair';
import { syncStore } from './sync-store-worker';
import { passOnRequestsInHistory } from './verification-requests-in-history';
import {
  clientHasOutgoingWork,
  clientPendingTexts,
  pauseClientSync,
  resumeClientSync,
  keepEchoesOverResets,
  resendWaitingEchoes,
  waitingEchoCount,
  type PendingTextMessage,
} from './outgoing-work';
import {
  MatrixClientStartupError,
  classifyCryptoStartupFailure,
  expectedClientStartFailure,
  type PersistedAccountStartOutcome,
} from './account-start-failure';
import type { CryptoLostOutcome } from './native-crypto-start';
import {
  IdentityChangedError,
  withholdFromUnsignedDevices,
} from './unsigned-device-withholding';
import { OAuthTokenOwner, type AccessTokenRotation } from './oauth-token-owner';

export type { PersistedAccountStartOutcome } from './account-start-failure';
export type { CryptoLostOutcome } from './native-crypto-start';
export type { AccessTokenRotation } from './oauth-token-owner';

/**
 * Default deadline for ordinary Matrix HTTP requests made by an account client. The
 * matrix-js-sdk patch's refresh-token grant abort (`REFRESH_TOKEN_GRANT_TIMEOUT_MS` in
 * `patches/matrix-js-sdk@45.4.0.patch`) mirrors this value and must change with it; the
 * spec pins the two together.
 */
export const MATRIX_REQUEST_TIMEOUT_MS = 30_000;

/** Counting a store of hundreds of thousands of room keys can take a minute or more. */
const ROOM_KEY_COUNT_MS = 10_000;

/** How long a message waits, and can be deleted, after sending it again failed for now. */
const RESEND_PAUSE_MS = 30_000;

/**
 * The send queue of an account client. A dropped connection fails a send at once instead of
 * the SDK's default half a minute of retries: Trinity shows a text message as waiting and
 * sends it again itself when the connection returns, and reports any other send as failed.
 * A send refused over a changed identity fails at once too: it waits for a person.
 */
export function sendScheduler(): MatrixScheduler {
  return new MatrixScheduler((event, attempts, error: unknown) =>
    error instanceof IdentityChangedError
      ? -1
      : MatrixScheduler.RETRY_BACKOFF_RATELIMIT(
          event,
          attempts,
          error as MatrixError,
        ),
  );
}

/** Sync states that mean the homeserver could not be reached. */
const DISCONNECTED: ReadonlySet<SyncState> = new Set([
  SyncState.Reconnecting,
  SyncState.Error,
  SyncState.Catchup,
]);

/**
 * Whether a sync state reports a sync completed with the homeserver. The SDK also emits
 * PREPARED for the sync it replays from its IndexedDB cache (`fromCache`), which can be
 * minutes stale, so that one does not count.
 */
export function isServerSync(
  state: SyncState | null,
  data?: Pick<SyncStateData, 'fromCache'> | null,
): boolean {
  return (
    state === SyncState.Syncing ||
    (state === SyncState.Prepared && !data?.fromCache)
  );
}

/** Resource ceiling for the first production Projection Runtime adapter. */
export const MATRIX_SYNC_PROJECTION_BASELINE = {
  listenerCountPerLiveAccount: 1,
  maxRetainedBytesPerLiveAccount:
    (SyncState.Reconnecting.length + SyncState.Prepared.length) * 2,
} as const;

export type PersistedAccountActivation = 'activate' | 'background';

/** One signed-in account's live client + the per-account state bound to it. */
interface AccountClient {
  readonly userId: string;
  readonly client: MatrixClient;
  /**
   * This account's Rust crypto-store `cryptoDatabasePrefix` (undefined for a migrated
   * legacy account on the SDK default). Retained so a logout wipe deletes THIS account's
   * crypto IndexedDB: otherwise the real store is orphaned and a later fresh login (new
   * device id, same userId-derived prefix) reopens a store with a mismatched device id.
   */
  readonly cryptoPrefix: string | undefined;
  /** Whether its crypto store is keyed or native (false for a store created before store keys). */
  readonly cryptoStoreEncrypted: boolean;
  /** Names its native crypto store, where crypto is native. */
  readonly deviceId: string;
  /** `deviceId` where crypto is native. */
  readonly nativeDevice: string | undefined;
  /** See {@link pushTag}. */
  readonly pushTag: string | undefined;
  /** The sliding sync this client runs on, or null on classic sync. */
  readonly slidingSync: SlidingSync | null;
  /** The account's persistent sync store, retained so its IndexedDB can be closed. */
  readonly syncStore: IndexedDBStore | null;
  /** Its sliding-sync snapshot database; null with the flag off or when it could not open. */
  readonly snapshotStore: SlidingSyncSnapshotStore | null;
  /** Null with the flag off. */
  readonly syncStart: SyncStart | null;
  /** Stops saving responses to {@link snapshotStore} and the background support check. */
  readonly stopSnapshotWrites: () => void;
  /** This account's coarse sync state (null until its first sync transition). */
  readonly syncState: WritableSignal<SyncState | null>;
  /** How many of its messages wait to be sent by themselves; see {@link waitingEchoCount}. */
  readonly waitingCount: WritableSignal<number>;
  /** Its `RoomEvent.LocalEchoUpdated` listener, which keeps {@link waitingCount} current. */
  readonly onLocalEchoUpdated: (
    event: MatrixEvent,
    room: Room,
    oldEventId?: string,
    oldStatus?: EventStatus | null,
  ) => void;
  /**
   * Ends this client's {@link trackEncryptedNonMessages}, {@link repairStaleMembership} and
   * {@link passOnRequestsInHistory}.
   */
  readonly stopClientTrackers: () => void;
  /** Whether this client has completed a sync with its homeserver ({@link isServerSync}). */
  readonly serverSynced: WritableSignal<boolean>;
  /** Whether this client has prepared its rooms, from its sync cache or its homeserver. */
  readonly roomsPrepared: WritableSignal<boolean>;
  /** Whether its rooms are older than its homeserver's: see {@link MatrixClientService.catchingUp}. */
  readonly catchingUp: WritableSignal<boolean>;
  /** Starts {@link catchingUp} for a sync restarted from the background. */
  readonly markCatchingUp: () => void;
  /** Projection Runtime lease owning sync-state attachment and reset. */
  readonly syncProjection: ProjectionLease;
  /** Its `HttpApiEvent.SessionLoggedOut` listener (server-side token revocation). */
  readonly onLoggedOut: (err: MatrixError) => void;
  /** Its own 4S key holder, wired into this client's crypto callbacks. */
  readonly holder: SecretStorageKeyHolder;
}

/** A start that has not finished yet. */
interface InFlightStart {
  readonly session: MatrixSession;
  /** Receiving the client from here counts as wanting it, so the start is kept. */
  readonly client: Observable<AccountClient>;
  /** The same start for one that only waits for it to end. */
  readonly end: Observable<AccountClient>;
}

/**
 * Holds back the hard-logout wipe for one account while a deletion request is in flight:
 * a non-soft `M_UNKNOWN_TOKEN` then only stops the client and is recorded.
 */
export interface ServerLogoutHold {
  /** Whether the server revoked the account's token while held. */
  readonly tokenDied: () => boolean;
  /** False once released, or once the account left this device and took its holds with it. */
  readonly isHeld: () => boolean;
  /**
   * `deleted: true` hands what follows to the deletion cleanup; `deleted: false` replays a
   * recorded logout through the ordinary path: soft for an OAuth account, hard otherwise.
   */
  release(outcome: { readonly deleted: boolean }): void;
}

/** What the homeserver says about one account's token: accepted, refused as gone, or no answer. */
export type AccountServerStatus = 'active' | 'gone' | 'unreachable';

interface LogoutHoldState {
  readonly holds: Set<object>;
  readonly listeners: Set<() => void>;
  readonly signedInAgain: Set<() => void>;
  died: MatrixError | null;
  deleted: boolean;
}

/**
 * Owns the live matrix-js-sdk clients and their lifecycle: a registry of accounts, all
 * syncing, with one **active**. {@link instance} returns the active account's client.
 *
 * Lifecycle per account (see apps/docs-developers/src/content/docs/architecture/matrix-integration.md):
 *   createClient -> initRustCrypto({ cryptoDatabasePrefix, storageKey }) -> startClient()
 *
 * Components must NOT import matrix-js-sdk directly; go through this service and the
 * feature services layered on top.
 */
@Injectable({ providedIn: 'root' })
export class MatrixClientService {
  private readonly storage = inject(SessionStorageService);
  private readonly storeKeys = inject(CryptoStoreKeyService);
  private readonly projections = inject(ProjectionRuntime);
  private readonly hostNetworkPolicy = inject(HostNetworkPolicyService);
  private readonly nativeTokens = inject(NativeTokenBridge);
  private readonly flags = inject(FeatureFlagsService);
  private readonly oauth = new OAuthTokenOwner();

  private readonly clients = new Map<string, AccountClient>();
  private readonly logoutHolds = new Map<string, LogoutHoldState>();
  /** Set by a session handover's {@link pauseSync}: a reconnect then resends nothing. */
  private syncPaused = false;
  /** Between {@link suspendSync} and {@link resumeSync}: the app is in a phone's background. */
  private syncSuspended = false;
  /** Stops {@link focusRoom} waiting for the open room to load. */
  private cancelRoomRepick: (() => void) | null = null;

  /**
   * Tell the Electron main process which origins we legitimately talk to, so its CORS
   * shim (electron/src/cors.ts) is scoped to them instead of rewriting every remote https
   * response. Main cannot know them: the user picks homeservers at login. Called wherever
   * the live account set changes; a no-op off desktop.
   *
   * Starts still in flight are named too: the set is replaced, and another account
   * finishing first would otherwise drop the origin their first requests are still using.
   */
  private publishCorsOrigins(): void {
    const origins = new Set([
      ...[...this.clients.values()].map((a) => a.client.baseUrl),
      ...[...this.starting.values()].map((start) => start.session.baseUrl),
    ]);
    this.hostNetworkPolicy.replaceAllowedOrigins([...origins]);
  }

  /**
   * Declare ONE origin to the same shim, additively, before the account's client exists
   * and {@link publishCorsOrigins} can name it: `startClient()` issues
   * `/_matrix/client/versions`, the thread-support probe and the first `/sync` before it
   * resolves, so publishing only afterwards leaves all three blocked against a homeserver
   * whose proxy strips CORS headers (a failed `getVersions()` disables server-side threads
   * for the whole session). The post-start {@link publishCorsOrigins} still replaces the
   * set, so removals keep applying.
   */
  private allowCorsOrigin(origin: string): void {
    this.hostNetworkPolicy.allowOrigin(origin);
  }
  private readonly _activeUserId = signal<string | null>(null);
  /** The account currently in view (whose client {@link instance} returns). */
  readonly activeUserId = this._activeUserId.asReadonly();

  private readonly _accountIds = signal<readonly string[]>([]);
  /** Every signed-in account's user id (for the account switcher). */
  readonly accountIds = this._accountIds.asReadonly();

  private readonly liveClients = new Subject<string>();
  /**
   * The user id of each account as its client goes live, before its first sync answer. For a
   * listener that must not miss that answer: an effect on {@link accountIds} runs on a timer,
   * which a browser delays in a background tab.
   */
  readonly clientStarted = this.liveClients.asObservable();

  private readonly _softLoggedOut = signal<readonly string[]>([]);
  /**
   * Accounts the server soft-logged-out (token revoked, device kept): stopped but
   * their stores are preserved, and their registry entry stays, so re-authenticating
   * restores them. Distinct from a full sign-out, which wipes and forgets the account.
   */
  readonly softLoggedOut = this._softLoggedOut.asReadonly();

  private readonly _reauthTargets = signal<readonly string[]>([]);
  /**
   * The accounts in {@link softLoggedOut} a sign-in can restore on the same device, in
   * the order they ended. Consumers read the first.
   */
  readonly reauthTargets = this._reauthTargets.asReadonly();

  private readonly _slidingSyncLost = signal<readonly string[]>([]);
  /**
   * Accounts whose server stopped offering sliding sync this session. A listed account starts
   * again on classic sync without asking the server, and leaves when it is live again or
   * removed.
   */
  readonly slidingSyncLost = this._slidingSyncLost.asReadonly();

  private readonly _locked = signal<readonly string[]>([]);
  /**
   * Accounts whose homeserver has locked them (`M_USER_LOCKED`). A locked account stays
   * signed in with its token and stores, and its client keeps retrying sync, so it leaves
   * this list by itself when the lock is lifted.
   */
  readonly locked = this._locked.asReadonly();

  private readonly _suspended = signal<readonly string[]>([]);
  /**
   * Accounts whose homeserver refused a request because they are suspended
   * (`M_USER_SUSPENDED`). They still sync. Nothing asks a homeserver for this state, so an
   * account is listed from its first refused request until an event it sends is accepted,
   * {@link recheckSuspension}, or the next app start.
   */
  readonly suspended = this._suspended.asReadonly();

  private readonly _restarting = signal<ReadonlySet<string>>(new Set());
  /**
   * Accounts whose live client a new start is replacing. Meanwhile the account is not live,
   * and when it was the only one, no account is active.
   */
  readonly restarting = this._restarting.asReadonly();

  /**
   * Whether an account's drafts and unsent text may still be stored: until it is removed from
   * this device, which deletes them. Ask before every write that can come after the removal. A
   * soft-logged-out account keeps them for the sign-in that restores it, a restarting one for
   * its next client. Text no account is named for is kept.
   */
  keepsDraftsOf(accountId: string | null): boolean {
    return (
      accountId === null ||
      this._accountIds().includes(accountId) ||
      this._softLoggedOut().includes(accountId) ||
      this._restarting().has(accountId)
    );
  }

  private readonly _cryptoLost = new Subject<CryptoLostOutcome>();
  /**
   * Accounts whose native crypto machine was lost (the bridge failed or the crate could not
   * reload it), each as its failed restore. Each one's client is stopped first, so its sync cannot move past to-device
   * events the machine never processed; starting it again reloads the machine.
   */
  readonly cryptoLost: Observable<CryptoLostOutcome> =
    this._cryptoLost.asObservable();

  private readonly _endedByServer = new Subject<string>();
  /**
   * Accounts whose homeserver ended their session for good, each once its client is gone, its
   * stores are being wiped and its record is being dropped. Account Runtime deletes what else
   * this device keeps for the account. Hot; never replays.
   */
  readonly endedByServer: Observable<string> =
    this._endedByServer.asObservable();

  /**
   * In-flight background store wipes started by {@link remove}, keyed by
   * user id. Re-adding that account awaits its wipe first: the sync and Rust-crypto
   * IndexedDB names repeat across a same-account re-login, so opening either before the
   * pending delete finishes would block (or race) it.
   */
  private readonly wipes = new Map<string, Promise<unknown>>();

  /** See {@link OAuthTokenOwner.accessTokenRotations}. */
  readonly accessTokenRotations: Observable<AccessTokenRotation> =
    this.oauth.accessTokenRotations;

  /**
   * Starts that have not finished yet, keyed by user id; see {@link start} for why a second
   * start joins the first.
   */
  private readonly starting = new Map<string, InFlightStart>();

  /**
   * matrix-js-sdk's legacy-to-Rust migration store is process-global during
   * `initRustCrypto()`. Two Accounts entering that method together can observe the
   * other's half-initialized IndexedDB migration state. Serialize only that critical
   * section; sync-store startup and `startClient()` remain concurrent per Account.
   */
  private cryptoInitializationQueue: Promise<unknown> = Promise.resolve();

  /** Coarse sync state of the ACTIVE account (null until its first transition). */
  readonly syncState: Signal<SyncState | null> = computed(() => {
    // Depend on the account set too: re-adding the active user must re-bind to its fresh
    // per-account signal even when the active id is unchanged.
    this._accountIds();
    return this.active()?.syncState() ?? null;
  });

  /**
   * Whether the ACTIVE account shows rooms older than its homeserver's while a sync to catch
   * up is on its way: after its sync cache replayed at a start, and after a return from a
   * phone's background, until the next sync with its homeserver.
   */
  readonly catchingUp: Signal<boolean> = computed(() => {
    this._accountIds();
    return this.active()?.catchingUp() ?? false;
  });

  /**
   * Whether the ACTIVE account's crypto store is encrypted at rest (null when none is
   * active). False for a store created before store keys existed: it stays as it is until
   * the account signs in again on this device, which creates a new, encrypted store.
   */
  readonly cryptoStoreEncrypted: Signal<boolean | null> = computed(() => {
    this._accountIds();
    return this.active()?.cryptoStoreEncrypted ?? null;
  });

  /**
   * `offline` once the active account's sync is erroring or reconnecting, else `online`
   * (including the pre-first-sync window, so a fresh start doesn't flash offline).
   */
  readonly connectivity = computed<'online' | 'offline'>(() => {
    const state = this.syncState();
    // A locked account's sync fails against a homeserver that answers.
    if (this._locked().includes(this._activeUserId() ?? '')) return 'online';
    return state === SyncState.Error || state === SyncState.Reconnecting
      ? 'offline'
      : 'online';
  });

  /** How many messages of the ACTIVE account wait to go out once it reconnects. */
  readonly waitingCount: Signal<number> = computed(() => {
    this._accountIds();
    return this.active()?.waitingCount() ?? 0;
  });

  get instance(): MatrixClient {
    const account = this.active();
    if (!account) {
      throw new Error('MatrixClient not initialized — no Account is live.');
    }
    return account.client;
  }

  get isInitialized(): boolean {
    return this.active() !== null;
  }

  /** Every live account client, for cross-account aggregation (badge, notifications). */
  all(): readonly AccountClient[] {
    return [...this.clients.values()];
  }

  /** The active account's 4S key holder (populated by the crypto-setup UI), or null. */
  activeHolder(): SecretStorageKeyHolder | null {
    return this.active()?.holder ?? null;
  }

  /**
   * Whether `userId`'s live client has completed a sync with its homeserver since it
   * started. A PREPARED replayed from the IndexedDB cache does not count: it can be
   * minutes stale. Stays true through RECONNECTING, ERROR and STOPPED; a replacement
   * client starts false; false when no client is live for the account.
   */
  serverSynced(userId: string): boolean {
    // Re-bind after a same-id client replacement, like {@link syncState}.
    this._accountIds();
    return this.clients.get(userId)?.serverSynced() ?? false;
  }

  /**
   * Whether `userId`'s rooms are as its homeserver last sent them: not from before its first sync,
   * nor from before the app was suspended.
   */
  roomsCurrent(userId: string): boolean {
    this._accountIds();
    const account = this.clients.get(userId);
    return !!account && account.serverSynced() && !account.catchingUp();
  }

  /**
   * Whether `userId`'s live client has prepared its rooms at least once: from the sync it
   * replays from its IndexedDB cache, or from its homeserver. False while the client is
   * still loading even its cache, and when no client is live for the account. Unlike
   * {@link serverSynced}, rooms from a cache can be minutes stale.
   */
  roomsPrepared(userId: string): boolean {
    this._accountIds();
    return this.clients.get(userId)?.roomsPrepared() ?? false;
  }

  /** The live client for a specific account, or null (e.g. per-account server logout). */
  clientFor(userId: string): MatrixClient | null {
    return this.clients.get(userId)?.client ?? null;
  }

  /** The last starts recorded for the account, oldest first; empty without a snapshot store. */
  async syncStarts(userId: string): Promise<readonly SyncStartRecord[]> {
    const store = this.clients.get(userId)?.snapshotStore;
    if (!store) return [];
    try {
      return await store.readStarts();
    } catch {
      return [];
    }
  }

  /** The account's sliding sync, or null when it runs on classic sync. */
  slidingSyncFor(userId: string): SlidingSync | null {
    return this.clients.get(userId)?.slidingSync ?? null;
  }

  /**
   * Loads the open room in full on the active sliding sync account and clears the open-room
   * subscription of the others; classic sync needs nothing.
   */
  focusRoom(roomId: string | null): void {
    this.cancelRoomRepick?.();
    this.cancelRoomRepick = null;
    const account = this.active();
    for (const other of this.clients.values()) {
      // Changing subscriptions aborts the account's long poll, so leave one without an open room alone.
      if (
        other !== account &&
        other.slidingSync &&
        focusedRoom(other.slidingSync)
      ) {
        focusSlidingSyncRoom(other.slidingSync, null, false);
      }
    }
    if (!account?.slidingSync) return;
    const room = roomId === null ? null : account.client.getRoom(roomId);
    focusSlidingSyncRoom(
      account.slidingSync,
      roomId,
      room?.hasEncryptionStateEvent() ?? true,
    );
    if (roomId !== null && !room) this.repickWhenRoomLoads(account, roomId);
  }

  /** The room was subscribed as possibly encrypted; once it loads, pick its real subscription. */
  private repickWhenRoomLoads(account: AccountClient, roomId: string): void {
    const cancel = () => account.client.off(ClientEvent.Room, onRoom);
    const onRoom = (room: Room) => {
      if (room.roomId !== roomId || this.cancelRoomRepick !== cancel) return;
      cancel();
      this.cancelRoomRepick = null;
      if (this.active() === account) this.focusRoom(roomId);
    };
    account.client.on(ClientEvent.Room, onRoom);
    this.cancelRoomRepick = cancel;
  }

  /** Whether the account's refresh token lives in the native vault, so the push handoff holds no token. */
  nativeOwned(userId: string): boolean {
    return !!this.clients.get(userId)?.client.http.opts.tokenHost;
  }

  /** The device whose native crypto store the account's live client runs on; undefined on WASM. */
  nativeDevice(userId: string): string | undefined {
    return this.clients.get(userId)?.nativeDevice;
  }

  /** What stands for the live account in its pushes; undefined for one that is not live. */
  pushTag(userId: string): string | undefined {
    return this.clients.get(userId)?.pushTag;
  }

  /** See {@link OAuthTokenOwner.accessTokenExpiry}. */
  accessTokenExpiry(userId: string, accessToken: string): number | undefined {
    return this.oauth.accessTokenExpiry(userId, accessToken);
  }

  /**
   * Ask the SDK to refresh one live OAuth account's tokens now, joining a refresh already
   * in flight; the new pair is persisted and published through `onTokenRefresh`. Emits
   * whether new tokens were adopted. A refusal signs nothing out here: the account's next
   * request meets it. Cold and finite; never errors; false for an account that is not live,
   * not OAuth or without a refresh token.
   *
   * `timeoutMs` bounds the token grant this call starts, counted from the call; past it the
   * grant is aborted and fails like a network error. Without it the patched SDK's own bound
   * ({@link MATRIX_REQUEST_TIMEOUT_MS}, from the grant's start) applies. A refresh already
   * in flight keeps its own bound. A session whose client has a `tokenHost` ignores it: the
   * host bounds its own exchange.
   */
  refreshAccessToken(
    userId: string,
    options: { readonly timeoutMs?: number } = {},
  ): Observable<boolean> {
    return defer(() => {
      const client = this.clients.get(userId)?.client;
      if (!client || !this.canRefreshAccessToken(userId)) return of(false);
      return from(client.http.refreshOAuthTokens(options));
    }).pipe(catchError(() => of(false)));
  }

  /**
   * Use the pair native code holds for each live client it refreshes for, unless a refresh
   * adopted a newer one while this read waited. Another process may have rotated it. A failed
   * read reads as unchanged, and a refused record is met by the next 401 or the next start.
   * Cold; emits once; never errors.
   */
  adoptNativeTokens(): Observable<void> {
    return defer(async () => {
      await Promise.all(
        [...this.clients.values()].map(async ({ client }) => {
          const { opts } = client.http;
          const before = opts.accessToken;
          const held = await opts.tokenHost?.current().catch(() => undefined);
          if (held && opts.accessToken === before) {
            await client.http.adoptOAuthTokens(held);
          }
        }),
      );
    });
  }

  /**
   * Whether {@link refreshAccessToken} can refresh this account now: it is live, signed in
   * through OAuth and it or native code holds a refresh token.
   */
  canRefreshAccessToken(userId: string): boolean {
    return this.clients.has(userId) && this.oauth.refreshable(userId);
  }

  /**
   * Whether removing this account's local keys would lose nothing: key backup is active
   * and no room key is still waiting to upload. `null` when the account is not live or
   * its crypto cannot answer in time, so the caller can warn without claiming a backup status.
   */
  roomKeysBackedUp(userId: string): Observable<boolean | null> {
    return defer(async () => {
      const account = this.clients.get(userId);
      const crypto = account?.client.getCrypto();
      if (!account || !crypto) {
        return null;
      }
      const version = await crypto.getActiveSessionBackupVersion();
      return version !== null && !(await holdsUnsavedRoomKeys(crypto));
    }).pipe(
      timeout(ROOM_KEY_COUNT_MS),
      catchError(() => of(null)),
    );
  }

  /**
   * An unstarted client for a stored session (no persistent store, no crypto, no sync),
   * for one-shot calls on a stored account whose client never started: `logout()` for an
   * OAuth account, whose tokens must still be revoked at its provider.
   *
   * `persistRefreshedTokens: false` keeps any token refresh in memory: for a client acting
   * on a device that is being replaced, whose tokens must never be saved over the new
   * device's.
   */
  detachedClient(
    session: MatrixSession,
    options: { readonly persistRefreshedTokens: boolean } = {
      persistRefreshedTokens: true,
    },
  ): MatrixClient {
    const detached = this.nativeTokens.detachedSession(session);
    const { onTokenRefresh, ...tokens } = this.oauth.tokenOptions(detached, {
      kind: 'detached',
    });
    const client = createClient({
      baseUrl: session.baseUrl,
      localTimeoutMs: MATRIX_REQUEST_TIMEOUT_MS,
      accessToken: session.accessToken,
      userId: session.userId,
      deviceId: session.deviceId,
      ...tokens,
      ...(options.persistRefreshedTokens && onTokenRefresh
        ? { onTokenRefresh }
        : {}),
    });
    this.oauth.bindNativeTokens(client, detached);
    return client;
  }

  /** Start one persisted Account without leaking adapter errors into Account Runtime. */
  restorePersisted(
    session: MatrixSession,
    activation: PersistedAccountActivation,
    newDevice = false,
  ): Observable<PersistedAccountStartOutcome> {
    return this.start(session, newDevice).pipe(
      tap((account) => {
        if (activation === 'activate') {
          this._activeUserId.set(account.userId);
        }
      }),
      map(() => ({ kind: 'ready' as const })),
      catchError((error: unknown) =>
        error instanceof MatrixClientStartupError
          ? defer(() => {
              // A lost store key also needs a sign-in as a new device, which the re-auth
              // flow chooses, so it is no target.
              if (
                error.failure === 'reauthentication-required' ||
                error.failure === 'crypto-store-key-lost'
              ) {
                this.requireReauthentication(
                  session.userId,
                  error.failure === 'reauthentication-required',
                );
              }
              return of({ kind: 'failed' as const, failure: error.failure });
            })
          : throwError(() => error),
      ),
      // A restart given up on (the restore deadline) can still be pending underneath; once it
      // ends unwanted, it rolls itself back.
      finalize(() => this.endRestart(session.userId)),
    );
  }

  /**
   * List an account that must sign in again. `sameDevice`: its record is kept and a sign-in can
   * restore it on the device it had, which its own re-auth page offers.
   */
  requireReauthentication(userId: string, sameDevice: boolean): void {
    this.markSoftLoggedOut(userId);
    if (sameDevice && !this._reauthTargets().includes(userId)) {
      this._reauthTargets.set([...this._reauthTargets(), userId]);
    }
  }

  /** Switch the active account (no-op if it isn't signed in). Cheap — it's already live. */
  setActive(userId: string): void {
    if (this.clients.has(userId)) {
      this._activeUserId.set(userId);
    }
  }

  /**
   * Commit placement of an Account that Account Runtime already started in the background.
   */
  activateAccount(userId: string): void {
    if (!this.clients.has(userId)) {
      throw new Error(
        `Matrix Runtime cannot activate an Account that is not live: ${userId}`,
      );
    }
    this._activeUserId.set(userId);
  }

  /** Roll back a background Account start without deleting its persisted stores. */
  rollbackAccountStart(userId: string): Observable<void> {
    return defer(() => {
      this.removeInternal(userId, false);
      return of(void 0);
    });
  }

  /** Flag a user id as soft-logged-out (needs re-auth). Deduped; cleared by a successful (re-)start. */
  private markSoftLoggedOut(userId: string): void {
    if (!this._softLoggedOut().includes(userId)) {
      this._softLoggedOut.set([...this._softLoggedOut(), userId]);
    }
  }

  /** Stop syncing and tear down every client (without clearing any stores). */
  stop(): Observable<void> {
    // Waits for the snapshot writes, so a handover reload reads the last one.
    return defer(() => from(this.teardownAll()));
  }

  /**
   * Stop every live client's sync loop, and only that: crypto, and sends and uploads already
   * on their way, carry on. For a session handover, which waits for them and then calls
   * {@link stop}.
   */
  pauseSync(): void {
    this.syncPaused = true;
    for (const account of this.clients.values()) {
      const { slidingSync } = account;
      // A sliding sync can't restart after stop(); the handover reloads the tab anyway.
      if (slidingSync) slidingSync.stop();
      else pauseClientSync(account.client);
    }
  }

  /**
   * Stop every live client's sync loop while the app is in a phone's background, where push
   * wakes it instead, until {@link resumeSync}. Like {@link pauseSync}, crypto and sends carry
   * on; an account that finishes starting meanwhile starts paused.
   */
  suspendSync(): void {
    this.syncSuspended = true;
    for (const account of this.clients.values()) {
      if (account.slidingSync) account.slidingSync.pause();
      else pauseClientSync(account.client);
    }
  }

  /**
   * Restart the loops {@link suspendSync} stopped, the active account's first, from where each
   * stopped. A session handover's pause stays: that tab is about to reload.
   */
  resumeSync(): void {
    const suspended = this.syncSuspended;
    this.syncSuspended = false;
    if (this.syncPaused) return;
    const active = this.active();
    for (const account of [
      ...(active ? [active] : []),
      ...[...this.clients.values()].filter((other) => other !== active),
    ]) {
      if (account.slidingSync) {
        if (suspended) startSlidingSync(account.slidingSync);
      } else {
        resumeClientSync(account.client);
      }
      // Only a loop that was stopped: one left running reports its next sync up to a poll later.
      if (suspended) account.markCatchingUp();
    }
  }

  /** Whether any live client still has a message or an upload on its way. */
  hasOutgoingWork(): boolean {
    return [...this.clients.values()].some((account) =>
      clientHasOutgoingWork(account.client),
    );
  }

  /** Whether `userId`'s live client still has a message or an upload on its way. */
  hasOutgoingWorkFor(userId: string): boolean {
    const account = this.clients.get(userId);
    return !!account && clientHasOutgoingWork(account.client);
  }

  /**
   * Text messages the live clients have not got onto the homeserver. Read before {@link stop}:
   * the local echoes go with the clients.
   */
  pendingTextMessages(): readonly PendingTextMessage[] {
    return [...this.clients.values()].flatMap((account) =>
      clientPendingTexts(account.client, account.userId),
    );
  }

  /**
   * Ask the homeserver to invalidate every live account's device, best-effort.
   *
   * For the factory reset, which must work when the homeserver is unreachable, so each
   * logout is caught on the RAW promise rather than through `catchError`: the caller races
   * this against a timeout and `race` unsubscribes the loser, and a promise rejecting after
   * its subscriber closed reaches the global error handler, which would toast in the middle
   * of a deliberate wipe.
   *
   * Resolves once every attempt has settled; never errors. Does NOT tear the clients down,
   * so call it while they are still LIVE: `stop()` empties the registry this reads, and
   * calling it afterwards signs nothing out while looking identical from outside.
   */
  signOutAll(): Observable<void> {
    return defer(() => {
      const logouts = [...this.clients.values()].map((account) =>
        account.client.logout(true).catch(() => undefined),
      );
      return from(Promise.all(logouts).then(() => undefined));
    });
  }

  /**
   * Sign one account out: stop it + wipe its stores; repoint active if needed. Errors, once
   * the account is removed, when its native crypto store could not be deleted.
   */
  remove(userId: string): Observable<void> {
    return defer(() => this.removeInternal(userId, true)).pipe(
      map((native) => {
        if (native === 'failed') {
          throw new Error(
            'The native crypto store could not be deleted; the next start sweeps it.',
          );
        }
      }),
    );
  }

  /**
   * Hold the hard-logout wipe for `userId` until released. Deactivation revokes every token,
   * so a concurrent sync can see `M_UNKNOWN_TOKEN` before the deactivate response arrives.
   */
  holdServerLogout(
    userId: string,
    options: {
      readonly onTokenDied?: () => void;
      /** A sign-in after a soft logout succeeded, which a deleted account cannot do. */
      readonly onSignedInAgain?: () => void;
    } = {},
  ): ServerLogoutHold {
    let state = this.logoutHolds.get(userId);
    if (!state) {
      state = {
        holds: new Set(),
        listeners: new Set(),
        signedInAgain: new Set(),
        died: null,
        deleted: false,
      };
      this.logoutHolds.set(userId, state);
    }
    const held = state;
    const token = {};
    const listener = options.onTokenDied;
    const onSignedInAgain = options.onSignedInAgain;
    held.holds.add(token);
    if (listener) {
      held.listeners.add(listener);
    }
    if (onSignedInAgain) {
      held.signedInAgain.add(onSignedInAgain);
    }
    return {
      tokenDied: () => held.died !== null,
      isHeld: () =>
        held.holds.has(token) && this.logoutHolds.get(userId) === held,
      release: ({ deleted }) => {
        if (!held.holds.delete(token)) {
          return;
        }
        if (listener) {
          held.listeners.delete(listener);
        }
        if (onSignedInAgain) {
          held.signedInAgain.delete(onSignedInAgain);
        }
        held.deleted ||= deleted;
        if (held.holds.size > 0 || this.logoutHolds.get(userId) !== held) {
          return;
        }
        this.logoutHolds.delete(userId);
        if (held.died && !held.deleted) {
          this.handleServerLogout(userId, held.died);
        }
      },
    };
  }

  /** Forget that `userId` is suspended; its homeserver says so again on the next refusal. */
  recheckSuspension(userId: string): void {
    setListed(this._suspended, userId, false);
  }

  /** Ask the homeserver whether `userId`'s token still works, with that account's own client. */
  accountStatus(userId: string): Observable<AccountServerStatus> {
    return defer(async (): Promise<AccountServerStatus> => {
      const account = this.clients.get(userId);
      if (!account) {
        return 'unreachable';
      }
      try {
        await account.client.whoami();
        return 'active';
      } catch (err) {
        const errcode = (err as { errcode?: unknown } | null)?.errcode;
        return errcode === 'M_UNKNOWN_TOKEN' || errcode === 'M_USER_DEACTIVATED'
          ? 'gone'
          : 'unreachable';
      }
    });
  }

  /** The active account client, or null when none is signed in / active. */
  private active(): AccountClient | null {
    const id = this._activeUserId();
    return id ? (this.clients.get(id) ?? null) : null;
  }

  /**
   * Build a client from a session, bootstrap E2EE, start syncing, and register it (not
   * activated; the caller decides). On failure it tears the half-started client down and
   * rethrows.
   *
   * **Idempotent per account while in flight**, and independent of the caller's
   * subscription surviving. The callers are guards: the Router unsubscribes a guard whose
   * navigation is superseded, and the start chain (open IndexedDB, WASM, `initRustCrypto`,
   * `startClient`) is long enough that a deep link arriving mid-flight begins a second
   * start for the same account. Two `initRustCrypto` calls on one device open the same
   * crypto store twice, which produces device-key divergence.
   *
   * So a second `start()` for the same session JOINS the first, and the shared chain is
   * `refCount: false` deliberately: losing the last subscriber must not cancel it, or a
   * cancelled navigation would leave a half-open store for the next login to collide with.
   * It always runs to the end and, if nothing consumed its result, rolls itself back (see
   * `rollback` in {@link startNew}). A start for another device or token of that account
   * waits for that end instead: the client in flight is not the one it asked for.
   */
  private start(
    session: MatrixSession,
    newDevice: boolean,
  ): Observable<AccountClient> {
    return defer(() => {
      const inFlight = this.starting.get(session.userId);
      if (inFlight) {
        return inFlight.session.deviceId === session.deviceId &&
          inFlight.session.accessToken === session.accessToken
          ? inFlight.client
          : from(lastValueFrom(inFlight.end).catch(() => undefined)).pipe(
              switchMap(() => this.start(session, newDevice)),
            );
      }
      // Set by the tap BELOW the share: true exactly when some subscriber received the
      // account, which `startNew` uses to decide whether this start was wanted. A subscriber
      // count would not do: `firstValueFrom` unsubscribes on the value.
      let delivered = false;
      const end: Observable<AccountClient> = this.startNew(
        session,
        newDevice,
        () => delivered,
      ).pipe(
        finalize(() => {
          if (this.starting.get(session.userId)?.end === end) {
            this.starting.delete(session.userId);
          }
        }),
        // The entry is dropped above once the chain settles, so a FAILED start is never
        // replayed to a later caller.
        shareReplay({ bufferSize: 1, refCount: false }),
      );
      const client = end.pipe(
        tap(() => {
          delivered = true;
        }),
      );
      this.starting.set(session.userId, { session, client, end });
      return client;
    });
  }

  /**
   * One actual start attempt: stops the account's old client, so it can't rotate behind the
   * vault read, then starts from the session native code answers with. {@link start} owns the
   * joining and cancellation.
   */
  private startNew(
    session: MatrixSession,
    newDevice: boolean,
    consumed: () => boolean,
  ): Observable<AccountClient> {
    return defer(() => {
      // Replace any existing client for this account (re-add / re-auth) so a running client,
      // its Sync listener and its sync store are never orphaned, and its per-account
      // IndexedDB is never opened twice.
      if (this.clients.has(session.userId)) {
        this._restarting.update((ids) => new Set(ids).add(session.userId));
        this.removeInternal(session.userId, false, true);
      }
      return this.nativeTokens.prepare(session);
    }).pipe(
      switchMap((prepared) =>
        prepared.kind === 'refused'
          ? throwError(
              () =>
                new MatrixClientStartupError(
                  'reauthentication-required',
                  new Error('The provider refused this session.'),
                ),
            )
          : this.startPrepared(prepared.session, newDevice, consumed),
      ),
      finalize(() => this.endRestart(session.userId)),
    );
  }

  /**
   * Awaits a pending wipe for the same account, then builds, bootstraps and registers the
   * client. `session` may carry `NATIVE_REFRESH_MARKER`, so it must not reach storage.
   */
  private startPrepared(
    session: MatrixSession,
    newDevice: boolean,
    consumed: () => boolean,
  ): Observable<AccountClient> {
    return defer(() => {
      let created: MatrixClient | null = null;
      let store: IndexedDBStore | null = null;
      let account: AccountClient | null = null;
      let syncProjection: ProjectionLease | null = null;
      const syncState = signal<SyncState | null>(null);
      let latestSyncState: SyncState | null = null;
      // Set when sync loses the homeserver; the next `Syncing` resends what failed meanwhile.
      // Not the previous state alone: an app that starts offline comes back through `Prepared`.
      let disconnected = false;
      // One resend run at a time, so a second reconnect mid-run cannot overtake a room's order,
      // and at most one more queued behind it, however many syncs arrive meanwhile.
      let resending = Promise.resolve();
      let resendQueued = false;
      /** Until then no sync resends, unless it comes back from a disconnect. */
      let resendPausedUntil = 0;
      const serverSynced = signal(false);
      let latestServerSynced = false;
      let serverDropped = false;
      const slidingStart = new SlidingSyncStart({
        onServerDropped: () => {
          serverDropped = true;
          // Before the account is registered, its registration lists it.
          if (account) this.setSlidingSyncLost(session.userId, true);
        },
      });
      const roomsPrepared = signal(false);
      let latestRoomsPrepared = false;
      const catchingUp = signal(false);
      let latestCatchingUp = false;
      const waitingCount = signal(0);
      // Only an echo entering or leaving NOT_SENT changes the count; most updates are an ordinary
      // send passing through other states, and the scan walks every room and thread.
      const onLocalEchoUpdated = (
        event: MatrixEvent,
        _room: Room,
        _oldEventId?: string,
        oldStatus?: EventStatus | null,
      ): void => {
        if (
          event.status === EventStatus.NOT_SENT ||
          oldStatus === EventStatus.NOT_SENT
        ) {
          waitingCount.set(waitingEchoCount(created!));
        }
      };
      const onLoggedOut = (err: MatrixError): void =>
        this.handleServerLogout(session.userId, err);
      // Wired only into THIS client's callbacks so a background account's key operation
      // can't read or overwrite another account's key.
      const holder = new SecretStorageKeyHolder();
      let stopClientTrackers = (): void => undefined;
      let nativeCrypto = false;
      /**
       * Undo whatever this attempt managed to do. Driven from `finalize`, so it covers the
       * error path AND the cancelled one: an unsubscribed start still reaches the end, and
       * without this its client would sync on, unreachable, with its crypto store open.
       */
      const rollback = (): void => {
        if (account) {
          // It finished after its caller had gone: use the normal removal path.
          if (this.clients.get(session.userId) === account) {
            this.removeInternal(session.userId, false);
          }
          return;
        }
        syncProjection?.release();
        created?.off(HttpApiEvent.SessionLoggedOut, onLoggedOut);
        created?.off(RoomEvent.LocalEchoUpdated, onLocalEchoUpdated);
        stopClientTrackers();
        created?.stopClient();
        holder.clear();
        this.oauth.forgetOAuthTokens(session.userId, created);
        this.closeStore(store);
        slidingStart.discard();
      };
      let pendingStorageKey: Promise<Uint8Array | null> = Promise.resolve(null);
      return from(this.wipes.get(session.userId) ?? Promise.resolve()).pipe(
        switchMap(() => {
          // Read alongside the sync cache; its failure still reports after the WASM step.
          pendingStorageKey = this.storeKey(session);
          pendingStorageKey.catch(() => undefined);
          store = this.createSyncStore(session.userId);
          // Before the client is built: startClient() resolves only after its first requests.
          this.allowCorsOrigin(session.baseUrl);
          const tokenOptions = this.oauth.tokenOptions(session, {
            kind: 'started',
            client: () => created,
          });
          created = createClient({
            baseUrl: session.baseUrl,
            // Without a client-level deadline, a socket that accepts a request and never
            // answers leaves every downstream busy/finalize path pending. Long-poll sync
            // calls pass their own larger timeout.
            localTimeoutMs: MATRIX_REQUEST_TIMEOUT_MS,
            accessToken: session.accessToken,
            userId: session.userId,
            deviceId: session.deviceId,
            ...tokenOptions,
            fetchFn: watchSuspension(
              tokenOptions.fetchFn,
              session.baseUrl,
              (suspended) => {
                // A response can outlive its account's removal.
                if (this.clients.get(session.userId)?.client === created) {
                  setListed(this._suspended, session.userId, suspended);
                }
              },
            ),
            ...(store ? { store } : {}),
            scheduler: sendScheduler(),
            // Lets the crypto stack read/write 4S with the recovery key unlocked during
            // setup/recovery (held only in memory).
            cryptoCallbacks: {
              getSecretStorageKey: holder.getSecretStorageKey,
              cacheSecretStorageKey: holder.cacheSecretStorageKey,
            },
          });
          // In flight during crypto setup; startClient() awaits the SDK's memoized request.
          void created.getVersions().catch(() => undefined);
          this.oauth.bindNativeTokens(created, session);
          this.oauth.track(session, created);
          // A corrupt or blocked IndexedDB must NOT block login.
          // Started on sliding sync too: the classic cache stays for when the flag is turned off.
          return from(
            store ? store.startup().catch(() => undefined) : Promise.resolve(),
          );
        }),
        switchMap(() =>
          preloadCryptoWasm().pipe(
            switchMap(() => import('./native-crypto-start')),
            catchError(classifyCryptoStartupFailure),
          ),
        ),
        switchMap(({ startCrypto }) =>
          startCrypto(
            MatrixClientStartupError,
            nativeCryptoHost,
            session,
            newDevice,
            () => created,
            this.clients,
            this._cryptoLost,
            this._activeUserId,
            (stop) => (stopClientTrackers = stop),
            pendingStorageKey,
            () =>
              this.storage.cryptoStoreGone({
                cryptoPrefix: session.cryptoPrefix,
                cryptoStorePending: session.cryptoStorePending,
              }),
            // An unset prefix (migrated legacy account) means the SDK default store, which
            // keeps its existing keys.
            (storageKey) =>
              this.initializeCrypto(created!, session.cryptoPrefix, storageKey),
          ),
        ),
        tap((native) => {
          nativeCrypto = native;
          if (session.cryptoStorePending) {
            // Best effort: the next start confirms it otherwise.
            this.storage
              .confirmCryptoStore(session.userId, session.deviceId)
              .subscribe({ error: () => undefined });
          }
          const client = created!;
          const repairEncryption = roomEncryptionRepair(client);
          syncProjection = this.projections.activate({
            id: 'matrix.sync-state',
            scope: { kind: 'exact-account', accountId: session.userId },
            attach: (invalidate) => {
              const onSync = (
                state: SyncState,
                _previous: SyncState | null,
                data?: SyncStateData,
              ): void => {
                if (DISCONNECTED.has(state)) {
                  disconnected = true;
                } else if (
                  state === SyncState.Syncing &&
                  // A sync that got through proves the homeserver is reachable, even when sync
                  // never noticed the drop that failed a send.
                  (disconnected || waitingCount() > 0) &&
                  !resendQueued
                ) {
                  const reconnected = disconnected;
                  disconnected = false;
                  resendQueued = true;
                  // Removal, stop() and a handover pause all end a run between two sends.
                  const live = (): boolean =>
                    !this.syncPaused &&
                    this.clients.get(session.userId)?.client === client;
                  resending = resending
                    .then(async () => {
                      resendQueued = false;
                      if (!reconnected && Date.now() < resendPausedUntil)
                        return;
                      const stopped = await resendWaitingEchoes(client, live);
                      resendPausedUntil = stopped
                        ? Date.now() + RESEND_PAUSE_MS
                        : 0;
                    })
                    .catch((error: unknown) => {
                      console.warn(
                        "Couldn't resend the messages that failed offline.",
                        error,
                      );
                    });
                }
                // The SDK keeps retrying a failed sync, which is how a lifted lock is noticed.
                if (this.clients.get(session.userId)?.client !== client) {
                  // Not registered yet: the next retry reports the lock again.
                } else if (isAccountLocked(data?.error)) {
                  setListed(this._locked, session.userId, true);
                } else if (isServerSync(state, data)) {
                  setListed(this._locked, session.userId, false);
                }
                latestSyncState = state;
                latestServerSynced ||=
                  isServerSync(state, data) && slidingStart.isListCovered();
                latestRoomsPrepared ||=
                  state === SyncState.Prepared || state === SyncState.Syncing;
                // A PREPARED that is not a server sync is the cache's replay.
                latestCatchingUp =
                  !isServerSync(state, data) &&
                  (latestCatchingUp || state === SyncState.Prepared);
                slidingStart.recordSync(state, data, isServerSync(state, data));
                repairEncryption(state);
                invalidate();
              };
              client.on(ClientEvent.Sync, onSync);
              return () => client.off(ClientEvent.Sync, onSync);
            },
            reconcile: ({ publish }) =>
              defer(() => {
                publish(() => {
                  syncState.set(latestSyncState);
                  serverSynced.set(latestServerSynced);
                  roomsPrepared.set(latestRoomsPrepared);
                  catchingUp.set(latestCatchingUp);
                });
                return of(void 0);
              }),
            reset: () => {
              syncState.set(null);
              serverSynced.set(false);
              roomsPrepared.set(false);
              catchingUp.set(false);
            },
            resources: () => ({
              listenerCount:
                MATRIX_SYNC_PROJECTION_BASELINE.listenerCountPerLiveAccount,
              retainedBytes: retainedSyncProjectionBytes(
                syncState(),
                latestSyncState,
              ),
            }),
          });
          created!.on(HttpApiEvent.SessionLoggedOut, onLoggedOut);
          created!.on(RoomEvent.LocalEchoUpdated, onLocalEchoUpdated);
          const stopHistoryRequests = passOnRequestsInHistory(created!);
          const stopNonMessages = trackEncryptedNonMessages(created!);
          const stopMembershipRepair = repairStaleMembership(created!);
          const stopKeepingEchoes = keepEchoesOverResets(created!);
          // Until now it only ends the native machine-lost listener, if there is one.
          const stopMachineLost = stopClientTrackers;
          stopClientTrackers = () => {
            stopMachineLost();
            stopHistoryRequests();
            stopNonMessages();
            stopMembershipRepair();
            stopKeepingEchoes();
          };
        }),
        // A fresh SlidingSync per start: stop() removes its listeners, so one cannot restart.
        switchMap(() => {
          if (this.flags.slidingSync()) {
            return slidingStart.start(
              created!,
              session.userId,
              this._slidingSyncLost().includes(session.userId),
            );
          }
          // Nothing reads the snapshot while the switch is off, and it would be stale later.
          void deleteSnapshotDatabase(session.userId);
          return of(null);
        }),
        switchMap((sliding) =>
          from(
            // Lazy members: a first sync carries only the members its events name; a room
            // loads the rest when it is opened, observed in settings or upgraded.
            created!.startClient({
              initialSyncLimit: 20,
              threadSupport: true,
              lazyLoadMembers: true,
              ...(sliding && { slidingSync: sliding }),
            }),
          ).pipe(
            catchError((error: unknown) => {
              const failure = expectedClientStartFailure(error);
              return failure
                ? throwError(() => new MatrixClientStartupError(failure, error))
                : throwError(() => error);
            }),
            map(() => sliding),
          ),
        ),
        map((sliding) => {
          if (!syncProjection) {
            throw new Error(
              `Matrix Runtime started without a sync projection: ${session.userId}`,
            );
          }
          const started: AccountClient = {
            userId: session.userId,
            client: created!,
            cryptoPrefix: session.cryptoPrefix,
            cryptoStoreEncrypted:
              session.cryptoStoreKeyed === true || nativeCrypto,
            deviceId: session.deviceId,
            nativeDevice: nativeCrypto ? session.deviceId : undefined,
            pushTag: pushTag(session),
            slidingSync: sliding,
            syncStore: store,
            snapshotStore: slidingStart.snapshotStore,
            syncStart: slidingStart.syncStart,
            stopSnapshotWrites: () => slidingStart.stopSnapshotWrites(),
            syncState,
            waitingCount,
            onLocalEchoUpdated,
            stopClientTrackers,
            serverSynced,
            roomsPrepared,
            catchingUp,
            markCatchingUp: () => {
              latestCatchingUp = true;
              catchingUp.set(true);
            },
            syncProjection,
            onLoggedOut,
            holder,
          };
          account = started;
          this.clients.set(session.userId, started);
          // Sliding sync follows pauseSync/suspendSync: stopped for a handover, paused in the background.
          if (sliding) {
            if (this.syncPaused) sliding.stop();
            else if (this.syncSuspended) sliding.pause();
          } else if (this.syncPaused || this.syncSuspended) {
            pauseClientSync(created!);
          }
          // A logout recorded for a replaced client must not end this one; a token that is
          // still dead reports itself again.
          const held = this.logoutHolds.get(session.userId);
          if (held) {
            held.died = null;
          }
          this._accountIds.set([...this.clients.keys()]);
          this.liveClients.next(session.userId);
          this.publishCorsOrigins();
          this.setSlidingSyncLost(session.userId, serverDropped);
          // A successful (re-)start means re-auth restored the account.
          const signedInAgain = this._softLoggedOut().includes(session.userId);
          this.clearSoftLoggedOut(session.userId);
          if (signedInAgain) {
            const held = this.logoutHolds.get(session.userId);
            for (const notify of [...(held?.signedInAgain ?? [])]) {
              notify();
            }
          }
          return started;
        }),
        switchMap((started) =>
          this.projections
            .waitFor({
              kind: 'exact-account',
              accountId: started.userId,
            })
            .pipe(map(() => started)),
        ),
        // Covers error, completion and unsubscription; the error still propagates.
        finalize(() => {
          if (!consumed()) {
            rollback();
          }
        }),
      );
    });
  }

  /**
   * The key a keyed store opens with, or null for a store created without one. A keyed
   * store is never opened without its key. A missing key fails as `crypto-store-key-lost`:
   * only a sign-in as a new device (a new store and key) recovers the account here. A key
   * that cannot be reached right now (a locked keyring) fails as
   * `secure-storage-unavailable`, to be retried, so an outage never replaces the store.
   */
  private async storeKey(session: MatrixSession): Promise<Uint8Array | null> {
    if (!session.cryptoStoreKeyed || !session.cryptoPrefix) {
      return null;
    }
    const read = await this.storeKeys
      .read(session.cryptoPrefix)
      .catch(() => ({ kind: 'unavailable' }) as const);
    if (read.kind === 'present') {
      return read.key;
    }
    throw read.kind === 'missing'
      ? new MatrixClientStartupError(
          'crypto-store-key-lost',
          new Error('The crypto store key is missing on this device.'),
        )
      : new MatrixClientStartupError(
          'secure-storage-unavailable',
          new Error('Secure storage is unavailable right now.'),
        );
  }

  /**
   * Open the account's Rust crypto store, with its store key when it has one. A store
   * created without a key is opened without one: the crypto WASM refuses to open an
   * existing unencrypted store with a key and cannot encrypt it in place.
   */
  private initializeCrypto(
    client: MatrixClient,
    cryptoDatabasePrefix: string | undefined,
    storageKey: Uint8Array | null,
  ): Promise<void> {
    const result = this.cryptoInitializationQueue.then(async () => {
      await client.initRustCrypto({
        cryptoDatabasePrefix,
        ...(storageKey ? { storageKey } : {}),
      });
      withholdFromUnsignedDevices(client);
    });
    this.cryptoInitializationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Stop and drop every client (no store deletion), and forget the 4S keys. Resolves once
   * every snapshot store has written what it holds and closed.
   */
  private teardownAll(): Promise<void> {
    this.syncPaused = false;
    const snapshotsClosed: Promise<void>[] = [];
    for (const account of this.clients.values()) {
      account.syncProjection.release();
      account.client.off(HttpApiEvent.SessionLoggedOut, account.onLoggedOut);
      account.client.off(
        RoomEvent.LocalEchoUpdated,
        account.onLocalEchoUpdated,
      );
      account.stopClientTrackers();
      account.client.stopClient();
      account.holder.clear();
      this.closeStore(account.syncStore);
      account.stopSnapshotWrites();
      if (account.snapshotStore) {
        snapshotsClosed.push(closeSnapshot(account.snapshotStore));
      }
      // A start still in flight keeps its pair: it is not torn down here.
      this.oauth.forgetOAuthTokens(account.userId, account.client);
    }
    this.clients.clear();
    this._accountIds.set([]);
    this.publishCorsOrigins();
    this._activeUserId.set(null);
    this._softLoggedOut.set([]);
    this._reauthTargets.set([]);
    this._slidingSyncLost.set([]);
    this.logoutHolds.clear();
    return Promise.all(snapshotsClosed).then(() => undefined);
  }

  /**
   * Remove one account: stop it, drop it from the map, repoint active if it was
   * active, and either wipe (logout) or just close (switch-away) its stores. Resolves with
   * the native crypto store's deletion, which the rest of the wipe does not wait for.
   * `replacing` when a new start for the account follows at once.
   */
  private removeInternal(
    userId: string,
    wipe: boolean,
    replacing = false,
  ): ReturnType<typeof deleteNativeCryptoStore> {
    this.clearSoftLoggedOut(userId);
    setListed(this._locked, userId, false);
    if (!replacing) {
      // A restart does not lift a suspension, and nothing would report it again by itself.
      setListed(this._suspended, userId, false);
      this.setSlidingSyncLost(userId, false);
    }
    if (wipe) {
      this.logoutHolds.delete(userId);
    }
    const account = this.clients.get(userId);
    // Only the removed client's pair: a start in flight for this account keeps its own.
    this.oauth.forgetOAuthTokens(userId, account?.client ?? null);
    if (!account) {
      if (wipe) {
        // Must still wipe when there is nothing to stop (a soft-logged-out account, or one
        // whose background warm-up failed): the caller deletes the registry record moments
        // later, and that record is the only thing naming this account's crypto store.
        return this.wipeStoresByName(userId);
      }
      return Promise.resolve('deleted');
    }
    account.syncProjection.release();
    account.client.off(HttpApiEvent.SessionLoggedOut, account.onLoggedOut);
    account.client.off(RoomEvent.LocalEchoUpdated, account.onLocalEchoUpdated);
    account.stopClientTrackers();
    account.client.stopClient(); // clearStores must run with the client stopped
    account.holder.clear();
    account.stopSnapshotWrites();
    this.clients.delete(userId);
    this._accountIds.set([...this.clients.keys()]);
    this.publishCorsOrigins();
    if (this._activeUserId() === userId) {
      this._activeUserId.set(this.clients.keys().next().value ?? null);
    }
    if (wipe) {
      // Pass the account's OWN cryptoDatabasePrefix so the Rust store deleted is this
      // account's (`${prefix}::matrix-sdk-crypto`), not the SDK default: omitting it orphans
      // the real store and breaks a later fresh login with a device-id mismatch.
      // The crypto delete can block ~25s (the WASM store connection releases only on GC),
      // so it is a tracked BACKGROUND wipe; a re-add of the same account awaits it.
      // Best-effort: a failure still leaves the client removed.
      const store = account.syncStore;
      // A live account's store is native exactly where the host is: the other kind never starts.
      // Deleted alongside clearStores, which a blocked database can hold up indefinitely.
      const native = deleteNativeCryptoStore(account);
      // Its pending writes are moot: the database goes.
      account.snapshotStore?.close();
      const idb = globalThis.indexedDB;
      this.trackWipe(
        userId,
        Promise.all([
          account.client
            .clearStores({ cryptoDatabasePrefix: account.cryptoPrefix })
            .catch(() => undefined),
          native,
          // By name too: a store whose worker died continues in memory and clears only that.
          typeof idb === 'undefined'
            ? null
            : deleteDatabase(idb, syncStoreIndexedDbName(userId)),
          deleteSnapshotDatabase(userId),
        ]).finally(() => this.closeStore(store)),
      );
      return native;
    }
    this.closeStore(account.syncStore);
    if (account.snapshotStore) void closeSnapshot(account.snapshotStore);
    return Promise.resolve('deleted');
  }

  /**
   * Delete a NON-live account's IndexedDB by name: its sync store, plus the Rust crypto
   * pair derived from the registry record's `cryptoPrefix` (the same prefix the live path
   * hands `clearStores`). Without a record only the
   * sync-store name is known; the SDK-default crypto pair may belong to a migrated legacy
   * account, so it is left for the cold-start orphan sweep rather than guessed at.
   *
   * Best-effort and bounded (`deleteDatabase` settles even when a connection blocks it),
   * and tracked like the live wipe so a re-add awaits it.
   */
  private wipeStoresByName(
    userId: string,
  ): ReturnType<typeof deleteNativeCryptoStore> {
    const idb = globalThis.indexedDB;
    if (typeof idb === 'undefined') {
      return Promise.resolve('deleted');
    }
    const record = firstValueFrom(this.storage.record(userId));
    // Only one of the two exists: the native store, where crypto is native.
    const native = record.then(
      (found) => (found ? deleteNativeCryptoStore(found) : 'deleted'),
      () => 'deleted' as const,
    );
    const wipeDone = record
      .then(async (found) => {
        const names = [
          syncStoreIndexedDbName(userId),
          slidingSyncSnapshotDbName(userId),
        ];
        if (found) {
          await native;
          names.push(...rustCryptoStoreDbNames(found.cryptoPrefix));
        }
        await Promise.all(names.map((name) => deleteDatabase(idb, name)));
      })
      .catch(() => undefined);
    this.trackWipe(userId, wipeDone);
    return native;
  }

  /**
   * Track an in-flight store wipe, pruning the entry once it settles (unless a newer wipe
   * replaced it) so the map doesn't grow across logout/login cycles.
   */
  private trackWipe(userId: string, wipeDone: Promise<unknown>): void {
    this.wipes.set(userId, wipeDone);
    void wipeDone.finally(() => {
      if (this.wipes.get(userId) === wipeDone) {
        this.wipes.delete(userId);
      }
    });
  }

  /**
   * Handle a server-side session logout for one account (`M_UNKNOWN_TOKEN`). A **soft**
   * logout keeps the device and stores: the client stops without wiping and is marked
   * {@link softLoggedOut}, so re-authenticating (its registry entry and crypto-store prefix
   * are preserved) restores it. It is what the server reports with `soft_logout: true` and
   * every logout of an OAuth account, whose refusals carry no such flag. A **hard** logout
   * (a password account's device deleted server-side) wipes the account's stores and drops
   * its registry entry. Either way the
   * other accounts keep running and the active pointer moves to a survivor (or null).
   */
  private handleServerLogout(userId: string, err: MatrixError): void {
    if (!this.clients.has(userId)) {
      return; // already torn down
    }
    // A lock reports `soft_logout` too, but the session is still valid: keep everything.
    if (isAccountLocked(err)) {
      setListed(this._locked, userId, true);
      return;
    }
    const reportedSoft =
      (err.data as { soft_logout?: boolean } | undefined)?.soft_logout === true;
    // Read before removeInternal forgets the account's tracked tokens.
    const oauth = this.oauth.isOAuth(userId);
    // A token that dies during a lock is no proof the device is gone: keep the stores.
    const locked = this._locked().includes(userId);
    const held = reportedSoft ? undefined : this.logoutHolds.get(userId);
    if (held) {
      this.clients.get(userId)?.client.stopClient();
      held.died ??= err;
      for (const listener of [...held.listeners]) {
        listener();
      }
      return;
    }
    if (reportedSoft || oauth || locked) {
      // Keep the stores and registry entry for re-auth, but drop the dead token so a
      // restart's restore skips it instead of resurrecting a failing ghost account.
      this.removeInternal(userId, false);
      this.storage
        .invalidateToken(userId)
        .subscribe({ error: () => undefined });
      this.requireReauthentication(userId, true);
    } else {
      // The device is gone server-side: wipe locally and forget the account.
      this.removeInternal(userId, true);
      this.storage.remove(userId).subscribe({ error: () => undefined });
      this._endedByServer.next(userId);
    }
    // removeInternal repoints in memory by Map order, storage.remove by array order; without
    // this a restart could restore a different account than the UI shows.
    const active = this._activeUserId();
    if (active) {
      this.storage.setActive(active).subscribe({ error: () => undefined });
    }
  }

  private endRestart(userId: string): void {
    if (!this._restarting().has(userId)) return;
    const others = new Set(this._restarting());
    others.delete(userId);
    this._restarting.set(others);
    // A replacement that failed leaves the account not live.
    if (!this.clients.has(userId)) {
      this.setSlidingSyncLost(userId, false);
      setListed(this._suspended, userId, false);
    }
  }

  private setSlidingSyncLost(userId: string, lost: boolean): void {
    const listed = this._slidingSyncLost();
    if (listed.includes(userId) === lost) return;
    this._slidingSyncLost.set(
      lost ? [...listed, userId] : listed.filter((id) => id !== userId),
    );
  }

  /** Drop a user id from the soft-logged-out set (on re-auth or full removal). */
  private clearSoftLoggedOut(userId: string): void {
    if (this._softLoggedOut().includes(userId)) {
      this._softLoggedOut.set(
        this._softLoggedOut().filter((id) => id !== userId),
      );
      this._reauthTargets.set(
        this._reauthTargets().filter((id) => id !== userId),
      );
    }
  }

  /**
   * Build a persistent IndexedDB sync store scoped to the account, run in a worker where the
   * host allows one, or null when IndexedDB is unavailable (unit tests) so the SDK falls back
   * to its in-memory store.
   */
  private createSyncStore(userId: string): IndexedDBStore | null {
    if (typeof globalThis.indexedDB === 'undefined') {
      return null;
    }
    // Per-account database so accounts on one device don't share a cache.
    // The SDK prepends `matrix-js-sdk:` to this; anything deleting the database by name
    // must use syncStoreIndexedDbName.
    return syncStore(globalThis.indexedDB, syncStoreDbName(userId));
  }

  /**
   * Close a specific IndexedDB sync-store instance. Taken by value so a long-running
   * background wipe destroys the store it started for, never a newer one a re-login opens
   * while the wipe is pending.
   */
  private closeStore(store: IndexedDBStore | null): void {
    if (store) {
      void Promise.resolve()
        .then(() => store.destroy())
        .catch(() => undefined);
    }
  }
}

function startSlidingSync(slidingSync: SlidingSync): void {
  // Not awaited: a restart first waits for the paused loop to finish its last response.
  slidingSync.start().catch((error: unknown) => {
    console.warn("Couldn't restart sliding sync.", error);
  });
}

/** Counts both published and pending payloads without double-counting one shared value. */
function retainedSyncProjectionBytes(
  publishedState: SyncState | null,
  latestState: SyncState | null,
): number {
  const publishedBytes = retainedSyncStateBytes(publishedState);
  return latestState === publishedState
    ? publishedBytes
    : publishedBytes + retainedSyncStateBytes(latestState);
}

/** Deterministic payload bytes; runtime/engine object overhead remains profiler evidence. */
function setListed(
  list: WritableSignal<readonly string[]>,
  userId: string,
  listed: boolean,
): void {
  if (list().includes(userId) === listed) return;
  list.update((ids) =>
    listed ? [...ids, userId] : ids.filter((id) => id !== userId),
  );
}

function retainedSyncStateBytes(state: SyncState | null): number {
  return state === null ? 0 : state.length * 2;
}
