import {
  Injectable,
  InjectionToken,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  ClientEvent,
  EventType,
  MatrixEventEvent,
  RoomEvent,
  RoomStateEvent,
  type EventTimelineSet,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import { catchError, defer, from, map, of, type Observable } from 'rxjs';
import { coalesce } from '@trinity/data-access/matrix-client';
import { latestGuard } from '@trinity/util/ui';
import {
  isTransientMatrixError,
  liveRoomState,
  messagePreview,
  RoomEncryptionFlags,
} from '@trinity/util/matrix';
import { SPOILER_LABEL } from '@trinity/runtime/i18n';
import {
  checkShields,
  rowShieldFor,
  shieldChanges,
  shownContent,
} from './shields';
import { editTarget, redactionTarget } from './event-target';
import { requestRoomEvent } from './conversation-text-sender.service';
import type { ConversationKey } from './conversation-messages';
import type {
  ConversationPinOperation,
  ConversationPinOutcome,
  ConversationPinPolicy,
  ConversationPins,
  PinnedMessageView,
} from './conversation-pins';

type PinFetch =
  /** `at`: when reading it again failed, so it may be out of date. */
  | {
      readonly kind: 'loaded';
      readonly event: MatrixEvent;
      readonly at?: number;
    }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly at: number };

/** Minimum gap before a Timeline or Decrypted event retries a failed pin again. */
const AUTO_RETRY_MS = 30_000;

/** Pins read from room state; earlier ids are ignored so one event cannot fan out unbounded fetches. */
const MAX_PINS = 100;
const MAX_CONCURRENT_PIN_FETCHES = 4;

const unavailablePolicy: ConversationPinPolicy = {
  canMutate: () => false,
  authorize: () => ({
    kind: 'rejected',
    failure: 'conversation-unavailable',
  }),
};

export const CONVERSATION_PIN_POLICY =
  new InjectionToken<ConversationPinPolicy>(
    'conversation-runtime.room-administration-pin-policy',
    { providedIn: 'root', factory: () => unavailablePolicy },
  );

/** Package-internal exact-Conversation projection of authoritative pinned-room state. */
@Injectable()
export class ConversationPinsController implements ConversationPins {
  private readonly policy = inject(CONVERSATION_PIN_POLICY);
  private readonly spoiler = inject(SPOILER_LABEL);
  private readonly pinnedEventIds = signal<readonly string[]>([]);
  /** The room's `pinned` array exactly as read, so writes keep entries the display list drops. */
  private rawPinned: readonly unknown[] = [];
  private readonly pinnedMessages = signal<readonly PinnedMessageView[]>([]);
  private readonly mayMutate = signal(false);
  /** Pins fetched because the loaded timeline lacks them. */
  private fetched = new Map<string, PinFetch>();
  private loading = new Set<string>();
  /** Pins that changed while their request was on its way, so its answer may be too old. */
  private outdated = new Set<string>();
  /** Pins waiting for a free fetch slot; `loading` already holds them. */
  private queued: string[] = [];
  /** A slot frees when its request settles, even after a release or room switch. */
  private activeFetches = 0;
  /** Invalidated when the pin list or room changes, so in-flight fetches drop their results. */
  private readonly fetches = latestGuard();
  private fetchToken = this.fetches.next();
  private key: ConversationKey | null = null;
  private room: Room | null = null;
  private client: MatrixClient | null = null;
  private encryption = new RoomEncryptionFlags();

  readonly eventIds = this.pinnedEventIds.asReadonly();
  readonly messages = this.pinnedMessages.asReadonly();
  readonly canMutate = this.mayMutate.asReadonly();

  private readonly scheduleResolve = coalesce(() => this.resolvePinned());
  private readonly onStateEvent = (event: MatrixEvent): void => {
    if (
      event.getType() === EventType.RoomPinnedEvents ||
      event.getType() === EventType.RoomPowerLevels
    ) {
      this.readRoomState();
    }
  };
  private readonly onTimeline = (): void => {
    this.retryFailedPins(AUTO_RETRY_MS);
    this.scheduleResolve.schedule();
  };
  private readonly onDecrypted = (event: MatrixEvent): void => {
    if (event.getRoomId() === this.key?.roomId) {
      this.retryFailedPins(AUTO_RETRY_MS);
      this.scheduleResolve.schedule();
    }
  };

