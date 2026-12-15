import { SlidingSyncEvent, type MatrixClient, type Room } from 'matrix-js-sdk';
import {
  SlidingSyncState,
  type SlidingSync,
} from 'matrix-js-sdk/lib/sliding-sync';
import { describe, expect, it, vi } from 'vitest';
import { createSlidingSync, focusRoom, nextRoomRange } from './sliding-sync';

const fakeClient = { baseUrl: 'https://hs.example' } as unknown as MatrixClient;

function room(roomId: string, encrypted: boolean): Room {
  return {
    roomId,
    hasEncryptionStateEvent: () => encrypted,
  } as unknown as Room;
}

describe('nextRoomRange', () => {
  it.each([
    [19, 250, [0, 119]],
    [119, 250, [0, 219]],
    [219, 250, [0, 249]],
    [249, 250, null],
    [19, 5, null],
    [19, 0, null],
  ])('(%i, %i) -> %j', (end, count, expected) => {
    expect(nextRoomRange(end, count)).toEqual(expected);
  });
});

describe('createSlidingSync', () => {
  it('starts with the first window and the required state', () => {
    const params = createSlidingSync(fakeClient).getListParams('all_rooms');
    expect(params?.ranges).toEqual([[0, 19]]);
    expect(params?.timeline_limit).toBe(1);
    expect(params?.required_state).toEqual(
      expect.arrayContaining([
        ['m.room.topic', ''],
        ['m.room.power_levels', ''],
        ['m.room.member', '$ME'],
      ]),
    );
  });

  it('grows the window on each Complete until every room is covered', () => {
    const ss = createSlidingSync(fakeClient);
    vi.spyOn(ss, 'getListData').mockReturnValue({ joinedCount: 250 });
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 119]]);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.RequestFinished, null);
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 119]]);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 249]]);
  });
});

describe('focusRoom', () => {
  it('subscribes only to the focused room, then clears it', () => {
    const ss: SlidingSync = createSlidingSync(fakeClient);
    focusRoom(ss, room('!a:x', true));
    expect(ss.getRoomSubscriptions()).toEqual(new Set(['!a:x']));
    focusRoom(ss, room('!b:x', false));
    expect(ss.getRoomSubscriptions()).toEqual(new Set(['!b:x']));
    focusRoom(ss, null);
    expect(ss.getRoomSubscriptions()).toEqual(new Set());
  });
});
