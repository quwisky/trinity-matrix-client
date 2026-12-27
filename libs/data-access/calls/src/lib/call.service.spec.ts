import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BackgroundActivityService } from '@trinity/runtime/host';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { EventEmitter } from 'events';
import { Observable, Subject, firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatrixCall } from 'matrix-js-sdk/lib/webrtc/call.js';
import type { CallSession, CallSessionState } from './call-runtime';
import { CALL_SESSION_HOST } from './call-session';
import {
  CALL_RUNTIME_LOAD_TIMEOUT_MS,
  CallService,
  LEGACY_END_NOTICE_MS,
  type ActiveCall,
} from './call.service';
import { LegacyCall } from './legacy-call';

const runtime = vi.hoisted(() => ({
  sessions: [] as {
    state: { (): CallSessionState; set(v: CallSessionState): void };
    hangUp: ReturnType<typeof vi.fn>;
    onEnded: () => void;
  }[],
  start: vi.fn(),
  members: [] as unknown[],
  sticky: [] as unknown[],
  stickyUpdates: new Set<() => void>(),
  callerUpdates: new Set<() => void>(),
  gate: null as Promise<void> | null,
  listeners: new Set<(event: unknown) => void>(),
  advertisedRtcTransports: vi.fn(),
  reads: 0,
}));

vi.mock('./call-runtime', async () => {
  if (runtime.gate) await runtime.gate;
  const { signal } = await import('@angular/core');
  runtime.start.mockImplementation((...args: unknown[]) => {
    const state = signal<CallSessionState>('loading');
    const session = {
      state,
      hangUp: vi.fn(),
      onEnded: args[4] as () => void,
    };
    runtime.sessions.push(session);
    return session as unknown as CallSession;
  });
  return { startCallSession: runtime.start };
});

const legacy = vi.hoisted(() => ({
  create: vi.fn(),
  place: vi.fn(),
  retain: vi.fn(),
  loadFails: false,
}));

vi.mock('./legacy-call-loader', () => ({
  legacyRuntimeFor: async () => {
    if (legacy.loadFails) throw new Error('chunk failed');
    return { create: legacy.create, place: legacy.place };
  },
  retainLegacyRuntimes: legacy.retain,
}));

/** Enough of the SDK's MatrixCall for `LegacyCall`. */
class FakeMatrixCall extends EventEmitter {
  state = 'invite_sent';
  readonly type = 'video';
  readonly hangup = vi.fn(() => this.drive('ended'));
  readonly answer = vi.fn(async () => this.drive('connecting'));
  readonly isMicrophoneMuted = () => false;
  readonly isLocalVideoMuted = () => false;

  constructor(readonly roomId: string) {
    super();
  }

  drive(state: string): void {
    this.state = state;
    this.emit('state', state);
  }
}

vi.mock('./matrix-call-transport', () => ({
  matrixCallTransport: (_client: unknown, roomId: string) => ({
    roomId,
    userId: '@me:hs',
    deviceId: 'DEV',
    homeserverUrl: 'https://hs',
    readCallMembers: () => {
      runtime.reads++;
      return [...runtime.members, ...runtime.sticky];
    },
    callerUpdates: () =>
      new Observable<void>((subscriber) => {
        const listener = () => subscriber.next();
        runtime.callerUpdates.add(listener);
        return () => runtime.callerUpdates.delete(listener);
      }),
    stickyUpdates: () =>
      new Observable<void>((subscriber) => {
        const listener = () => subscriber.next();
        runtime.stickyUpdates.add(listener);
        return () => runtime.stickyUpdates.delete(listener);
      }),
    roomEvents: () =>
      new Observable((subscriber) => {
        const listener = (event: unknown) => subscriber.next(event);
        runtime.listeners.add(listener);
        return () => runtime.listeners.delete(listener);
      }),
    advertisedRtcTransports: () => runtime.advertisedRtcTransports(),
  }),
}));

const widgetUrl = (call: ActiveCall | null): string =>
  call?.kind === 'rtc' ? call.widgetUrl : '';

/** The content of a membership in room state. */
const joinedAs = (device: string) => ({
  application: 'm.call',
  call_id: '',
  device_id: device,
  focus_active: { type: 'livekit' },
});

const ownState = (device: string) => ({
  type: 'org.matrix.msc3401.call.member',
  sender: '@me:hs',
  state_key: `_@me:hs_${device}_m.call`,
  origin_server_ts: Date.now(),
  content: joinedAs(device),
});

/** A sticky membership of the room's call, or the replacement a leaving device publishes. */
const stickyMember = (sender: string, device: string, leave = false) => ({
  type: 'm.rtc.member',
  sender,
  origin_server_ts: 0,
  content: {
    slot_id: 'm.call#ROOM',
    msc4354_sticky_key: device,
    ...(leave
      ? { member: { id: device, membership: 'leave' } }
      : {
          application: { type: 'm.call' },
          member: {
            user_id: sender,
            device_id: device,
            id: device,
            membership: 'join',
          },
          transports: { published: [], can_subscribe: [] },
        }),
  },
});
const updateSticky = (sticky: unknown[]): void => {
  runtime.sticky = sticky;
  runtime.stickyUpdates.forEach((listener) => listener());
};

