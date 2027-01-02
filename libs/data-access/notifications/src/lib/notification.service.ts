import {
  DestroyRef,
  Injectable,
  effect,
  inject,
  untracked,
} from '@angular/core';
import {
  ClientEvent,
  EventType,
  MatrixEventEvent,
  RoomEvent,
  SyncState,
  type IRoomTimelineData,
  type MatrixClient,
  type MatrixEvent,
  type SyncStateData,
  type Room,
} from 'matrix-js-sdk';
import {
  MatrixClientService,
  isServerSync,
} from '@trinity/data-access/matrix-client';
import { HostLifecycleService, injectHostAppName } from '@trinity/runtime/host';
import { commonTranslator } from '@trinity/runtime/i18n';
import {
  RoomEncryptionFlags,
  callsNotify,
  spoilerLabelOf,
  validReplacement,
} from '@trinity/util/matrix';
import {
  LEGACY_NOTIFICATION_SOUND_EVENT,
  NOTIFICATION_SOUND_EVENT,
  NotificationSoundService,
} from './notification-sound.service';
import { copyLegacyAccountData } from './legacy-account-data';
import {
  Observable,
  Subscriber,
  Subscription,
  take,
  timeout,
  identity,
} from 'rxjs';
import {
  callNotice,
  directRoomIds,
  normalizeInvitation,
  normalizeNotificationEvent,
} from './matrix-notification-event.adapter';
import { textIsAuthentic } from './notification-authenticity';
import type { NotificationRuntimeEvent } from './notification-intent';
import { NotificationPolicy } from './notification-policy';
import { NotificationPresenterService } from './notification-presenter.service';
import { NOTIFICATION_TEXT } from './notification-text.port';
import { NOTIFICATION_VISIBILITY } from './notification-visibility.port';
import { PushService } from './push.service';
import type {
  CapabilityContext,
  CapabilityRecoveryOutcome,
} from '@trinity/runtime/projection';
import { NotificationPresentationHealthTracker } from './notification-presentation-health';
import { ReactionNotificationBatch } from './reaction-notification-batch';
import {
  LEGACY_REACTION_NOTIFICATION_EVENT,
  REACTION_NOTIFICATION_EVENT,
  ReactionNotificationSettingsService,
} from './reaction-notification-settings.service';
import { RoomNotificationsService } from './room-notifications.service';
import type {
  NotificationEvent,
  NotificationIntent,
  NotificationPolicyDecision,
  ReactionNotificationEvent,
} from './notification-intent';

/** One account's client plus its bound timeline / decrypted listeners. */
interface AccountNotifier {
  readonly userId: string;
  readonly client: MatrixClient;
  readonly onTimeline: (
    event: MatrixEvent,
    room: Room | undefined,
    toStartOfTimeline?: boolean,
    removed?: boolean,
    data?: IRoomTimelineData,
  ) => void;
  readonly onDecrypted: (event: MatrixEvent) => void;
  /** Every event the client receives; an invitation never reaches a timeline. */
  readonly onEvent: (event: MatrixEvent) => void;
  readonly onSync: (
    state: SyncState,
    prevState?: SyncState | null,
    data?: SyncStateData,
  ) => void;
  readonly reactions: ReactionNotificationBatch;
}

/** One account's account-data listener that copies retired names to current ones. */
interface LegacyAccountDataCopy {
  readonly client: MatrixClient;
  readonly onAccountData: () => void;
}

/**
 * Copy each retired account-data event to its current name when only the old one exists.
 * Runs inside the SDK's emit loop, so a throw must never escape.
 */
function copyRetiredAccountData(client: MatrixClient): void {
  try {
    copyLegacyAccountData(
      client as never,
      NOTIFICATION_SOUND_EVENT,
      LEGACY_NOTIFICATION_SOUND_EVENT,
    );
    copyLegacyAccountData(
      client as never,
      REACTION_NOTIFICATION_EVENT,
      LEGACY_REACTION_NOTIFICATION_EVENT,
    );
  } catch {
    /* the old value stays readable; the next account-data event retries */
  }
}

