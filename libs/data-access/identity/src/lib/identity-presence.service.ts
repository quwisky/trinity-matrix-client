import { Injectable, Signal, computed, inject, signal } from '@angular/core';
import {
  EMPTY,
  Observable,
  Subscription,
  catchError,
  defer,
  map,
  retry,
  switchMap,
  tap,
  throwError,
  timer,
} from 'rxjs';
import { PreferenceStoreService } from '@trinity/runtime/preferences';
import { ProjectionRuntime } from '@trinity/runtime/projection';
import {
  describeMatrixRequestFailure,
  type PresenceState,
  toPresenceState,
} from '@trinity/util/matrix';
import {
  IDENTITY_MATRIX_EVENTS,
  IdentityMatrixPort,
  type IdentityMatrixClient,
  type IdentitySdkUser,
} from '@trinity/data-access/matrix-client';
import {
  identityNotReady,
  recoverIdentityOperation,
} from './identity-operation-error';
import {
  OWN_PRESENCE_CHOICE_EVENT,
  type OwnPresenceChoice,
  ownPresenceChoiceContent,
  parseOwnPresenceChoice,
} from './own-presence-choice';
import { OWN_PRESENCE_PREFERENCE } from './own-presence.preference';

export interface PresenceDetails {
  readonly state: PresenceState;
  readonly statusMessage: string;
  /** Epoch ms of the user's last activity, or null when the server did not say. */
  readonly lastActiveAt: number | null;
  readonly currentlyActive: boolean;
}

function samePresenceDetails(
  a: PresenceDetails | null,
  b: PresenceDetails | null,
): boolean {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.state === b.state &&
      a.statusMessage === b.statusMessage &&
      a.lastActiveAt === b.lastActiveAt &&
      a.currentlyActive === b.currentlyActive)
  );
}

/**
 * The status message in the user's last presence event. Not `presenceStatusMsg`: the SDK only
 * overwrites that when an event carries a message, so a cleared one would linger.
 */
function reportedStatusMessage(user: IdentitySdkUser): string {
  const message = user.events?.presence?.getContent().status_msg;
  return typeof message === 'string' ? message : '';
}

/** The account's choice event as text, to tell whether it changed since a write. */
function choiceEventJson(client: IdentityMatrixClient): string | undefined {
  return JSON.stringify(
    client.getAccountData(OWN_PRESENCE_CHOICE_EVENT as never)?.getContent(),
  );
}

/** Longest a rate-limited presence write waits for its turn before it fails. */
const MAX_PRESENCE_WAIT_MS = 15_000;

/** Projects authoritative Matrix presence; unavailable or unseen status remains unknown. */
@Injectable({ providedIn: 'root' })
export class IdentityPresenceService {
  private readonly matrix = inject(IdentityMatrixPort);
  private readonly runtime = inject(ProjectionRuntime);
  private readonly preferences = inject(PreferenceStoreService);
  private readonly available = signal(false);
  /** Whether presence is known at all; false while it is loading or the server has it off. */
  readonly presenceAvailable = this.available.asReadonly();
  private readonly failed = signal(false);
  /** Presence is known not to work: its projection failed, as opposed to still loading. */
  readonly presenceFailed = this.failed.asReadonly();
  private readonly views = new Map<string, Signal<PresenceState | null>>();

  /** One writable signal per tracked user id, updated in place as presence changes. */
  private readonly states = new Map<
    string,
    ReturnType<typeof signal<PresenceState | null>>
  >();

  private readonly detailViews = new Map<
    string,
    Signal<PresenceDetails | null>
  >();
  private readonly details = new Map<
    string,
    ReturnType<typeof signal<PresenceDetails | null>>
  >();

  /**
   * Bumps whenever any user's presence may have changed. Read it beside
   * {@link peekDetails} to follow a whole roster without a signal per user.
   */
  private readonly _revision = signal(0);
  readonly revision = this._revision.asReadonly();

