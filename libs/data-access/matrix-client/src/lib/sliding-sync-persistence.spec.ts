import {
  FeatureSupport,
  MemoryStore,
  Room,
  Thread,
  SlidingSyncEvent,
  createClient,
  type IMinimalEvent,
  type MatrixClient,
} from 'matrix-js-sdk';
import {
  SlidingSync,
  SlidingSyncState,
  type MSC3575RoomData,
  type MSC3575SlidingSyncResponse,
} from 'matrix-js-sdk/lib/sliding-sync';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { persistSlidingSync } from './sliding-sync-persistence';
import type { SnapshotDelta, SnapshotRoom } from './sliding-sync-snapshot';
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
    version: 1,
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
  ({ name, required_state: [], timeline: [] }) as unknown as MSC3575RoomData;

function setup(options: {
  snapshot?: SlidingSyncSnapshot;
  resumed?: boolean;
  covered?: () => boolean;
}) {
  const client = createClient({
    baseUrl: 'https://hs.example',
    userId: '@me:hs.example',
    store: new MemoryStore(),
  });
  const slidingSync = new SlidingSync(
    'https://hs.example',
    new Map(),
    {},
    client as MatrixClient,
    1000,
  );
  const write = vi.fn<(delta: SnapshotDelta) => void>();
  const handle = persistSlidingSync({
    slidingSync,
    client,
    store: { write },
    snapshot: options.snapshot ?? snapshotOf([]),
    homeserver: 'https://hs.example',
    resumed: options.resumed ?? true,
    listCovered: options.covered ?? (() => true),
    rangeEnd: () => 19,
  });
  const complete = (resp: Partial<MSC3575SlidingSyncResponse>) =>
    slidingSync.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, {
      pos: 'p1',
      rooms: {},
      extensions: {},
      lists: {},
      ...resp,
    } as MSC3575SlidingSyncResponse);
  return { client, slidingSync, write, handle, complete };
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
      version: 1,
      homeserver: 'https://hs.example',
      pos: 'p9',
      rangeEnd: 19,
      toDeviceSince: 'td9',
      supportsSlidingSync: true,
      confirmedAt: expect.any(Number),
      threadSupport: {
        threads: FeatureSupport.None,
        list: FeatureSupport.None,
        fwdPagination: FeatureSupport.None,
      },
    });
    expect(delta.rooms.map((r) => [r.roomId, r.fields.name])).toEqual([
      ['!a', 'A'],
    ]);
  });

  it('saves the current thread support with the position', () => {
    const { write, complete } = setup({});
    Thread.setServerSideSupport(FeatureSupport.Stable);
    Thread.setServerSideListSupport(FeatureSupport.Experimental);
    Thread.setServerSideFwdPaginationSupport(FeatureSupport.None);
    complete({ pos: 'p9' });
    expect(lastDelta(write).meta).toMatchObject({
      pos: 'p9',
      threadSupport: {
        threads: FeatureSupport.Stable,
        list: FeatureSupport.Experimental,
        fwdPagination: FeatureSupport.None,
      },
    });
  });

  it('keeps the previous to-device since when a response has none', () => {
    const { write, complete } = setup({ snapshot: snapshotOf([], 'td7') });
    complete({ rooms: { '!a': data('A') } });
    expect(lastDelta(write).meta.toDeviceSince).toBe('td7');
  });

  it("writes room account data and receipts for rooms the response didn't list", () => {
    const { write, complete } = setup({ snapshot: snapshotOf(['!a']) });
    const tag = { type: 'm.tag', content: {} } as IMinimalEvent;
    const receipt = {
      type: 'm.receipt',
      content: { $e: { 'm.read': { '@u:hs': { ts: 1 } } } },
    } as IMinimalEvent;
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
    const { slidingSync, write, complete } = setup({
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
  });

  it('writes nothing after stop', () => {
    const { write, handle, complete } = setup({});
    handle.stop();
    complete({ rooms: { '!a': data('A') } });
    expect(write).not.toHaveBeenCalled();
  });
});
