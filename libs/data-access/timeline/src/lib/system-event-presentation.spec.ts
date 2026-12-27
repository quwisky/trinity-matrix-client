import { describe, expect, it } from 'vitest';
import type { MatrixClient, MatrixEvent, Room } from 'matrix-js-sdk';
import {
  isPresentableSystemEvent,
  normalizeTimelineEvent,
} from './normalize-timeline-event';
import {
  presentNormalizedTimelineEvent,
  type SystemLineCategory,
} from './message-presentation';

interface EventInit {
  type: string;
  content?: Record<string, unknown>;
  prevContent?: Record<string, unknown>;
  stateKey?: string;
  sender?: string;
  state?: boolean;
  redacted?: boolean;
  id?: string;
  ts?: number;
}

function stateEvent(init: EventInit): MatrixEvent {
  return {
    getType: () => init.type,
    getContent: () => init.content ?? {},
    getPrevContent: () => init.prevContent ?? {},
    getStateKey: () => init.stateKey,
    getSender: () => init.sender ?? '@actor:hs',
    isState: () => init.state ?? true,
    isRedacted: () => init.redacted ?? false,
    getId: () => init.id ?? '$e',
    getTs: () => init.ts ?? 1000,
  } as unknown as MatrixEvent;
}

// Names come from the room; unknown ids fall back to the bare id.
const NAMES: Record<string, string> = {
  '@actor:hs': 'Mod',
  '@alice:hs': 'Alice',
  '@bob:hs': 'Bob',
};
const room = {
  getMember: (id: string) =>
    NAMES[id] ? ({ name: NAMES[id] } as never) : null,
} as unknown as Room;

/**
 * The rendered TEXT of a system line, or null when nothing is shown. The projection returns
 * `{ text, category }`; these tests assert wording, and the category has its own describe.
 */
function text(event: MatrixEvent, r: Room | undefined = room): string | null {
  if (!r) return null;
  const normalized = normalizeTimelineEvent(client, r, event, null, false);
  return normalized
    ? (presentNormalizedTimelineEvent(normalized)?.body ?? null)
    : null;
}

const client = { getUserId: () => '@me:hs' } as unknown as MatrixClient;

/** Convenience: summary of a membership transition. */
function membership(
  membershipTo: string,
  extra: Partial<EventInit> = {},
): string | null {
  return text(
    stateEvent({
      type: 'm.room.member',
      stateKey: '@bob:hs',
      content: { membership: membershipTo, ...(extra.content ?? {}) },
      prevContent: extra.prevContent,
      sender: extra.sender ?? '@actor:hs',
    }),
    room,
  );
}

describe('isPresentableSystemEvent', () => {
  it('accepts supported, non-redacted state events', () => {
    expect(isPresentableSystemEvent(stateEvent({ type: 'm.room.name' }))).toBe(
      true,
    );
    expect(
      isPresentableSystemEvent(stateEvent({ type: 'm.room.member' })),
    ).toBe(true);
  });

  it('rejects redacted, non-state, and unsupported events', () => {
    expect(
      isPresentableSystemEvent(
        stateEvent({ type: 'm.room.name', redacted: true }),
      ),
    ).toBe(false);
    expect(
      isPresentableSystemEvent(
        stateEvent({ type: 'm.room.name', state: false }),
      ),
    ).toBe(false);
    expect(
      isPresentableSystemEvent(stateEvent({ type: 'm.room.message' })),
    ).toBe(false);
    expect(
      isPresentableSystemEvent(stateEvent({ type: 'm.room.power_levels' })),
    ).toBe(false);
  });
});

