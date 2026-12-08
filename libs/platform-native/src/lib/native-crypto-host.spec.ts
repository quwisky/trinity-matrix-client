import { afterEach, describe, expect, it, vi } from 'vitest';

const keyStatus = vi.fn();
const call = vi.fn();
const callBatch = vi.fn();
const deleteStore = vi.fn(async () => undefined);
const sweep = vi.fn(async () => undefined);
const wipeAll = vi.fn();
const installNativeCrypto = vi.fn(
  async (_options: {
    onMachineLost(
      reason: string,
      machine: { userId: string; deviceId: string },
    ): void;
  }) => undefined,
);

vi.mock('@trinity/crypto-backend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trinity/crypto-backend')>()),
  installNativeCrypto,
}));

const plugin = vi.hoisted(() => ({ present: true }));
const available = vi.fn(async () => ({ available: true }));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isPluginAvailable: () => plugin.present },
  registerPlugin: () => ({
    available,
    keyStatus,
    call,
    callBatch,
    deleteStore,
    sweep,
    wipeAll,
  }),
}));

const machine = { userId: '@a:hs', deviceId: 'D' };

async function host() {
  const { connect } = await import('./native-crypto-host');
  return connect();
}

describe('native crypto host key check', () => {
  afterEach(() => {
    vi.useRealTimers();
    keyStatus.mockReset();
  });

  it('reports a lost key and a missing store as lost, and nothing else', async () => {
    for (const status of ['lost', 'absent']) {
      keyStatus.mockResolvedValueOnce({ status });
      expect(await (await host()).keyLost(machine)).toBe(true);
    }
    keyStatus.mockResolvedValueOnce({ status: 'present' });
    expect(await (await host()).keyLost(machine)).toBe(false);
  });

  it('cannot tell when the key store is unreachable, refuses the check or does not answer in time', async () => {
    keyStatus.mockResolvedValueOnce({ status: 'unavailable' });
    expect(await (await host()).keyLost(machine)).toBeNull();
    keyStatus.mockRejectedValueOnce(new Error('InvalidArguments'));
    expect(await (await host()).keyLost(machine)).toBeNull();
    vi.useFakeTimers();
    keyStatus.mockReturnValue(new Promise(() => undefined));
    const connected = await host();
    const lost = connected.keyLost(machine);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(lost).resolves.toBeNull();
  });
});