describe('CallService', () => {
  const activeUserId = signal<string | null>('@me:hs');
  const hasClient = signal(true);
  const client = {};
  const iframe = document.createElement('iframe');

  beforeEach(() => {
    vi.resetModules();
    runtime.gate = null;
    runtime.sessions.length = 0;
    runtime.members = [];
    runtime.sticky = [];
    runtime.stickyUpdates.clear();
    runtime.callerUpdates.clear();
    runtime.listeners.clear();
    runtime.reads = 0;
    runtime.advertisedRtcTransports.mockReset();
    runtime.start.mockClear();
    legacy.create.mockReset();
    legacy.loadFails = false;
    legacy.create.mockImplementation(
      (roomId: string) => new FakeMatrixCall(roomId),
    );
    legacy.place.mockReset().mockResolvedValue(undefined);
    legacy.retain.mockClear();
    activeUserId.set('@me:hs');
    hasClient.set(true);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MatrixClientService,
          useValue: {
            activeUserId,
            accountIds: () => ['@me:hs'],
            clientFor: () => (hasClient() ? client : null),
          },
        },
      ],
    });
  });

  // The service's import began earlier on the same module promise, so its continuation has run.
  const loaded = async () => {
    await import('./call-runtime');
    await Promise.resolve();
  };

  const opts = {
    video: true,
    dm: false,
    theme: 'dark',
    roomName: 'General',
  } as const;

  it('starts a call in the loading state', () => {
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    const call = service.activeCall();
    expect(call).toMatchObject({
      roomId: '!r',
      roomName: 'General',
      accountId: '@me:hs',
      state: 'loading',
      joinedAt: null,
    });
    expect(new URL(widgetUrl(call)).searchParams.get('intent')).toBe(
      'start_call',
    );
  });

  it('joins an existing call when a live member event exists', () => {
    runtime.members = [
      {
        type: 'org.matrix.msc3401.call.member',
        origin_server_ts: Date.now(),
        content: joinedAs('B'),
      },
    ];
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    expect(
      new URL(widgetUrl(service.activeCall())).searchParams.get('intent'),
    ).toBe('join_existing');
  });

  it('joins an existing call when a live sticky member exists', () => {
    runtime.sticky = [stickyMember('@bob:hs', 'B')];
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    expect(
      new URL(widgetUrl(service.activeCall())).searchParams.get('intent'),
    ).toBe('join_existing');
  });

  it.each([
    ['in room state', { members: [ownState('DEV')], sticky: [] }],
    ['sticky', { members: [], sticky: [stickyMember('@me:hs', 'DEV')] }],
  ])(
    "starts a call when only this device's last membership is left, %s",
    (_, { members, sticky }) => {
      runtime.members = members;
      runtime.sticky = sticky;
      const service = TestBed.inject(CallService);
      service.start('!r', opts);
      expect(
        new URL(widgetUrl(service.activeCall())).searchParams.get('intent'),
      ).toBe('start_call');
    },
  );

  it("joins an existing call of this user's other device", () => {
    runtime.members = [ownState('DEV'), ownState('OTHER')];
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    expect(
      new URL(widgetUrl(service.activeCall())).searchParams.get('intent'),
    ).toBe('join_existing');
  });

  it('starts a call when the only sticky member has left', () => {
    runtime.sticky = [stickyMember('@bob:hs', 'B', true)];
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    expect(
      new URL(widgetUrl(service.activeCall())).searchParams.get('intent'),
    ).toBe('start_call');
  });

  it('does nothing without a client for the active account', () => {
    hasClient.set(false);
    const service = TestBed.inject(CallService);
    expect(() => service.start('!r', opts)).not.toThrow();
    expect(service.activeCall()).toBeNull();
  });

  it('gives each started call its own id, even in the same room', () => {
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    const first = service.activeCall()!.id;
    service.start('!r', opts);
    expect(service.activeCall()!.id).not.toBe(first);
  });

  it('keeps the id while the call state changes', async () => {
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    const id = service.activeCall()!.id;
    service.attach(iframe).subscribe();
    await loaded();
    runtime.sessions[0].state.set('joined');
    expect(service.activeCall()).toMatchObject({ id, state: 'joined' });
  });

  it('keeps the current call and its id when a start does nothing', () => {
    const service = TestBed.inject(CallService);
    service.start('!A', opts);
    const id = service.activeCall()!.id;
    hasClient.set(false);
    service.start('!B', opts);
    expect(service.activeCall()).toMatchObject({ id, roomId: '!A' });
  });

  it('hangs up the current call before starting another room', async () => {
    const service = TestBed.inject(CallService);
    service.start('!A', opts);
    service.attach(iframe).subscribe();
    await loaded();
    expect(runtime.sessions).toHaveLength(1);
    service.start('!B', opts);
    expect(runtime.sessions[0].hangUp).toHaveBeenCalled();
    // Element Call must leave before its frame goes, so the next call waits for it.
    expect(service.activeCall()).toMatchObject({
      roomId: '!A',
      state: 'ending',
    });
    runtime.sessions[0].onEnded();
    expect(service.activeCall()).toMatchObject({
      roomId: '!B',
      state: 'loading',
    });
    service.attach(iframe).subscribe();
    await loaded();
    expect(runtime.sessions).toHaveLength(2);
  });

  it('keeps the call ending until Element Call has left after a hang-up', async () => {
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    service.attach(iframe).subscribe();
    await loaded();
    const id = service.activeCall()!.id;
    runtime.sessions[0].state.set('joined');
    service.hangUp();
    expect(runtime.sessions[0].hangUp).toHaveBeenCalledTimes(1);
    expect(service.activeCall()).toMatchObject({ id, state: 'ending' });
    runtime.sessions[0].onEnded();
    expect(service.activeCall()).toBeNull();
  });

  it('starts another call at once when the previous one ends as it is hung up', async () => {
    const service = TestBed.inject(CallService);
    service.start('!A', opts);
    service.attach(iframe).subscribe();
    await loaded();
    const [session] = runtime.sessions;
    session.hangUp.mockImplementation(() => {
      session.state.set('ended');
      session.onEnded();
    });
    service.start('!B', opts);
    expect(service.activeCall()).toMatchObject({
      roomId: '!B',
      state: 'loading',
    });
    service.attach(iframe).subscribe();
    await loaded();
    expect(runtime.sessions).toHaveLength(2);
  });

  it('starts only the latest call queued behind an ending one', async () => {
    const service = TestBed.inject(CallService);
    service.start('!A', opts);
    service.attach(iframe).subscribe();
    await loaded();
    service.start('!B', opts);
    service.start('!C', opts);
    runtime.sessions[0].onEnded();
    expect(service.activeCall()?.roomId).toBe('!C');
  });

  it('clears at once a call hung up before its session started', () => {
    runtime.gate = new Promise<void>(() => undefined);
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    service.attach(iframe).subscribe();
    service.hangUp();
    expect(service.activeCall()).toBeNull();
  });

  it('keeps a failed call until the user closes it', async () => {
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    service.attach(iframe).subscribe();
    await loaded();
    runtime.sessions[0].state.set('failed');
    runtime.sessions[0].onEnded();
    expect(service.activeCall()?.state).toBe('failed');
    service.hangUp();
    expect(service.activeCall()).toBeNull();
  });

  it('binds the widget, mirrors session state and clears on end', async () => {
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    const done = firstValueFrom(service.attach(iframe), {
      defaultValue: null,
    });
    await loaded();
    expect(runtime.start).toHaveBeenCalledTimes(1);
    expect(runtime.start.mock.calls[0][1]).toBe(
      widgetUrl(service.activeCall()),
    );
    expect(runtime.start.mock.calls[0][2]).toBe('trinity-call');
    expect(runtime.start.mock.calls[0][3]).toBe(iframe);
    runtime.sessions[0].state.set('joined');
    expect(service.activeCall()?.state).toBe('joined');
    runtime.sessions[0].onEnded();
    await done;
    expect(service.activeCall()).toBeNull();
  });

  it.each([['@you:hs'], [null]])(
    'ends the call when the account changes to %s',
    async (next) => {
      const service = TestBed.inject(CallService);
      service.start('!r', opts);
      service.attach(iframe).subscribe();
      await loaded();
      expect(runtime.sessions).toHaveLength(1);
      activeUserId.set(next);
      TestBed.tick();
      expect(runtime.sessions[0].hangUp).toHaveBeenCalled();
      expect(service.activeCall()?.state).toBe('ending');
      runtime.sessions[0].onEnded();
      expect(service.activeCall()).toBeNull();
    },
  );

  it('starts one session for a second attach after the first bound', async () => {
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    service.attach(iframe).subscribe();
    await loaded();
    expect(runtime.sessions).toHaveLength(1);
    service.attach(iframe).subscribe();
    await loaded();
    expect(runtime.start).toHaveBeenCalledTimes(1);
  });

  it('starts one session for two concurrent attaches', async () => {
    let open!: () => void;
    runtime.gate = new Promise<void>((resolve) => (open = resolve));
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    service.attach(iframe).subscribe();
    service.attach(iframe).subscribe();
    open();
    await loaded();
    expect(runtime.start).toHaveBeenCalledTimes(1);
  });

  it('clears the call when the bound subscription is dropped', async () => {
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    const subscription = service.attach(iframe).subscribe();
    await loaded();
    subscription.unsubscribe();
    expect(runtime.sessions[0].hangUp).toHaveBeenCalledTimes(1);
    expect(service.activeCall()).toBeNull();
  });

  it('ends the call when attach is dropped before the chunk resolves', async () => {
    let open!: () => void;
    runtime.gate = new Promise<void>((resolve) => (open = resolve));
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    service.attach(iframe).subscribe().unsubscribe();
    expect(service.activeCall()).toBeNull();
    open();
    await loaded();
    expect(runtime.start).not.toHaveBeenCalled();
  });

  it('starts no session when the account changes while the chunk loads', async () => {
    let open!: () => void;
    runtime.gate = new Promise<void>((resolve) => (open = resolve));
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    service.attach(iframe).subscribe();
    activeUserId.set('@you:hs');
    open();
    await loaded();
    expect(runtime.start).not.toHaveBeenCalled();
  });

  it('fails the call when the runtime chunk times out', () => {
    vi.useFakeTimers();
    try {
      runtime.gate = new Promise<void>(() => undefined);
      const service = TestBed.inject(CallService);
      service.start('!r', opts);
      service.attach(iframe).subscribe();
      vi.advanceTimersByTime(CALL_RUNTIME_LOAD_TIMEOUT_MS);
      expect(service.activeCall()?.state).toBe('failed');
    } finally {
      vi.useRealTimers();
    }
  });

  // Leaving the rooms page during the ending still drops the frame (slice 1).
  it('sends one hang-up when ending then dropping the subscription', async () => {
    const service = TestBed.inject(CallService);
    service.start('!r', opts);
    const subscription = service.attach(iframe).subscribe();
    await loaded();
    expect(runtime.sessions).toHaveLength(1);
    service.hangUp();
    subscription.unsubscribe();
    expect(runtime.sessions[0].hangUp).toHaveBeenCalledTimes(1);
    expect(service.activeCall()).toBeNull();
  });

  describe('joinedAt', () => {
    afterEach(() => vi.useRealTimers());

    it('is set once the session joins and does not move afterwards', async () => {
      vi.useFakeTimers({ now: 10_000, toFake: ['Date'] });
      const service = TestBed.inject(CallService);
      service.start('!r', opts);
      service.attach(iframe).subscribe();
      await loaded();
      TestBed.tick();
      expect(service.activeCall()?.joinedAt).toBeNull();

      runtime.sessions[0].state.set('joined');
      TestBed.tick();
      expect(service.activeCall()?.joinedAt).toBe(10_000);

      vi.setSystemTime(20_000);
      TestBed.tick();
      expect(service.activeCall()?.joinedAt).toBe(10_000);
    });

    it('starts over for the next call', async () => {
      vi.useFakeTimers({ now: 10_000, toFake: ['Date'] });
      const service = TestBed.inject(CallService);
      service.start('!r', opts);
      service.attach(iframe).subscribe();
      await loaded();
      runtime.sessions[0].state.set('joined');
      TestBed.tick();
      service.start('!r', opts);
      runtime.sessions[0].onEnded();
      TestBed.tick();
      expect(service.activeCall()).toMatchObject({
        state: 'loading',
        joinedAt: null,
      });
    });
  });

  describe('when Element Call leaves without telling the widget', () => {
    afterEach(() => vi.useRealTimers());

    const member = (
      sender: string,
      stateKey: string,
      content: Record<string, unknown>,
    ) => ({
      type: 'org.matrix.msc3401.call.member',
      sender,
      state_key: stateKey,
      origin_server_ts: Date.now(),
      content,
    });
    const own = (content: Record<string, unknown>) =>
      member('@me:hs', '_@me:hs_DEV_m.call', content);
    const live = own(joinedAs('DEV'));
    const left = own({});
    const bob = member('@bob:hs', '_@bob:hs_B_m.call', joinedAs('B'));
    const myOtherDevice = (content: Record<string, unknown>) =>
      member('@me:hs', '_@me:hs_OTHER_m.call', content);
    const publish = (members: unknown[]) => {
      runtime.members = members;
      runtime.listeners.forEach((listener) => listener(members[0]));
      TestBed.tick();
    };
    const start = async (members: unknown[]) => {
      vi.useFakeTimers();
      runtime.members = members;
      const service = TestBed.inject(CallService);
      service.start('!r', opts);
      service.attach(iframe).subscribe();
      await loaded();
      return service;
    };
    const joined = async (members: unknown[]) => {
      const service = await start(members);
      runtime.sessions[0].state.set('joined');
      TestBed.tick();
      return service;
    };
    const hangUps = () => runtime.sessions[0].hangUp.mock.calls.length;
    /** Ends exactly when the alone grace runs out. */
    const endsAfterAloneGrace = (service: CallService) => {
      vi.advanceTimersByTime(2_999);
      expect(hangUps()).toBe(0);
      vi.advanceTimersByTime(1);
      expect(hangUps()).toBe(1);
      expect(service.activeCall()?.state).toBe('ending');
    };

    it('ends 3 s after its own membership is gone, with nobody else in the call', async () => {
      const service = await joined([live, myOtherDevice({})]);
      publish([left]);
      endsAfterAloneGrace(service);
    });

    it('waits 30 s while someone else is in the call', async () => {
      await joined([live, bob]);
      publish([left, bob]);
      vi.advanceTimersByTime(29_999);
      expect(hangUps()).toBe(0);
      vi.advanceTimersByTime(1);
      expect(hangUps()).toBe(1);
    });

    it('keeps the call when it rejoins 5 s later while someone else is in it', async () => {
      await joined([live, bob]);
      publish([left, bob]);
      vi.advanceTimersByTime(5_000);
      publish([live, bob]);
      vi.advanceTimersByTime(60_000);
      expect(hangUps()).toBe(0);
    });

    it('arms only once its membership is published after the join', async () => {
      const service = await start([left]);
      vi.advanceTimersByTime(10_000);
      runtime.sessions[0].state.set('joined');
      TestBed.tick();
      vi.advanceTimersByTime(10_000);
      expect(hangUps()).toBe(0);

      publish([live]);
      publish([left]);
      endsAfterAloneGrace(service);
    });

    it('keeps the call when the membership is republished within the grace period', async () => {
      const service = await joined([live]);
      publish([left]);
      vi.advanceTimersByTime(2_000);
      publish([live]);
      vi.advanceTimersByTime(10_000);
      expect(hangUps()).toBe(0);

      publish([left]);
      endsAfterAloneGrace(service);
    });

    it("keeps the call when only the user's other device leaves", async () => {
      const service = await joined([live, myOtherDevice(joinedAs('OTHER'))]);
      publish([live, myOtherDevice({})]);
      vi.advanceTimersByTime(60_000);
      expect(hangUps()).toBe(0);

      publish([left]);
      endsAfterAloneGrace(service);
    });

    it('ends 3 s after its sticky membership is replaced by a leave', async () => {
      runtime.sticky = [stickyMember('@me:hs', 'DEV')];
      const service = await joined([]);
      updateSticky([stickyMember('@me:hs', 'DEV', true)]);
      TestBed.tick();
      endsAfterAloneGrace(service);
    });

    it('waits 30 s after its sticky membership expires while someone else is in the call', async () => {
      const bobSticky = stickyMember('@bob:hs', 'B');
      runtime.sticky = [stickyMember('@me:hs', 'DEV'), bobSticky];
      await joined([]);
      updateSticky([bobSticky]);
      TestBed.tick();
      vi.advanceTimersByTime(29_999);
      expect(hangUps()).toBe(0);
      vi.advanceTimersByTime(1);
      expect(hangUps()).toBe(1);
    });

    it('arms once its sticky membership is published after the join', async () => {
      const service = await joined([]);
      vi.advanceTimersByTime(10_000);
      expect(hangUps()).toBe(0);

      updateSticky([stickyMember('@me:hs', 'DEV')]);
      updateSticky([]);
      TestBed.tick();
      endsAfterAloneGrace(service);
    });

    it('drops the grace timer when the account switches', async () => {
      await joined([live]);
      publish([left]);
      expect(vi.getTimerCount()).toBe(1);
      activeUserId.set('@other:hs');
      TestBed.tick();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('elapsed', () => {
    afterEach(() => vi.useRealTimers());

    it('is empty before the join, then counts seconds, and leaves no timer', async () => {
      vi.useFakeTimers({ now: 10_000 });
      const service = TestBed.inject(CallService);
      service.start('!r', opts);
      service.attach(iframe).subscribe();
      await loaded();
      const seen: string[] = [];
      const subscription = service.elapsed().subscribe((v) => seen.push(v));
      TestBed.tick();
      expect(seen).toEqual(['']);

      runtime.sessions[0].state.set('joined');
      TestBed.tick();
      vi.advanceTimersByTime(0);
      expect(seen).toEqual(['', '0:00']);
      vi.advanceTimersByTime(1000);
      expect(seen).toEqual(['', '0:00', '0:01']);

      subscription.unsubscribe();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('participants', () => {
    /** A member who joined at the epoch, so `expires` is the time the membership ends. */
    const member = (expires: number, device = 'A') => ({
      type: 'org.matrix.msc3401.call.member',
      origin_server_ts: 0,
      content: { ...joinedAs(device), expires },
    });
    const emit = (event: unknown) =>
      runtime.listeners.forEach((listener) => listener(event));

    it('tracks joins and expiries', () => {
      vi.useFakeTimers({ now: 1_000 });
      try {
        runtime.members = [member(5_000)];
        const counts: number[] = [];
        const subscription = TestBed.inject(CallService)
          .participants('@me:hs', '!r')
          .subscribe((count) => counts.push(count));
        expect(counts).toEqual([1]);
        runtime.members = [member(5_000), member(60_000, 'B')];
        emit(member(60_000, 'B'));
        expect(counts).toEqual([1, 2]);
        vi.advanceTimersByTime(4_001);
        expect(counts).toEqual([1, 2, 1]);
        subscription.unsubscribe();
        expect(runtime.listeners.size).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('tracks sticky joins, leaves and expiries, counting a device in both forms once', () => {
      runtime.members = [
        { ...member(Date.now() + 60_000), sender: '@a:hs', state_key: 'a' },
      ];
      runtime.sticky = [stickyMember('@a:hs', 'A')];
      const counts: number[] = [];
      const subscription = TestBed.inject(CallService)
        .participants('@me:hs', '!r')
        .subscribe((count) => counts.push(count));
      updateSticky([stickyMember('@a:hs', 'A'), stickyMember('@b:hs', 'B')]);
      updateSticky([
        stickyMember('@a:hs', 'A'),
        stickyMember('@b:hs', 'B', true),
      ]);
      runtime.members = [];
      updateSticky([]);
      expect(counts).toEqual([1, 2, 1, 0]);
      subscription.unsubscribe();
      expect(runtime.stickyUpdates.size).toBe(0);
    });

    it('recounts when someone in the call leaves the room', () => {
      runtime.members = [member(Date.now() + 60_000)];
      const counts: number[] = [];
      const subscription = TestBed.inject(CallService)
        .participants('@me:hs', '!r')
        .subscribe((count) => counts.push(count));
      runtime.members = [];
      runtime.callerUpdates.forEach((listener) => listener());
      expect(counts).toEqual([1, 0]);
      subscription.unsubscribe();
      expect(runtime.callerUpdates.size).toBe(0);
    });

    it('does not spin on an expiry beyond the timer limit', () => {
      vi.useFakeTimers({ now: 1_000 });
      try {
        runtime.members = [member(Date.now() + 3e10)];
        const counts: number[] = [];
        const subscription = TestBed.inject(CallService)
          .participants('@me:hs', '!r')
          .subscribe((count) => counts.push(count));
        vi.advanceTimersByTime(1_000);
        expect(counts).toEqual([1]);
        expect(runtime.reads).toBe(1);
        subscription.unsubscribe();
      } finally {
        vi.useRealTimers();
      }
    });

    it('ignores other event types', () => {
      runtime.members = [member(Date.now() + 60_000)];
      const counts: number[] = [];
      TestBed.inject(CallService)
        .participants('@me:hs', '!r')
        .subscribe((count) => counts.push(count));
      emit({ type: 'm.room.message', content: {} });
      expect(counts).toEqual([1]);
    });

    it('emits 0 and completes for an unknown account', () => {
      hasClient.set(false);
      const counts: number[] = [];
      let completed = false;
      TestBed.inject(CallService)
        .participants('@nobody:hs', '!r')
        .subscribe({
          next: (count) => counts.push(count),
          complete: () => (completed = true),
        });
      expect(counts).toEqual([0]);
      expect(completed).toBe(true);
    });
  });

  describe('activeCallParticipants', () => {
    it('is 0 without a call and counts the active call', () => {
      runtime.members = [
        {
          type: 'org.matrix.msc3401.call.member',
          origin_server_ts: 0,
          content: { ...joinedAs('B'), expires: Date.now() + 60_000 },
        },
      ];
      const service = TestBed.inject(CallService);
      const counts: number[] = [];
      const subscription = service
        .activeCallParticipants()
        .subscribe((count) => counts.push(count));
      TestBed.tick();
      expect(counts).toEqual([0]);

      service.start('!r', opts);
      TestBed.tick();
      expect(counts).toEqual([0, 1]);

      service.hangUp();
      subscription.unsubscribe();
    });
  });

  describe('callAvailable', () => {
    it('turns false when the server has no transports', async () => {
      runtime.advertisedRtcTransports.mockResolvedValue([]);
      const values: boolean[] = [];
      TestBed.inject(CallService)
        .callAvailable('@me:hs', '!r')
        .subscribe((value) => values.push(value));
      expect(values).toEqual([true]);
      await Promise.resolve();
      await Promise.resolve();
      expect(values).toEqual([true, false]);
    });

    it('stays true when the server lacks the endpoint', async () => {
      runtime.advertisedRtcTransports.mockResolvedValue(undefined);
      const values: boolean[] = [];
      TestBed.inject(CallService)
        .callAvailable('@me:hs', '!r')
        .subscribe((value) => values.push(value));
      await Promise.resolve();
      await Promise.resolve();
      expect(values).toEqual([true]);
    });

    it('stays true when the lookup fails', async () => {
      runtime.advertisedRtcTransports.mockRejectedValue(new Error('down'));
      const values: boolean[] = [];
      TestBed.inject(CallService)
        .callAvailable('@me:hs', '!r')
        .subscribe((value) => values.push(value));
      await Promise.resolve();
      await Promise.resolve();
      expect(values).toEqual([true]);
    });

    it('looks up once per account', async () => {
      runtime.advertisedRtcTransports.mockResolvedValue([{}]);
      const service = TestBed.inject(CallService);
      service.callAvailable('@me:hs', '!a').subscribe();
      service.callAvailable('@me:hs', '!b').subscribe();
      expect(runtime.advertisedRtcTransports).toHaveBeenCalledTimes(1);
    });
  });

  describe('call session host', () => {
    const host = {
      begin: vi.fn<(info: { roomName: string }) => Promise<void>>(),
      end: vi.fn<() => Promise<void>>(),
      hangUpRequests: new Subject<void>(),
    };

    beforeEach(() => {
      host.begin.mockReset().mockResolvedValue(undefined);
      host.end.mockReset().mockResolvedValue(undefined);
      TestBed.overrideProvider(CALL_SESSION_HOST, { useValue: host });
    });

    const joinedCall = async () => {
      const service = TestBed.inject(CallService);
      service.start('!r', opts);
      service.attach(iframe).subscribe();
      await loaded();
      TestBed.tick();
      runtime.sessions[0].state.set('joined');
      TestBed.tick();
      return service;
    };

    it('begins once with the room name when the call joins', async () => {
      const service = TestBed.inject(CallService);
      service.start('!r', opts);
      service.attach(iframe).subscribe();
      await loaded();
      TestBed.tick();
      expect(host.begin).not.toHaveBeenCalled();
      runtime.sessions[0].state.set('joined');
      TestBed.tick();
      TestBed.tick();
      expect(host.begin).toHaveBeenCalledExactlyOnceWith({
        roomName: 'General',
      });
      expect(host.end).not.toHaveBeenCalled();
    });

    it('keeps the host and background activity through the ending, until the call has left', async () => {
      const service = await joinedCall();
      const activity = TestBed.inject(BackgroundActivityService);
      service.hangUp();
      TestBed.tick();
      expect(service.activeCall()?.state).toBe('ending');
      expect(host.end).not.toHaveBeenCalled();
      expect(activity.active()).toBe(true);
      runtime.sessions[0].onEnded();
      TestBed.tick();
      expect(host.end).toHaveBeenCalledTimes(1);
      expect(activity.active()).toBe(false);
    });

    it('ends once when the leave times out', async () => {
      const service = await joinedCall();
      service.hangUp();
      TestBed.tick();
      expect(host.end).not.toHaveBeenCalled();
      // The runtime finishes a leave that timed out as `ended`.
      runtime.sessions[0].state.set('ended');
      runtime.sessions[0].onEnded();
      TestBed.tick();
      expect(host.end).toHaveBeenCalledTimes(1);
    });

    it('ends once when the call fails after joining', async () => {
      await joinedCall();
      runtime.sessions[0].state.set('failed');
      runtime.sessions[0].onEnded();
      TestBed.tick();
      expect(host.end).toHaveBeenCalledTimes(1);
    });

    it('ends once when the account switches', async () => {
      await joinedCall();
      activeUserId.set('@other:hs');
      TestBed.tick();
      runtime.sessions[0].onEnded();
      TestBed.tick();
      expect(host.end).toHaveBeenCalledTimes(1);
    });

    it('ends once when Element Call closes the widget', async () => {
      await joinedCall();
      runtime.sessions[0].state.set('ended');
      runtime.sessions[0].onEnded();
      TestBed.tick();
      expect(host.end).toHaveBeenCalledTimes(1);
    });

    it('ends when the service is destroyed', async () => {
      await joinedCall();
      TestBed.resetTestingModule();
      expect(host.end).toHaveBeenCalledTimes(1);
    });

    it('never ends without a begin', async () => {
      const service = TestBed.inject(CallService);
      service.start('!r', opts);
      service.attach(iframe).subscribe();
      await loaded();
      TestBed.tick();
      service.hangUp();
      runtime.sessions[0].onEnded();
      TestBed.tick();
      TestBed.resetTestingModule();
      expect(host.begin).not.toHaveBeenCalled();
      expect(host.end).not.toHaveBeenCalled();
    });

    it('keeps the call when begin rejects, and still ends it', async () => {
      host.begin.mockRejectedValue(new Error('not allowed'));
      const service = await joinedCall();
      await Promise.resolve();
      expect(service.activeCall()?.state).toBe('joined');
      service.hangUp();
      runtime.sessions[0].onEnded();
      TestBed.tick();
      expect(host.end).toHaveBeenCalledTimes(1);
    });

    it("hangs up from the host's own control", async () => {
      const service = await joinedCall();
      host.hangUpRequests.next();
      expect(runtime.sessions[0].hangUp).toHaveBeenCalledTimes(1);
      expect(service.activeCall()?.state).toBe('ending');
    });

    it('reports inCall while loading or joined', async () => {
      const service = TestBed.inject(CallService);
      expect(service.inCall()).toBe(false);
      service.start('!r', opts);
      expect(service.inCall()).toBe(true);
      service.attach(iframe).subscribe();
      await loaded();
      runtime.sessions[0].state.set('joined');
      expect(service.inCall()).toBe(true);
      service.hangUp();
      expect(service.inCall()).toBe(false);
      runtime.sessions[0].onEnded();
      expect(service.inCall()).toBe(false);
    });

    it('marks background activity for as long as it is in a call', () => {
      const service = TestBed.inject(CallService);
      const activity = TestBed.inject(BackgroundActivityService);
      TestBed.tick();
      expect(activity.active()).toBe(false);
      service.start('!r', opts);
      TestBed.tick();
      expect(activity.active()).toBe(true);
      service.hangUp();
      TestBed.tick();
      expect(activity.active()).toBe(false);
    });

    describe('leaves background activity off when', () => {
      async function activeCall() {
        const service = TestBed.inject(CallService);
        const activity = TestBed.inject(BackgroundActivityService);
        service.start('!r', opts);
        service.attach(iframe).subscribe();
        await loaded();
        TestBed.tick();
        expect(activity.active()).toBe(true);
        return { service, activity };
      }

      it('the call fails before it joined', async () => {
        const { activity } = await activeCall();
        runtime.sessions[0].state.set('failed');
        TestBed.tick();
        expect(activity.active()).toBe(false);
      });

      it('the widget ends the call', async () => {
        const { activity } = await activeCall();
        runtime.sessions[0].state.set('joined');
        TestBed.tick();
        runtime.sessions[0].onEnded();
        TestBed.tick();
        expect(activity.active()).toBe(false);
      });

      it('the account switches', async () => {
        const { activity } = await activeCall();
        activeUserId.set('@you:hs');
        TestBed.tick();
        expect(activity.active()).toBe(false);
      });

      it('the service is destroyed mid-call', async () => {
        const { activity } = await activeCall();
        TestBed.resetTestingModule();
        expect(activity.active()).toBe(false);
      });
    });
  });

  describe('legacy calls', () => {
    const host = {
      begin: vi.fn<(info: { roomName: string }) => Promise<void>>(),
      end: vi.fn<() => Promise<void>>(),
      hangUpRequests: new Subject<void>(),
    };
    const legacyOpts = { video: true, roomName: 'Bob' };

    beforeEach(() => {
      host.begin.mockReset().mockResolvedValue(undefined);
      host.end.mockReset().mockResolvedValue(undefined);
      TestBed.overrideProvider(CALL_SESSION_HOST, { useValue: host });
    });

    const placed = async () => {
      const service = TestBed.inject(CallService);
      service.startLegacy('!r', legacyOpts);
      await vi.waitFor(() => expect(service.activeCall()).not.toBeNull());
      const call = legacy.create.mock.results[0].value as FakeMatrixCall;
      TestBed.tick();
      return { service, call };
    };

    it('places a legacy call and reports it loading', async () => {
      const { service, call } = await placed();
      expect(legacy.place).toHaveBeenCalledWith(call, true);
      expect(service.activeCall()).toMatchObject({
        kind: 'legacy',
        state: 'loading',
        roomName: 'Bob',
      });
    });

    it('hosts a legacy call once connected', async () => {
      const { service, call } = await placed();
      call.drive('connected');
      TestBed.tick();
      expect(host.begin).toHaveBeenCalledExactlyOnceWith({ roomName: 'Bob' });
      expect(service.inCall()).toBe(true);
    });

    it('clears a legacy call shortly after the SDK ends it', async () => {
      const { service, call } = await placed();
      call.drive('connected');
      TestBed.tick();
      vi.useFakeTimers();
      call.drive('ended');
      TestBed.tick();
      expect(service.activeCall()?.state).toBe('ended');
      expect(host.end).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(LEGACY_END_NOTICE_MS);
      vi.useRealTimers();

      expect(service.activeCall()).toBeNull();
    });

    it('keeps a failed legacy call until the user closes it', async () => {
      const { service, call } = await placed();
      call.emit('error', new Error('ice'));
      call.drive('ended');
      TestBed.tick();
      expect(service.activeCall()?.state).toBe('failed');
      service.hangUp();
      expect(service.activeCall()).toBeNull();
    });

    it('hangs up a legacy call', async () => {
      const { service, call } = await placed();
      service.hangUp();
      expect(call.hangup).toHaveBeenCalledTimes(1);
      expect(service.activeCall()).toBeNull();
    });

    it('shows a failed placement until the user closes it', async () => {
      legacy.place.mockImplementation(async (call: FakeMatrixCall) => {
        call.emit('error', new Error('denied'));
        call.drive('ended');
      });
      const { service } = await placed();
      expect(service.activeCall()?.state).toBe('failed');
      service.hangUp();
      expect(service.activeCall()).toBeNull();
    });

    it.each([
      [
        'the device cannot place calls',
        () =>
          legacy.create.mockImplementation(() => {
            throw new Error('This device cannot place calls');
          }),
      ],
      ['the call code fails to load', () => (legacy.loadFails = true)],
    ])('shows a failed call when %s', async (_case, arrange) => {
      arrange();
      const service = TestBed.inject(CallService);
      service.startLegacy('!r', legacyOpts);
      await vi.waitFor(() =>
        expect(service.activeCall()).toMatchObject({
          kind: 'legacy',
          legacy: null,
          state: 'failed',
        }),
      );
      service.hangUp();
      expect(service.activeCall()).toBeNull();
    });

    it('places nothing when the account switches while the runtime loads', async () => {
      const service = TestBed.inject(CallService);
      service.startLegacy('!r', legacyOpts);
      activeUserId.set('@other:hs');
      await new Promise((resolve) => setTimeout(resolve));
      expect(legacy.create).not.toHaveBeenCalled();
      expect(service.activeCall()).toBeNull();
    });

    it('ends a legacy call when the account switches', async () => {
      const { call } = await placed();
      activeUserId.set('@other:hs');
      TestBed.tick();
      expect(call.hangup).toHaveBeenCalledTimes(1);
    });

    it('reports two participants for a legacy call', async () => {
      const { service } = await placed();
      expect(await firstValueFrom(service.activeCallParticipants())).toBe(2);
    });

    it('answers an incoming call and reports it', () => {
      const service = TestBed.inject(CallService);
      const incoming = new FakeMatrixCall('!r');
      incoming.state = 'ringing';
      const call = new LegacyCall(incoming as unknown as MatrixCall);
      service.answerLegacy(call, { video: false, roomName: 'Bob' });
      expect(incoming.answer).toHaveBeenCalledWith(true, false);
      expect(service.activeCall()).toMatchObject({
        kind: 'legacy',
        legacy: call,
        roomId: '!r',
        state: 'loading',
      });
    });

    it('ends an rtc call before placing a legacy one', async () => {
      const service = TestBed.inject(CallService);
      service.start('!rtc', opts);
      service.attach(iframe).subscribe();
      await loaded();
      service.startLegacy('!r', legacyOpts);
      expect(runtime.sessions[0].hangUp).toHaveBeenCalledTimes(1);
      runtime.sessions[0].onEnded();
      await vi.waitFor(() =>
        expect(service.activeCall()).toMatchObject({ kind: 'legacy' }),
      );
    });

    it('answers a call queued behind Element Call only once it has left', async () => {
      const service = TestBed.inject(CallService);
      service.start('!rtc', opts);
      service.attach(iframe).subscribe();
      await loaded();
      runtime.sessions[0].state.set('joined');
      const incoming = new FakeMatrixCall('!r');
      incoming.state = 'ringing';
      const call = new LegacyCall(incoming as unknown as MatrixCall);

      service.answerLegacy(call, { video: false, roomName: 'Bob' });
      expect(incoming.answer).not.toHaveBeenCalled();
      runtime.sessions[0].onEnded();

      expect(incoming.answer).toHaveBeenCalledWith(true, false);
      expect(service.activeCall()).toMatchObject({ kind: 'legacy' });
    });

    it('ends a legacy call before starting an rtc one', async () => {
      const { service, call } = await placed();
      service.start('!rtc', opts);
      expect(call.hangup).toHaveBeenCalledTimes(1);
      expect(service.activeCall()).toMatchObject({
        kind: 'rtc',
        roomId: '!rtc',
      });
    });

    it('keeps the runtimes of the signed-in clients only', () => {
      TestBed.inject(CallService);
      TestBed.tick();
      expect(legacy.retain).toHaveBeenLastCalledWith([client]);
      TestBed.resetTestingModule();
      expect(legacy.retain).toHaveBeenLastCalledWith([]);
    });
  });
});
