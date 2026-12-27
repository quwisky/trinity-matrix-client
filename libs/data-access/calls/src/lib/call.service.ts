import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { BackgroundActivityService } from '@trinity/runtime/host';
import type { MatrixClient } from 'matrix-js-sdk';
import {
  EMPTY,
  Observable,
  catchError,
  concat,
  defer,
  distinctUntilChanged,
  finalize,
  from,
  map,
  of,
  shareReplay,
  startWith,
  switchMap,
  timeout,
  timer,
} from 'rxjs';
import {
  callIntent,
  callParticipants,
  callWidgetUrl,
  formatCallElapsed,
  hasOngoingCall,
} from './call-intent';
import type { CallTransport } from './call-transport';
import type { CallSession, CallSessionState } from './call-runtime';
import { CALL_SESSION_HOST } from './call-session';
import { LegacyCall, type LegacyCallState } from './legacy-call';
import { legacyRuntimeFor, retainLegacyRuntimes } from './legacy-call-loader';
import { matrixCallTransport } from './matrix-call-transport';
import {
  callMemberChanges,
  isOwnDevice,
  ownMembershipLost,
} from './own-membership';

interface ActiveCallBase {
  /** New for every started call, so a view can give each call its own frame. */
  readonly id: number;
  readonly roomId: string;
  readonly roomName: string;
  readonly accountId: string;
  /** `ending`: hung up, and the hidden frame stays until Element Call has left the call. */
  readonly state: CallSessionState | 'ending';
  /** Epoch ms when the session first reached `joined`; `null` before. */
  readonly joinedAt: number | null;
}

/** An Element Call (`rtc`) call, or a legacy 1:1 `m.call.*` call. */
export type ActiveCall =
  | (ActiveCallBase & { readonly kind: 'rtc'; readonly widgetUrl: string })
  | (ActiveCallBase & {
      readonly kind: 'legacy';
      /** Null for a call that could not be created; its state is `failed`. */
      readonly legacy: LegacyCall | null;
    });

type CallBase = Pick<
  ActiveCallBase,
  'id' | 'roomId' | 'roomName' | 'accountId'
>;
type Call =
  | (CallBase & {
      readonly kind: 'rtc';
      readonly widgetUrl: string;
      readonly transport: CallTransport;
    })
  | (CallBase & {
      readonly kind: 'legacy';
      readonly legacy: LegacyCall | null;
    });

// A legacy call that ends is cleared after LEGACY_END_NOTICE_MS, so `ended` shows only until then.
const LEGACY_STATES: Record<LegacyCallState, CallSessionState> = {
  ringing: 'loading',
  connecting: 'loading',
  connected: 'joined',
  ended: 'ended',
  failed: 'failed',
};

const CALL_WIDGET_ID = 'trinity-call';
export const LEGACY_END_NOTICE_MS = 2500;
const MAX_TIMER_MS = 2 ** 31 - 1;

// Same budget as the widget bridge: the runtime chunk is small, so this only trips on a dead network.
export const CALL_RUNTIME_LOAD_TIMEOUT_MS = 20_000;

/** Owns the one call that may be active app-wide, and ends it when the account changes. */
@Injectable({ providedIn: 'root' })
export class CallService {
  private readonly clients = inject(MatrixClientService);
  private readonly host = inject(CALL_SESSION_HOST);
  /** The call the host is keeping alive, from its first join until it stops. */
  private hostedId: number | null = null;
  private readonly call = signal<Call | null>(null);
  private readonly session = signal<CallSession | null>(null);
  private readonly hungUp = new WeakSet<CallSession>();
  private readonly loadFailed = signal(false);
  private readonly ending = signal(false);
  private readonly joined = signal<{ id: number; at: number } | null>(null);
  /** A call started while the previous one was ending; it starts once that one has left. */
  private next: Call | null = null;
  /** Connects `next` once it is shown, so it has sound and controls. */
  private nextStart: (() => void) | null = null;
  private lastId = 0;
  private readonly availability = new WeakMap<
    MatrixClient,
    Observable<boolean>
  >();

