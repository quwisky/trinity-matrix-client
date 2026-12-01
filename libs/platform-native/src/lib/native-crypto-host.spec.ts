import { afterEach, describe, expect, it, vi } from 'vitest';

const keyStatus = vi.fn();
const installNativeCrypto = vi.fn(async () => undefined);

vi.mock('@trinity/crypto-backend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trinity/crypto-backend')>()),
  installNativeCrypto,
}));

const plugin = vi.hoisted(() => ({ present: true }));
const available = vi.fn(async () => ({ available: true }));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isPluginAvailable: () => plugin.present },
  registerPlugin: () => ({ available, keyStatus }),
}));

const machine = { userId: '@a:hs', deviceId: 'D' };

async function host() {
  const { connect } = await import('./native-crypto-host');
  const connected = await connect();
  if (!connected) throw new Error('no host');
  return connected;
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

  it('is no host when the plugin is not in this build, or its library did not load', async () => {
    const { connect } = await import('./native-crypto-host');
    available.mockResolvedValueOnce({ available: false });
    expect(await connect()).toBeNull();
    plugin.present = false;
    expect(await connect()).toBeNull();
  });

  it('passes on a check that failed, which proves nothing about this build', async () => {
    const { connect } = await import('./native-crypto-host');
    available.mockRejectedValueOnce(new Error('bridge'));
    await expect(connect()).rejects.toThrow('bridge');
  });
});
