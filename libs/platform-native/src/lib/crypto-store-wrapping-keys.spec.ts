import { fakeIndexedDb } from '@trinity/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WRAPPING_KEY_DB_NAME,
  deleteWrappingKey,
  loadWrappingKey,
  saveWrappingKey,
} from './crypto-store-wrapping-keys';

const first = { name: 'first' } as unknown as CryptoKey;
const second = { name: 'second' } as unknown as CryptoKey;

describe('wrapping key store', () => {
  let idb: ReturnType<typeof fakeIndexedDb>;

  beforeEach(() => {
    idb = fakeIndexedDb();
    vi.stubGlobal('indexedDB', idb.factory);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('gives back the key saved for an account, and nothing for another', async () => {
    await saveWrappingKey('@a:hs', first);

    expect(await loadWrappingKey('@a:hs')).toEqual(first);
    expect(await loadWrappingKey('@b:hs')).toBeUndefined();
  });

  it('finds nothing, and creates no database, before a key was ever saved', async () => {
    expect(await loadWrappingKey('@a:hs')).toBeUndefined();
    await expect(deleteWrappingKey('@a:hs')).resolves.toBeUndefined();

    expect(idb.names()).toEqual([]);

    await saveWrappingKey('@a:hs', first);
    expect(idb.names()).toEqual([WRAPPING_KEY_DB_NAME]);
  });

  it('refuses to replace an account’s key', async () => {
    await saveWrappingKey('@a:hs', first);

    const outcome = await saveWrappingKey('@a:hs', second).then(
      () => 'replaced',
      () => 'refused',
    );

    expect(outcome).toBe('refused');
    expect(await loadWrappingKey('@a:hs')).toEqual(first);
  });

  it('deletes one account’s key and leaves the others', async () => {
    await saveWrappingKey('@a:hs', first);
    await saveWrappingKey('@b:hs', second);

    await deleteWrappingKey('@a:hs');

    expect(await loadWrappingKey('@a:hs')).toBeUndefined();
    expect(await loadWrappingKey('@b:hs')).toBe(second);
  });

  it('rejects, rather than reporting no key, when the read or delete fails', async () => {
    await saveWrappingKey('@a:hs', first);

    idb.failNext('get', new DOMException('Corrupt', 'UnknownError'));
    await expect(loadWrappingKey('@a:hs')).rejects.toBeDefined();
    idb.failNext('delete', new DOMException('Corrupt', 'UnknownError'));
    await expect(deleteWrappingKey('@a:hs')).rejects.toBeDefined();

    expect(await loadWrappingKey('@a:hs')).toEqual(first);
  });

  it('rejects when the browser refuses the database', async () => {
    const refused = new DOMException('Denied', 'InvalidStateError');
    vi.stubGlobal('indexedDB', {
      open: () => {
        const request: Record<string, unknown> = { error: refused };
        queueMicrotask(() =>
          (request['onerror'] as (() => void) | undefined)?.(),
        );
        return request;
      },
    });

    await expect(loadWrappingKey('@a:hs')).rejects.toBe(refused);
    await expect(saveWrappingKey('@a:hs', first)).rejects.toBe(refused);
  });
});
