import * as real from '@matrix-org/matrix-sdk-crypto-wasm-real';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { install } from './install';
import { NativeStoreHandle } from './machine';
import {
  NativeBridgeError,
  NativeCryptoError,
  type NativeCryptoOptions,
  NativeMachineClosedError,
  NativeMachineLostError,
  type NativeRequest,
  type NativeResponse,
} from './types';

const description = {
  userId: '@alice:example.org',
  deviceId: 'ALICE',
  identityKeys: {
    ed25519: 'ed-key',
    curve25519: 'mB7Ywmbd9WlFtWhT/4ZbVlUFkNmz04hxkx1bt+QBJ0E',
  },
  deviceCreationTimeMs: 1234,
};
const key = new Uint8Array(32).fill(7);

/**
 * A crate with one machine: `panicOn` makes the next call of a method answer `Panic` and drop
 * the machine, which then answers `UnknownMachine` until `init`.
 */
function fakeCrate() {
  const requests: NativeRequest[] = [];
  const crate = {
    requests,
    open: false,
    panicOn: new Set<string>(),
    /** The next call of a method answers an error and leaves the machine open. */
    failOn: new Set<string>(),
    failInit: false,
    /** Answers the next calls of a method get, in order, before its usual one. */
    script: {} as Record<string, NativeResponse[]>,
    /** What the next poll answers. */
    events: [] as Record<string, unknown>[],
    dropped: 0,
    answers: {
      receiveSyncChanges: [],
      receiveSyncChangesMsc4186: [],
    } as Record<string, unknown>,
    hang: false,
    dead: false,
    malformedPoll: false,
    /** The crate closed the machine (not a panic): its polls answer `UnknownMachine` too. */
    closed: false,
    /** Holds every answer until it settles. */
    gate: undefined as Promise<void> | undefined,
    /** Runs when a batch holding `init` arrives, before it is answered. */
    onInit: undefined as (() => void) | undefined,
  };
  const answer = (request: NativeRequest): NativeResponse => {
    // Without the parameters: the store key must be the shim's alone to keep or drop.
    requests.push({
      ...request,
      params: request.method === 'init' ? {} : request.params,
    });
    if (request.method === 'init') {
      crate.onInit?.();
      if (crate.failInit)
        return { error: { code: 'StoreError', message: 'locked' } };
      crate.open = true;
      crate.closed = false;
      return { result: description };
    }
    if (request.method === 'pollEvents') {
      if (crate.malformedPoll) return { result: { events: null } };
      if (crate.closed)
        return { error: { code: 'UnknownMachine', message: 'call init' } };
      const dropped = crate.dropped;
      crate.dropped = 0;
      return { result: { events: crate.events.splice(0), dropped } };
    }
    if (!crate.open)
      return { error: { code: 'UnknownMachine', message: 'call init' } };
    const scripted = crate.script[request.method]?.shift();
    if (scripted) return scripted;
    if (crate.panicOn.delete(request.method)) {
      crate.open = false;
      return { error: { code: 'Panic', message: 'panic in the crypto call' } };
    }
    if (crate.failOn.delete(request.method))
      return { error: { code: 'StoreError', message: 'busy' } };
    if (request.method === 'roomKeyRequestsEnabled') {
      return { result: request.params?.['enabled'] ?? true };
    }
    if (request.method in crate.answers)
      return { result: crate.answers[request.method] };
    return { result: null };
  };
  const run = async (text: string): Promise<string> => {
    await crate.gate;
    return answerAll(text);
  };
  const answerAll = (text: string): Promise<string> =>
    crate.dead
      ? Promise.reject(new Error('process died'))
      : crate.hang
        ? new Promise(() => undefined)
        : Promise.resolve(
            JSON.stringify(
              Array.isArray(JSON.parse(text))
                ? (JSON.parse(text) as NativeRequest[]).map(answer)
                : answer(JSON.parse(text) as NativeRequest),
            ),
          );
  return { crate, bridge: { call: run, callBatch: run } };
}

async function open(
  options: Partial<NativeCryptoOptions> = {},
  handle?: NativeStoreHandle,
  { crate, bridge } = fakeCrate(),
) {
  const lost = vi.fn();
  const { uninstallForTests } = install({
    bridge,
    storeDirectory: '/stores',
    onMachineLost: lost,
    ...options,
  });
  try {
    const store = handle
      ? (handle as unknown as real.StoreHandle)
      : await real.StoreHandle.openWithKey('prefix', key);
    const machine = await real.OlmMachine.initFromStore(
      new real.UserId(description.userId),
      new real.DeviceId(description.deviceId),
      store,
    );
    store.free();
    return { machine, crate, lost };
  } finally {
    uninstallForTests();
  }
}