/**
 * Surfaces incoming messages as OS notifications for every signed-in account at once,
 * so listeners, push scoring and dedupe are keyed by account. That is also why this is
 * not a `projectFromClient` projection, which models one active client.
 *
 * On desktop the main process presents them: Electron renderer `Notification`s are
 * unreliably surfaced and attributed by the OS, notably on macOS.
 *
 * Only live events after the account's first sync with the homeserver (not the SDK's cache
 * replay) notify, from someone else, when the
 * user isn't viewing that room, and when push rules say `notify`. Opted-in reactions use
 * client-side ownership checks instead, but keep the master rule and room mutes.
 *
 * After more than two minutes without a completed sync, a message older than two minutes is
 * left to its unread badge. A sleep need not change the sync state, so the clock decides.
 *
 * In E2EE rooms the timeline emit carries ciphertext, so the preview would be generic and
 * push rules would miss mentions. Those events wait for `MatrixEventEvent.Decrypted` and
 * are rescored with `getPushActionsForEvent(event, true)`.
 */
@Injectable({ providedIn: 'root' })
export class NotificationService {
  private readonly matrix = inject(MatrixClientService);
  private readonly sound = inject(NotificationSoundService);
  private readonly reactionSettings = inject(
    ReactionNotificationSettingsService,
  );
  private readonly roomNotifications = inject(RoomNotificationsService);
  private readonly visibility = inject(NOTIFICATION_VISIBILITY);
  /** App lock's Notification text, composed by the application; absent means Show. */
  private readonly text = inject(NOTIFICATION_TEXT, { optional: true });
  private readonly appName = injectHostAppName();
  private readonly translate = commonTranslator();
  private readonly push = inject(PushService);
  private readonly lifecycle = inject(HostLifecycleService);
  private readonly policy = inject(NotificationPolicy);
  private readonly presenter = inject(NotificationPresenterService);
  private readonly destroyRef = inject(DestroyRef);

  private enabled = false;
  private presentationReady = false;
  private presentationPreparing = false;

  /** When the app last came back to the foreground. */
  private returnedAt = 0;

  private readonly notifiers = new Map<string, AccountNotifier>();

  /** Bound for every account whatever the notification permission or host support. */
  private readonly legacyCopies = new Map<string, LegacyAccountDataCopy>();

  private connection: Subscription | null = null;
  private presentationConnection = new Subscription();
  private runtimeSubscriber: Subscriber<NotificationRuntimeEvent> | null = null;
  private readonly health = new NotificationPresentationHealthTracker();

  /**
   * Live events only, so scrollback that later decrypts never notifies. Each with whether push
   * took it as it arrived; the page can be shown or hidden before it decrypts.
   */
  private readonly pendingDecryption = new Map<string, boolean>();

  private readonly notified = new Set<string>();

  private static readonly NOTIFIED_CAP = 500;

  /** Permanent UTDs stay pending for a later retry, so the set needs a cap. */
  private static readonly PENDING_DECRYPTION_CAP = 500;

  /**
   * Past the SDK's 110 s /sync abort, so a gap this long is nearly always a sleep or an outage.
   * A stall on an awake machine can reach it, but only messages stuck for over two minutes lose
   * their notification. After a shorter gap such a message is slow federation, which notifies.
   */
  private static readonly INTERRUPTION_MS = 2 * 60_000;

  constructor() {
    effect(() => {
      const accountIds = this.matrix.accountIds();
      // Reconciliation can emit a warning whose subscriber reads runtime state; tracking
      // those reads turns a rejected permission into a self-sustaining warning loop.
      untracked(() => this.reconcile(accountIds));
    });
    this.destroyRef.onDestroy(() => this.stop());
  }

  /**
   * Own notification delivery for one Application Runtime session; teardown releases it.
   * Cold and long-lived; only the application Workspace decides how to open or repair a
   * destination.
   */
  run(): Observable<NotificationRuntimeEvent> {
    return new Observable((subscriber) => {
      if (this.enabled || (this.connection && !this.connection.closed)) {
        subscriber.complete();
        return;
      }
      const connection = new Subscription();
      this.connection = connection;
      this.runtimeSubscriber = subscriber;
      this.enabled = true;
      this.health.start((event) => subscriber.next(event));
      connection.add(
        this.lifecycle.events.subscribe((event) => {
          if (event.kind === 'active') this.returnedAt = Date.now();
        }),
      );
      this.reconcile(this.matrix.accountIds());
      return () => this.stop(connection);
    });
  }