  // Not `RoomEvent.Timeline`: the SDK files a deletion or an edit of a message the room does
  // not hold in no timeline, and applies it to no copy fetched apart from one.
  private readonly onEvent = (event: MatrixEvent): void => {
    if (event.getRoomId() !== this.key?.roomId) return;
    const redacted = redactionTarget(event);
    const isEdit = redacted === undefined;
    const changed = redacted ?? editTarget(event);
    if (!changed) return;
    for (const id of this.pinnedEventIds()) {
      const pin = this.fetched.get(id);
      const copy = pin?.kind === 'loaded' ? pin.event : null;
      // Any member can send an edit that names the message; only its sender's counts.
      if (isEdit && copy && copy.getSender() !== event.getSender()) continue;
      if (id === changed || copy?.replacingEvent()?.getId() === changed) {
        this.fetchAgain(id);
        this.fetched.delete(id);
        this.scheduleResolve.schedule();
      }
    }
  };
  /** A deletion or an edit in the gap a replaced live timeline leaves is never reported. */
  private readonly onReset = (
    _room: Room | undefined,
    timelineSet: EventTimelineSet,
  ): void => {
    if (timelineSet !== this.room?.getUnfilteredTimelineSet()) return;
    for (const id of this.pinnedEventIds()) this.fetchAgain(id);
  };

  constructor() {
    effect(() => {
      shieldChanges();
      untracked(() => {
        if (this.room) this.scheduleResolve.schedule();
      });
    });
  }

  attach(key: ConversationKey, client: MatrixClient): void {
    if (
      this.client === client &&
      this.key?.accountId === key.accountId &&
      this.key.roomId === key.roomId
    ) {
      return;
    }
    this.release();
    const room = client.getRoom(key.roomId);
    if (!room || client.getUserId() !== key.accountId) return;
    this.key = Object.freeze({ ...key });
    this.room = room;
    this.client = client;
    this.encryption = new RoomEncryptionFlags();
    void this.encryption
      .refresh(client.getCrypto?.(), room.roomId)
      .then((encrypted) => {
        if (encrypted && this.room === room) this.scheduleResolve.schedule();
      });
    room.on(RoomStateEvent.Events, this.onStateEvent);
    room.on(RoomEvent.Timeline, this.onTimeline);
    room.on(RoomEvent.TimelineReset, this.onReset);
    client.on(MatrixEventEvent.Decrypted, this.onDecrypted);
    client.on(ClientEvent.Event, this.onEvent);
    try {
      this.readRoomState();
    } catch (error) {
      this.release();
      throw error;
    }
  }

  resources(): { listenerCount: number; retainedBytes: number } {
    return {
      listenerCount: (this.room ? 3 : 0) + (this.client ? 2 : 0),
      retainedBytes:
        this.pinnedEventIds().length * 8 + this.pinnedMessages().length * 8,
    };
  }

  release(): void {
    this.room?.off(RoomStateEvent.Events, this.onStateEvent);
    this.room?.off(RoomEvent.Timeline, this.onTimeline);
    this.room?.off(RoomEvent.TimelineReset, this.onReset);
    this.client?.off(MatrixEventEvent.Decrypted, this.onDecrypted);
    this.client?.off(ClientEvent.Event, this.onEvent);
    this.scheduleResolve.cancel();
    this.fetchToken = this.fetches.next();
    this.fetched = new Map();
    this.loading = new Set();
    this.outdated = new Set();
    this.queued = [];
    this.key = null;
    this.room = null;
    this.client = null;
    this.rawPinned = [];
    this.pinnedEventIds.set([]);
    this.pinnedMessages.set([]);
    this.mayMutate.set(false);
  }

  /** Re-fetch pins whose fetch failed; `missing` pins stay final. */
  retryFailed(): void {
    this.retryFailedPins(0);
  }

