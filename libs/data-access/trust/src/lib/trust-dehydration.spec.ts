import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrustMatrixClient } from '@trinity/data-access/matrix-client';
import {
  TrustDehydrationService,
  type DehydrationStart,
} from './trust-dehydration';
import { setup } from './trust.spec-harness';

beforeEach(() => TestBed.resetTestingModule());
afterEach(() => vi.restoreAllMocks());

function start(
  client: unknown,
  how: DehydrationStart = 'resume',
): Promise<void> {
  return TestBed.inject(TrustDehydrationService).start(
    client as TrustMatrixClient,
    how,
  );
}

describe('TrustDehydrationService.start', () => {
  it.each([
    ['resume', { onlyIfKeyCached: true, rehydrate: false }],
    ['unlocked', {}],
    ['new-key', { createNewKey: true, rehydrate: false }],
  ] as const)('passes the %s options', async (how, options) => {
    const { client, crypto } = setup();

    await start(client, how);

    expect(crypto.startDehydration).toHaveBeenCalledExactlyOnceWith(options);
  });

  it('skips a server without MSC3814', async () => {
    const { client, crypto } = setup();
    crypto.isDehydrationSupported.mockResolvedValue(false);

    await start(client);

    expect(crypto.startDehydration).not.toHaveBeenCalled();
  });

  it('skips a server whose support probe fails', async () => {
    const { client, crypto } = setup();
    crypto.isDehydrationSupported.mockRejectedValue(new Error('offline'));

    await expect(start(client)).resolves.toBeUndefined();
    expect(crypto.startDehydration).not.toHaveBeenCalled();
  });

  it('does nothing without crypto', async () => {
    const { client } = setup({ hasCrypto: false });

    await expect(start(client)).resolves.toBeUndefined();
  });

  it('never rejects, and leaves a debug line saying why', async () => {
    const { client, crypto } = setup();
    const failure = new Error('Device dehydration requires cross-signing');
    crypto.startDehydration.mockRejectedValue(failure);
    const debug = vi
      .spyOn(console, 'debug')
      .mockImplementation(() => undefined);

    await expect(start(client)).resolves.toBeUndefined();
    expect(debug).toHaveBeenCalledWith(
      "Couldn't start the dehydrated device.",
      failure,
    );
  });

  it('resumes each client once, however often its Account comes back', async () => {
    const { client, crypto } = setup();

    await start(client, 'resume');
    await start(client, 'resume');
    await start(client, 'unlocked');

    expect(crypto.startDehydration.mock.calls).toEqual([
      [{ onlyIfKeyCached: true, rehydrate: false }],
      [{}],
    ]);
  });

  it('tries a failed resume again the next time its Account comes back', async () => {
    const { client, crypto } = setup();
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    crypto.isDehydrationSupported.mockRejectedValueOnce(new Error('offline'));

    await start(client, 'resume');
    await start(client, 'resume');

    expect(crypto.startDehydration).toHaveBeenCalledExactlyOnceWith({
      onlyIfKeyCached: true,
      rehydrate: false,
    });
  });
});