describe('call ring events', () => {
  const ring = (init: Partial<EventInit> = {}): MatrixEvent =>
    stateEvent({
      type: 'org.matrix.msc4075.rtc.notification',
      state: false,
      sender: '@alice:hs',
      content: { notification_type: 'ring', 'm.call.intent': 'video' },
      ...init,
    });

  it('is presentable when decrypted and not redacted, whatever its notification type', () => {
    expect(isPresentableSystemEvent(ring())).toBe(true);
    expect(
      isPresentableSystemEvent(
        ring({
          type: 'm.rtc.notification',
          content: { notification_type: 'notification' },
        }),
      ),
    ).toBe(true);
    expect(isPresentableSystemEvent(ring({ redacted: true }))).toBe(false);
    expect(isPresentableSystemEvent(ring({ type: 'm.room.encrypted' }))).toBe(
      false,
    );
  });

  it('normalizes to a call-started change with the intent', () => {
    const view = (event: MatrixEvent) =>
      normalizeTimelineEvent(client, room, event, null, false);
    expect(view(ring())).toMatchObject({
      type: 'system',
      change: { kind: 'call-started', actorName: 'Alice', video: true },
    });
    expect(view(ring({ content: { 'm.call.intent': 'audio' } }))).toMatchObject(
      { change: { video: false } },
    );
    expect(view(ring({ content: {} }))).toMatchObject({
      change: { video: null },
    });
  });

  it('words the line by intent, in the call category', () => {
    const present = (content: Record<string, unknown>) =>
      presentNormalizedTimelineEvent(
        normalizeTimelineEvent(client, room, ring({ content }), null, false)!,
      );
    expect(present({ 'm.call.intent': 'video' })).toMatchObject({
      body: 'Alice started a video call',
      systemCategory: 'call',
    });
    expect(present({ 'm.call.intent': 'audio' })?.body).toBe(
      'Alice started a voice call',
    );
    expect(present({})?.body).toBe('Alice started a call');
  });
});

describe('legacy call events', () => {
  const legacy = (type: string, content: Record<string, unknown> = {}) =>
    stateEvent({ type, state: false, sender: '@alice:hs', content });
  const line = (event: MatrixEvent) =>
    presentNormalizedTimelineEvent(
      normalizeTimelineEvent(client, room, event, null, false)!,
    );

  it('shows an invite as a started call, video by its offer', () => {
    const offer = (sdp: string) => legacy('m.call.invite', { offer: { sdp } });
    expect(line(offer('v=0\nm=audio 9\nm=video 9'))).toMatchObject({
      body: 'Alice started a video call',
      systemCategory: 'call',
    });
    expect(line(offer('v=0\nm=audio 9'))?.body).toBe(
      'Alice started a voice call',
    );
  });

  it.each([
    ['m.call.hangup', { reason: 'invite_timeout' }, 'Missed call'],
    ['m.call.hangup', { reason: 'user_busy' }, 'Call declined'],
    ['m.call.reject', {}, 'Call declined'],
    ['m.call.hangup', { reason: 'user_hangup' }, 'Call ended'],
    ['m.call.hangup', {}, 'Call ended'],
  ])('words %s %j as %s', (type, content, body) => {
    expect(line(legacy(type, content))).toMatchObject({
      body,
      systemCategory: 'call',
    });
  });

  it.each(['answer', 'candidates', 'select_answer', 'negotiate'])(
    'hides m.call.%s',
    (kind) => {
      expect(isPresentableSystemEvent(legacy(`m.call.${kind}`))).toBe(false);
    },
  );

  it('is presentable only when decrypted and not redacted', () => {
    for (const type of ['m.call.invite', 'm.call.hangup', 'm.call.reject']) {
      expect(isPresentableSystemEvent(legacy(type))).toBe(true);
      expect(
        isPresentableSystemEvent(
          stateEvent({ ...{ type }, state: false, redacted: true }),
        ),
      ).toBe(false);
    }
    expect(isPresentableSystemEvent(legacy('m.room.encrypted'))).toBe(false);
  });
});