  /**
   * Re-fetch pins whose request failed at least `minAgeMs` ago. The entry stays
   * until the re-fetch resolves, so the row never flickers back to loading.
   */
  private retryFailedPins(minAgeMs: number): void {
    const now = Date.now();
    for (const [id, f] of this.fetched) {
      if (
        f.kind !== 'missing' &&
        f.at !== undefined &&
        !this.loading.has(id) &&
        now - f.at >= minAgeMs
      ) {
        this.fetchPinned(id);
      }
    }
  }

  isPinned(eventId: string): boolean {
    return this.rawPinned.includes(eventId);
  }

  pin(eventId: string): Observable<ConversationPinOutcome> {
    return defer(() => {
      if (!this.key || !this.client || !this.room) {
        return of(this.rejected('pin', 'conversation-unavailable', false));
      }
      if (this.isPinned(eventId)) return of(this.applied('pin'));
      return this.write('pin', eventId, [...this.rawPinned, eventId]);
    });
  }

  unpin(eventId: string): Observable<ConversationPinOutcome> {
    return defer(() => {
      if (!this.key || !this.client || !this.room) {
        return of(this.rejected('unpin', 'conversation-unavailable', false));
      }
      if (!this.isPinned(eventId)) return of(this.applied('unpin'));
      return this.write(
        'unpin',
        eventId,
        this.rawPinned.filter((id) => id !== eventId),
      );
    });
  }

  private write(
    operation: ConversationPinOperation,
    eventId: string,
    pinned: readonly unknown[],
  ): Observable<ConversationPinOutcome> {
    const key = this.key;
    const client = this.client;
    const room = this.room;
    if (!key || !client || !room) {
      return of(this.rejected(operation, 'conversation-unavailable', false));
    }
    const decision = this.policy.authorize(key, operation, eventId);
    if (decision.kind === 'rejected') {
      return of(this.rejected(operation, decision.failure, false));
    }
    return from(
      client.sendStateEvent(
        room.roomId,
        EventType.RoomPinnedEvents,
        // Every entry of the room's list, non-strings included, is written back as read on
        // purpose; the cast only satisfies the SDK's `string[]` type.
        { pinned: [...pinned] as string[] },
        '',
      ),
    ).pipe(
      map(() => {
        this.readRoomState();
        return this.applied(operation);
      }),
      catchError((error: unknown) =>
        of(
          this.rejected(
            operation,
            'request-rejected',
            isTransientMatrixError(error),
          ),
        ),
      ),
    );
  }

  private readRoomState(): void {
    const key = this.key;
    const room = this.room;
    if (!key || !room) return;
    const state = liveRoomState(room);
    const raw = state
      ?.getStateEvents(EventType.RoomPinnedEvents, '')
      ?.getContent<{ pinned?: unknown }>().pinned;
    this.rawPinned = Array.isArray(raw) ? [...raw] : [];
    // Clients append, so the newest pins are the last ones.
    const pinned = this.rawPinned
      .filter((id): id is string => typeof id === 'string')
      .slice(-MAX_PINS);
    const current = this.pinnedEventIds();
    if (
      pinned.length !== current.length ||
      pinned.some((id, i) => id !== current[i])
    ) {
      this.fetchToken = this.fetches.next();
      this.fetched = new Map();
      this.loading = new Set();
      this.outdated = new Set();
      this.queued = [];
    } else {
      this.retryFailedPins(0);
    }
    this.pinnedEventIds.set(Object.freeze([...pinned]));
    this.mayMutate.set(this.policy.canMutate(key));
    this.resolvePinned();
  }