  // The signed-in user's own presence and status message. The state is the one they chose,
  // shared by their devices through account data: servers report the highest state among
  // devices, so a report cannot say what was chosen. The message is the server's latest
  // report, else the chosen one. Every read of the signed-in user's presence uses these.
  private readonly _myPresence = signal<PresenceState>('online');
  readonly myPresence = this._myPresence.asReadonly();
  private readonly _myStatusMessage = signal('');
  readonly myStatusMessage = this._myStatusMessage.asReadonly();
  /** When this client last wrote its own presence; older server reports don't undo it. */
  private ownWrittenAt = 0;
  /**
   * A status set here, shown until the account's choice event changes: its write is still
   * on the way, or failed and the status stays local to this device.
   */
  private heldChoice: {
    readonly choice: OwnPresenceChoice;
    readonly eventAtWrite: string | undefined;
  } | null = null;
  /** The choice event as last seen, and when it was seen to change; null before a first look. */
  private seenChoice: {
    readonly event: string | undefined;
    readonly changedAt: number;
  } | null = null;
  /** The state each client's syncs carry, to leave them alone when nothing changed. */
  private readonly syncedPresence = new WeakMap<
    IdentityMatrixClient,
    PresenceState
  >();
  private readonly copyCheckedClients = new WeakSet<IdentityMatrixClient>();
  /** Each client's newest user write; an older one waiting out a rate limit gives way to it. */
  private readonly latestOwnWrite = new WeakMap<IdentityMatrixClient, object>();
  private savedCopy = Subscription.EMPTY;
  private readonly onSync = (): void => {
    const client = this.projection.client();
    if (client) this.copySavedPresence(client);
  };

  /**
   * Reactive presence for a user; unknown while the projection is unavailable. Safe to call
   * from a template — the returned signal is cached per user id and reused on later calls.
   */
  presenceFor(userId: string): Signal<PresenceState | null> {
    let view = this.views.get(userId);
    if (!view) {
      const state = signal<PresenceState | null>(null);
      this.states.set(userId, state);
      view = computed(() => {
        if (!this.available()) return null;
        return userId === this.matrix.activeAccountId()
          ? this._myPresence()
          : state();
      });
      this.views.set(userId, view);
      // Schedule outside the computed read context: invalidation publishes Projection Runtime signals.
      if (this.available()) queueMicrotask(() => this.projection.schedule());
    }
    return view;
  }

  /** Presence state, status message and last-active time for a user; null while unknown. */
  presenceDetailsFor(userId: string): Signal<PresenceDetails | null> {
    let view = this.detailViews.get(userId);
    if (!view) {
      const details = signal<PresenceDetails | null>(null);
      this.details.set(userId, details);
      view = computed(() => {
        if (!this.available()) return null;
        const current = details();
        return current && userId === this.matrix.activeAccountId()
          ? {
              ...current,
              state: this._myPresence(),
              statusMessage: this._myStatusMessage(),
            }
          : current;
      });
      this.detailViews.set(userId, view);
      if (this.available()) queueMicrotask(() => this.projection.schedule());
    }
    return view;
  }

  /**
   * A user's presence right now, or null while it is unknown (presence off, or nothing
   * reported for them yet). Caches nothing, so a 5,000-member roster leaves no per-user
   * state behind; read {@link revision} in the same reactive context to recompute it.
   */
  peekDetails(userId: string): PresenceDetails | null {
    if (!this.available() || !this.matrix.isAvailable()) return null;
    return this.currentDetails(userId, this.matrix.active().client);
  }

  /** Coalesce SDK invalidations so read failures are observed by Projection Runtime. */
  private readonly projection = this.matrix.project({
    id: 'identity.presence',
    events: [
      IDENTITY_MATRIX_EVENTS.presence,
      IDENTITY_MATRIX_EVENTS.accountData,
    ],
    bind: (client) => {
      client.on(IDENTITY_MATRIX_EVENTS.sync, this.onSync);
      this.copySavedPresence(client);
    },
    unbind: (client) => client.off(IDENTITY_MATRIX_EVENTS.sync, this.onSync),
    // Re-seed tracked users: a re-login brings a fresh client whose users may differ.
    rebuild: (client) => {
      this.applyOwnChoice(client);
      for (const [userId, state] of this.states) {
        state.set(this.currentPresence(userId, client));
      }
      for (const [userId, details] of this.details) {
        const next = this.currentDetails(userId, client);
        // Keep the existing object when nothing changed so unrelated events don't re-render consumers.
        if (!samePresenceDetails(details(), next)) details.set(next);
      }
      this._revision.update((n) => n + 1);
    },
    reset: () => {
      for (const state of this.states.values()) {
        state.set(null);
      }
      for (const details of this.details.values()) {
        details.set(null);
      }
      this._myPresence.set('online');
      this._myStatusMessage.set('');
      this.ownWrittenAt = 0;
      this.heldChoice = null;
      this.seenChoice = null;
      this._revision.update((n) => n + 1);
    },
  });