  private stop(owner = this.connection): void {
    if (owner !== this.connection) return;
    this.connection?.unsubscribe();
    this.connection = null;
    this.presentationConnection.unsubscribe();
    this.presentationConnection = new Subscription();
    this.runtimeSubscriber = null;
    this.enabled = false;
    this.presentationReady = false;
    this.presentationPreparing = false;
    this.health.reset();
    for (const notifier of this.notifiers.values()) {
      this.detach(notifier);
    }
    this.notifiers.clear();
    this.reconcileLegacyCopies([]);
    this.pendingDecryption.clear();
    this.notified.clear();
  }

  private reconcile(ids: readonly string[]): void {
    if (!this.enabled) {
      return;
    }
    // Before the presentation gate: the copy must not wait on notification permission.
    this.reconcileLegacyCopies(ids);
    if (ids.length === 0) {
      // Stay dormant rather than complete: the signed-out screen never asks for Web
      // permission, and a later login attaches without a page restarting a root capability.
      for (const notifier of this.notifiers.values()) this.detach(notifier);
      this.notifiers.clear();
      this.pendingDecryption.clear();
      this.notified.clear();
      this.releasePresentation();
      this.health.publish(
        'not-applicable',
        'notification-presentation-not-demanded',
        'acknowledged',
        false,
      );
      return;
    }
    if (!this.presentationReady) {
      this.preparePresentation();
      return;
    }
    const live = new Set(ids);
    for (const [userId, notifier] of this.notifiers) {
      if (!live.has(userId)) {
        this.detach(notifier);
        this.notifiers.delete(userId);
        this.forgetAccount(userId);
      }
    }
    for (const userId of ids) {
      const client = this.matrix.clientFor(userId);
      const held = this.notifiers.get(userId);
      if (held) {
        // Re-adding a signed-in account re-creates its client; keeping the old one strands
        // the listener on a stopped client.
        if (held.client === client) {
          continue;
        }
        this.detach(held);
        this.notifiers.delete(userId);
      }
      if (!client) {
        continue; // not fully started yet; a later accountIds tick re-checks it
      }
      const notifier = this.buildNotifier(userId, client);
      this.attach(notifier);
      this.notifiers.set(userId, notifier);
    }
  }

  private reconcileLegacyCopies(ids: readonly string[]): void {
    const live = new Set(ids);
    for (const [userId, copy] of this.legacyCopies) {
      if (live.has(userId) && this.matrix.clientFor(userId) === copy.client) {
        continue;
      }
      copy.client.off(ClientEvent.AccountData, copy.onAccountData);
      this.legacyCopies.delete(userId);
    }
    for (const userId of ids) {
      const client = this.matrix.clientFor(userId);
      if (!client || this.legacyCopies.has(userId)) continue;
      const onAccountData = (): void => copyRetiredAccountData(client);
      client.on(ClientEvent.AccountData, onAccountData);
      this.legacyCopies.set(userId, { client, onAccountData });
      // Account data may already be in the store (a restored session).
      onAccountData();
    }
  }