describe('describeTimelineEvent — membership', () => {
  it('joins, invites, knocks', () => {
    expect(membership('join')).toBe('Bob joined the room');
    expect(membership('invite')).toBe('Mod invited Bob');
    expect(membership('knock')).toBe('Bob requested to join');
  });

  it('leaving vs being removed vs unbanning', () => {
    expect(membership('leave', { sender: '@bob:hs' })).toBe(
      'Bob left the room',
    );
    expect(
      membership('leave', {
        sender: '@bob:hs',
        prevContent: { membership: 'invite' },
      }),
    ).toBe('Bob rejected the invitation');
    expect(membership('leave', { content: { reason: 'spam' } })).toBe(
      'Mod removed Bob: spam',
    );
    expect(membership('leave', { prevContent: { membership: 'invite' } })).toBe(
      "Mod withdrew Bob's invitation",
    );
    expect(membership('leave', { prevContent: { membership: 'ban' } })).toBe(
      'Mod unbanned Bob',
    );
  });

  it('bans with and without a reason', () => {
    expect(membership('ban', { content: { reason: 'abuse' } })).toBe(
      'Mod banned Bob: abuse',
    );
    expect(membership('ban')).toBe('Mod banned Bob');
  });

  it('display-name and avatar changes on an existing member', () => {
    expect(
      membership('join', {
        content: { displayname: 'Bobby' },
        prevContent: { membership: 'join', displayname: 'Bob' },
      }),
    ).toBe('Bob changed their display name to "Bobby"');
    expect(
      membership('join', {
        content: { avatar_url: 'mxc://hs/2' },
        prevContent: { membership: 'join', avatar_url: 'mxc://hs/1' },
      }),
    ).toBe('Bob changed their profile picture');
  });

  it('returns null for a no-op repeat join (nothing changed)', () => {
    expect(
      membership('join', {
        content: { displayname: 'Bob', avatar_url: 'mxc://x' },
        prevContent: {
          membership: 'join',
          displayname: 'Bob',
          avatar_url: 'mxc://x',
        },
      }),
    ).toBeNull();
  });
});

