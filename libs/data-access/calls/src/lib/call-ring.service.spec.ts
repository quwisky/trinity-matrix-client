import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { EventEmitter } from 'node:events';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallRingService } from './call-ring.service';
import { legacyRuntimeFor, startedLegacyRuntime } from './legacy-call-loader';

vi.mock('./legacy-call-loader', () => ({
  legacyRuntimeFor: vi.fn(),
  startedLegacyRuntime: vi.fn(),
}));

const NOW = Date.parse('2026-11-27T12:00:00Z');
const RING = 'org.matrix.msc4075.rtc.notification';
const MEMBER = 'org.matrix.msc3401.call.member';
const DECLINE = 'org.matrix.msc4310.rtc.decline';
const JOINED = {
  application: 'm.call',
  call_id: '',
  device_id: 'B',
  focus_active: { type: 'livekit' },
};

const CALLS_OFF = {
  global: {
    underride: [
      { rule_id: '.m.rule.call', enabled: false, actions: ['notify'] },
    ],
  },
};
const ALL_OFF = {
  global: {
    override: [{ rule_id: '.m.rule.master', enabled: true, actions: [] }],
  },
};

interface Fake {
  type: string;
  id: string;
  sender: string;
  room: string;
  content: Record<string, unknown>;
  ts?: number;
  age?: number;
  failed?: boolean;
  clear?: boolean;
}
const ev = (f: Fake, receivedAt = Date.now()) => ({
  getType: () => f.type,
  getId: () => f.id,
  getSender: () => f.sender,
  getRoomId: () => f.room,
  getStateKey: () => undefined,
  getContent: () => f.content,
  getTs: () => f.ts ?? NOW,
  getLocalAge: () => (f.age ?? 0) + Date.now() - receivedAt,
  isDecryptionFailure: () => f.failed === true,
  isEncrypted: () => !f.clear,
});
const ringEv = (over: Partial<Fake> = {}, content = {}): Fake => ({
  type: RING,
  id: '$ring',
  sender: '@bob:hs',
  room: '!dm:hs',
  content: {
    notification_type: 'ring',
    sender_ts: NOW,
    lifetime: 30_000,
    'm.call.intent': 'video',
    ...content,
  },
  ...over,
});

function makeClient() {
  const bus = new EventEmitter();
  // The caller is in the call unless a test says otherwise.
  const members: unknown[] = [
    ev({
      type: MEMBER,
      id: '$caller',
      sender: '@bob:hs',
      room: '!dm:hs',
      content: JOINED,
    }),
  ];
  const sticky: unknown[] = [];
  const bob = { name: 'Bob', membership: 'join' };
  const room = Object.assign(new EventEmitter(), {
    getJoinedMemberCount: () => 2,
    roomId: '!dm:hs',
    getMember: () => bob,
    hasEncryptionStateEvent: () => false,
    getLiveTimeline: () => ({
      getState: () => ({ getStateEvents: () => members }),
    }),
    _unstable_getStickyEvents: () => sticky,
  });
  const isEncryptionEnabledInRoom = vi.fn().mockResolvedValue(true);
  const client = Object.assign(bus, {
    isEncryptionEnabledInRoom,
    getCrypto: () => ({ isEncryptionEnabledInRoom }),
    members,
    sticky,
    bob,
    room,
    pushRules: undefined as unknown,
    sendEvent: vi.fn().mockResolvedValue({}),
    getAccountData: () => ({
      getContent: () => ({ '@bob:hs': ['!dm:hs'] }),
    }),
    getRoom: () => room,
  });
  return client;
}
type FakeClient = ReturnType<typeof makeClient>;

