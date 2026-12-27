import type { IMinimalEvent, IRoomEvent, IStateEvent } from 'matrix-js-sdk';
import type { MSC3575RoomData } from 'matrix-js-sdk/lib/sliding-sync';
import { describe, expect, it } from 'vitest';
import {
  mergeRoom,
  replayExtensions,
  replayRooms,
  type SnapshotRoom,
} from './sliding-sync-snapshot';

const ROOM = '!r:hs';

function msg(id: string, ts = 1): IRoomEvent {
  return {
    event_id: id,
    type: 'm.room.message',
    sender: '@u:hs',
    origin_server_ts: ts,
    content: { body: id },
  };
}

function state(type: string, key: string, body: string, ts = 1): IStateEvent {
  return {
    ...msg(`$${type}${key}${body}`, ts),
    type,
    state_key: key,
    content: { body },
  };
}

function data(partial: Partial<MSC3575RoomData>): MSC3575RoomData {
  // A real response omits unchanged scalars such as the name.
  return { required_state: [], timeline: [], ...partial } as MSC3575RoomData;
}

function msgs(prefix: string, count: number): IRoomEvent[] {
  return Array.from({ length: count }, (_, i) => msg(`${prefix}${i}`));
}

const merge = (prev: SnapshotRoom | undefined, d?: MSC3575RoomData) =>
  mergeRoom(prev, ROOM, d, {});

