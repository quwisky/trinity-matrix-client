import {
  FeatureSupport,
  MemoryStore,
  Room,
  Thread,
  SlidingSyncEvent,
  createClient,
  type IMinimalEvent,
  type IStateEvent,
  type MatrixClient,
} from 'matrix-js-sdk';
import {
  SlidingSync,
  SlidingSyncState,
  type MSC3575RoomData,
  type MSC3575SlidingSyncResponse,
} from 'matrix-js-sdk/lib/sliding-sync';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSlidingSync } from './sliding-sync';
import { persistSlidingSync } from './sliding-sync-persistence';
import {
  SNAPSHOT_SCHEMA_VERSION,
  type SnapshotDelta,
  type SnapshotRoom,
} from './sliding-sync-snapshot';
import type { SlidingSyncSnapshot } from './sliding-sync-snapshot-store';

const room = (roomId: string): SnapshotRoom => ({
  roomId,
  fields: { name: roomId },
  requiredState: [],
  chunks: [],
  accountData: {},
});

const snapshotOf = (
  roomIds: string[],
  toDeviceSince: string | null = 'td0',
): SlidingSyncSnapshot => ({
  meta: {
    version: SNAPSHOT_SCHEMA_VERSION,
    homeserver: 'https://hs.example',
    pos: 'p0',
    rangeEnd: 19,
    toDeviceSince,
    supportsSlidingSync: true,
    confirmedAt: 1,
  },
  rooms: roomIds.map(room),
  globalAccountData: [],
  starts: [],
});

const data = (name: string): MSC3575RoomData =>
  ({
    name,
    initial: true,
    required_state: [],
    timeline: [],
  }) as unknown as MSC3575RoomData;

const member = (membership: string, userId = '@me:hs.example') =>
  ({
    type: 'm.room.member',
    state_key: userId,
    sender: userId,
    event_id: `$${membership}`,
    origin_server_ts: 1,
    content: { membership },
  }) as IStateEvent;

const create = {
  type: 'm.room.create',
  state_key: '',
  sender: '@me:hs.example',
  event_id: '$create',
  origin_server_ts: 1,
  content: {},
} as IStateEvent;

const tag = { type: 'm.tag', content: {} } as IMinimalEvent;
const receipt = {
  type: 'm.receipt',
  content: { $e: { 'm.read': { '@u:hs': { ts: 1 } } } },
} as IMinimalEvent;

const withMembers = (
  name: string,
  members: { timeline?: IStateEvent[]; requiredState?: IStateEvent[] },
): MSC3575RoomData => ({
  ...data(name),
  timeline: members.timeline ?? [],
  required_state: members.requiredState ?? [],
});

function setup(options: {
  snapshot?: SlidingSyncSnapshot;
  resumed?: boolean;
  covered?: () => boolean;
  userId?: string;
  /** The SDK failed to replay the saved rooms and dropped `pos`. */
  replayFailed?: boolean;
  /** Use the app's own growing list for `listCovered` and `rangeEnd`. */
  growingList?: boolean;
}) {
  const client = createClient({
    baseUrl: 'https://hs.example',
    userId: options.userId ?? '@me:hs.example',
    store: new MemoryStore(),
  });
  const list = options.growingList ? createSlidingSync(client) : undefined;
  const slidingSync =
    list?.slidingSync ??
    new SlidingSync(
      'https://hs.example',
      new Map(),
      {},
      client as MatrixClient,
      1000,
    );
  const resumed = options.resumed ?? true;
  if (resumed) {
    slidingSync.resume({
      ...(options.replayFailed ? {} : { pos: 'p0' }),
      toDeviceSince: 'td0',
      rooms: {},
      extensions: {},
    });
  }
  const write = vi.fn<(delta: SnapshotDelta) => void>();
  const clearSnapshot = vi.fn(() => Promise.resolve());
  const onReplayFailed = vi.fn();
  const handle = persistSlidingSync({
    slidingSync,
    client,
    store: { write, clearSnapshot },
    snapshot: options.snapshot ?? snapshotOf([]),
    homeserver: 'https://hs.example',
    resumed,
    listCovered: list?.listCovered ?? options.covered ?? (() => true),
    rangeEnd: list?.rangeEnd ?? (() => 19),
    onReplayFailed,
  });
  const complete = (resp: Partial<MSC3575SlidingSyncResponse>) =>
    slidingSync.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, {
      pos: 'p1',
      rooms: {},
      extensions: {},
      lists: {},
      ...resp,
    } as MSC3575SlidingSyncResponse);
  return {
    client,
    slidingSync,
    write,
    clearSnapshot,
    onReplayFailed,
    handle,
    complete,
  };
}

