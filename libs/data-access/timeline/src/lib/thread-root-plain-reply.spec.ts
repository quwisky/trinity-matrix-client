import {
  FeatureSupport,
  MatrixEvent,
  Room,
  THREAD_RELATION_TYPE,
  Thread,
  createClient,
  type IRoomEvent,
} from 'matrix-js-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isThreadReply } from '@trinity/util/matrix';
import { isRoomTimelineRow } from './normalize-timeline-event';
import { ThreadsService } from './threads.service';

// A real SDK client, Room and Thread: which timeline an event lives in is the SDK's own
// bookkeeping (it marks a plain reply to a thread root with the thread as well), and a
// hand-rolled fake would only restate the answer.

const ROOT = '$root';

function message(
  id: string,
  ts: number,
  relatesTo?: Record<string, unknown>,
): IRoomEvent {
  return {
    event_id: id,
    room_id: '!r:hs',
    type: 'm.room.message',
    sender: '@me:hs',
    origin_server_ts: ts,
    content: {
      msgtype: 'm.text',
      body: id,
      ...(relatesTo ? { 'm.relates_to': relatesTo } : {}),
    },
    unsigned: {},
  };
}

const inThread = (replyTo = ROOT) => ({
  rel_type: THREAD_RELATION_TYPE.name,
  event_id: ROOT,
  is_falling_back: replyTo === ROOT,
  'm.in_reply_to': { event_id: replyTo },
});
const replyTo = (id: string) => ({ 'm.in_reply_to': { event_id: id } });

/**
 * A room holding an opened thread of one reply, then `later` delivered by one sync. `earlier`
 * arrives after the root and before its first thread message, so before the thread exists.
 */
async function roomWith(later: IRoomEvent[], earlier: IRoomEvent[] = []) {
  Thread.setServerSideSupport(FeatureSupport.Stable);
  const threaded = message('$threaded', 2, inThread());
  const client = createClient({
    baseUrl: 'https://hs',
    userId: '@me:hs',
    // The thread asks the server for its root and its replies, which lists thread messages only.
    fetchFn: (input) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            String(input).includes('/relations/')
              ? { chunk: [threaded] }
              : message(ROOT, 1),
          ),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      ),
  });
  // `threadSupport` is a startClient option; the client is never started here.
  vi.spyOn(client, 'supportsThreads').mockReturnValue(true);
  const room = new Room('!r:hs', client, '@me:hs');
  vi.spyOn(client, 'getRoom').mockReturnValue(room);
  const add = (events: IRoomEvent[]) =>
    room.addLiveEvents(
      events.map((event) => new MatrixEvent(event)),
      { addToState: false },
    );
  await add([message(ROOT, 1)]);
  if (earlier.length > 0) await add(earlier);
  await add([threaded]);
  await vi.waitFor(() =>
    expect(room.getThread(ROOT)?.initialEventsFetched).toBe(true),
  );
  await add(later);
  const event = (id: string) => {
    const found = room.findEventById(id);
    if (!found) throw new Error(`${id} is not in the room`);
    return found;
  };
  const roomRows = room
    .getLiveTimeline()
    .getEvents()
    .filter((e) => isRoomTimelineRow(e, room))
    .map((e) => e.getId());
  return { room, event, roomRows };
}

afterEach(() => Thread.setServerSideSupport(FeatureSupport.None));