  private resolvePinned(): void {
    const room = this.room;
    if (!room) {
      this.pinnedMessages.set([]);
      return;
    }
    const views: PinnedMessageView[] = [];
    const rowShield = rowShieldFor(room, this.encryption.isEncrypted(room));
    const shown: MatrixEvent[] = [];
    for (const id of this.pinnedEventIds()) {
      let event = room.findEventById(id);
      if (!event && !this.fetched.has(id)) {
        if (!this.loading.has(id)) this.fetchPinned(id);
        views.push(this.placeholder(id, 'loading'));
        continue;
      }
      if (!event) {
        const fetched = this.fetched.get(id);
        if (fetched?.kind !== 'loaded') {
          views.push(
            this.placeholder(
              id,
              fetched?.kind === 'failed' ? 'failed' : 'unavailable',
            ),
          );
          continue;
        }
        event = fetched.event;
      }
      // No row shows a state event's text, so a pin must not either.
      if (event.isRedacted() || event.isState()) continue;
      shown.push(event);
      const sender = event.getSender() ?? '';
      views.push(
        Object.freeze({
          id,
          status: 'loaded' as const,
          sender,
          senderName: room.getMember(sender)?.name ?? sender,
          senderAvatarMxc: room.getMember(sender)?.getMxcAvatarUrl() ?? null,
          // The pin's shield marks doubtful text, so the text itself stays readable.
          body: messagePreview(event, shownContent(event), this.spoiler),
          ts: event.getTs(),
          shield: rowShield(event),
        }),
      );
    }
    this.pinnedMessages.set(Object.freeze(views));
    if (this.client) void checkShields(this.client, shown);
  }

  private placeholder(
    id: string,
    status: 'loading' | 'unavailable' | 'failed',
  ): PinnedMessageView {
    return Object.freeze({
      id,
      status,
      sender: '',
      senderName: '',
      senderAvatarMxc: null,
      body: '',
      ts: 0,
      shield: null,
    });
  }

  /** Replaces what was fetched, or is on its way, of a message that may have changed since. */
  private fetchAgain(id: string): void {
    if (this.loading.has(id)) this.outdated.add(id);
    else if (this.fetched.has(id)) this.fetchPinned(id);
  }

  /** Fetch (and decrypt) a pin the loaded timeline lacks; one request per pin list. */
  private fetchPinned(id: string): void {
    const client = this.client;
    const roomId = this.key?.roomId;
    if (!client || !roomId) return;
    this.loading.add(id);
    if (this.activeFetches >= MAX_CONCURRENT_PIN_FETCHES) {
      this.queued.push(id);
      return;
    }
    this.runFetch(client, roomId, id);
  }

  private runFetch(client: MatrixClient, roomId: string, id: string): void {
    const token = this.fetchToken;
    this.activeFetches++;
    void (async () => {
      let result: PinFetch;
      try {
        const event = await requestRoomEvent(client, roomId, id);
        // An edit shows only once its shield is known; until then the text before it would.
        if (event) await checkShields(client, [event]);
        result = event ? { kind: 'loaded', event } : { kind: 'missing' };
      } catch (error) {
        // The server's "no" (not found / not allowed) is final; anything else is a failure
        // that the next invalidation retries.
        const status = (error as { httpStatus?: number } | null)?.httpStatus;
        result =
          status === 404 || status === 403
            ? { kind: 'missing' }
            : { kind: 'failed', at: Date.now() };
      }
      this.activeFetches--;
      const next = this.queued.shift();
      const { client: current, key } = this;
      if (next !== undefined && current && key) {
        this.runFetch(current, key.roomId, next);
      }
      if (!this.fetches.isCurrent(token)) return;
      this.loading.delete(id);
      if (this.outdated.delete(id)) {
        this.fetchPinned(id);
        return;
      }
      const known = this.fetched.get(id);
      // Nothing says it changed: a reported deletion or edit has dropped it from `fetched`.
      if (result.kind === 'failed' && known?.kind === 'loaded') {
        result = { ...known, at: result.at };
      }
      this.fetched.set(id, result);
      this.scheduleResolve.schedule();
    })();
  }

  private applied(operation: ConversationPinOperation): ConversationPinOutcome {
    return { kind: 'applied', operation };
  }

  private rejected(
    operation: ConversationPinOperation,
    failure: Extract<ConversationPinOutcome, { kind: 'rejected' }>['failure'],
    retryable: boolean,
  ): ConversationPinOutcome {
    return { kind: 'rejected', operation, failure, retryable };
  }
}