  private preparePresentation(userActivated = false): void {
    if (this.presentationPreparing || !this.connection) return;
    this.presentationPreparing = true;
    this.health.begin();
    const connection = this.connection;
    // A permission that was not granted leaves its activation listener behind.
    this.presentationConnection.unsubscribe();
    this.presentationConnection = new Subscription();
    connection.add(this.presentationConnection);
    this.presentationConnection.add(
      this.presenter
        .support()
        .pipe(take(1), timeout(10_000))
        .subscribe({
          next: (support) => {
            if (connection.closed) return;
            if (support.kind === 'unavailable') {
              this.presentationPreparing = false;
              const expected =
                support.reason === 'not-supported' ||
                support.reason === 'not-implemented';
              this.health.publish(
                expected ? 'not-applicable' : 'degraded',
                expected
                  ? 'notification-presentation-unsupported'
                  : 'notification-presentation-unavailable',
                expected ? 'acknowledged' : 'failed',
                true,
              );
              return;
            }
            this.presentationConnection.add(
              this.presenter.activated.subscribe({
                next: (destination) =>
                  this.runtimeSubscriber?.next({
                    kind: 'activated',
                    destination,
                  }),
                error: () => this.presentationOwnershipReleased(),
                complete: () => this.presentationOwnershipReleased(),
              }),
            );
            this.presentationConnection.add(
              this.presenter
                .requestPermission({ userActivated })
                // A prompt the person opened stays open until they answer it.
                .pipe(userActivated ? identity : timeout({ first: 10_000 }))
                .subscribe({
                  next: (outcome) => {
                    this.presentationPreparing = false;
                    if (connection.closed) return;
                    if (outcome.kind !== 'completed') {
                      const denied =
                        outcome.kind === 'rejected' &&
                        outcome.diagnostic.code ===
                          'notification-permission-denied';
                      const undecided =
                        outcome.kind === 'rejected' &&
                        outcome.diagnostic.code ===
                          'notification-permission-undecided';
                      const unsupported =
                        outcome.kind === 'unavailable' &&
                        (outcome.reason === 'not-supported' ||
                          outcome.reason === 'not-implemented');
                      this.health.publish(
                        denied
                          ? 'disabled'
                          : unsupported
                            ? 'not-applicable'
                            : 'degraded',
                        denied
                          ? 'notification-presentation-disabled'
                          : unsupported
                            ? 'notification-presentation-unsupported'
                            : undecided
                              ? 'notification-permission-undecided'
                              : 'notification-presentation-unavailable',
                        denied || unsupported ? 'acknowledged' : 'failed',
                        true,
                      );
                      return;
                    }
                    this.presentationReady = true;
                    this.health.publish(
                      'available',
                      'notification-presentation-ready',
                      'acknowledged',
                      true,
                    );
                    this.reconcile(this.matrix.accountIds());
                  },
                  error: () => {
                    this.presentationPreparing = false;
                    this.health.publish(
                      'degraded',
                      'notification-presentation-unavailable',
                      'failed',
                      true,
                    );
                  },
                }),
            );
          },
          error: () => {
            this.presentationPreparing = false;
            this.health.publish(
              'degraded',
              'notification-presentation-unavailable',
              'failed',
              false,
            );
          },
        }),
    );
  }