const sync = (machine: real.OlmMachine) =>
  machine.receiveSyncChanges(
    '[]',
    new real.DeviceLists(),
    new Map(),
    new Set(),
  );
const room = new real.RoomId('!r:example.org');
const pending = Symbol('pending');
/** What `promise` settled to within a few macrotasks, or `pending`. */
const settled = (promise: Promise<unknown>) =>
  Promise.race([
    promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    ),
    new Promise((done) => setTimeout(() => done(pending), 50)),
  ]);
const inits = (requests: NativeRequest[]) =>
  requests.filter(({ method }) => method === 'init');

beforeAll(() => real.initAsync());

const sent = (requests: NativeRequest[], name: string) =>
  requests.filter(({ method }) => method === name).length;

describe('a machine the crate dropped', () => {
  it('re-runs init with the same store and retries a call that is safe to replay', async () => {
    const { machine, crate, lost } = await open();
    crate.panicOn.add('receiveSyncChanges');
    expect(await sync(machine)).toEqual([]);
    expect(inits(crate.requests)).toHaveLength(2);
    expect(inits(crate.requests)[1].params).toEqual(
      inits(crate.requests)[0].params,
    );
    expect(
      crate.requests.filter(({ method }) => method === 'receiveSyncChanges'),
    ).toHaveLength(2);
    expect(lost).not.toHaveBeenCalled();
  });

  it('reloads a closed machine whose polls failed in the batches already queued', async () => {
    const { machine, crate, lost } = await open();
    crate.open = false;
    crate.closed = true;
    let release = () => undefined as void;
    crate.gate = new Promise<void>((done) => (release = done));
    const calls: Promise<unknown>[] = [];
    for (let batch = 0; batch < 3; batch++) {
      calls.push(machine.outgoingRequests().catch(() => undefined));
      await new Promise((done) => setTimeout(done, 0));
    }
    crate.gate = undefined;
    release();
    await Promise.all(calls);
    expect(lost).not.toHaveBeenCalled();
    expect(await sync(machine)).toEqual([]);
    expect(inits(crate.requests)).toHaveLength(2);
  });

  it('sets roomKeyRequestsEnabled again after the re-init', async () => {
    const { machine, crate } = await open();
    machine.roomKeyRequestsEnabled = false;
    crate.open = false;
    await sync(machine);
    const sets = crate.requests.filter(
      ({ method }) => method === 'roomKeyRequestsEnabled',
    );
    expect(sets.at(-1)?.params).toEqual({ enabled: false });
  });

  it('sets the backup again after the re-init, as last set', async () => {
    const after = (requests: NativeRequest[]) =>
      requests
        .slice(requests.lastIndexOf(inits(requests)[1]))
        .filter(({ method }) => /Backup/.test(method));
    const never = await open();
    never.crate.open = false;
    await sync(never.machine);
    expect(after(never.crate.requests)).toEqual([]);

    const enabled = await open();
    await enabled.machine.enableBackupV1('public-key', '1');
    enabled.crate.open = false;
    await sync(enabled.machine);
    expect(after(enabled.crate.requests)).toMatchObject([
      {
        method: 'enableBackupV1',
        params: { publicKeyBase64: 'public-key', version: '1' },
      },
    ]);

    const disabled = await open();
    await disabled.machine.enableBackupV1('public-key', '1');
    await disabled.machine.disableBackup();
    disabled.crate.open = false;
    await sync(disabled.machine);
    expect(after(disabled.crate.requests)).toMatchObject([
      { method: 'disableBackup' },
    ]);
  });

  it('re-runs init but does not replay a call with effects', async () => {
    const { machine, crate, lost } = await open();
    crate.panicOn.add('encryptRoomEvent');
    await expect(
      machine.encryptRoomEvent(room, 'm.room.message', '{}'),
    ).rejects.toMatchObject({
      code: 'Panic',
    });
    expect(inits(crate.requests)).toHaveLength(2);
    expect(
      crate.requests.filter(({ method }) => method === 'encryptRoomEvent'),
    ).toHaveLength(1);
    crate.answers['encryptRoomEvent'] = '{"ciphertext":"x"}';
    expect(await machine.encryptRoomEvent(room, 'm.room.message', '{}')).toBe(
      '{"ciphertext":"x"}',
    );
    expect(lost).not.toHaveBeenCalled();
  });

  it('is lost when the re-init fails: sync input stays pending, other calls reject, the host hears once', async () => {
    const { machine, crate, lost } = await open();
    crate.failInit = true;
    crate.open = false;
    expect(await settled(sync(machine))).toBe(pending);
    expect(await settled(sync(machine))).toBe(pending);
    expect(
      await settled(
        machine.receiveSyncChangesMsc4186(
          '[]',
          new real.DeviceLists(),
          new Map(),
          new Set(),
        ),
      ),
    ).toBe(pending);
    const other = await settled(machine.outgoingRequests());
    expect(other).toMatchObject({ error: expect.any(NativeMachineLostError) });
    expect(lost).toHaveBeenCalledTimes(1);
    expect(String(lost.mock.calls[0][0])).toMatch(/init/);
    // The host learns which machine, to stop that account's client.
    expect(lost.mock.calls[0][1]).toEqual({
      userId: description.userId,
      deviceId: description.deviceId,
    });
  });

  it('is lost when the bridge fails, and keeps the failed sync input pending', async () => {
    const { machine, crate, lost } = await open();
    crate.dead = true;
    expect(await settled(sync(machine))).toBe(pending);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(String(lost.mock.calls[0][0])).toMatch(/bridge failed/);
    await expect(machine.getRoomSettings(room)).rejects.toBeInstanceOf(
      NativeMachineLostError,
    );
    expect(() => machine.close()).not.toThrow();
  });

  it('hides the bridge failure reason of a batch that carries init', async () => {
    const { crate, bridge } = fakeCrate();
    crate.dead = true;
    const { uninstallForTests } = install({
      bridge,
      storeDirectory: '/stores',
    });
    try {
      const store = await real.StoreHandle.openWithKey('prefix', key);
      const error = await real.OlmMachine.initFromStore(
        new real.UserId(description.userId),
        new real.DeviceId(description.deviceId),
        store,
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(NativeBridgeError);
      expect((error as Error).message).toBe(
        'native crypto init: the bridge failed',
      );
    } finally {
      uninstallForTests();
    }
  });

  it('is lost when a batch times out', async () => {
    const { machine, crate, lost } = await open({
      timeoutMs: 20,
      heavyTimeoutMs: 20,
    });
    crate.hang = true;
    expect(await settled(sync(machine))).toBe(pending);
    await new Promise((done) => setTimeout(done, 60));
    expect(lost).toHaveBeenCalledTimes(1);
    expect(String(lost.mock.calls[0][0])).toMatch(/timed out/);
    await expect(machine.trackedUsers()).rejects.toBeInstanceOf(
      NativeMachineLostError,
    );
  });
});

describe('answers', () => {
  it('fails closed on an answer of the wrong shape', async () => {
    const { machine, crate } = await open();
    crate.answers['isBackupEnabled'] = null;
    await expect(machine.isBackupEnabled()).rejects.toBeInstanceOf(
      NativeCryptoError,
    );
    crate.answers['getMissingSessions'] = { type: 1, id: 'q', body: '{}' };
    await expect(machine.getMissingSessions([])).rejects.toThrow(
      /unexpected answer/,
    );
    crate.answers['getRoomSettings'] = { algorithm: 'megolm' };
    await expect(machine.getRoomSettings(room)).rejects.toThrow(
      /unexpected answer/,
    );
    crate.answers['getRoomEventEncryptionInfo'] = {
      sender: '@bob:example.org',
    };
    await expect(
      machine.getRoomEventEncryptionInfo('{}', room),
    ).rejects.toThrow(/unexpected answer/);
    crate.answers['getIdentity'] = { kind: 'nobody' };
    await expect(
      machine.getIdentity(new real.UserId('@bob:example.org')),
    ).rejects.toThrow(/unexpected answer/);
  });

  it('restores roomKeyRequestsEnabled when setting it fails', async () => {
    const logger = { warn: vi.fn() };
    const { machine, crate } = await open({ logger });
    crate.panicOn.add('roomKeyRequestsEnabled');
    crate.failInit = true;
    machine.roomKeyRequestsEnabled = false;
    await new Promise((done) => setTimeout(done, 20));
    expect(machine.roomKeyRequestsEnabled).toBe(true);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('disposes stand-ins and value objects like free', async () => {
    const { machine } = await open();
    const dispose = (Symbol as { dispose?: symbol }).dispose;
    if (!dispose) return;
    expect(() =>
      (machine as unknown as Record<symbol, () => void>)[dispose](),
    ).not.toThrow();
    const keys = machine.identityKeys as unknown as Record<symbol, () => void>;
    expect(() => keys[dispose]()).not.toThrow();
  });
});

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
/** Whether the object behind `ref` is garbage once nothing else holds it. */
async function collected(ref: WeakRef<object>): Promise<boolean> {
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise((done) => setTimeout(done, 0));
    gc();
    if (!ref.deref()) return true;
  }
  return false;
}

/** A store handle over a parameters object the caller can watch. */
function watchedStore(): { handle: NativeStoreHandle; ref: WeakRef<object> } {
  const params = {
    storePath: '/stores/watched',
    storeKey: btoa('k'.repeat(32)),
  };
  return { handle: new NativeStoreHandle(params), ref: new WeakRef(params) };
}

describe('the store key', () => {
  it('is kept while the machine is open and dropped when it closes', async () => {
    const { handle, ref } = watchedStore();
    const { machine } = await open({}, handle);
    expect(await collected(ref)).toBe(false);
    machine.close();
    expect(await collected(ref)).toBe(true);
  });

  it('is dropped when the machine is lost, although its sync never settles', async () => {
    const { handle, ref } = watchedStore();
    const { machine, crate } = await open({}, handle);
    crate.dead = true;
    expect(await settled(sync(machine))).toBe(pending);
    expect(await collected(ref)).toBe(true);
  });

  it('is not held by a timed-out init batch', async () => {
    const { handle, ref } = watchedStore();
    const { crate, bridge } = fakeCrate();
    crate.hang = true;
    const failed = await open({ slowTimeoutMs: 20 }, handle, {
      crate,
      bridge,
    }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(NativeBridgeError);
    expect(await collected(ref)).toBe(true);
  });
});

describe('order and loss', () => {
  it('does not reopen a lost machine when a late UnknownMachine arrives', async () => {
    const { machine, crate, lost } = await open();
    crate.open = false;
    crate.malformedPoll = true;
    await expect(machine.trackedUsers()).rejects.toBeInstanceOf(
      NativeMachineLostError,
    );
    expect(lost).toHaveBeenCalledTimes(1);
    expect(inits(crate.requests)).toHaveLength(1);
  });

  it('holds a malformed sync answer as a lost machine', async () => {
    const { machine, crate, lost } = await open();
    crate.answers['receiveSyncChanges'] = { events: [] };
    expect(await settled(sync(machine))).toBe(pending);
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it.each(Array.from({ length: 12 }, (_, hops) => hops))(
    'runs a call made %i microtasks after the reload answered after the replays',
    async (hops) => {
      const { machine, crate } = await open();
      crate.answers['trackedUsers'] = [];
      crate.open = false;
      let later: Promise<unknown> | undefined;
      crate.onInit = () => {
        crate.onInit = undefined;
        let left = hops;
        const hop = (): void => {
          if (left-- > 0) queueMicrotask(hop);
          else later = machine.trackedUsers();
        };
        // The bridge answers right after this returns; the call lands `hops` microtasks later.
        Promise.resolve().then(hop);
      };
      await sync(machine);
      await later;
      const order = crate.requests
        .map(({ method }) => method)
        .filter(
          (method) =>
            method === 'receiveSyncChanges' || method === 'trackedUsers',
        );
      expect(order).toEqual([
        'receiveSyncChanges',
        'receiveSyncChanges',
        'trackedUsers',
      ]);
    },
  );

  it('does not report a machine closed on purpose as lost', async () => {
    const { machine, crate, lost } = await open();
    crate.dead = true;
    const inFlight = machine.trackedUsers().catch((error: unknown) => error);
    machine.close();
    expect(await inFlight).toBeInstanceOf(NativeBridgeError);
    expect(lost).not.toHaveBeenCalled();
  });

  it('rejects a call made after close without sending it', async () => {
    const { machine, crate } = await open();
    machine.close();
    const sent = crate.requests.length;
    await expect(machine.trackedUsers()).rejects.toThrow(
      'native crypto trackedUsers: the machine is closed',
    );
    expect(
      crate.requests.slice(sent).map(({ method }) => method),
    ).not.toContain('trackedUsers');
  });

  it('holds a sync answer with a malformed event as a lost machine', async () => {
    const { machine, crate, lost } = await open();
    crate.answers['receiveSyncChanges'] = [{ type: 0, rawEvent: '{}' }];
    expect(await settled(sync(machine))).toBe(pending);
    crate.answers['receiveSyncChanges'] = [];
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it('runs calls made during a reload after the replays of the calls before them', async () => {
    const { machine, crate } = await open();
    crate.answers['trackedUsers'] = [];
    crate.open = false;
    let later: Promise<unknown> | undefined;
    crate.onInit = () => {
      crate.onInit = undefined;
      later = machine.trackedUsers();
    };
    await sync(machine);
    await later;
    const order = crate.requests
      .map(({ method }) => method)
      .filter(
        (method) =>
          method === 'receiveSyncChanges' || method === 'trackedUsers',
      );
    expect(order).toEqual([
      'receiveSyncChanges',
      'receiveSyncChanges',
      'trackedUsers',
    ]);
  });
});

describe('a store another process holds', () => {
  const busy: NativeResponse = {
    error: { code: 'StoreBusy', message: 'another process holds the store' },
  };
  const decrypt = (machine: real.OlmMachine) =>
    machine.decryptRoomEvent(
      JSON.stringify({ content: { session_id: 'session-1' } }),
      room,
      new real.DecryptionSettings(real.TrustRequirement.Untrusted),
    );
  afterEach(() => vi.useRealTimers());

  it('sends a sync input again until the store is free, and processes it once', async () => {
    const { machine, crate, lost } = await open();
    vi.useFakeTimers();
    crate.script['receiveSyncChanges'] = [busy, busy];
    const syncing = sync(machine);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await syncing).toEqual([]);
    expect(sent(crate.requests, 'receiveSyncChanges')).toBe(3);
    expect(lost).not.toHaveBeenCalled();
  });

  it('keeps a sync input pending and loses the machine when the store stays busy', async () => {
    const { machine, crate, lost } = await open();
    vi.useFakeTimers();
    crate.script['receiveSyncChanges'] = Array.from({ length: 20 }, () => busy);
    const syncing = sync(machine);
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    expect(await settled(syncing)).toBe(pending);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(String(lost.mock.calls[0][0])).toMatch(/StoreBusy/);
    const attempts = sent(crate.requests, 'receiveSyncChanges');
    expect(attempts).toBeGreaterThan(1);
    expect(attempts).toBeLessThan(20);
  });

  it('keeps a sync input pending and loses the machine when the store fails', async () => {
    const { machine, crate, lost } = await open();
    crate.script['receiveSyncChangesMsc4186'] = [
      { error: { code: 'StoreError', message: 'disk full' } },
    ];
    const syncing = machine.receiveSyncChangesMsc4186(
      '[]',
      new real.DeviceLists(),
      new Map(),
      new Set(),
    );
    expect(await settled(syncing)).toBe(pending);
    // The failed input may have changed the machine's memory: never sent again on it.
    expect(sent(crate.requests, 'receiveSyncChangesMsc4186')).toBe(1);
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it('still rejects a sync input the crate refuses for good', async () => {
    const { machine, crate, lost } = await open();
    crate.script['receiveSyncChanges'] = [
      { error: { code: 'InvalidRequest', message: 'bad input' } },
    ];
    await expect(sync(machine)).rejects.toMatchObject({
      code: 'InvalidRequest',
    });
    expect(lost).not.toHaveBeenCalled();
  });

  it('decrypts once the store is free instead of failing the event', async () => {
    const { machine, crate } = await open();
    vi.useFakeTimers();
    crate.script['decryptRoomEvent'] = [
      busy,
      {
        error: {
          code: 'MegolmDecryptionError',
          message: 'missing key',
          details: { code: 0, description: 'missing' },
        },
      },
    ];
    const decrypting = decrypt(machine).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await decrypting).toBeInstanceOf(real.MegolmDecryptionError);
  });

  it('sends any other call again while the store is busy', async () => {
    const { machine, crate } = await open();
    vi.useFakeTimers();
    crate.answers['encryptRoomEvent'] = '{"ciphertext":"x"}';
    crate.script['encryptRoomEvent'] = [busy];
    const encrypting = machine.encryptRoomEvent(room, 'm.room.message', '{}');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await encrypting).toBe('{"ciphertext":"x"}');
    expect(sent(crate.requests, 'encryptRoomEvent')).toBe(2);
  });

  it('stops sending a busy call again once the machine is lost or closed', async () => {
    for (const end of ['lost', 'closed'] as const) {
      const { machine, crate, lost } = await open();
      vi.useFakeTimers();
      crate.script['encryptRoomEvent'] = Array.from({ length: 20 }, () => busy);
      const encrypting = machine
        .encryptRoomEvent(room, 'm.room.message', '{}')
        .catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(50);
      if (end === 'lost') {
        crate.dead = true;
        void sync(machine);
        await vi.advanceTimersByTimeAsync(0);
        expect(lost).toHaveBeenCalledTimes(1);
      } else {
        machine.close();
      }
      await vi.advanceTimersByTimeAsync(10_000);
      vi.useRealTimers();
      expect(await encrypting).toBeInstanceOf(
        end === 'lost' ? NativeMachineLostError : NativeMachineClosedError,
      );
      expect(sent(crate.requests, 'encryptRoomEvent')).toBe(1);
    }
  });

  it('retries a decryption the busy store failed once events may have been missed', async () => {
    const { machine, crate } = await open();
    const retried = vi.fn();
    machine.registerRoomKeyUpdatedCallback(retried);
    vi.useFakeTimers();
    crate.script['decryptRoomEvent'] = Array.from({ length: 20 }, () => busy);
    const decrypting = decrypt(machine).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    expect(await decrypting).toMatchObject({ code: 'StoreBusy' });
    expect(retried).not.toHaveBeenCalled();
    // A poll that reports dropped events retries the session.
    crate.dropped = 1;
    await machine.isBackupEnabled().catch(() => undefined);
    expect(retried).toHaveBeenCalledTimes(1);
  });
});

describe('a machine dropped during a call this client did not make', () => {
  it('gives the reloaded machine its settings again', async () => {
    const { machine, crate, lost } = await open();
    await machine.enableBackupV1('public-key', '1');
    crate.requests.length = 0;
    crate.events.push({ type: 'machineDropped' });
    await machine.isBackupEnabled().catch(() => undefined);
    await machine.isBackupEnabled().catch(() => undefined);
    expect(sent(crate.requests, 'init')).toBe(1);
    expect(sent(crate.requests, 'roomKeyRequestsEnabled')).toBe(1);
    expect(sent(crate.requests, 'enableBackupV1')).toBe(1);
    expect(lost).not.toHaveBeenCalled();
  });

  it('keeps a backup change that was on its way when the news arrived', async () => {
    const { machine, crate } = await open();
    await machine.disableBackup();
    crate.requests.length = 0;
    crate.events.push({ type: 'machineDropped' });
    await machine.enableBackupV1('public-key', '1');
    await machine.isBackupEnabled().catch(() => undefined);
    expect(sent(crate.requests, 'init')).toBe(1);
    expect(sent(crate.requests, 'disableBackup')).toBe(0);
  });

  it('keeps the newer of two backup changes when the older one fails', async () => {
    const { machine, crate } = await open();
    await machine.enableBackupV1('public-key', '1');
    crate.failOn.add('enableBackupV1');
    const older = machine.enableBackupV1('public-key', '2');
    await Promise.all([
      expect(older).rejects.toThrow(),
      machine.disableBackup(),
    ]);
    crate.requests.length = 0;
    crate.events.push({ type: 'machineDropped' });
    await machine.isBackupEnabled().catch(() => undefined);
    await machine.isBackupEnabled().catch(() => undefined);
    expect(sent(crate.requests, 'disableBackup')).toBe(1);
    expect(sent(crate.requests, 'enableBackupV1')).toBe(0);
  });

  it('forgets a backup change that failed', async () => {
    const { machine, crate } = await open();
    crate.failOn.add('enableBackupV1');
    await expect(machine.enableBackupV1('public-key', '1')).rejects.toThrow();
    crate.requests.length = 0;
    crate.events.push({ type: 'machineDropped' });
    await machine.isBackupEnabled().catch(() => undefined);
    await machine.isBackupEnabled().catch(() => undefined);
    expect(sent(crate.requests, 'init')).toBe(1);
    expect(sent(crate.requests, 'enableBackupV1')).toBe(0);
  });
});

describe('a machine rebuilt after another process wrote to its store', () => {
  it('retries the sessions that failed to decrypt', async () => {
    const logger = { warn: vi.fn() };
    const { machine, crate, lost } = await open({ logger });
    const retried = vi.fn();
    machine.registerRoomKeyUpdatedCallback(retried);
    crate.script['decryptRoomEvent'] = [
      {
        error: {
          code: 'MegolmDecryptionError',
          message: 'missing key',
          details: { code: 0, description: 'missing' },
        },
      },
    ];
    await expect(
      machine.decryptRoomEvent(
        JSON.stringify({ content: { session_id: 'session-1' } }),
        room,
        new real.DecryptionSettings(real.TrustRequirement.Untrusted),
      ),
    ).rejects.toBeInstanceOf(real.MegolmDecryptionError);
    crate.events.push({ type: 'machineRebuilt' });
    await machine.isBackupEnabled().catch(() => undefined);
    expect(retried).toHaveBeenCalledTimes(1);
    const [[keys]] = retried.mock.calls as [[real.RoomKeyInfo[]]];
    expect(keys.map((key) => key.sessionId)).toEqual(['session-1']);
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringMatching(/no handler/),
    );
    expect(lost).not.toHaveBeenCalled();
  });

  it('retries them although an event names a sender key that is no key, and reports the rest', async () => {
    const { machine, crate } = await open();
    const retried = vi.fn();
    const secret = vi.fn();
    const devices = vi.fn();
    machine.registerRoomKeyUpdatedCallback(retried);
    machine.registerReceiveSecretCallback(secret);
    machine.registerDevicesUpdatedCallback(devices);
    for (const [session_id, sender_key] of [
      ['session-1', description.identityKeys.curve25519],
      ['session-2', 'not a key'],
    ]) {
      crate.script['decryptRoomEvent'] = [
        {
          error: {
            code: 'MegolmDecryptionError',
            message: 'missing key',
            details: { code: 0, description: 'missing' },
          },
        },
      ];
      await expect(
        machine.decryptRoomEvent(
          JSON.stringify({ content: { session_id, sender_key } }),
          room,
          new real.DecryptionSettings(real.TrustRequirement.Untrusted),
        ),
      ).rejects.toBeInstanceOf(real.MegolmDecryptionError);
    }
    crate.events.push(
      { type: 'machineRebuilt' },
      { type: 'devicesUpdated', userIds: ['@bob:example.org'] },
    );
    await machine.isBackupEnabled().catch(() => undefined);
    const [[keys]] = retried.mock.calls as [[real.RoomKeyInfo[]]];
    expect(keys.map((key) => key.sessionId)).toEqual([
      'session-1',
      'session-2',
    ]);
    expect(secret).toHaveBeenCalledWith('m.megolm_backup.v1', '');
    expect(devices).toHaveBeenCalledWith(['@bob:example.org']);
  });

  it('has matrix-js-sdk read the backup key another process put in the secrets inbox', async () => {
    const { machine, crate } = await open();
    const secret = vi.fn();
    machine.registerReceiveSecretCallback(secret);
    crate.events.push({ type: 'machineRebuilt' });
    await machine.isBackupEnabled().catch(() => undefined);
    expect(secret).toHaveBeenCalledWith('m.megolm_backup.v1', '');
  });
});

describe('session claims and key queries', () => {
  const bob = '@bob:example.org';
  const carol = '@carol:example.org';
  const query = (id: string, user: string) => ({
    type: real.RequestType.KeysQuery,
    id,
    body: JSON.stringify({ device_keys: { [user]: [] } }),
  });
  const CALLS = [
    'updateTrackedUsers',
    'outgoingRequests',
    'markRequestAsSent',
    'usersWithoutDevices',
    'getMissingSessions',
  ];
  const methods = (requests: NativeRequest[]) =>
    requests
      .map(({ method }) => method)
      .filter((method) => CALLS.includes(method));
  const claim = (machine: real.OlmMachine, users = [bob]) =>
    machine.getMissingSessions(users.map((user) => new real.UserId(user)));
  const claimed = (requests: NativeRequest[]) =>
    requests.find(({ method }) => method === 'getMissingSessions')?.params;
  /** A machine holding the unanswered key query `q1` for Bob, who has no known device. */
  const withQuery = async () => {
    const bed = await open();
    bed.crate.answers['outgoingRequests'] = [query('q1', bob)];
    bed.crate.answers['usersWithoutDevices'] = [bob];
    return bed;
  };

  it('claims only after the key query of a user without devices is answered', async () => {
    const { machine, crate } = await withQuery();
    // As matrix-js-sdk does when it sends: the fetch is still on its way when the claim starts.
    const fetched = machine.outgoingRequests();
    const claiming = claim(machine, [bob, carol]);
    await fetched;
    expect(await settled(claiming)).toBe(pending);
    expect(methods(crate.requests)).toEqual([
      'outgoingRequests',
      'usersWithoutDevices',
    ]);
    expect(crate.requests.at(-2)?.params).toEqual({ users: [bob] });

    await machine.markRequestAsSent('q1', real.RequestType.KeysQuery, '{}');
    await claiming;
    expect(methods(crate.requests).slice(2)).toEqual([
      'markRequestAsSent',
      'getMissingSessions',
    ]);
    expect(claimed(crate.requests)).toEqual({ users: [bob, carol] });
  });

  it('waits for the fetch that will hold the query of a user just tracked', async () => {
    const { machine, crate } = await withQuery();
    await machine.updateTrackedUsers([new real.UserId(bob)]);
    const claiming = claim(machine);
    expect(await settled(claiming)).toBe(pending);
    await machine.outgoingRequests();
    expect(await settled(claiming)).toBe(pending);
    await machine.markRequestAsSent('q1', real.RequestType.KeysQuery, '{}');
    await claiming;
    expect(methods(crate.requests).at(-1)).toBe('getMissingSessions');
  });

  it('waits for the fetch after a sync that changed the device list of a user', async () => {
    const { machine, crate } = await withQuery();
    const lists = new real.DeviceLists([new real.UserId(bob)]);
    await machine.receiveSyncChanges('[]', lists, new Map(), new Set());
    const claiming = claim(machine);
    expect(await settled(claiming)).toBe(pending);
    crate.answers['outgoingRequests'] = [];
    await machine.outgoingRequests();
    await claiming;
    expect(claimed(crate.requests)).toEqual({ users: [bob] });
  });

  it('still waits after a fetch that failed', async () => {
    const { machine, crate } = await withQuery();
    await machine.updateTrackedUsers([new real.UserId(bob)]);
    crate.failOn.add('outgoingRequests');
    await expect(machine.outgoingRequests()).rejects.toThrow();
    const claiming = claim(machine);
    expect(await settled(claiming)).toBe(pending);
    crate.answers['outgoingRequests'] = [];
    await machine.outgoingRequests();
    await claiming;
  });

  it('still waits for a key query whose answer the crate refused', async () => {
    const { machine, crate } = await withQuery();
    await machine.outgoingRequests();
    const claiming = claim(machine);
    crate.failOn.add('markRequestAsSent');
    const mark = () =>
      machine.markRequestAsSent('q1', real.RequestType.KeysQuery, '{}');
    await expect(mark()).rejects.toThrow();
    expect(await settled(claiming)).toBe(pending);
    await mark();
    await claiming;
  });

  it('does not suspect a user tracked before, who gets no new key query', async () => {
    const { machine, crate } = await withQuery();
    await machine.updateTrackedUsers([new real.UserId(bob)]);
    crate.answers['outgoingRequests'] = [];
    await machine.outgoingRequests();
    await machine.updateTrackedUsers([new real.UserId(bob)]);
    await claim(machine);
    expect(methods(crate.requests)).not.toContain('usersWithoutDevices');
  });

  it('does not wait for a user whose devices are known', async () => {
    const { machine, crate } = await withQuery();
    crate.answers['usersWithoutDevices'] = [];
    await machine.outgoingRequests();
    await claim(machine);
    expect(claimed(crate.requests)).toEqual({ users: [bob] });
  });

  it('does not ask about users no key query is on its way for', async () => {
    const { machine, crate } = await withQuery();
    await machine.outgoingRequests();
    await claim(machine, [carol]);
    expect(methods(crate.requests)).toEqual([
      'outgoingRequests',
      'getMissingSessions',
    ]);
  });

  it('forgets a key query the next fetch no longer holds', async () => {
    const { machine, crate } = await withQuery();
    await machine.outgoingRequests();
    crate.answers['outgoingRequests'] = [];
    await machine.outgoingRequests();
    await claim(machine);
    expect(methods(crate.requests)).not.toContain('usersWithoutDevices');
  });

  it('claims without the user after five seconds without an answer', async () => {
    const { machine, crate } = await withQuery();
    await machine.outgoingRequests();
    vi.useFakeTimers();
    try {
      const claiming = claim(machine, [bob, carol]);
      await vi.advanceTimersByTimeAsync(4_900);
      expect(claimed(crate.requests)).toBeUndefined();
      await vi.advanceTimersByTimeAsync(200);
      await claiming;
      expect(claimed(crate.requests)).toEqual({ users: [carol] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not wait on a closed machine', async () => {
    const { machine } = await withQuery();
    await machine.outgoingRequests();
    const claiming = claim(machine);
    expect(await settled(claiming)).toBe(pending);
    machine.close();
    expect(await settled(claiming)).toMatchObject({
      error: expect.objectContaining({
        message: expect.stringMatching(/the machine is closed/),
      }),
    });
  });
});