describe('sliding sync snapshot', () => {
  it('merges required state by type and state key', () => {
    const first = merge(
      undefined,
      data({
        required_state: [
          state('m.room.topic', '', 'old'),
          state('m.space.child', '!a', 'a'),
        ],
      }),
    );
    const second = merge(
      first,
      data({
        required_state: [
          state('m.room.topic', '', 'new'),
          state('m.space.child', '!b', 'b'),
        ],
      }),
    );

    const topic = second.requiredState.filter((e) => e.type === 'm.room.topic');
    expect(topic.map((e) => e.content['body'])).toEqual(['new']);
    expect(
      second.requiredState.filter((e) => e.type === 'm.space.child'),
    ).toHaveLength(2);
  });

  it('appends unknown events and keeps their prev_batch', () => {
    const a = merge(
      undefined,
      data({ timeline: [msg('$1'), msg('$2')], prev_batch: 'p1' }),
    );
    const b = merge(a, data({ timeline: [msg('$3')], prev_batch: 'p3' }));

    expect(b.chunks.map((c) => c.prevBatch)).toEqual(['p1', 'p3']);
    expect(b.chunks[1].events.map((e) => e.event_id)).toEqual(['$3']);
  });

  it("replays the oldest event's own prev_batch after the room was sent again", () => {
    const history = msgs('$', 200);
    const send = (room: SnapshotRoom | undefined, from: number, to: number) =>
      merge(
        room,
        data({
          timeline: history.slice(from, to),
          prev_batch: `before-${history[from].event_id}`,
        }),
      );
    // The latest 50 again, 20 of them new, then one message at a time.
    let room = send(send(undefined, 0, 50), 20, 70);
    for (let next = 70; next < 200; next++) {
      room = send(room, next, next + 1);
      const replay = replayRooms([room])[ROOM];
      expect(replay.prev_batch).toBe(`before-${replay.timeline[0].event_id}`);
    }
  });

  it('keeps trimming after a response that brought older and newer events', () => {
    const history = msgs('$', 600);
    let room = merge(
      undefined,
      data({ timeline: [history[48]], prev_batch: 'before-$48' }),
    );
    room = merge(
      room,
      data({
        timeline: history.slice(0, 50),
        prev_batch: 'before-$0',
        expanded_timeline: true,
      }),
    );
    for (let next = 50; next < 600; next++) {
      room = merge(
        room,
        data({ timeline: [history[next]], prev_batch: `before-$${next}` }),
      );
    }

    expect(replayRooms([room])[ROOM].timeline.length).toBeLessThan(100);
  });

  it.each([['expanded_timeline'], ['initial']] as const)(
    'prepends the older events of a %s response',
    (flag) => {
      const tail = merge(undefined, data({ timeline: [msg('$Z')] }));
      const room = merge(
        tail,
        data({
          [flag]: true,
          prev_batch: 'pb',
          timeline: [msg('$A'), msg('$B'), msg('$Z')],
        }),
      );

      expect(
        room.chunks.flatMap((c) => c.events.map((e) => e.event_id)),
      ).toEqual(['$A', '$B', '$Z']);
      expect(room.chunks[0].prevBatch).toBe('pb');
    },
  );

  it('keeps new events after the known one', () => {
    const tail = merge(undefined, data({ timeline: [msg('$A')] }));
    const room = merge(tail, data({ timeline: [msg('$A'), msg('$B')] }));

    expect(room.chunks.flatMap((c) => c.events.map((e) => e.event_id))).toEqual(
      ['$A', '$B'],
    );
  });

  it('a limited response without overlap replaces the tail', () => {
    const a = merge(
      undefined,
      data({ timeline: [msg('$1')], prev_batch: 'p1' }),
    );
    const b = merge(
      a,
      data({ timeline: [msg('$9')], limited: true, prev_batch: 'p9' }),
    );

    expect(b.chunks).toEqual([{ prevBatch: 'p9', events: [msg('$9')] }]);
  });

  it('drops the oldest chunk only while 50 events remain', () => {
    const small = merge(
      merge(undefined, data({ timeline: msgs('a', 50), prev_batch: 'pa' })),
      data({ timeline: msgs('b', 10), prev_batch: 'pb' }),
    );
    expect(small.chunks.map((c) => c.prevBatch)).toEqual(['pa', 'pb']);

    let room = merge(
      undefined,
      data({ timeline: msgs('a', 50), prev_batch: 'pa' }),
    );
    room = merge(room, data({ timeline: msgs('b', 50), prev_batch: 'pb' }));
    room = merge(room, data({ timeline: msgs('c', 10), prev_batch: 'pc' }));
    expect(room.chunks.map((c) => c.prevBatch)).toEqual(['pb', 'pc']);
  });

  it('keeps the oldest chunk when the next one has no prev_batch', () => {
    let room = merge(
      undefined,
      data({ timeline: msgs('a', 50), prev_batch: 'pa' }),
    );
    room = merge(room, data({ timeline: msgs('b', 50) }));
    room = merge(room, data({ timeline: msgs('c', 10) }));

    expect(room.chunks).toHaveLength(3);
  });

  it('drops a chunk without a prev_batch together with the ones before it', () => {
    let room = merge(
      undefined,
      data({ timeline: msgs('a', 50), prev_batch: 'pa' }),
    );
    room = merge(room, data({ timeline: msgs('b', 1) }));
    room = merge(room, data({ timeline: msgs('c', 50), prev_batch: 'pc' }));

    expect(room.chunks.map((c) => c.prevBatch)).toEqual(['pc']);
  });

  it("folds a dropped chunk's state events into required state", () => {
    const member = state('m.room.member', '@x:hs', 'join');
    let room = merge(
      undefined,
      data({ timeline: [member, ...msgs('a', 49)], prev_batch: 'pa' }),
    );
    room = merge(room, data({ timeline: msgs('b', 50), prev_batch: 'pb' }));
    room = merge(room, data({ timeline: msgs('c', 1), prev_batch: 'pc' }));

    expect(room.chunks.map((c) => c.prevBatch)).toEqual(['pb', 'pc']);
    expect(room.requiredState).toContainEqual(member);
  });

  it('does not let a dropped older state event override a newer one', () => {
    const oldTopic = state('m.room.topic', '', 'old', 1);
    let room = merge(
      undefined,
      data({
        timeline: [oldTopic, ...msgs('a', 49)],
        prev_batch: 'pa',
        required_state: [state('m.room.topic', '', 'new', 5)],
      }),
    );
    room = merge(room, data({ timeline: msgs('b', 50), prev_batch: 'pb' }));
    room = merge(room, data({ timeline: msgs('c', 1), prev_batch: 'pc' }));

    expect(room.requiredState.map((e) => e.content['body'])).toEqual(['new']);
  });

  it('drops invite_state when a later response has none', () => {
    const invite = [state('m.room.member', '@me:hs', 'invite')];
    const a = merge(undefined, data({ invite_state: invite }));
    expect(a.fields.invite_state).toEqual(invite);

    const b = merge(a, data({}));
    expect(b.fields.invite_state).toBeUndefined();
  });

  it('overwrites scalars only when present', () => {
    const a = merge(undefined, data({ name: 'A', notification_count: 3 }));
    const b = merge(a, data({ name: 'B' }));

    expect(b.fields.name).toBe('B');
    expect(b.fields.notification_count).toBe(3);
  });

  it("moves a user's receipt to their newest event", () => {
    const receipt = (id: string): IMinimalEvent => ({
      type: 'm.receipt',
      content: { [id]: { 'm.read': { '@u:hs': { ts: 1 } } } },
    });
    const a = mergeRoom(undefined, ROOM, undefined, {
      receipt: receipt('$old'),
    });
    const b = mergeRoom(a, ROOM, undefined, { receipt: receipt('$new') });

    expect(b.receipt?.content).toEqual({
      $new: { 'm.read': { '@u:hs': { ts: 1 } } },
    });
  });

  it('merges account data by type', () => {
    const ev = (body: string, type: string): IMinimalEvent => ({
      type,
      content: { body },
    });
    const a = mergeRoom(undefined, ROOM, undefined, {
      accountData: [ev('1', 'x'), ev('1', 'y')],
    });
    const b = mergeRoom(a, ROOM, undefined, { accountData: [ev('2', 'x')] });

    expect(b.accountData['x'].content['body']).toBe('2');
    expect(b.accountData['y'].content['body']).toBe('1');
  });

  it('replays with initial set and the oldest prev_batch', () => {
    let room = merge(
      undefined,
      data({
        name: 'Room',
        required_state: [state('m.room.topic', '', 't')],
        timeline: [msg('$1')],
        prev_batch: 'p1',
      }),
    );
    room = merge(room, data({ timeline: [msg('$2')], prev_batch: 'p2' }));

    const replay = replayRooms([room])[ROOM];
    expect(replay).toMatchObject({
      name: 'Room',
      initial: true,
      prev_batch: 'p1',
    });
    expect(replay).not.toHaveProperty('limited');
    expect(replay.timeline.map((e) => e.event_id)).toEqual(['$1', '$2']);
    expect(replay.num_live).toBeUndefined();
  });

  it('omits prev_batch and name when the snapshot has none', () => {
    const room = merge(undefined, data({ timeline: [msg('$1')] }));

    const replay = replayRooms([room])[ROOM];
    expect(replay).not.toHaveProperty('prev_batch');
    expect(replay).not.toHaveProperty('name');
  });

  it('replays extensions for rooms and global account data', () => {
    const receipt: IMinimalEvent = { type: 'm.receipt', content: {} };
    const room = mergeRoom(undefined, ROOM, undefined, {
      receipt,
      accountData: [{ type: 'm.fully_read', content: {} }],
    });
    const global: IMinimalEvent = { type: 'm.push_rules', content: {} };

    expect(replayExtensions([room], [global])).toEqual({
      account_data: {
        global: [global],
        rooms: { [ROOM]: [{ type: 'm.fully_read', content: {} }] },
      },
      receipts: { rooms: { [ROOM]: receipt } },
    });
  });
});