  /** Cold presence projection retained by the named session lifetime. */
  runProjection(): Observable<void> {
    return new Observable((subscriber) => {
      const ownership = new Subscription();
      ownership.add(this.projection.run().subscribe(subscriber));
      ownership.add(
        this.runtime
          .observe('identity.presence', { kind: 'active-account' })
          .subscribe((state) => {
            this.available.set(state.condition === 'available');
            this.failed.set(state.condition === 'failed');
          }),
      );
      return () => {
        ownership.unsubscribe();
        this.available.set(false);
        this.failed.set(false);
      };
    });
  }

  /**
   * Seed {@link myPresence} / {@link myStatusMessage} from the account's chosen status, for
   * the presence-settings control to edit.
   */
  loadOwnPresence(): void {
    if (this.matrix.isAvailable()) {
      this.applyOwnChoice(this.matrix.active().client);
    }
  }

  /**
   * Publish the signed-in user's presence and optional status message. Cold — fires on
   * subscribe (see the actions pattern) — and updates {@link myPresence} /
   * {@link myStatusMessage} on success. Homeservers may disable or rate-limit presence,
   * in which case the call rejects and the caller surfaces it.
   */
  setOwnPresence(presence: PresenceState, statusMsg: string): Observable<void> {
    return defer(() => {
      // The user's choice wins: a copy still in flight must not send the old status after it.
      this.savedCopy.unsubscribe();
      return this.publishOwnPresence(presence, statusMsg, {});
    });
  }

  /** `userWrite` identifies a write the user asked for; the saved-status copy has none. */
  private publishOwnPresence(
    presence: PresenceState,
    statusMsg: string,
    userWrite?: object,
  ): Observable<void> {
    const trimmed = statusMsg.trim();
    return defer(() => {
      if (!this.matrix.isAvailable()) {
        throw identityNotReady('set-presence');
      }
      const { accountId, client } = this.matrix.active();
      if (userWrite) {
        this.latestOwnWrite.set(client, userWrite);
      }
      return defer(() =>
        client.setPresence({
          presence,
          status_msg: trimmed || undefined,
        }),
      ).pipe(
        // Synapse takes one presence write per ten seconds by default, and an availability
        // followed by a status message is two. The second waits the time the server names,
        // unless the user wrote again meanwhile: sent then, it would undo the newer choice.
        retry({
          count: 1,
          delay: (error: unknown) => {
            const wait =
              describeMatrixRequestFailure(error).diagnostic.retryAfterMs;
            return wait !== undefined && wait <= MAX_PRESENCE_WAIT_MS
              ? timer(wait).pipe(
                  tap(() => {
                    if (
                      userWrite &&
                      this.latestOwnWrite.get(client) !== userWrite
                    ) {
                      throw error;
                    }
                  }),
                )
              : throwError(() => error);
          },
        }),
        // Per the spec, a sync that omits set_presence marks the user online, undoing the choice.
        switchMap(() =>
          client.setSyncPresence(
            presence as Parameters<IdentityMatrixClient['setSyncPresence']>[0],
          ),
        ),
        tap(() => {
          // The command may finish after an Account switch: its remote write belongs to the
          // captured Account but must not publish into the new Active Account's state.
          this.syncedPresence.set(client, presence);
          if (this.matrix.activeAccountId() === accountId) {
            this._myPresence.set(presence);
            this._myStatusMessage.set(trimmed);
            this.ownWrittenAt = Date.now();
            this.heldChoice = {
              choice: { presence, statusMessage: trimmed },
              eventAtWrite: choiceEventJson(client),
            };
          }
        }),
        // Last, so a server that rejects presence leaves no choice other devices would show.
        // `setAccountDataRaw`: `setAccountData` also waits for the event to come back with a
        // sync, so a stalled sync would leave the command neither done nor failed. Retried
        // here, as that method does: a dropped write leaves the status on this device only.
        switchMap(() =>
          defer(() =>
            client.setAccountDataRaw(
              OWN_PRESENCE_CHOICE_EVENT as never,
              ownPresenceChoiceContent({
                presence,
                statusMessage: trimmed,
              }) as never,
            ),
          ).pipe(retry({ count: 2, delay: 1_000 })),
        ),
        map(() => undefined),
      );
    }).pipe(recoverIdentityOperation('set-presence'));
  }

