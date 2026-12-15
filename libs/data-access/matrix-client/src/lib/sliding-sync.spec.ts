import { SlidingSyncEvent, type MatrixClient } from 'matrix-js-sdk';
import {
  SlidingSyncState,
  type SlidingSync,
} from 'matrix-js-sdk/lib/sliding-sync';
import { describe, expect, it, vi } from 'vitest';
import { createSlidingSync, focusRoom, nextRoomRange } from './sliding-sync';

const fakeClient = { baseUrl: 'https://hs.example' } as unknown as MatrixClient;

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
    const params =
      createSlidingSync(fakeClient).slidingSync.getListParams('all_rooms');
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
    const { slidingSync: ss, listCovered } = createSlidingSync(fakeClient);
    vi.spyOn(ss, 'getListData').mockReturnValue({ joinedCount: 250 });
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 119]]);
    expect(listCovered()).toBe(false);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.RequestFinished, null);
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 119]]);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 249]]);
    expect(listCovered()).toBe(false);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(listCovered()).toBe(true);
  });

  it('is covered after the first Complete when every room fits the first window', () => {
    const { slidingSync: ss, listCovered } = createSlidingSync(fakeClient);
    vi.spyOn(ss, 'getListData').mockReturnValue({ joinedCount: 5 });
    expect(listCovered()).toBe(false);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(listCovered()).toBe(true);
  });

  it('starts from a saved window end and reports the current one', () => {
    const { slidingSync: ss, rangeEnd } = createSlidingSync(fakeClient, {
      rangeEnd: 219,
    });
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 219]]);
    expect(rangeEnd()).toBe(219);
    vi.spyOn(ss, 'getListData').mockReturnValue({ joinedCount: 250 });
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(rangeEnd()).toBe(249);
  });
});

describe('focusRoom', () => {
  it('subscribes only to the focused room, then clears it', () => {
    const { slidingSync: ss }: { slidingSync: SlidingSync } =
      createSlidingSync(fakeClient);
    focusRoom(ss, '!a:x', true);
    expect(ss.getRoomSubscriptions()).toEqual(new Set(['!a:x']));
    focusRoom(ss, '!b:x', false);
    expect(ss.getRoomSubscriptions()).toEqual(new Set(['!b:x']));
    focusRoom(ss, null, true);
    expect(ss.getRoomSubscriptions()).toEqual(new Set());
  });

  it('picks the subscription by encryption', () => {
    const { slidingSync: ss } = createSlidingSync(fakeClient);
    const use = vi.spyOn(ss, 'useCustomSubscription');
    focusRoom(ss, '!a:x', true);
    focusRoom(ss, '!b:x', false);
    expect(use).toHaveBeenNthCalledWith(1, '!a:x', 'encrypted');
    expect(use).toHaveBeenNthCalledWith(2, '!b:x', 'unencrypted');
  });
});
