import {
  ConditionKind,
  MatrixEvent,
  Room,
  createClient,
  type IPushRules,
} from 'matrix-js-sdk';
import { describe, expect, it } from 'vitest';

// Pins why the open app stays quiet for poll votes and live-location positions: once decrypted,
// their type matches none of the server's notifying rules, which test `m.room.message` (or
// `m.room.encrypted` before decryption). This fails if a default rule starts matching these types,
// and the in-app path would then need its own filter like the phone push services.
const ROOM = '!r:hs';
const ME = '@me:hs';

const rule = (
  ruleId: string,
  conditions: unknown[],
  actions: unknown[] = ['notify'],
) => ({ rule_id: ruleId, default: true, enabled: true, conditions, actions });
const type = (pattern: string) => ({
  kind: ConditionKind.EventMatch,
  key: 'type',
  pattern,
});
const twoMembers = {
  kind: ConditionKind.RoomMemberCount,
  is: '2',
};

// Synapse's notifying underride rules for messages, plus its unencrypted poll-vote override.
const SERVER_RULES = {
  global: {
    override: [
      rule(
        '.org.matrix.msc3930.rule.poll_response',
        [type('org.matrix.msc3381.poll.response')],
        [],
      ),
    ],
    content: [],
    room: [],
    sender: [],
    underride: [
      rule('.m.rule.encrypted_room_one_to_one', [
        twoMembers,
        type('m.room.encrypted'),
      ]),
      rule('.m.rule.room_one_to_one', [twoMembers, type('m.room.message')]),
      rule('.m.rule.message', [type('m.room.message')]),
      rule('.m.rule.encrypted', [type('m.room.encrypted')]),
    ],
  },
} as unknown as IPushRules;

function client() {
  const matrix = createClient({ baseUrl: 'https://hs', userId: ME });
  matrix.pushRules = SERVER_RULES;
  const room = new Room(ROOM, matrix, ME);
  room.currentState.setJoinedMemberCount(2);
  matrix.store.storeRoom(room);
  return matrix;
}

const decrypted = (eventType: string) =>
  new MatrixEvent({
    type: eventType,
    room_id: ROOM,
    sender: '@alice:hs',
    event_id: `$${eventType}`,
    content: {
      'm.relates_to': { rel_type: 'm.reference', event_id: '$start' },
    },
  });

describe('quiet event types in the app', () => {
  it.each([
    'org.matrix.msc3381.poll.response',
    'm.poll.response',
    'org.matrix.msc3672.beacon',
    'm.beacon',
  ])('does not notify for a decrypted %s', (eventType) => {
    // NotificationService notifies only on `notify === true`.
    expect(
      client().getPushActionsForEvent(decrypted(eventType), true)?.notify,
    ).not.toBe(true);
  });

  it('still notifies for a message in the same room', () => {
    const message = new MatrixEvent({
      type: 'm.room.message',
      room_id: ROOM,
      sender: '@alice:hs',
      event_id: '$m',
      content: { msgtype: 'm.text', body: 'hi' },
    });
    expect(client().getPushActionsForEvent(message, true)?.notify).toBe(true);
  });
});