  private buildNotifier(userId: string, client: MatrixClient): AccountNotifier {
    // Only a sync with the homeserver opens the gate. The SDK's cache replay also emits
    // Prepared, and the catch-up batch after it would notify every missed message.
    let firstSyncCompleted = isServerSync(
      client.getSyncState(),
      client.getSyncStateData(),
    );
    let lastSyncAt = Date.now();
    // A poll held through a sleep can answer empty on waking; the batch after it is the catch-up.
    let catchingUp = false;
    const syncOverdue = (): boolean =>
      Date.now() - lastSyncAt > NotificationService.INTERRUPTION_MS;
    // In the first batch since the app came back, what was sent while it was away. The rules are
    // asked about the event as it arrived, still encrypted, because that is what the server
    // decided the push on: a mention only this device can read raised none.
    // shortcut: assumes the push arrived and was shown, so one that is lost, or arrives just after
    // the app is back in front, leaves only the unread badge; ask the native side which
    // notifications it showed if that is seen.
    const shownByPush = (event: MatrixEvent): boolean => {
      const age = event.getAge();
      return (
        lastSyncAt < this.returnedAt &&
        age !== undefined &&
        Date.now() - age < this.returnedAt &&
        this.push.backgroundDeliveryFor(userId) === 'push' &&
        client.getPushActionsForEvent(event)?.notify === true
      );
    };
    // A room counts as encrypted by its state OR by the crypto store. The store's answer is
    // async, so ask it once per room up front; a room first seen later is covered next sync.
    const encryption = new RoomEncryptionFlags();
    // Filled with the invitations already waiting: the server may send them again later.
    const invitedRooms = new Set(
      client
        .getRooms()
        .filter((room) => room.getMyMembership() === 'invite')
        .map(({ roomId }) => roomId),
    );
    const reactions = new ReactionNotificationBatch({
      accountId: userId,
      client,
      allowed: (room, senderId) =>
        this.reactionAllowed(userId, client, room, senderId),
      present: (event) => this.presentReaction(userId, client, event),
      roomEncrypted: (room) => encryption.isEncrypted(room),
      spoiler: spoilerLabelOf(this.translate),
    });
    const warmEncryption = (): void => {
      const crypto = client.getCrypto();
      for (const room of client.getRooms()) {
        void encryption.refresh(crypto, room.roomId);
      }
    };
    if (
      client.getSyncState() === SyncState.Prepared ||
      client.getSyncState() === SyncState.Syncing
    ) {
      warmEncryption();
    }
    return {
      userId,
      client,
      reactions,
      onSync: (state, _prev, data): void => {
        // Not on Prepared: Syncing follows at once and would clear a gap the first /sync ended.
        if (state === SyncState.Syncing) {
          catchingUp = syncOverdue();
          lastSyncAt = Date.now();
        }
        if (state === SyncState.Prepared || state === SyncState.Syncing) {
          firstSyncCompleted ||= isServerSync(state, data);
          warmEncryption();
        }
      },
      onTimeline: (event, room, _toStart, _removed, data): void => {
        // This runs inside the SDK's sync emit loop — a throw must never disrupt it.
        try {
          if (data?.liveEvent !== true) {
            return;
          }
          if (!firstSyncCompleted) {
            // matrix-js-sdk labels the first /sync batch as live while it is still
            // applying stored room state and history. PREPARED is emitted afterwards.
            return;
          }
          // Here, not on decryption: the sync has recovered by then. A missing `age` notifies,
          // because trusting the device clock instead could silence current messages.
          if (
            (catchingUp || syncOverdue()) &&
            (event.getAge() ?? 0) > NotificationService.INTERRUPTION_MS
          ) {
            return;
          }
          if (shownByPush(event)) return;
          if (this.isReaction(event) && room) {
            reactions.add(event, room);
            return;
          }
          if (this.isAwaitingDecryption(event)) {
            const id = event.getId();
            if (id) {
              this.pendingDecryption.set(
                this.key(userId, id),
                this.takenByPush(
                  userId,
                  client.getPushActionsForEvent(event)?.notify === true,
                ),
              );
              this.evictOldest(
                this.pendingDecryption,
                NotificationService.PENDING_DECRYPTION_CAP,
              );
            }
            return;
          }
          this.maybeNotify(userId, client, event, room, encryption);
        } catch {
          /* a notification failure is non-fatal */
        }
      },
      onEvent: (event): void => {
        try {
          if (
            event.getType() === EventType.RoomMember &&
            event.getStateKey() === userId
          ) {
            this.onOwnMembership(
              userId,
              client,
              event,
              invitedRooms,
              shownByPush(event),
            );
          }
        } catch {
          /* a notification failure is non-fatal */
        }
      },
      onDecrypted: (event): void => {
        // Also runs inside the SDK's emit loop — never let a throw escape.
        try {
          const id = event.getId();
          if (!id) {
            return;
          }
          const key = this.key(userId, id);
          const takenByPush = this.pendingDecryption.get(key);
          if (takenByPush === undefined) {
            return;
          }
          if (event.isDecryptionFailure()) {
            return; // keep it pending for a later retry
          }
          this.pendingDecryption.delete(key);
          const room = client.getRoom(event.getRoomId() ?? '') ?? undefined;
          if (this.isReaction(event) && room) {
            reactions.add(event, room);
            return;
          }
          this.maybeNotify(
            userId,
            client,
            event,
            room,
            encryption,
            takenByPush,
          );
        } catch {
          /* a notification failure is non-fatal */
        }
      },
    };
  }

  private attach(notifier: AccountNotifier): void {
    notifier.client.on(ClientEvent.Sync, notifier.onSync);
    notifier.client.on(RoomEvent.Timeline, notifier.onTimeline);
    notifier.client.on(MatrixEventEvent.Decrypted, notifier.onDecrypted);
    notifier.client.on(ClientEvent.Event, notifier.onEvent);
  }

