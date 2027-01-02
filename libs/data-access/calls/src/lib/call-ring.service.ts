import {
  Injectable,
  OnDestroy,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  callsNotify,
  isRoomEncrypted,
  roomCallMemberEvents,
} from '@trinity/util/matrix';
import {
  EventType,
  MatrixEventEvent,
  RoomEvent,
  RoomStateEvent,
  RoomStickyEventsEvent,
  type MatrixClient,
  type MatrixEvent,
} from 'matrix-js-sdk';
import type { MatrixCall } from 'matrix-js-sdk/lib/webrtc/call.js';
import type { Subscription } from 'rxjs';
import { callParticipants } from './call-intent';
import {
  DECLINE_EVENT_TYPE,
  RING_EVENT_TYPES,
  ringEnd,
  ringExpiry,
  ringVideo,
  type IncomingRing,
} from './call-ring';
import type { RawCallEvent } from './call-transport';
import { LegacyCall } from './legacy-call';
import { legacyRuntimeFor, startedLegacyRuntime } from './legacy-call-loader';
import type { LegacyCallRuntime } from './legacy-call-runtime';

const CALL_MEMBER_TYPE = 'org.matrix.msc3401.call.member';
const ENCRYPTED_TYPE = 'm.room.encrypted';
const PENDING_TTL_MS = 120_000;
const CALL_INVITE_TYPE = 'm.call.invite';
// The SDK's own invite lifetime, for an invite this service never saw.
const LEGACY_LIFETIME_MS = 60_000;

interface Binding {
  readonly client: MatrixClient;
  /** Undecrypted event ids and when they arrived. */
  readonly pending: Map<string, number>;
  /** Live call events by call id, invite first, while no runtime sees them. */
  readonly calls: Map<string, { at: number; events: MatrixEvent[] }>;
  incoming: Subscription | null;
  /** Stops waiting for the caller of a ring that arrived ahead of the caller's sticky membership. */
  stopWaiting: (() => void) | null;
  waitingRingId: string | null;
  readonly onTimeline: (
    event: MatrixEvent,
    room: unknown,
    toStart: boolean | undefined,
    removed: boolean,
    data: { liveEvent?: boolean },
  ) => void;
  readonly onDecrypted: (event: MatrixEvent) => void;
  readonly onState: (event: MatrixEvent) => void;
}

function raw(event: MatrixEvent): RawCallEvent {
  return {
    type: event.getType(),
    event_id: event.getId() ?? '',
    room_id: event.getRoomId() ?? '',
    sender: event.getSender() ?? '',
    origin_server_ts: event.getTs(),
    content: event.getContent(),
    state_key: event.getStateKey(),
  };
}

function guard<A extends unknown[]>(
  fn: (...args: A) => void,
): (...args: A) => void {
  return (...args) => {
    // Runs inside the SDK's emit loop; a throw must never disrupt it.
    try {
      fn(...args);
    } catch {
      /* a ring failure is non-fatal */
    }
  };
}

/** Rings for a call started in a direct chat, on any signed-in account, one prompt at a time. */
@Injectable({ providedIn: 'root' })
export class CallRingService implements OnDestroy {
  private readonly clients = inject(MatrixClientService);
  private readonly bindings = new Map<string, Binding>();
  private readonly ring = signal<IncomingRing | null>(null);
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unwatchSticky: (() => void) | null = null;

  /** A legacy ring ends with its call's ringing: a hangup, a timeout or an answer elsewhere. */
  readonly incomingRing = computed(() => {
    const ring = this.ring();
    return ring?.legacy && ring.legacy.state() !== 'ringing' ? null : ring;
  });

  constructor() {
    effect(() => {
      const ids = new Set(this.clients.accountIds());
      for (const id of [...this.bindings.keys()]) {
        const client = this.clients.clientFor(id);
        if (!ids.has(id) || client !== this.bindings.get(id)?.client) {
          this.unbind(id);
        }
      }
      for (const id of ids) {
        const client = this.clients.clientFor(id);
        if (client && !this.bindings.has(id)) this.bind(id, client);
      }
    });
  }

  ngOnDestroy(): void {
    for (const id of [...this.bindings.keys()]) this.unbind(id);
  }

