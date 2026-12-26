import {
  ClientEvent,
  EventType,
  KnownMembership,
  MatrixEvent,
  Room,
  RoomStateEvent,
  type IStateEventWithRoomId,
  type MatrixClient,
} from 'matrix-js-sdk';
import {
  SlidingSyncEvent,
  type MSC3575RoomData,
  type SlidingSync,
} from 'matrix-js-sdk/lib/sliding-sync';
import { TypedEventEmitter } from 'matrix-js-sdk/lib/models/typed-event-emitter';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { refreshKeyRecipients } from './key-recipient-refresh';

const ROOM = '!r:hs';

const member = (
  userId: string,
  membership: string,
  id: string,
): IStateEventWithRoomId =>
  ({
    type: EventType.RoomMember,
    state_key: userId,
    sender: userId,
    event_id: id,
    room_id: ROOM,
    origin_server_ts: 1,
    content: { membership },
  }) as IStateEventWithRoomId;

function setup() {
  const chunk = { current: [member('@bob:hs', 'join', '$bob')] };
  const members = vi.fn(async () => ({ chunk: chunk.current }));
  const client = Object.assign(new TypedEventEmitter(), {
    members,
    getUserId: () => '@me:hs',
    getEventMapper: () => (event: object) => new MatrixEvent(event),
  }) as unknown as MatrixClient;
  const open = new Set<string>();
  const slidingSync = Object.assign(new TypedEventEmitter(), {
    getRoomSubscriptions: () => open,
  }) as unknown as SlidingSync;
  refreshKeyRecipients(client, slidingSync);

  const room = new Room(ROOM, client, '@me:hs');
  room.currentState.setStateEvents([
    new MatrixEvent(member('@bob:hs', 'join', '$bob')),
  ]);
  client.emit(ClientEvent.Room, room);
  const recipients = async () =>
    (await room.getEncryptionTargetMembers()).map(({ userId }) => userId);
  const answer = (data: Partial<MSC3575RoomData>) =>
    slidingSync.emit(SlidingSyncEvent.RoomData, ROOM, {
      required_state: [],
      timeline: [],
      ...data,
    } as unknown as MSC3575RoomData);
  return { chunk, members, open, room, client, recipients, answer };
}

describe('refreshKeyRecipients', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the members once, then trusts them until an answer may hide a change', async () => {
    const { members, recipients, answer } = setup();
    expect(await recipients()).toEqual(['@bob:hs']);
    expect(await recipients()).toEqual(['@bob:hs']);
    answer({ timeline: [{ type: 'm.room.message' }] as never });
    await recipients();
    expect(members).toHaveBeenCalledTimes(1);
  });

  it('drops a member who left behind a gap in the answer', async () => {
    const { chunk, recipients, answer } = setup();
    await recipients();
    chunk.current = [member('@bob:hs', KnownMembership.Leave, '$left')];
    answer({ limited: true });
    expect(await recipients()).toEqual([]);
  });

  it('adds a member whose first join arrived only in the timeline', async () => {
    const { chunk, recipients, answer } = setup();
    await recipients();
    const join = member('@carol:hs', 'join', '$carol');
    chunk.current = [...chunk.current, join];
    answer({ timeline: [join] });
    expect(await recipients()).toEqual(['@bob:hs', '@carol:hs']);
  });

  it('leaves the open room alone, whose state arrives in full', async () => {
    const { members, open, recipients, answer } = setup();
    await recipients();
    open.add(ROOM);
    answer({ limited: true });
    await recipients();
    expect(members).toHaveBeenCalledTimes(1);
  });

  it('reads again when a change arrives while the members load', async () => {
    const { chunk, members, recipients, answer } = setup();
    let release = () => undefined as void;
    members.mockImplementationOnce(async () => {
      const old = chunk.current;
      await new Promise<void>((resolve) => (release = resolve));
      return { chunk: old };
    });
    const asked = recipients();
    await vi.waitFor(() => expect(members).toHaveBeenCalled());
    chunk.current = [member('@bob:hs', KnownMembership.Leave, '$left')];
    answer({ limited: true });
    release();
    expect(await asked).toEqual([]);
    expect(members).toHaveBeenCalledTimes(2);
  });

  it.each(['required_state', 'timeline'])(
    'reads again when a change in %s of the open room arrives while the members load',
    async (part) => {
      const { chunk, members, open, room, recipients, answer } = setup();
      open.add(ROOM);
      let release = () => undefined as void;
      members.mockImplementationOnce(async () => {
        const old = chunk.current;
        await new Promise<void>((resolve) => (release = resolve));
        return { chunk: old };
      });
      const asked = recipients();
      await vi.waitFor(() => expect(members).toHaveBeenCalled());
      const left = member('@bob:hs', KnownMembership.Leave, '$left');
      chunk.current = [left];
      answer({ [part]: [left] });
      room.currentState.setStateEvents([new MatrixEvent(left)]);
      const memberships: unknown[] = [];
      room.currentState.on(
        RoomStateEvent.Members,
        (_event, _state, { membership }) => memberships.push(membership),
      );
      release();
      expect(await asked).toEqual([]);
      expect(memberships).not.toContain('join');
      expect(members).toHaveBeenCalledTimes(2);
    },
  );

  it('fails the send when the members cannot be read, and tries again on the next', async () => {
    const { members, recipients } = setup();
    members.mockRejectedValueOnce(new Error('offline'));
    await expect(recipients()).rejects.toThrow('offline');
    expect(await recipients()).toEqual(['@bob:hs']);
  });
});