describe('CallRingService', () => {
  const accountIds = signal<string[]>([]);
  const activeUserId = signal('@me:hs');
  let clients: Record<string, FakeClient>;
  let service: CallRingService;

  const live = (c: FakeClient, f: Fake, liveEvent = true): void => {
    c.emit('Room.timeline', ev(f), {}, false, false, { liveEvent });
  };
  const memberEv = (sender: string, content: Record<string, unknown>) =>
    ev({ type: MEMBER, id: '$m', sender, room: '!dm:hs', content });

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    clients = { '@me:hs': makeClient(), '@you:hs': makeClient() };
    activeUserId.set('@me:hs');
    accountIds.set(['@me:hs']);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MatrixClientService,
          useValue: {
            accountIds,
            activeUserId,
            clientFor: (id: string) => clients[id] ?? null,
          },
        },
      ],
    });
    service = TestBed.inject(CallRingService);
    TestBed.tick();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('rings for a direct chat call with the caller name and intent', () => {
    live(clients['@me:hs'], ringEv());
    expect(service.incomingRing()).toEqual({
      kind: 'rtc',
      id: '$ring',
      roomId: '!dm:hs',
      accountId: '@me:hs',
      callerId: '@bob:hs',
      callerName: 'Bob',
      video: true,
      expiresAt: NOW + 30_000,
    });
  });

  describe('with calls or all notifications off', () => {
    it.each([
      ['calls are off for the called account', CALLS_OFF],
      ['all its notifications are off', ALL_OFF],
    ])('does not ring while %s', (_switch, rules) => {
      const c = clients['@me:hs'];
      c.pushRules = rules;

      live(c, ringEv());

      expect(service.incomingRing()).toBeNull();
    });

    it('rings for an account with calls on while the active one has them off', () => {
      accountIds.set(['@me:hs', '@you:hs']);
      TestBed.tick();
      clients['@me:hs'].pushRules = CALLS_OFF;

      live(clients['@you:hs'], ringEv());

      expect(service.incomingRing()?.accountId).toBe('@you:hs');
    });

    it("leaves another account's ring alone when a call is silenced", () => {
      accountIds.set(['@me:hs', '@you:hs']);
      TestBed.tick();
      clients['@you:hs'].pushRules = CALLS_OFF;
      live(clients['@me:hs'], ringEv());

      live(clients['@you:hs'], ringEv({ id: '$silenced' }));

      expect(service.incomingRing()).toMatchObject({
        id: '$ring',
        accountId: '@me:hs',
      });
    });

    it('keeps a ring that already shows when calls are turned off', () => {
      const c = clients['@me:hs'];
      live(c, ringEv());

      c.pushRules = CALLS_OFF;
      c.emit('RoomState.events', memberEv('@bob:hs', JOINED));

      expect(service.incomingRing()?.id).toBe('$ring');
    });

    it('sends nothing for a silenced call', () => {
      const c = clients['@me:hs'];
      c.pushRules = CALLS_OFF;

      live(c, ringEv());

      expect(service.incomingRing()).toBeNull();
      expect(c.sendEvent).not.toHaveBeenCalled();
    });
  });

  describe('an event that arrived unencrypted', () => {
    const INVITE = {
      type: 'm.call.invite',
      content: { call_id: 'c', lifetime: 60_000 },
    };

    it.each([
      ['ring', {}],
      ['call invite', INVITE],
    ])('does not ring in an encrypted chat (%s)', async (_kind, over) => {
      const c = clients['@me:hs'];

      live(c, ringEv({ clear: true, ...over }));
      await vi.advanceTimersByTimeAsync(0);

      expect(c.isEncryptionEnabledInRoom).toHaveBeenCalled();
      expect(service.incomingRing()).toBeNull();
      expect(legacyRuntimeFor).not.toHaveBeenCalled();
    });

    it('rings in a chat that is not encrypted', async () => {
      const c = clients['@me:hs'];
      c.isEncryptionEnabledInRoom.mockResolvedValue(false);

      live(c, ringEv({ clear: true }));
      await vi.advanceTimersByTimeAsync(0);

      expect(service.incomingRing()?.id).toBe('$ring');
    });

    it('does not ring once its account is gone', async () => {
      const c = clients['@me:hs'];
      c.isEncryptionEnabledInRoom.mockResolvedValue(false);

      live(c, ringEv({ clear: true }));
      accountIds.set([]);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);

      expect(service.incomingRing()).toBeNull();
    });
  });

  it('does not ring for own, non-direct, non-live or already-joined events', () => {
    const c = clients['@me:hs'];
    live(c, ringEv({ sender: '@me:hs' }));
    live(c, ringEv({ room: '!group:hs' }));
    live(c, ringEv(), false);
    c.members.push(memberEv('@me:hs', JOINED));
    live(c, ringEv());
    expect(service.incomingRing()).toBeNull();
  });

  it('rings when an older client left a call state event of this user behind', () => {
    const c = clients['@me:hs'];
    c.members.push(memberEv('@me:hs', { 'm.calls': [] }));
    c.members.push(memberEv('@me:hs', { memberships: [JOINED] }));
    live(c, ringEv());
    expect(service.incomingRing()?.id).toBe('$ring');
  });

  it('rings for a caller whose join has not arrived yet', () => {
    const c = clients['@me:hs'];
    c.bob.membership = 'invite';
    live(c, ringEv());
    expect(service.incomingRing()?.id).toBe('$ring');
  });

  it('does not ring for a caller who is no longer in the room', () => {
    const c = clients['@me:hs'];
    c.bob.membership = 'leave';
    live(c, ringEv());
    expect(service.incomingRing()).toBeNull();
  });

  it("does not ring once the caller's call has ended, as on a reload", () => {
    const c = clients['@me:hs'];
    c.members.length = 0;
    live(c, ringEv());
    c.members.push(memberEv('@bob:hs', {}));
    live(c, ringEv());
    expect(service.incomingRing()).toBeNull();
  });

  it('rings once on decryption, and not after expiry', () => {
    const c = clients['@me:hs'];
    live(c, { ...ringEv(), type: 'm.room.encrypted', content: {} });
    expect(service.incomingRing()).toBeNull();
    const set = vi.spyOn(
      (service as unknown as { ring: { set(v: unknown): void } }).ring,
      'set',
    );
    c.emit('Event.decrypted', ev(ringEv()));
    expect(service.incomingRing()?.id).toBe('$ring');
    c.emit('Event.decrypted', ev(ringEv()));
    expect(service.incomingRing()?.id).toBe('$ring');
    expect(set.mock.calls.filter(([ring]) => ring !== null)).toHaveLength(1);

    service.dismiss();
    live(c, {
      ...ringEv({ id: '$late' }),
      type: 'm.room.encrypted',
      content: {},
    });
    vi.setSystemTime(NOW + 31_000);
    c.emit('Event.decrypted', ev(ringEv({ id: '$late' })));
    expect(service.incomingRing()).toBeNull();
  });

  it('clears at expiry', () => {
    live(clients['@me:hs'], ringEv());
    vi.advanceTimersByTime(30_000);
    expect(service.incomingRing()).toBeNull();
  });

  it('clears when the caller leaves the call', () => {
    const c = clients['@me:hs'];
    live(c, ringEv());
    c.members.length = 0;
    c.emit('RoomState.events', memberEv('@bob:hs', {}));
    expect(service.incomingRing()).toBeNull();
  });

  it('keeps ringing while another caller device is still in the call', () => {
    const c = clients['@me:hs'];
    live(c, ringEv());
    // The default member is the remaining device; the event is the other one leaving.
    c.emit('RoomState.events', memberEv('@bob:hs', {}));
    expect(service.incomingRing()).not.toBeNull();
  });

  it('rings when the caller membership and the ring arrive in one batch', () => {
    const c = clients['@me:hs'];
    c.members.length = 0;
    c.members.push(memberEv('@bob:hs', JOINED));
    c.emit('RoomState.events', c.members[0]);
    live(c, ringEv());
    expect(service.incomingRing()?.id).toBe('$ring');
  });

  it('rings when a failed decryption is retried successfully in time', () => {
    const c = clients['@me:hs'];
    live(c, { ...ringEv(), type: 'm.room.encrypted', content: {} });
    c.emit('Event.decrypted', ev({ ...ringEv(), failed: true }));
    expect(service.incomingRing()).toBeNull();
    c.emit('Event.decrypted', ev(ringEv()));
    expect(service.incomingRing()?.id).toBe('$ring');
  });

  it('prunes encrypted ids that never decrypted after two minutes', () => {
    const c = clients['@me:hs'];
    const pending = (
      service as unknown as {
        bindings: Map<string, { pending: Map<string, number> }>;
      }
    ).bindings.get('@me:hs')?.pending;
    live(c, { ...ringEv({ id: '$old' }), type: 'm.room.encrypted' });
    vi.setSystemTime(NOW + 121_000);
    live(c, { ...ringEv({ id: '$new' }), type: 'm.room.encrypted' });
    expect([...(pending?.keys() ?? [])]).toEqual(['$new']);
  });

  it('clears when own membership appears, here or on another device', () => {
    const c = clients['@me:hs'];
    live(c, ringEv());
    c.emit('RoomState.events', memberEv('@bob:hs', JOINED));
    expect(service.incomingRing()).not.toBeNull();
    c.emit('RoomState.events', memberEv('@me:hs', JOINED));
    expect(service.incomingRing()).toBeNull();
  });

  describe('sticky memberships', () => {
    const stickyEv = (sender: string, device: string, leave = false) =>
      ev({
        type: 'm.rtc.member',
        id: device,
        sender,
        room: '!dm:hs',
        content: leave
          ? {
              slot_id: 'm.call#ROOM',
              member: { id: device, membership: 'leave' },
              msc4354_sticky_key: device,
            }
          : {
              slot_id: 'm.call#ROOM',
              application: { type: 'm.call' },
              member: {
                user_id: sender,
                device_id: device,
                id: device,
                membership: 'join',
              },
              transports: { published: [], can_subscribe: [] },
              msc4354_sticky_key: device,
            },
      });
    /** A ring from a caller whose only membership is sticky. */
    const ringing = (): FakeClient => {
      const c = clients['@me:hs'];
      c.members.length = 0;
      c.sticky.push(stickyEv('@bob:hs', 'B'));
      live(c, ringEv());
      expect(service.incomingRing()?.id).toBe('$ring');
      return c;
    };
    const update = (c: FakeClient, ...sticky: unknown[]): void => {
      c.sticky.length = 0;
      c.sticky.push(...sticky);
      c.room.emit('RoomStickyEvents.Update', [], [], []);
    };

    it('rings for a caller in the call, and clears when the caller leaves', () => {
      const c = ringing();
      update(c, stickyEv('@bob:hs', 'B', true));
      expect(service.incomingRing()).toBeNull();
      expect(c.room.listenerCount('RoomStickyEvents.Update')).toBe(0);
    });

    it("clears when the caller's membership expires", () => {
      update(ringing());
      expect(service.incomingRing()).toBeNull();
    });

    it('keeps ringing while another caller device is still in the call', () => {
      const c = ringing();
      update(c, stickyEv('@bob:hs', 'B', true), stickyEv('@bob:hs', 'B2'));
      expect(service.incomingRing()).not.toBeNull();
    });

    it('clears when the user joins on another device', () => {
      const c = ringing();
      update(c, stickyEv('@bob:hs', 'B'), stickyEv('@me:hs', 'OTHER'));
      expect(service.incomingRing()).toBeNull();
    });

    it('rings once the store has the join of a ring delivered ahead of it, as in one sync', () => {
      const c = clients['@me:hs'];
      c.members.length = 0;
      live(c, ringEv());
      expect(service.incomingRing()).toBeNull();

      update(c, stickyEv('@bob:hs', 'B'));
      expect(service.incomingRing()?.id).toBe('$ring');
      // Only the shown ring's own listener is left.
      expect(c.room.listenerCount('RoomStickyEvents.Update')).toBe(1);
    });

    it('does not ring once the awaited caller arrives when calls were turned off meanwhile', () => {
      const c = clients['@me:hs'];
      c.members.length = 0;
      live(c, ringEv());
      c.pushRules = CALLS_OFF;

      update(c, stickyEv('@bob:hs', 'B'));

      expect(service.incomingRing()).toBeNull();
      expect(c.room.listenerCount('RoomStickyEvents.Update')).toBe(0);
    });

    it('keeps waiting through an update that does not bring the caller', () => {
      const c = clients['@me:hs'];
      c.members.length = 0;
      live(c, ringEv());
      update(c);
      expect(service.incomingRing()).toBeNull();

      update(c, stickyEv('@bob:hs', 'B'));
      expect(service.incomingRing()?.id).toBe('$ring');
    });

    it('stops waiting at the expiry of a ring whose caller never joins', () => {
      const c = clients['@me:hs'];
      c.members.length = 0;
      live(c, ringEv());
      expect(c.room.listenerCount('RoomStickyEvents.Update')).toBe(1);

      vi.advanceTimersByTime(30_000);
      expect(c.room.listenerCount('RoomStickyEvents.Update')).toBe(0);
      update(c, stickyEv('@bob:hs', 'B'));
      expect(service.incomingRing()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stops waiting when the account signs out', () => {
      const c = clients['@me:hs'];
      c.members.length = 0;
      live(c, ringEv());
      accountIds.set([]);
      TestBed.tick();
      expect(c.room.listenerCount('RoomStickyEvents.Update')).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does not ring for a waiting ring the user declined on another device', () => {
      const c = clients['@me:hs'];
      c.members.length = 0;
      live(c, ringEv());
      live(c, {
        type: DECLINE,
        id: '$d',
        sender: '@me:hs',
        room: '!dm:hs',
        content: { 'm.relates_to': { event_id: '$ring' } },
      });
      update(c, stickyEv('@bob:hs', 'B'));
      expect(service.incomingRing()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('keeps a waiting ring when the user declines a different ring', () => {
      const c = clients['@me:hs'];
      c.members.length = 0;
      live(c, ringEv());
      live(c, {
        type: DECLINE,
        id: '$d',
        sender: '@me:hs',
        room: '!dm:hs',
        content: { 'm.relates_to': { event_id: '$other' } },
      });
      c.sticky.push(stickyEv('@bob:hs', 'B'));
      update(c, stickyEv('@bob:hs', 'B'));
      expect(service.incomingRing()?.id).toBe('$ring');
    });

    it('does not bring back a waiting ring after a later ring was shown and dismissed', () => {
      const c = clients['@me:hs'];
      c.members.length = 0;
      live(c, ringEv());
      c.sticky.push(stickyEv('@bob:hs', 'B'));
      live(c, ringEv({ id: '$ring2' }));
      expect(service.incomingRing()?.id).toBe('$ring2');

      service.dismiss();
      update(c, stickyEv('@bob:hs', 'B'));
      expect(service.incomingRing()).toBeNull();
    });

    it('does not ring when the user is already in the call', () => {
      const c = clients['@me:hs'];
      c.sticky.push(stickyEv('@me:hs', 'OTHER'));
      live(c, ringEv());
      expect(service.incomingRing()).toBeNull();
    });
  });

  it('clears on an own decline of that ring only', () => {
    const c = clients['@me:hs'];
    live(c, ringEv());
    const decline = (sender: string, target: string): Fake => ({
      type: DECLINE,
      id: '$d',
      sender,
      room: '!dm:hs',
      content: { 'm.relates_to': { event_id: target } },
    });
    live(c, decline('@me:hs', '$other'));
    live(c, decline('@bob:hs', '$ring'));
    expect(service.incomingRing()).not.toBeNull();
    live(c, decline('@me:hs', '$ring'));
    expect(service.incomingRing()).toBeNull();
  });

  it('lets a second ring replace the first without its timer clearing it', () => {
    const c = clients['@me:hs'];
    live(c, ringEv());
    vi.advanceTimersByTime(20_000);
    live(c, ringEv({ id: '$two' }, { sender_ts: NOW + 20_000 }));
    vi.advanceTimersByTime(10_000);
    expect(service.incomingRing()?.id).toBe('$two');
    expect(vi.getTimerCount()).toBe(1);
  });

  it('declines through the ring account client', () => {
    accountIds.set(['@me:hs', '@you:hs']);
    TestBed.tick();
    live(clients['@you:hs'], ringEv());
    expect(service.incomingRing()?.accountId).toBe('@you:hs');
    activeUserId.set('@you:hs');
    activeUserId.set('@me:hs');
    expect(service.incomingRing()).not.toBeNull();
    service.decline();
    expect(clients['@you:hs'].sendEvent).toHaveBeenCalledWith(
      '!dm:hs',
      DECLINE,
      {
        'm.relates_to': { rel_type: 'm.reference', event_id: '$ring' },
      },
    );
    expect(clients['@me:hs'].sendEvent).not.toHaveBeenCalled();
    expect(service.incomingRing()).toBeNull();
  });

  it('clears and unbinds when the account signs out', () => {
    accountIds.set(['@me:hs', '@you:hs']);
    TestBed.tick();
    live(clients['@you:hs'], ringEv());
    accountIds.set(['@me:hs']);
    TestBed.tick();
    expect(service.incomingRing()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    live(clients['@you:hs'], ringEv({ id: '$again' }));
    expect(service.incomingRing()).toBeNull();
  });

  describe('legacy calls', () => {
    const invite = (over: Partial<Fake> = {}): Fake => ({
      type: 'm.call.invite',
      id: '$invite',
      sender: '@bob:hs',
      room: '!dm:hs',
      content: { call_id: 'c1', lifetime: 60_000, version: 1 },
      ...over,
    });
    const fakeCall = () =>
      Object.assign(new EventEmitter(), {
        callId: 'c1',
        roomId: '!dm:hs',
        type: 'video',
        state: 'ringing',
        reject: vi.fn(),
        isMicrophoneMuted: () => false,
        isLocalVideoMuted: () => false,
        getOpponentMember: () => ({ userId: '@bob:hs', name: 'Bob' }),
      });
    let incoming: Subject<unknown>;
    let feed: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      incoming = new Subject();
      feed = vi.fn();
      vi.mocked(startedLegacyRuntime).mockReturnValue(undefined);
      vi.mocked(legacyRuntimeFor).mockResolvedValue({
        feed,
        incoming,
      } as never);
    });

    const ringing = async (over: Partial<Fake> = {}) => {
      const c = clients['@me:hs'];
      live(c, { ...invite(), type: 'm.room.encrypted', content: {} });
      live(c, {
        type: 'm.call.candidates',
        id: '$cand',
        sender: '@bob:hs',
        room: '!dm:hs',
        content: { call_id: 'c1' },
      });
      c.emit('Event.decrypted', ev(invite(over)));
      await vi.waitFor(() => expect(feed).toHaveBeenCalled());
      const call = fakeCall();
      incoming.next(call);
      return call;
    };

    it('rings for a legacy invite after decryption', async () => {
      await ringing();
      expect(service.incomingRing()).toMatchObject({
        kind: 'legacy',
        id: 'c1',
        roomId: '!dm:hs',
        accountId: '@me:hs',
        callerId: '@bob:hs',
        callerName: 'Bob',
        video: true,
        expiresAt: NOW + 60_000,
      });
      const fed = feed.mock.calls[0][0] as { getId(): string }[];
      expect(fed.map((e) => e.getId())).toEqual(['$invite', '$cand']);
    });

    it.each([
      ['calls are off for the called account', CALLS_OFF],
      ['all its notifications are off', ALL_OFF],
    ])('does not ring or reject the call while %s', async (_switch, rules) => {
      const c = clients['@me:hs'];
      c.pushRules = rules;

      const call = await ringing();

      expect(service.incomingRing()).toBeNull();
      expect(call.reject).not.toHaveBeenCalled();
      expect(c.sendEvent).not.toHaveBeenCalled();
    });

    it("leaves another account's ring alone when a call is silenced", async () => {
      accountIds.set(['@me:hs', '@you:hs']);
      TestBed.tick();
      clients['@me:hs'].pushRules = CALLS_OFF;
      live(clients['@you:hs'], ringEv());

      await ringing();

      expect(service.incomingRing()).toMatchObject({
        id: '$ring',
        accountId: '@you:hs',
      });
    });

    it('stops ringing after two minutes when the invite asks for longer', async () => {
      const call = await ringing({
        content: { call_id: 'c1', lifetime: 2_147_483_647, version: 1 },
      });
      vi.advanceTimersByTime(119_000);
      expect(service.incomingRing()).not.toBeNull();
      vi.advanceTimersByTime(1_000);
      expect(service.incomingRing()).toBeNull();
      expect(call.reject).not.toHaveBeenCalled();
    });

    it("rings for the full lifetime when the homeserver's clock is behind", async () => {
      await ringing({ ts: NOW - 600_000 });
      vi.advanceTimersByTime(59_000);
      expect(service.incomingRing()).not.toBeNull();
    });

    it('does not ring for an old call a started runtime reports', () => {
      vi.mocked(startedLegacyRuntime).mockReturnValue({
        feed,
        incoming,
      } as never);
      live(clients['@me:hs'], invite());
      incoming.next(Object.assign(fakeCall(), { callId: 'other' }));
      service.dismiss();
      live(
        clients['@me:hs'],
        invite({
          age: 3_600_000,
          content: { call_id: 'c1', lifetime: 2_147_483_647 },
        }),
      );
      incoming.next(fakeCall());
      expect(service.incomingRing()).toBeNull();
    });

    it('stops ringing when the caller hangs up', async () => {
      const call = await ringing();
      call.emit('state', 'ended');
      expect(service.incomingRing()).toBeNull();
    });

    it('declines a legacy ring by rejecting the call', async () => {
      const call = await ringing();
      service.decline();
      expect(call.reject).toHaveBeenCalled();
      expect(clients['@me:hs'].sendEvent).not.toHaveBeenCalled();
      expect(service.incomingRing()).toBeNull();
    });

    it('does not feed a runtime that already sees live events', () => {
      vi.mocked(startedLegacyRuntime).mockReturnValue({
        feed,
        incoming,
      } as never);
      live(clients['@me:hs'], invite());
      incoming.next(fakeCall());
      expect(feed).not.toHaveBeenCalled();
      expect(legacyRuntimeFor).not.toHaveBeenCalled();
      expect(service.incomingRing()?.kind).toBe('legacy');
    });

    it('feeds a started runtime an invite that decrypts after the handler evaluated it', async () => {
      vi.mocked(startedLegacyRuntime).mockReturnValue({
        feed,
        incoming,
      } as never);
      const c = Object.assign(clients['@me:hs'], {
        callEventHandler: { calls: new Map(), callEventBuffer: [] },
      });
      live(c, { ...invite(), type: 'm.room.encrypted', content: {} });
      const decrypted = ev(invite());
      c.emit('Event.decrypted', decrypted);

      await vi.waitFor(() => expect(feed).toHaveBeenCalledWith([decrypted]));
    });

    it('does not feed a late invite the handler already has', async () => {
      vi.mocked(startedLegacyRuntime).mockReturnValue({
        feed,
        incoming,
      } as never);
      const decrypted = ev(invite());
      const c = Object.assign(clients['@me:hs'], {
        callEventHandler: {
          calls: new Map([['c2', {}]]),
          callEventBuffer: [decrypted],
        },
      });
      live(c, { ...invite(), type: 'm.room.encrypted', content: {} });
      live(c, {
        ...invite({
          id: '$invite2',
          content: { call_id: 'c2', lifetime: 60_000 },
        }),
        type: 'm.room.encrypted',
        content: {},
      });
      c.emit('Event.decrypted', decrypted);
      c.emit(
        'Event.decrypted',
        ev(
          invite({
            id: '$invite2',
            content: { call_id: 'c2', lifetime: 60_000 },
          }),
        ),
      );
      await Promise.resolve();
      await Promise.resolve();

      expect(feed).not.toHaveBeenCalled();
    });

    it.each([
      ['expired', { age: 60_000 }],
      [
        'older than any ring lasts',
        { age: 120_000, content: { call_id: 'c1', lifetime: 600_000 } },
      ],
      ['without a lifetime', { content: { call_id: 'c1' } }],
    ])('does not load the runtime for an invite %s', (_, over) => {
      live(clients['@me:hs'], invite(over));
      expect(legacyRuntimeFor).not.toHaveBeenCalled();
    });
  });
});
