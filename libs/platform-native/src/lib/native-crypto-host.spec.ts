import { afterEach, describe, expect, it, vi } from 'vitest';

const keyStatus = vi.fn();
const installNativeCrypto = vi.fn(async () => undefined);

vi.mock('@trinity/crypto-backend', () => ({ installNativeCrypto }));

vi.mock('@capacitor/core', () => ({
  registerPlugin: () => ({
    available: async () => ({ available: true }),
    keyStatus,
  }),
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

describe('native crypto host install', () => {
  it('tries the install again after one that failed', async () => {
    installNativeCrypto.mockRejectedValueOnce(new Error('chunk failed'));
    const connected = await host();
    await expect(connected.install()).rejects.toThrow('chunk failed');
    await expect(connected.install()).resolves.toBeUndefined();
    expect(installNativeCrypto).toHaveBeenCalledTimes(2);
  });
});
