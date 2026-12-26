import {
  ClientEvent,
  EventType,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk';
import {
  SlidingSyncEvent,
  type SlidingSync,
} from 'matrix-js-sdk/lib/sliding-sync';
import { liveRoomState } from '@trinity/util/matrix';

/**
 * Reads a room's members from the homeserver before its key is shared, whenever the held ones may
 * be out of date. Only the open room gets its state in full from sliding sync; for any other room
 * the SDK keeps members who left behind a gap, and misses people who joined.
 */
export function refreshKeyRecipients(
  client: MatrixClient,
  slidingSync: SlidingSync,
): void {
  const reads = new Map<string, Promise<void>>();

  slidingSync.on(SlidingSyncEvent.RoomData, (roomId, data) => {
    const memberChanged = [
      ...(data.required_state ?? []),
      ...(data.timeline ?? []),
    ].some(({ type }) => type === EventType.RoomMember);
    const mayHideChange =
      (data.limited || data.initial) &&
      !slidingSync.getRoomSubscriptions().has(roomId);
    // An open room's change counts too: a read still loading would overwrite it.
    if (memberChanged || mayHideChange) reads.delete(roomId);
  });

  const startRead = (room: Room): Promise<void> => {
    const read: Promise<void> = readMembers(
      client,
      room,
      () => reads.get(room.roomId) === read,
    );
    reads.set(room.roomId, read);
    return read;
  };

  const membersUpToDate = async (room: Room): Promise<void> => {
    let read: Promise<void>;
    do {
      read = reads.get(room.roomId) ?? startRead(room);
      try {
        await read;
      } catch (error) {
        if (reads.get(room.roomId) === read) reads.delete(room.roomId);
        throw error;
      }
      // An answer that came in meanwhile may hold a change this read missed.
    } while (reads.get(room.roomId) !== read);
  };

  const wrapped = new WeakSet<Room>();
  client.on(ClientEvent.Room, (room) => {
    if (wrapped.has(room)) return;
    wrapped.add(room);
    const targetMembers = room.getEncryptionTargetMembers.bind(room);
    room.getEncryptionTargetMembers = async () => {
      await membersUpToDate(room);
      return targetMembers();
    };
  });
}

async function readMembers(
  client: MatrixClient,
  room: Room,
  isCurrent: () => boolean,
): Promise<void> {
  // The SDK's own load runs once, leaves out people who left and never replaces a synced member.
  await room.loadMembersIfNeeded();
  const { chunk } = await client.members(room.roomId);
  // A change that came in meanwhile is newer than this answer.
  if (!isCurrent()) return;
  const state = liveRoomState(room);
  state?.setStateEvents(
    chunk
      .map(client.getEventMapper())
      .filter(
        (event) =>
          state
            .getStateEvents(EventType.RoomMember, event.getStateKey() ?? '')
            ?.getId() !== event.getId(),
      ),
  );
}