describe('room timeline rows around a thread', () => {
  it('shows a plain reply to a thread root, though the SDK marks it with the thread', async () => {
    const { room, event, roomRows } = await roomWith([
      message('$plain', 3, replyTo(ROOT)),
    ]);

    expect(event('$plain').threadRootId).toBe(ROOT);
    expect(isThreadReply(event('$plain'), room)).toBe(false);
    expect(roomRows).toEqual([ROOT, '$plain']);
    // The SDK stamps the reply with the thread, then the thread's own timeline refuses it.
    expect(room.getThread(ROOT)?.events.map((e) => e.getId())).toEqual([
      ROOT,
      '$threaded',
    ]);
  });

  it('keeps a reaction to and an edit of that plain reply with the room', async () => {
    const { room, event, roomRows } = await roomWith([
      message('$plain', 3, replyTo(ROOT)),
      {
        ...message('$reaction', 4),
        type: 'm.reaction',
        content: {
          'm.relates_to': {
            rel_type: 'm.annotation',
            event_id: '$plain',
            key: '👍',
          },
        },
      },
      message('$edit', 5, { rel_type: 'm.replace', event_id: '$plain' }),
    ]);

    expect(isThreadReply(event('$reaction'), room)).toBe(false);
    expect(isThreadReply(event('$edit'), room)).toBe(false);
    expect(event('$plain').replacingEventId()).toBe('$edit');
    expect(roomRows).toEqual([ROOT, '$plain']);
  });

  it('shows a reply to that plain reply, in the same sync or a later one', async () => {
    const { room, event, roomRows } = await roomWith([
      message('$plain', 3, replyTo(ROOT)),
      message('$chained', 4, replyTo('$plain')),
    ]);
    await room.addLiveEvents(
      [new MatrixEvent(message('$later', 5, replyTo('$chained')))],
      { addToState: false },
    );

    expect(isThreadReply(event('$chained'), room)).toBe(false);
    expect(isThreadReply(event('$later'), room)).toBe(false);
    expect(roomRows).toEqual([ROOT, '$plain', '$chained']);
  });

  it('shows a reply to a plain reply older than the thread, which the SDK lists in the thread too', async () => {
    const { room, event, roomRows } = await roomWith(
      [message('$chained', 4, replyTo('$early'))],
      [message('$early', 1.5, replyTo(ROOT))],
    );

    // Nothing marked the early reply, so the SDK follows the chain to the root and files the
    // later reply under both. The thread panel leaves out what lives in the room.
    expect(event('$early').threadRootId).toBeUndefined();
    const thread = room.getThread(ROOT);
    expect(thread?.events.map((e) => e.getId())).toContain('$chained');
    expect(isThreadReply(event('$chained'), room)).toBe(false);
    expect(room.eventShouldLiveIn(event('$chained')).shouldLiveInRoom).toBe(
      true,
    );
    expect(roomRows).toEqual([ROOT, '$early', '$chained']);
    // The panel's own ordering, which reads none of the service's state when given the thread.
    const panel = (
      ThreadsService.prototype as unknown as {
        orderedThreadEvents(
          room: Room,
          rootEventId: string,
          thread: Thread | null,
        ): MatrixEvent[];
      }
    ).orderedThreadEvents(room, ROOT, thread);
    expect(panel.map((e) => e.getId())).toEqual([ROOT, '$threaded']);
    expect(thread?.length).toBe(1);
    expect(thread?.replyToEvent?.getId()).toBe('$threaded');
  });

  it('keeps a thread message and a reply inside the thread out of the room', async () => {
    const { room, event, roomRows } = await roomWith([
      message('$inner', 3, inThread('$threaded')),
      // A client that knows no threads replies inside one without the thread relation.
      message('$unaware', 4, replyTo('$threaded')),
    ]);

    expect(isThreadReply(event('$threaded'), room)).toBe(true);
    expect(isThreadReply(event('$inner'), room)).toBe(true);
    expect(isThreadReply(event('$unaware'), room)).toBe(true);
    expect(isThreadReply(event(ROOT), room)).toBe(false);
    expect(roomRows).toEqual([ROOT]);
  });

  it('leaves the thread reply count to thread messages', async () => {
    const { room } = await roomWith([
      message('$plain', 3, replyTo(ROOT)),
      message('$chained', 4, replyTo('$plain')),
    ]);

    expect(room.getThread(ROOT)?.length).toBe(1);
    expect(room.getThread(ROOT)?.replyToEvent?.getId()).toBe('$threaded');
  });
});