  decline(): void {
    const ring = this.incomingRing();
    if (!ring) return;
    this.clear();
    if (ring.legacy) {
      ring.legacy.reject();
      return;
    }
    // SDK send methods are typed against its known event map.
    void this.clients
      .clientFor(ring.accountId)
      ?.sendEvent(
        ring.roomId,
        DECLINE_EVENT_TYPE as never,
        {
          'm.relates_to': { rel_type: 'm.reference', event_id: ring.id },
        } as never,
      )
      .catch(() => undefined);
  }

  dismiss(): void {
    this.clear();
  }

  private show(ring: IncomingRing, now: number): void {
    this.clear();
    this.ring.set(ring);
    this.timer = setTimeout(() => this.clear(), ring.expiresAt - now);
  }

  private clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.unwatchSticky?.();
    this.unwatchSticky = null;
    this.ring.set(null);
  }

  private bind(userId: string, client: MatrixClient): void {
    const pending = new Map<string, number>();
    const binding: Binding = {
      client,
      pending,
      calls: new Map(),
      incoming: null,
      stopWaiting: null,
      waitingRingId: null,
      onTimeline: guard((event, _room, _toStart, _removed, data) => {
        if (data?.liveEvent !== true) return;
        if (event.getType() === ENCRYPTED_TYPE) {
          const id = event.getId();
          const now = Date.now();
          for (const [old, at] of pending) {
            if (now - at > PENDING_TTL_MS) pending.delete(old);
          }
          if (id) pending.set(id, now);
          return;
        }
        if (event.isEncrypted()) this.consider(userId, client, event);
        else this.considerClear(userId, client, event);
      }),
      onDecrypted: guard((event) => {
        const id = event.getId();
        // Keys often arrive just after the event: a failure stays pending for the retry.
        if (!id || !pending.has(id) || event.isDecryptionFailure()) return;
        pending.delete(id);
        this.consider(userId, client, event, true);
      }),
      onState: guard((event) => this.onMemberState(userId, event)),
    };
    this.bindings.set(userId, binding);
    client.on(RoomEvent.Timeline, binding.onTimeline as never);
    client.on(MatrixEventEvent.Decrypted, binding.onDecrypted);
    client.on(RoomStateEvent.Events, binding.onState);
  }

  private unbind(userId: string): void {
    const binding = this.bindings.get(userId);
    if (!binding) return;
    binding.client.off(RoomEvent.Timeline, binding.onTimeline as never);
    binding.client.off(MatrixEventEvent.Decrypted, binding.onDecrypted);
    binding.client.off(RoomStateEvent.Events, binding.onState);
    binding.incoming?.unsubscribe();
    binding.stopWaiting?.();
    this.bindings.delete(userId);
    if (this.ring()?.accountId === userId) this.clear();
  }

  /**
   * Considers an event that arrived unencrypted, unless its room is encrypted: a homeserver can
   * put any member's name on such an event.
   */
  private considerClear(
    userId: string,
    client: MatrixClient,
    event: MatrixEvent,
  ): void {
    const type = event.getType();
    const room = client.getRoom(event.getRoomId());
    if (
      !room ||
      !(
        type.startsWith('m.call.') ||
        type === DECLINE_EVENT_TYPE ||
        RING_EVENT_TYPES.includes(type)
      )
    ) {
      return;
    }
    void isRoomEncrypted(room, client.getCrypto()).then(
      guard((encrypted) => {
        if (!encrypted && this.bindings.get(userId)?.client === client) {
          this.consider(userId, client, event);
        }
      }),
    );
  }

  private consider(
    userId: string,
    client: MatrixClient,
    event: MatrixEvent,
    decryptedLate = false,
  ): void {
    const type = event.getType();
    const sender = event.getSender() ?? '';
    const roomId = event.getRoomId() ?? '';
    const id = event.getId();
    if (!id || !roomId) return;
    if (type.startsWith('m.call.')) {
      this.considerLegacy(userId, client, event, decryptedLate);
      return;
    }
    if (type === DECLINE_EVENT_TYPE) {
      const target = (
        event.getContent()['m.relates_to'] as { event_id?: unknown } | undefined
      )?.event_id;
      const ring = this.ring();
      if (sender !== userId) return;
      // A declined ring must not show once its caller's membership arrives.
      const binding = this.bindings.get(userId);
      if (binding && binding.waitingRingId === target) binding.stopWaiting?.();
      if (ring && ring.id === target) this.clear();
      return;
    }
    if (!RING_EVENT_TYPES.includes(type) || sender === userId) return;
    if (this.ring()?.id === id) return;
    const now = Date.now();
    const expiresAt = ringExpiry(
      {
        eventId: id,
        roomId,
        sender,
        type,
        content: event.getContent(),
        originServerTs: event.getTs(),
      },
      now,
    );
    if (
      expiresAt === null ||
      !this.isDirect(client, roomId) ||
      !callsNotify(client.pushRules)
    ) {
      return;
    }
    const room = client.getRoom(roomId);
    const isLive = (who: string): boolean =>
      this.isInCall(client, roomId, who, now);
    if (isLive(userId)) return;
    // A ring replayed by a reload must not outlive the caller's call, so the caller must be in
    // it. A state membership is applied before the timeline events of its sync; a sticky one
    // enters the room's sticky events only after them, so the ring waits for it.
    if (!isLive(sender)) {
      this.awaitCaller(userId, client, event, expiresAt - now);
      return;
    }
    // An older ring still waiting for its caller would replace this one.
    this.bindings.get(userId)?.stopWaiting?.();
    this.show(
      {
        kind: 'rtc',
        id,
        roomId,
        accountId: userId,
        callerId: sender,
        callerName: room?.getMember(sender)?.name ?? sender,
        video: ringVideo(event.getContent()),
        expiresAt,
      },
      now,
    );
    // Sticky memberships change, and expire, without a state event; the client does not
    // re-emit a room's sticky updates.
    const onSticky = guard(() => {
      const at = Date.now();
      if (
        this.isInCall(client, roomId, userId, at) ||
        !this.isInCall(client, roomId, sender, at)
      ) {
        this.clear();
      }
    });
    room?.on(RoomStickyEventsEvent.Update, onSticky);
    this.unwatchSticky = () =>
      room?.off(RoomStickyEventsEvent.Update, onSticky);
  }

  /** Considers `ring` again on its room's next sticky update, unless the ring expires first. */
  private awaitCaller(
    userId: string,
    client: MatrixClient,
    ring: MatrixEvent,
    lifetimeMs: number,
  ): void {
    const binding = this.bindings.get(userId);
    const room = client.getRoom(ring.getRoomId());
    if (!binding || !room) return;
    binding.stopWaiting?.();
    const stop = (): void => {
      clearTimeout(timer);
      room.off(RoomStickyEventsEvent.Update, retry);
      binding.stopWaiting = null;
      binding.waitingRingId = null;
    };
    const retry = guard(() => {
      stop();
      this.consider(userId, client, ring);
    });
    const timer = setTimeout(stop, lifetimeMs);
    room.on(RoomStickyEventsEvent.Update, retry);
    binding.stopWaiting = stop;
    binding.waitingRingId = ring.getId() ?? null;
  }

  /** Loads the call runtime for an invite and hands it the events it missed while loading. */
  private considerLegacy(
    userId: string,
    client: MatrixClient,
    event: MatrixEvent,
    decryptedLate: boolean,
  ): void {
    const binding = this.bindings.get(userId);
    const callId = event.getContent()['call_id'];
    if (!binding || typeof callId !== 'string') return;
    const started = startedLegacyRuntime(client);
    const now = Date.now();
    for (const [old, { at }] of binding.calls) {
      if (now - at > PENDING_TTL_MS) binding.calls.delete(old);
    }
    const entry = binding.calls.get(callId);
    const at = entry?.at ?? now;
    const buffered = entry?.events ?? [];
    if (event.getType() !== CALL_INVITE_TYPE) {
      // Candidates can decrypt before their invite.
      if (!started) {
        binding.calls.set(callId, { at, events: [...buffered, event] });
      }
      return;
    }
    const roomId = event.getRoomId() ?? '';
    const lifetime = event.getContent()['lifetime'];
    if (
      event.getSender() === userId ||
      client.getRoom(roomId)?.getJoinedMemberCount() !== 2 ||
      typeof lifetime !== 'number'
    ) {
      return;
    }
    // Kept even when too old to ring: a started runtime reports its call all the same.
    binding.calls.set(callId, { at, events: [event, ...buffered] });
    if (ringEnd(now - event.getLocalAge(), lifetime, now) <= now) return;
    if (started) {
      this.listen(userId, binding, started);
      if (decryptedLate) this.feedLate(client, started, event, callId);
      return;
    }
    legacyRuntimeFor(client).then(
      (runtime) => {
        if (this.bindings.get(userId) !== binding) return;
        this.listen(userId, binding, runtime);
        runtime.feed(binding.calls.get(callId)?.events ?? []);
      },
      // shortcut: a runtime chunk that fails to load leaves the invite unrung; retry on the next invite.
      () => undefined,
    );
  }

  /** The handler skips an invite that was still encrypted when it evaluated its buffer. */
  private feedLate(
    client: MatrixClient,
    runtime: LegacyCallRuntime,
    event: MatrixEvent,
    callId: string,
  ): void {
    const handler = client.callEventHandler;
    if (!handler) return;
    // An evaluation in flight may still handle the invite; feeding it twice would clobber the call.
    void Promise.resolve(handler['eventBufferPromiseChain']).then(() => {
      if (
        !handler.calls.has(callId) &&
        !handler.callEventBuffer.includes(event)
      ) {
        runtime.feed([event]);
      }
    });
  }

  private listen(
    userId: string,
    binding: Binding,
    runtime: LegacyCallRuntime,
  ): void {
    binding.incoming ??= runtime.incoming.subscribe((call) =>
      this.ringLegacy(userId, binding, call),
    );
  }

  private ringLegacy(userId: string, binding: Binding, call: MatrixCall): void {
    const legacy = new LegacyCall(call);
    const caller = call.getOpponentMember();
    const room = binding.client.getRoom(call.roomId);
    if (
      legacy.state() !== 'ringing' ||
      !caller ||
      room?.getJoinedMemberCount() !== 2 ||
      !callsNotify(binding.client.pushRules)
    ) {
      return;
    }
    const first = binding.calls.get(call.callId)?.events[0];
    const invite = first?.getType() === CALL_INVITE_TYPE ? first : undefined;
    binding.calls.delete(call.callId);
    const lifetime = invite?.getContent()['lifetime'];
    const now = Date.now();
    // The invite's age, as the SDK counts it: the homeserver's clock may differ from this one.
    const expiresAt = ringEnd(
      now - (invite?.getLocalAge() ?? 0),
      typeof lifetime === 'number' ? lifetime : LEGACY_LIFETIME_MS,
      now,
    );
    if (expiresAt <= now) return;
    this.show(
      {
        kind: 'legacy',
        id: call.callId,
        roomId: call.roomId,
        accountId: userId,
        callerId: caller.userId,
        callerName: caller.name,
        video: legacy.video(),
        expiresAt,
        legacy,
      },
      now,
    );
  }

  private isInCall(
    client: MatrixClient,
    roomId: string,
    who: string,
    now: number,
  ): boolean {
    const room = client.getRoom(roomId);
    const members = room ? roomCallMemberEvents(room) : [];
    return (
      callParticipants(
        members.filter((m) => m.getSender() === who).map(raw),
        now,
      ).count > 0
    );
  }

  private isDirect(client: MatrixClient, roomId: string): boolean {
    const direct = client
      .getAccountData(EventType.Direct)
      ?.getContent<Record<string, unknown>>();
    return Object.values(direct ?? {}).some(
      (rooms) => Array.isArray(rooms) && rooms.includes(roomId),
    );
  }

  private onMemberState(userId: string, event: MatrixEvent): void {
    const ring = this.ring();
    if (
      !ring ||
      ring.accountId !== userId ||
      event.getType() !== CALL_MEMBER_TYPE ||
      event.getRoomId() !== ring.roomId
    ) {
      return;
    }
    const now = Date.now();
    const live = callParticipants([raw(event)], now).count > 0;
    const sender = event.getSender();
    if (sender === userId && live) {
      this.clear();
    } else if (sender === ring.callerId && !live) {
      // Another device of the caller may still be in the call.
      const client = this.bindings.get(userId)?.client;
      if (!client || !this.isInCall(client, ring.roomId, ring.callerId, now)) {
        this.clear();
      }
    }
  }
}