  readonly activeCall = computed<ActiveCall | null>(() => {
    const call = this.call();
    if (!call) return null;
    const { id, roomId, roomName, accountId } = call;
    const joined = this.joined();
    const base = { id, roomId, roomName, accountId };
    const joinedAt = joined?.id === id ? joined.at : null;
    if (call.kind === 'legacy') {
      const state = call.legacy ? LEGACY_STATES[call.legacy.state()] : 'failed';
      return { ...base, kind: 'legacy', legacy: call.legacy, state, joinedAt };
    }
    const state = this.ending()
      ? 'ending'
      : this.loadFailed()
        ? 'failed'
        : (this.session()?.state() ?? 'loading');
    return { ...base, kind: 'rtc', widgetUrl: call.widgetUrl, state, joinedAt };
  });

  readonly inCall = computed(() => {
    const state = this.activeCall()?.state;
    return state === 'loading' || state === 'joined';
  });

  // Created once: an effect made per subscription would outlive it, tied to the service.
  private readonly joinedAt$ = toObservable(
    computed(() => this.activeCall()?.joinedAt ?? null),
  );
  private readonly activeCall$ = toObservable(this.activeCall);

  constructor() {
    const background = inject(BackgroundActivityService);
    effect(() => {
      const call = this.activeCall();
      if (call?.state === 'joined' && untracked(this.joined)?.id !== call.id) {
        this.joined.set({ id: call.id, at: Date.now() });
      }
    });
    // Element Call can leave the session (an unanswered ring ends) without a hangup or close action.
    this.activeCall$
      .pipe(
        map((active) =>
          active?.state === 'joined' ? untracked(this.call) : null,
        ),
        distinctUntilChanged(),
        switchMap((call) =>
          call?.kind === 'rtc'
            ? ownMembershipLost(call.transport).pipe(map(() => call))
            : EMPTY,
        ),
        takeUntilDestroyed(),
      )
      .subscribe((call) => {
        if (this.call() === call) this.end();
      });
    effect(() => {
      const call = this.activeCall();
      // A hosted call stays hosted through `ending`: Element Call is still leaving in the hidden
      // frame, and a frozen process or a torn-down audio session would cut that leave short.
      const hosted =
        call !== null &&
        (call.state === 'joined' ||
          ((call.state === 'loading' || call.state === 'ending') &&
            call.id === this.hostedId));
      background.set(this.inCall() || hosted);
      if (hosted && this.hostedId === null) {
        this.hostedId = call.id;
        // The call goes on without the host's help when it refuses.
        this.host.begin({ roomName: call.roomName }).catch(() => undefined);
      } else if (!hosted) {
        this.endHosting();
      }
    });
    inject(DestroyRef).onDestroy(() => {
      this.endHosting();
      background.set(false);
    });
    this.host.hangUpRequests
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.hangUp());
    effect(() => {
      const accountId = this.clients.activeUserId();
      const call = this.call();
      if (call && call.accountId !== accountId) this.end();
    });
    // The view says how the call ended (no answer, declined) for a moment before it goes.
    effect((onCleanup) => {
      const call = this.call();
      if (call?.kind !== 'legacy' || call.legacy?.state() !== 'ended') return;
      const timer = setTimeout(() => {
        if (this.call() === call) this.clear();
      }, LEGACY_END_NOTICE_MS);
      onCleanup(() => clearTimeout(timer));
    });
    effect(() =>
      retainLegacyRuntimes(
        this.clients.accountIds().map((id) => this.clients.clientFor(id)),
      ),
    );
    inject(DestroyRef).onDestroy(() => retainLegacyRuntimes([]));
  }

  start(
    roomId: string,
    options: {
      video: boolean;
      dm: boolean;
      theme: 'light' | 'dark';
      roomName: string;
    },
  ): void {
    const accountId = this.clients.activeUserId();
    const client = accountId ? this.clients.clientFor(accountId) : null;
    if (!accountId || !client) return;
    this.end();
    const transport = matrixCallTransport(client, roomId);
    // This device is in no call now: a membership of its own is one whose leave has yet to arrive.
    const others = transport
      .readCallMembers()
      .filter((event) => !isOwnDevice(event, transport));
    const ongoing = hasOngoingCall(others, Date.now());
    const widgetUrl = callWidgetUrl({
      appOrigin: location.origin,
      widgetId: CALL_WIDGET_ID,
      roomId,
      userId: transport.userId,
      deviceId: transport.deviceId,
      homeserverUrl: transport.homeserverUrl,
      intent: callIntent({ dm: options.dm, ongoing, video: options.video }),
      theme: options.theme,
    });
    this.open({
      kind: 'rtc',
      id: ++this.lastId,
      roomId,
      roomName: options.roomName,
      accountId,
      widgetUrl,
      transport,
    });
  }

  /** Place a legacy 1:1 call; it is the active call from the moment the SDK creates it. */
  startLegacy(
    roomId: string,
    options: { video: boolean; roomName: string },
  ): void {
    const accountId = this.clients.activeUserId();
    const client = accountId ? this.clients.clientFor(accountId) : null;
    if (!accountId || !client) return;
    this.end();
    const id = ++this.lastId;
    const base = {
      kind: 'legacy',
      id,
      roomId,
      roomName: options.roomName,
      accountId,
    } as const;
    // A newer call or an account switch came while the runtime loaded.
    const stale = () =>
      this.lastId !== id || this.clients.activeUserId() !== accountId;
    const failed = () => {
      if (!stale()) this.open({ ...base, legacy: null });
    };
    legacyRuntimeFor(client).then((runtime) => {
      if (stale()) return;
      let call: ReturnType<typeof runtime.create>;
      try {
        call = runtime.create(roomId);
      } catch {
        failed();
        return;
      }
      this.open(
        { ...base, legacy: new LegacyCall(call) },
        // A failure surfaces as the call's `failed` state; a throw has hung it up.
        () => runtime.place(call, options.video).catch(() => undefined),
      );
    }, failed);
  }

  /** Answer a ringing legacy call and make it the active call. */
  answerLegacy(
    call: LegacyCall,
    options: { video: boolean; roomName: string },
  ): void {
    const accountId = this.clients.activeUserId();
    if (!accountId) return;
    this.end();
    this.open(
      {
        kind: 'legacy',
        id: ++this.lastId,
        roomId: call.roomId,
        roomName: options.roomName,
        accountId,
        legacy: call,
      },
      () => call.answer(options.video),
    );
  }

  /** Time since the call was joined, ticking each second; empty until then. */
  elapsed(): Observable<string> {
    return this.joinedAt$.pipe(
      switchMap((at) =>
        at === null
          ? of('')
          : timer(0, 1000).pipe(map(() => formatCallElapsed(Date.now() - at))),
      ),
      distinctUntilChanged(),
    );
  }

  /** How many people are in the active call; 0 with none. */
  activeCallParticipants(): Observable<number> {
    return this.activeCall$.pipe(
      distinctUntilChanged((a, b) => a?.id === b?.id),
      switchMap((call) =>
        !call
          ? of(0)
          : call.kind === 'legacy'
            ? of(2)
            : this.participants(call.accountId, call.roomId),
      ),
    );
  }

  /** How many members are in `roomId`'s call, kept current as events arrive and memberships expire. */
  participants(accountId: string, roomId: string): Observable<number> {
    return defer(() => {
      const client = this.clients.clientFor(accountId);
      if (!client) return of(0);
      const transport = matrixCallTransport(client, roomId);
      const recount = (): Observable<number> =>
        defer(() => {
          const now = Date.now();
          const { count, nextExpiryMs } = callParticipants(
            transport.readCallMembers(),
            now,
          );
          // Expiry is inclusive, so recheck just after the boundary.
          return nextExpiryMs === null
            ? of(count)
            : concat(
                of(count),
                timer(
                  // setTimeout overflows past 2^31-1 ms and would fire at once.
                  Math.min(MAX_TIMER_MS, Math.max(0, nextExpiryMs - now + 1)),
                ).pipe(switchMap(recount)),
              );
        });
      return callMemberChanges(transport).pipe(
        startWith(null),
        switchMap(recount),
        distinctUntilChanged(),
      );
    });
  }

  /** `true` until the account's server reports no RTC transports; a failed lookup stays `true`. */
  callAvailable(accountId: string, roomId: string): Observable<boolean> {
    const client = this.clients.clientFor(accountId);
    if (!client) return of(true);
    let available$ = this.availability.get(client);
    if (!available$) {
      available$ = defer(() =>
        matrixCallTransport(client, roomId).advertisedRtcTransports(),
      ).pipe(
        map((transports) => transports?.length !== 0),
        catchError(() => of(true)),
        startWith(true),
        distinctUntilChanged(),
        shareReplay(1),
      );
      this.availability.set(client, available$);
    }
    return available$;
  }

  /**
   * Bind the call to `iframe`. Cold: subscribing lazy-loads the runtime and starts the
   * session; it completes when the call ends, and unsubscribing hangs up.
   */
  attach(iframe: HTMLIFrameElement): Observable<never> {
    return defer(() => {
      const call = this.call();
      if (call?.kind !== 'rtc' || this.session()) return EMPTY;
      // Unsubscribing before the chunk lands leaves no session to hang up, so end the call here.
      let settled = false;
      return from(import('./call-runtime')).pipe(
        timeout(CALL_RUNTIME_LOAD_TIMEOUT_MS),
        switchMap(({ startCallSession }) => {
          settled = true;
          return new Observable<never>((subscriber) => {
            // A newer call, an account switch or a second attach got here first.
            if (
              this.call() !== call ||
              this.session() ||
              this.clients.activeUserId() !== call.accountId
            ) {
              subscriber.complete();
              return;
            }
            let ended = false;
            const session = startCallSession(
              call.transport,
              call.widgetUrl,
              CALL_WIDGET_ID,
              iframe,
              () => {
                ended = true;
                // A late end from a replaced session must not clear the newer call.
                if (this.call() === call) this.settle(session);
                subscriber.complete();
              },
            );
            this.session.set(session);
            return () => {
              if (ended) return;
              this.hangUpOnce(session);
              if (this.call() !== call) return;
              // A call queued behind this one would otherwise keep ringing the other side.
              if (this.next?.kind === 'legacy') this.next.legacy?.hangUp();
              this.clear();
            };
          });
        }),
        catchError(() => {
          settled = true;
          if (this.call() === call) this.loadFailed.set(true);
          return EMPTY;
        }),
        finalize(() => {
          if (!settled && this.call() === call) this.end();
        }),
      );
    });
  }

  hangUp(): void {
    this.end();
  }

  /** Hang up, keeping a live session's frame until Element Call has left the call. */
  private end(): void {
    for (const call of [this.call(), this.next]) {
      if (call?.kind === 'legacy') call.legacy?.hangUp();
    }
    this.next = null;
    this.nextStart = null;
    const session = this.session();
    const state = session?.state();
    if (session && (state === 'loading' || state === 'joined')) {
      this.ending.set(true);
      this.hangUpOnce(session);
    } else {
      this.clear();
    }
  }

  /** The session finished: keep a failure on screen until closed, else start any queued call. */
  private settle(session: CallSession): void {
    if (!this.ending() && session.state() === 'failed') return;
    const next = this.next;
    const start = this.nextStart;
    this.clear();
    if (next) {
      this.call.set(next);
      start?.();
    }
  }

  private open(call: Call, start?: () => void): void {
    if (this.ending()) {
      this.next = call;
      this.nextStart = start ?? null;
      return;
    }
    this.call.set(call);
    start?.();
  }

  private endHosting(): void {
    if (this.hostedId === null) return;
    this.hostedId = null;
    this.host.end().catch(() => undefined);
  }

  private hangUpOnce(session: CallSession): void {
    if (this.hungUp.has(session)) return;
    this.hungUp.add(session);
    session.hangUp();
  }

  private clear(): void {
    this.call.set(null);
    this.session.set(null);
    this.loadFailed.set(false);
    this.ending.set(false);
    this.next = null;
    this.nextStart = null;
  }
}