  private detach(notifier: AccountNotifier): void {
    notifier.reactions.dispose();
    notifier.client.off(ClientEvent.Sync, notifier.onSync);
    notifier.client.off(RoomEvent.Timeline, notifier.onTimeline);
    notifier.client.off(MatrixEventEvent.Decrypted, notifier.onDecrypted);
    notifier.client.off(ClientEvent.Event, notifier.onEvent);
  }

  private forgetAccount(userId: string): void {
    const prefix = `${userId} `;
    for (const key of this.pendingDecryption.keys()) {
      if (key.startsWith(prefix)) {
        this.pendingDecryption.delete(key);
      }
    }
    for (const key of this.notified) {
      if (key.startsWith(prefix)) {
        this.notified.delete(key);
      }
    }
  }

  private isAwaitingDecryption(event: MatrixEvent): boolean {
    return event.isEncrypted?.() === true && event.getClearContent?.() == null;
  }

  private maybeNotify(
    userId: string,
    client: MatrixClient,
    event: MatrixEvent,
    room: Room | undefined,
    encryption: RoomEncryptionFlags,
    /** For an event that has just decrypted: whether push took its ciphertext. */
    takenEncrypted?: boolean,
  ): void {
    // A decrypt outlasting the deletion puts the deleted text back on the event.
    if (!room || event.isRedacted()) {
      return;
    }
    // The rule for calls matches only `m.call.invite`, so scoring these events never asks it.
    if (callNotice(event) !== null && !callsNotify(client.pushRules)) return;
    const normalized = normalizeNotificationEvent(
      userId,
      event,
      room,
      encryption.isEncrypted(room),
      this.translate,
      directRoomIds(client).has(room.roomId),
    );
    const key = this.key(userId, normalized.eventId);
    // Recalculated once decrypted: the rules score the cleartext, not a cached ciphertext result.
    const notify =
      client.getPushActionsForEvent(event, takenEncrypted !== undefined)
        ?.notify === true;
    const takenByPush = takenEncrypted ?? this.takenByPush(userId, notify);
    const decision = this.decide(
      userId,
      client,
      normalized,
      notify,
      takenByPush,
      this.notified.has(key),
    );
    if (decision.kind === 'suppress') return;
    this.notified.add(key);
    this.evictOldest(this.notified, NotificationService.NOTIFIED_CAP);
    const source = validReplacement(event) ?? event;
    if (
      normalized.body === null ||
      callNotice(event) !== null ||
      !source.isEncrypted()
    ) {
      this.presentIntent(decision.intent);
      return;
    }
    void textIsAuthentic(client, source)
      .catch(() => false)
      .then((authentic) => {
        // The message may be deleted, or the account gone, by the time crypto answers.
        if (
          event.isRedacted() ||
          this.notifiers.get(userId)?.client !== client
        ) {
          return;
        }
        const checked = this.decide(
          userId,
          client,
          authentic ? normalized : { ...normalized, body: null },
          notify,
          takenByPush,
        );
        if (checked.kind === 'present') this.presentIntent(checked.intent);
      })
      .catch(() => undefined); // a notification failure is non-fatal
  }

  /** Notifies of an invitation; any other membership of ours lets a later one notify again. */
  private onOwnMembership(
    userId: string,
    client: MatrixClient,
    event: MatrixEvent,
    invitedRooms: Set<string>,
    shownByPush: boolean,
  ): void {
    const roomId = event.getRoomId() ?? '';
    const room = client.getRoom(roomId);
    // The room, not the event: a catch-up can bring an invitation together with its answer.
    if (room?.getMyMembership() !== 'invite') {
      invitedRooms.delete(roomId);
      return;
    }
    if (event.getContent()['membership'] !== 'invite') return;
    const known = invitedRooms.has(roomId);
    invitedRooms.add(roomId);
    // Until the whole room list has arrived, an invitation may have been waiting for days.
    if (known || shownByPush || !this.matrix.serverSynced(userId)) return;
    if (client.isUserIgnored?.(event.getSender() ?? '') === true) return;
    const notify = client.getPushActionsForEvent(event)?.notify === true;
    const decision = this.decide(
      userId,
      client,
      normalizeInvitation(userId, event, room, this.translate),
      notify,
      this.takenByPush(userId, notify),
    );
    if (decision.kind === 'present') this.presentIntent(decision.intent);
  }