const lastDelta = (write: ReturnType<typeof setup>['write']) =>
  write.mock.calls.at(-1)![0];

describe('persistSlidingSync', () => {
  afterEach(() => {
    Thread.setServerSideSupport(FeatureSupport.None);
    Thread.setServerSideListSupport(FeatureSupport.None);
    Thread.setServerSideFwdPaginationSupport(FeatureSupport.None);
  });

  it('writes pos, to-device since and changed rooms after a response', () => {
    const { write, complete } = setup({});
    complete({
      pos: 'p9',
      rooms: { '!a': data('A') },
      extensions: { to_device: { next_batch: 'td9', events: [] } },
    });
    const delta = lastDelta(write);
    expect(delta.meta).toEqual({
      version: SNAPSHOT_SCHEMA_VERSION,
      homeserver: 'https://hs.example',
      pos: 'p9',
      rangeEnd: 19,
      toDeviceSince: 'td9',
      supportsSlidingSync: true,
      confirmedAt: expect.any(Number),
    });
    expect(delta.rooms.map((r) => [r.roomId, r.fields.name])).toEqual([
      ['!a', 'A'],
    ]);
  });

  it("saves each account's own thread support, not the shared statics", () => {
    const stable = {
      threads: FeatureSupport.Stable,
      list: FeatureSupport.Stable,
      fwdPagination: FeatureSupport.Stable,
    };
    const none = {
      threads: FeatureSupport.None,
      list: FeatureSupport.None,
      fwdPagination: FeatureSupport.None,
    };
    const first = setup({});
    const second = setup({ userId: '@other:hs.example' });
    first.client.serverThreadSupport = stable;
    second.client.serverThreadSupport = none;
    Thread.setServerSideSupport(FeatureSupport.Experimental);
    first.complete({ pos: 'p1' });
    second.complete({ pos: 'p2' });
    expect(lastDelta(first.write).meta.threadSupport).toEqual(stable);
    expect(lastDelta(second.write).meta.threadSupport).toEqual(none);
  });

  it('keeps the saved thread support until the client has its own', () => {
    const own = {
      threads: FeatureSupport.None,
      list: FeatureSupport.None,
      fwdPagination: FeatureSupport.None,
    };
    const saved = {
      threads: FeatureSupport.Stable,
      list: FeatureSupport.None,
      fwdPagination: FeatureSupport.None,
    };
    const snapshot = snapshotOf([]);
    const { client, write, complete } = setup({
      snapshot: {
        ...snapshot,
        meta: { ...snapshot.meta!, threadSupport: saved },
      },
    });
    complete({ pos: 'p9' });
    expect(lastDelta(write).meta.threadSupport).toEqual(saved);
    client.serverThreadSupport = own;
    complete({ pos: 'p10' });
    expect(lastDelta(write).meta.threadSupport).toEqual(own);
  });

  it('keeps the previous to-device since when a response has none', () => {
    const { write, complete } = setup({ snapshot: snapshotOf([], 'td7') });
    complete({ rooms: { '!a': data('A') } });
    expect(lastDelta(write).meta.toDeviceSince).toBe('td7');
  });

  it("writes room account data and receipts for rooms the response didn't list", () => {
    const { write, complete } = setup({ snapshot: snapshotOf(['!a']) });
    const global = { type: 'm.push_rules', content: {} } as IMinimalEvent;
    complete({
      extensions: {
        account_data: { global: [global], rooms: { '!a': [tag] } },
        receipts: { rooms: { '!a': receipt } },
      },
    });
    const [saved] = lastDelta(write).rooms;
    expect(saved.roomId).toBe('!a');
    expect(saved.accountData['m.tag']).toEqual(tag);
    expect(saved.receipt?.content).toEqual(receipt.content);
    expect(lastDelta(write).globalAccountData).toEqual([global]);
  });

  it('rebuilds the snapshot when the SDK could not replay it', () => {
    const stale: SnapshotRoom = {
      ...room('!a'),
      fields: { name: 'Old', is_dm: true },
    };
    const snapshot = snapshotOf(['!b']);
    const { client, write, clearSnapshot, onReplayFailed, complete } = setup({
      replayFailed: true,
      snapshot: { ...snapshot, rooms: [stale, ...snapshot.rooms] },
    });
    const removeRoom = vi.spyOn(client.store, 'removeRoom');
    complete({ rooms: { '!a': data('A') } });

    expect(clearSnapshot).toHaveBeenCalledOnce();
    expect(onReplayFailed).toHaveBeenCalledOnce();
    const delta = lastDelta(write);
    expect(delta.rooms.map((r) => [r.roomId, r.fields])).toEqual([
      ['!a', { name: 'A' }],
    ]);
    expect(delta.removedRoomIds).toEqual(['!b']);
    expect(removeRoom).toHaveBeenCalledWith('!b');
  });

  it('keeps the snapshot when the replay succeeded', () => {
    const { clearSnapshot, onReplayFailed, complete } = setup({});
    complete({ rooms: { '!a': data('A') } });
    expect(clearSnapshot).not.toHaveBeenCalled();
    expect(onReplayFailed).not.toHaveBeenCalled();
  });

  it('prunes rooms a fresh connection never sent once the list is covered', () => {
    let covered = false;
    const { client, write, complete } = setup({
      snapshot: snapshotOf(['!old', '!kept']),
      resumed: false,
      covered: () => covered,
    });
    client.store.storeRoom(new Room('!old', client, '@me:hs.example'));
    expect(client.getRoom('!old')).not.toBeNull();
    complete({ rooms: { '!kept': data('K') } });
    expect(lastDelta(write).removedRoomIds).toEqual([]);
    covered = true;
    complete({ rooms: {} });
    expect(lastDelta(write).removedRoomIds).toEqual(['!old']);
    expect(client.getRoom('!old')).toBeNull();
  });

  it('does not prune on a resumed connection', () => {
    const { write, complete } = setup({
      snapshot: snapshotOf(['!old', '!kept']),
    });
    complete({ rooms: { '!kept': data('K') } });
    expect(lastDelta(write).removedRoomIds).toEqual([]);
  });

  it('a 400 makes a resumed connection prune like a fresh one', () => {
    const { slidingSync, write, clearSnapshot, complete } = setup({
      snapshot: snapshotOf(['!old', '!kept']),
    });
    slidingSync.emit(
      SlidingSyncEvent.Lifecycle,
      SlidingSyncState.RequestFinished,
      null,
      Object.assign(new Error('unknown pos'), { httpStatus: 400 }),
    );
    complete({ rooms: { '!kept': data('K') } });
    expect(lastDelta(write).removedRoomIds).toEqual(['!old']);
    // A forgotten connection is not a failed replay: the saved rooms stay valid.
    expect(clearSnapshot).not.toHaveBeenCalled();
  });

  it('after a reset, prunes only once the fresh list is covered again', () => {
    const { slidingSync, write, complete } = setup({
      snapshot: snapshotOf(['!a', '!b', '!c']),
      growingList: true,
    });
    const listData = vi
      .spyOn(slidingSync, 'getListData')
      .mockReturnValue({ joinedCount: 3 });
    complete({ rooms: {} });
    slidingSync.emit(
      SlidingSyncEvent.Lifecycle,
      SlidingSyncState.RequestFinished,
      null,
      Object.assign(new Error('unknown pos'), { httpStatus: 400 }),
    );

    listData.mockReturnValue({ joinedCount: 25 });
    complete({ rooms: { '!a': data('A') } });
    expect(lastDelta(write).removedRoomIds).toEqual([]);
    complete({ rooms: {} });
    expect(lastDelta(write).removedRoomIds).toEqual(['!b', '!c']);
  });

  it('removes a room the user left from the snapshot', () => {
    const { client, write, complete } = setup({
      snapshot: snapshotOf(['!a', '!b']),
    });
    const removeRoom = vi.spyOn(client.store, 'removeRoom');
    complete({
      rooms: {
        '!a': withMembers('A', { timeline: [member('leave')] }),
        '!b': withMembers('B', {
          timeline: [member('leave', '@other:hs.example')],
        }),
      },
      extensions: {
        account_data: { rooms: { '!a': [tag] } },
        receipts: { rooms: { '!a': receipt } },
      },
    });
    const delta = lastDelta(write);
    expect(delta.rooms.map((r) => r.roomId)).toEqual(['!b']);
    expect(delta.removedRoomIds).toEqual(['!a']);
    expect(removeRoom).not.toHaveBeenCalled();
  });

  it('removes a room the user was banned from', () => {
    const { write, complete } = setup({ snapshot: snapshotOf(['!a']) });
    complete({
      rooms: { '!a': withMembers('A', { requiredState: [member('ban')] }) },
    });
    expect(lastDelta(write).rooms).toEqual([]);
    expect(lastDelta(write).removedRoomIds).toEqual(['!a']);
  });

  it('keeps an invited room', () => {
    const { write, complete } = setup({});
    complete({
      rooms: { '!a': withMembers('A', { requiredState: [member('invite')] }) },
    });
    expect(lastDelta(write).rooms.map((r) => r.roomId)).toEqual(['!a']);
    expect(lastDelta(write).removedRoomIds).toEqual([]);
  });

  it('keeps a room rejoined after leaving in the same response', () => {
    const { write, complete } = setup({ snapshot: snapshotOf(['!a']) });
    complete({
      rooms: {
        '!a': withMembers('A', {
          timeline: [member('leave'), member('join')],
          requiredState: [member('leave')],
        }),
      },
    });
    expect(lastDelta(write).rooms.map((r) => r.roomId)).toEqual(['!a']);
    expect(lastDelta(write).removedRoomIds).toEqual([]);
  });

  it('does not save a room it has no copy of from a partial update', () => {
    const { write, complete } = setup({});
    const rejoin = withMembers('A', { timeline: [member('join')] });
    complete({ rooms: { '!a': { ...rejoin, initial: undefined } } });
    expect(lastDelta(write).rooms).toEqual([]);

    complete({ rooms: { '!a': rejoin } });
    expect(lastDelta(write).rooms.map((r) => r.roomId)).toEqual(['!a']);
  });

  it('saves a room it has no copy of from an update with its create event', () => {
    const { write, complete } = setup({});
    complete({
      rooms: {
        '!a': {
          ...withMembers('A', { requiredState: [create, member('join')] }),
          initial: undefined,
        },
      },
    });
    expect(lastDelta(write).rooms.map((r) => r.roomId)).toEqual(['!a']);
  });

  it('does not save a room it has no copy of from account data or a receipt alone', () => {
    const { write, complete } = setup({});
    complete({
      extensions: {
        account_data: { rooms: { '!x': [tag] } },
        receipts: { rooms: { '!x': receipt } },
      },
    });
    expect(lastDelta(write).rooms).toEqual([]);
  });

  it('writes nothing after stop', () => {
    const { write, handle, complete } = setup({});
    handle.stop();
    complete({ rooms: { '!a': data('A') } });
    expect(write).not.toHaveBeenCalled();
  });
});