describe('native crypto host key check at start', () => {
  afterEach(() => {
    vi.useRealTimers();
    keyStatus.mockReset();
  });

  it('waits for a slow Keystore as long as opening the store would', async () => {
    vi.useFakeTimers();
    keyStatus.mockReturnValue(
      new Promise((done) => setTimeout(done, 6_000, { status: 'present' })),
    );
    const lost = (await host()).keyLost(machine, 'start');
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(lost).resolves.toBe(false);
  });

  it('cannot tell once the open’s budget has passed, creating nothing', async () => {
    const { DEFAULT_SLOW_TIMEOUT_MS } = await import('@trinity/crypto-backend');
    vi.useFakeTimers();
    keyStatus.mockReturnValue(new Promise(() => undefined));
    const lost = (await host()).keyLost(machine, 'start');
    let settled = false;
    void lost.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(DEFAULT_SLOW_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(lost).resolves.toBeNull();
  });
});

describe('native crypto host install', () => {
  it('tries the install again after one that failed', async () => {
    installNativeCrypto.mockRejectedValueOnce(new Error('chunk failed'));
    const connected = await host();
    await expect(connected.install()).rejects.toThrow('chunk failed');
    await expect(connected.install()).resolves.toBeUndefined();
    expect(installNativeCrypto).toHaveBeenCalledTimes(2);
  });
});

describe('native crypto host connection', () => {
  afterEach(() => {
    plugin.present = true;
  });

  it('rejects when the plugin is not in this build, or its library did not load', async () => {
    const { connect } = await import('./native-crypto-host');
    available.mockResolvedValueOnce({ available: false });
    await expect(connect()).rejects.toThrow(
      'Native crypto is not in this build.',
    );
    plugin.present = false;
    await expect(connect()).rejects.toThrow(
      'Native crypto is not in this build.',
    );
  });

  it('passes on a check that failed, which proves nothing about this build', async () => {
    const { connect } = await import('./native-crypto-host');
    available.mockRejectedValueOnce(new Error('bridge'));
    await expect(connect()).rejects.toThrow('bridge');
  });
});

describe('native crypto host machine loss', () => {
  it('tells only the lost machine’s listener, until it unsubscribes', async () => {
    installNativeCrypto.mockClear();
    const connected = await host();
    const lost = vi.fn();
    const other = vi.fn();
    const stop = connected.onMachineLost('@a:hs', 'D', lost);
    connected.onMachineLost('@a:hs', 'OTHER', other);
    await connected.install();
    const { onMachineLost } = installNativeCrypto.mock.calls[0][0];

    onMachineLost('poisoned', machine);
    expect(lost).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();

    stop();
    onMachineLost('poisoned', machine);
    expect(lost).toHaveBeenCalledOnce();
  });

  it('keeps a newer listener when the one it replaced unsubscribes', async () => {
    installNativeCrypto.mockClear();
    const connected = await host();
    const replaced = vi.fn();
    const current = vi.fn();
    const stopReplaced = connected.onMachineLost('@a:hs', 'D', replaced);
    connected.onMachineLost('@a:hs', 'D', current);
    await connected.install();

    stopReplaced();
    installNativeCrypto.mock.calls[0][0].onMachineLost('poisoned', machine);

    expect(replaced).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledOnce();
  });
});

describe('native crypto host stores', () => {
  afterEach(() => {
    vi.useRealTimers();
    wipeAll.mockReset();
  });

  it('names a store by its ids only, whatever else the caller’s record holds', async () => {
    const account = { ...machine, accessToken: 'secret' };

    await (await host()).deleteStore(account);

    expect(deleteStore).toHaveBeenCalledWith(machine);
  });

  it('sweeps with the kept machines as id pairs', async () => {
    await (
      await host()
    ).sweep([machine, { userId: '@b:hs', deviceId: 'E' }], true);

    expect(sweep).toHaveBeenCalledWith({
      keep: '[["@a:hs","D"],["@b:hs","E"]]',
      noSessions: true,
    });
  });

  it('reports a wipe as deleted only when the plugin finished it', async () => {
    wipeAll.mockResolvedValueOnce(undefined);
    expect(await (await host()).wipeAll()).toBe('deleted');
    wipeAll.mockRejectedValueOnce(new Error('io'));
    expect(await (await host()).wipeAll()).toBe('failed');
  });

  it('counts a wipe that does not answer in 10 seconds as failed', async () => {
    vi.useFakeTimers();
    wipeAll.mockReturnValue(new Promise(() => undefined));
    const wiped = (await host()).wipeAll();
    let outcome: string | undefined;
    void wiped.then((result) => (outcome = result));

    await vi.advanceTimersByTimeAsync(9_999);
    expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toBe('failed');
  });
});

describe('native crypto plugin bridge', () => {
  it('sends each request to its own machine and returns the response', async () => {
    const { pluginBridge } = await import('./native-crypto-host');
    call.mockResolvedValueOnce({ response: 'one' });
    callBatch.mockResolvedValueOnce({ response: 'many' });

    expect(await pluginBridge.call('{"op":1}', machine)).toBe('one');
    expect(await pluginBridge.callBatch?.('[{"op":1}]', machine)).toBe('many');

    expect(call).toHaveBeenCalledWith({ ...machine, request: '{"op":1}' });
    expect(callBatch).toHaveBeenCalledWith({
      ...machine,
      requests: '[{"op":1}]',
    });
  });

  it('passes a failed call on', async () => {
    const { pluginBridge } = await import('./native-crypto-host');
    call.mockRejectedValueOnce(new Error('machine closed'));

    await expect(pluginBridge.call('{}', machine)).rejects.toThrow(
      'machine closed',
    );
  });
});