describe('describeTimelineEvent — room state', () => {
  it('name set / changed / removed', () => {
    expect(
      text(
        stateEvent({ type: 'm.room.name', content: { name: 'General' } }),
        room,
      ),
    ).toBe('Mod set the room name to "General"');
    expect(
      text(
        stateEvent({
          type: 'm.room.name',
          content: { name: 'Lobby' },
          prevContent: { name: 'General' },
        }),
        room,
      ),
    ).toBe('Mod changed the room name to "Lobby"');
    expect(
      text(
        stateEvent({ type: 'm.room.name', prevContent: { name: 'General' } }),
        room,
      ),
    ).toBe('Mod removed the room name');
  });

  it('topic, avatar, alias, join rules, history, guests, encryption, create', () => {
    const d = (type: string, content: Record<string, unknown> = {}) =>
      text(stateEvent({ type, content }), room);

    expect(d('m.room.topic', { topic: 'hi' })).toBe('Mod set the room topic');
    expect(d('m.room.avatar', { url: 'mxc://x' })).toBe(
      'Mod changed the room avatar',
    );
    expect(
      text(
        stateEvent({
          type: 'm.room.avatar',
          prevContent: { url: 'mxc://old' },
        }),
        room,
      ),
    ).toBe('Mod removed the room avatar');
    expect(d('m.room.canonical_alias', { alias: '#x:hs' })).toBe(
      'Mod set the main address to #x:hs',
    );
    expect(d('m.room.join_rules', { join_rule: 'public' })).toBe(
      'Mod made the room public (anyone can join)',
    );
    expect(d('m.room.join_rules', { join_rule: 'invite' })).toBe(
      'Mod made the room invite-only',
    );
    expect(
      d('m.room.history_visibility', { history_visibility: 'shared' }),
    ).toBe(
      'Mod made future room history visible to members, including history from before they joined',
    );
    expect(d('m.room.guest_access', { guest_access: 'forbidden' })).toBe(
      'Mod stopped guests from joining',
    );
    expect(
      d('m.room.server_acl', { allow: ['*'], deny: ['evil.example'] }),
    ).toBe('Mod changed which servers can take part in this room');
    expect(d('m.room.encryption')).toBe('Mod turned on end-to-end encryption');
    expect(d('m.room.create')).toBe('Mod created the room');
  });

  it('falls back to the bare id when the actor is unknown', () => {
    expect(
      text(
        stateEvent({
          type: 'm.room.name',
          content: { name: 'X' },
          sender: '@ghost:hs',
        }),
        room,
      ),
    ).toBe('@ghost:hs set the room name to "X"');
  });

  it('returns null for an unsupported state type', () => {
    expect(text(stateEvent({ type: 'm.room.pinned_events' }), room)).toBeNull();
  });

  it('drops a re-assert that did not change the value (no spurious "changed")', () => {
    const noop = (type: string, content: Record<string, unknown>) =>
      text(stateEvent({ type, content, prevContent: content }), room);

    expect(noop('m.room.name', { name: 'General' })).toBeNull();
    expect(noop('m.room.topic', { topic: 'hi' })).toBeNull();
    expect(noop('m.room.join_rules', { join_rule: 'invite' })).toBeNull();
    expect(
      noop('m.room.history_visibility', { history_visibility: 'shared' }),
    ).toBeNull();
    expect(
      noop('m.room.guest_access', { guest_access: 'forbidden' }),
    ).toBeNull();
    expect(noop('m.room.avatar', { url: 'mxc://x' })).toBeNull();
    expect(
      noop('m.room.server_acl', {
        allow: ['*'],
        deny: ['evil.example'],
        allow_ip_literals: false,
      }),
    ).toBeNull();
    // An ACL that changes only one of its three fields is still a change.
    expect(
      text(
        stateEvent({
          type: 'm.room.server_acl',
          content: { allow: ['*'], deny: ['evil.example'] },
          prevContent: {
            allow: ['*'],
            deny: ['evil.example'],
            allow_ip_literals: false,
          },
        }),
        room,
      ),
    ).toBe('Mod changed which servers can take part in this room');
    // A genuine change still renders.
    expect(
      text(
        stateEvent({
          type: 'm.room.name',
          content: { name: 'Lobby' },
          prevContent: { name: 'General' },
        }),
        room,
      ),
    ).toBe('Mod changed the room name to "Lobby"');
  });

  it('distinguishes changing from removing name/topic/alias', () => {
    const d = (
      type: string,
      content: Record<string, unknown>,
      prevContent: Record<string, unknown> = {},
    ) => text(stateEvent({ type, content, prevContent }), room);

    expect(d('m.room.topic', { topic: 'new' }, { topic: 'old' })).toBe(
      'Mod changed the room topic',
    );
    expect(d('m.room.topic', {}, { topic: 'old' })).toBe(
      'Mod removed the room topic',
    );
    expect(d('m.room.canonical_alias', {}, { alias: '#x:hs' })).toBe(
      'Mod removed the main address',
    );
  });

  it('covers the remaining join-rule / history / guest / knock variants', () => {
    const d = (type: string, content: Record<string, unknown>) =>
      text(stateEvent({ type, content }), room);

    expect(d('m.room.join_rules', { join_rule: 'knock' })).toBe(
      'Mod allowed people to request to join',
    );
    expect(d('m.room.join_rules', { join_rule: 'restricted' })).toBe(
      'Mod changed who can join the room',
    );
    expect(
      d('m.room.history_visibility', { history_visibility: 'world_readable' }),
    ).toBe(
      'Mod made future room history visible to anyone, even without joining',
    );
    for (const unknown of ['nonsense', 'constructor', '__proto__']) {
      expect(
        d('m.room.history_visibility', { history_visibility: unknown }),
      ).toBe('Mod changed who can read history');
    }
    expect(d('m.room.guest_access', { guest_access: 'can_join' })).toBe(
      'Mod allowed guests to join',
    );
    expect(
      text(
        stateEvent({
          type: 'm.room.member',
          stateKey: '@bob:hs',
          sender: '@bob:hs',
          content: { membership: 'leave' },
          prevContent: { membership: 'knock' },
        }),
        room,
      ),
    ).toBe('Bob cancelled their request to join');
  });
});