  /**
   * Copy a status saved on this device by an earlier version into the account's choice.
   * Once per client and best effort, only when the account has no choice yet, and only after
   * the server has answered a sync: before that the choice may simply not have arrived, and
   * copying then would overwrite a newer choice made on another device. `PREPARED` is not
   * enough, the sync cache alone yields it.
   */
  private copySavedPresence(client: IdentityMatrixClient): void {
    const syncState: string | null = client.getSyncState();
    const accountId = client.getUserId();
    if (
      !accountId ||
      this.copyCheckedClients.has(client) ||
      syncState !== 'SYNCING'
    ) {
      return;
    }
    this.copyCheckedClients.add(client);
    if (client.getAccountData(OWN_PRESENCE_CHOICE_EVENT as never)) return;
    this.savedCopy = this.preferences
      .readSaved(OWN_PRESENCE_PREFERENCE, { kind: 'account', accountId })
      .pipe(
        switchMap((saved) =>
          saved &&
          this.ownWrittenAt === 0 &&
          this.matrix.activeAccountId() === accountId
            ? this.publishOwnPresence(saved.presence, saved.statusMessage)
            : EMPTY,
        ),
        catchError(() => EMPTY),
      )
      .subscribe();
  }

  /**
   * Show the account's chosen status and send its state with this client's syncs. Never
   * writes presence: a write without the message would clear one set on another device.
   */
  private applyOwnChoice(client: IdentityMatrixClient): void {
    const event = choiceEventJson(client);
    if (this.heldChoice?.eventAtWrite !== event) {
      this.heldChoice = null;
    }
    if (!this.seenChoice || this.seenChoice.event !== event) {
      // The first look is the starting point, not a change.
      this.seenChoice = {
        event,
        changedAt: this.seenChoice ? Date.now() : 0,
      };
    }
    const choice =
      this.heldChoice?.choice ??
      parseOwnPresenceChoice(
        client.getAccountData(OWN_PRESENCE_CHOICE_EVENT as never)?.getContent(),
      );
    this._myPresence.set(choice.presence);
    if ((this.syncedPresence.get(client) ?? 'online') !== choice.presence) {
      this.syncedPresence.set(client, choice.presence);
      void client.setSyncPresence(
        choice.presence as Parameters<
          IdentityMatrixClient['setSyncPresence']
        >[0],
      );
    }
    // The SDK seeds every user with `lastPresenceTs` 0, which is not a report, and a report
    // older than this client's own write or the choice's last change is stale.
    const user = client.getUser(client.getUserId() ?? '');
    this._myStatusMessage.set(
      user?.lastPresenceTs &&
        user.lastPresenceTs >
          Math.max(this.ownWrittenAt, this.seenChoice.changedAt)
        ? reportedStatusMessage(user)
        : choice.statusMessage,
    );
  }

  private currentDetails(
    userId: string,
    client: IdentityMatrixClient,
  ): PresenceDetails | null {
    const state = this.currentPresence(userId, client);
    const user = client.getUser(userId);
    // The SDK seeds every loaded member as offline with lastPresenceTs 0 and sets it only
    // when a presence event arrives; self stays known as online without one.
    const known = !!user?.lastPresenceTs || userId === client.getUserId();
    if (!state || !known) return null;
    return {
      state,
      statusMessage:
        userId === client.getUserId()
          ? this._myStatusMessage()
          : user
            ? reportedStatusMessage(user)
            : '',
      // Same anchor as the SDK's getLastActiveTs().
      lastActiveAt:
        user?.lastPresenceTs && user.lastActiveAgo != null
          ? user.lastPresenceTs - user.lastActiveAgo
          : null,
      currentlyActive: user?.currentlyActive ?? false,
    };
  }

  /**
   * This client's current presence for a user, or null when unknown. The signed-in user
   * reads {@link myPresence}: a homeserver often doesn't send you your own presence, so
   * `getUser(self)` would report the SDK's placeholder `offline` while the client is live.
   */
  private currentPresence(
    userId: string,
    projectedClient?: IdentityMatrixClient,
  ): PresenceState | null {
    if (!projectedClient && !this.matrix.isAvailable()) {
      return null;
    }
    const client = projectedClient ?? this.matrix.active().client;
    if (userId === client.getUserId()) {
      return this._myPresence();
    }
    const presence = client.getUser(userId)?.presence;
    return presence ? toPresenceState(presence) : null;
  }
}
