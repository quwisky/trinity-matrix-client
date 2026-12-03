import { Injectable } from '@angular/core';
import type { StartDehydrationOpts } from 'matrix-js-sdk/lib/crypto-api';
import type { TrustMatrixClient } from '@trinity/data-access/matrix-client';

/**
 * Why dehydration starts: `resume` on start-up, once the key is cached here; `unlocked`
 * after a recovery-key unlock, which rehydrates; `new-key` after setup or a reset.
 */
export type DehydrationStart = 'resume' | 'unlocked' | 'new-key';

const START_OPTIONS: Record<DehydrationStart, StartDehydrationOpts> = {
  resume: { onlyIfKeyCached: true, rehydrate: false },
  unlocked: {},
  'new-key': { createNewKey: true, rehydrate: false },
};

/**
 * Keeps an MSC3814 dehydrated device, so messages sent while none of the Account's
 * devices is signed in can be read after a recovery-key sign-in. There is no off switch,
 * as in Element: a reset deletes the device and the next start replaces it.
 */
@Injectable({ providedIn: 'root' })
export class TrustDehydrationService {
  /** Each resume uploads a device, and the SDK leaks a rotation timer on overlapping starts. */
  private readonly resumed = new WeakSet<TrustMatrixClient>();

  /** Best effort: dehydration must never fail the setup, recovery or reset around it. */
  async start(client: TrustMatrixClient, how: DehydrationStart): Promise<void> {
    if (how === 'resume') {
      if (this.resumed.has(client)) return;
      this.resumed.add(client);
    }
    try {
      const crypto = client.getCrypto();
      if (crypto && (await crypto.isDehydrationSupported())) {
        await crypto.startDehydration(START_OPTIONS[how]);
      }
    } catch (error) {
      // Often expected (recovery not set up yet, offline): the next start tries again.
      console.debug("Couldn't start the dehydrated device.", error);
    }
  }
}