describe('system event presentation model', () => {
  it('projects an event into a kind:"event" view carrying the summary', () => {
    const event = stateEvent({
      type: 'm.room.name',
      content: { name: 'General' },
      sender: '@actor:hs',
      id: '$name',
      ts: 4242,
    });
    const normalized = normalizeTimelineEvent(client, room, event, null, false);
    const view = normalized ? presentNormalizedTimelineEvent(normalized) : null;

    expect(view?.kind).toBe('event');
    expect(view?.summary).toBe('Mod set the room name to "General"');
    expect(view?.body).toBe('Mod set the room name to "General"');
    expect(view?.id).toBe('$name');
    expect(view?.timestamp).toBe(4242);
    expect(view?.senderName).toBe('Mod');
    expect(view?.isOwn).toBe(false);
    expect(view?.reactions).toEqual([]);
    expect(view?.readReceipts).toEqual([]);
  });
});

// The category is what the Settings → Appearance toggles switch on, and membership vs
// profile is the subtle one: both are m.room.member events, told apart only by comparing
// the previous content. Getting that wrong would hide the wrong half of the churn.
describe('describeTimelineEvent — categories', () => {
  const categoryOf = (event: MatrixEvent): SystemLineCategory | null => {
    const normalized = normalizeTimelineEvent(client, room, event, null, false);
    return normalized
      ? (presentNormalizedTimelineEvent(normalized)?.systemCategory ?? null)
      : null;
  };

  const member = (
    membershipTo: string,
    extra: Partial<EventInit> = {},
  ): MatrixEvent =>
    stateEvent({
      type: 'm.room.member',
      stateKey: '@bob:hs',
      content: { membership: membershipTo, ...(extra.content ?? {}) },
      prevContent: extra.prevContent,
      sender: extra.sender ?? '@actor:hs',
    });

  it('treats real membership transitions as membership', () => {
    expect(categoryOf(member('join'))).toBe('membership');
    expect(categoryOf(member('invite'))).toBe('membership');
    expect(categoryOf(member('knock'))).toBe('membership');
    expect(categoryOf(member('ban'))).toBe('membership');
    expect(
      categoryOf(member('leave', { prevContent: { membership: 'join' } })),
    ).toBe('membership');
    // An unban and a kick are both `leave` transitions, still membership.
    expect(
      categoryOf(member('leave', { prevContent: { membership: 'ban' } })),
    ).toBe('membership');
  });

  // join → join carrying a new displayname/avatar: the same event type as above, but the
  // user asked for these separately because they are the noisiest.
  it('treats a join→join profile change as profile', () => {
    expect(
      categoryOf(
        member('join', {
          content: { membership: 'join', displayname: 'Bobby' },
          prevContent: { membership: 'join', displayname: 'Bob' },
        }),
      ),
    ).toBe('profile');
    expect(
      categoryOf(
        member('join', {
          content: { membership: 'join', avatar_url: 'mxc://new' },
          prevContent: { membership: 'join', avatar_url: 'mxc://old' },
        }),
      ),
    ).toBe('profile');
  });

  it('treats room-state changes as room', () => {
    const forType = (type: string, content: Record<string, unknown> = {}) =>
      categoryOf(stateEvent({ type, content }));

    expect(forType('m.room.name', { name: 'General' })).toBe('room');
    expect(forType('m.room.topic', { topic: 'hi' })).toBe('room');
    expect(forType('m.room.avatar', { url: 'mxc://x' })).toBe('room');
    expect(forType('m.room.canonical_alias', { alias: '#x:hs' })).toBe('room');
    expect(forType('m.room.join_rules', { join_rule: 'public' })).toBe('room');
    expect(
      forType('m.room.history_visibility', { history_visibility: 'shared' }),
    ).toBe('room');
    expect(forType('m.room.guest_access', { guest_access: 'can_join' })).toBe(
      'room',
    );
    expect(forType('m.room.server_acl', { allow: ['*'] })).toBe('room');
    expect(forType('m.room.encryption')).toBe('room');
    expect(forType('m.room.create')).toBe('room');
  });
});