  /** Whether push presents what arrives now: the server pushed it, and the page is hidden. */
  private takenByPush(userId: string, notifiesAsArrived: boolean): boolean {
    return (
      notifiesAsArrived &&
      this.visibility.snapshot().hidden &&
      this.push.backgroundDeliveryFor(userId) === 'push'
    );
  }

  private decide(
    userId: string,
    client: MatrixClient,
    event: NotificationEvent,
    notify: boolean,
    takenByPush: boolean,
    duplicate = false,
  ): NotificationPolicyDecision {
    return this.policy.decide({
      event,
      viewerId: client.getUserId() ?? userId,
      rules: { notify, silent: !this.sound.isOn(userId) },
      visibility: this.visibility.snapshot(),
      takenByPush,
      duplicate,
      textMode: this.text?.mode() ?? 'show',
      appName: this.appName,
      translate: this.translate,
    });
  }

  private presentReaction(
    userId: string,
    client: MatrixClient,
    event: ReactionNotificationEvent,
  ): void {
    if (!this.reactionAllowed(userId, client, event.roomId, event.senderId)) {
      return;
    }
    // No push carries a reaction.
    const decision = this.decide(userId, client, event, true, false);
    if (decision.kind === 'suppress') return;
    this.presentIntent(decision.intent);
  }

  private presentIntent(intent: NotificationIntent): void {
    const subscription = this.presenter
      .present(intent)
      .pipe(take(1))
      .subscribe({
        next: (outcome) => {
          if (outcome.kind !== 'completed') {
            this.health.incident(
              'presentation-command',
              'notification-presentation-failed',
            );
          }
        },
        error: () =>
          this.health.incident(
            'presentation-command',
            'notification-presentation-failed',
          ),
      });
    this.connection?.add(subscription);
  }

  private isReaction(event: MatrixEvent): boolean {
    return event.getType?.() === EventType.Reaction;
  }

  private reactionAllowed(
    userId: string,
    client: MatrixClient,
    room: Room | string | undefined,
    senderId: string,
  ): boolean {
    return (
      this.enabled &&
      this.presentationReady &&
      this.matrix.clientFor(userId) === client &&
      this.reactionSettings.isOn(userId) &&
      this.reactionAllowedForRoom(client, senderId) &&
      (!room ||
        this.roomNotifications.modeFor(
          typeof room === 'string' ? room : room.roomId,
          userId,
        ) !== 'mute')
    );
  }

  private reactionAllowedForRoom(
    client: MatrixClient,
    senderId: string,
  ): boolean {
    if (senderId === client.getUserId()) return false;
    if (client.isUserIgnored?.(senderId) === true) return false;
    const master = client.pushRules?.global?.override?.find(
      (rule) => rule.rule_id === '.m.rule.master',
    );
    return master?.enabled !== true;
  }

  recoverPresentation(
    context: CapabilityContext,
    generation: number,
  ): Observable<CapabilityRecoveryOutcome> {
    return this.health.recover(context, generation, () => {
      this.releasePresentation();
      this.preparePresentation(true);
    });
  }

  private releasePresentation(): void {
    this.presentationConnection.unsubscribe();
    this.presentationConnection = new Subscription();
    this.presentationReady = false;
    this.presentationPreparing = false;
    for (const notifier of this.notifiers.values()) {
      this.detach(notifier);
    }
    this.notifiers.clear();
  }

  private presentationOwnershipReleased(): void {
    if (!this.enabled) return;
    this.releasePresentation();
    this.health.publish(
      'degraded',
      'notification-activation-ownership-released',
      'failed',
      false,
    );
  }

  private key(userId: string, eventId: string): string {
    return `${userId} ${eventId}`;
  }

  private evictOldest(
    entries: Set<string> | Map<string, boolean>,
    cap: number,
  ): void {
    if (entries.size <= cap) {
      return;
    }
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) {
      entries.delete(oldest);
    }
  }
}
