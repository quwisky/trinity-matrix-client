import { Injectable, inject } from '@angular/core';
import type { StartDehydrationOpts } from 'matrix-js-sdk/lib/crypto-api';
import { firstValueFrom } from 'rxjs';
import type { TrustMatrixClient } from '@trinity/data-access/matrix-client';
import {
  PreferenceStoreService,
  definePreference,
  type PreferenceContext,
  type PreferenceValidation,
} from '@trinity/runtime/preferences';

/**
 * Why dehydration starts: `resume` on start-up, once the key is cached here; `unlocked`
 * after a recovery-key unlock, which rehydrates (as does a resume while that is unfinished); `new-key` after setup or a reset.
 */
export type DehydrationStart = 'resume' | 'unlocked' | 'new-key';

const START_OPTIONS: Record<DehydrationStart, StartDehydrationOpts> = {
  resume: { onlyIfKeyCached: true, rehydrate: false },
  unlocked: {},
  'new-key': { createNewKey: true, rehydrate: false },
};

function validateUnfinished(value: unknown): PreferenceValidation<boolean> {
  return typeof value === 'boolean'
    ? { kind: 'accepted', value }
    : {
        kind: 'rejected',
        diagnostic: { code: 'trust-rehydration-unfinished-rejected' },
      };
}

/**
 * Whether the keys queued for the dehydrated device have still to be fetched on this device.
 * Until they are, a new dehydrated device would make the server delete them for good.
 */
export const REHYDRATION_UNFINISHED_PREFERENCE = definePreference<boolean>({
  id: 'trust.rehydration-unfinished',
  owner: 'trust',
  section: 'trust',
  order: 30,
  scope: 'account',
  defaultValue: false,
  sensitivity: 'private',
  storage: 'device-preferences',
  export: 'excluded',
  editor: { kind: 'none' },
  persistence: {
    key: 'trinity.trust.rehydration-unfinished',
    migration: {
      currentVersion: 1,
      migrate: (stored) => validateUnfinished(stored.value),
    },
  },
  validate: validateUnfinished,
});

/**
 * Keeps an MSC3814 dehydrated device, so messages sent while none of the Account's
 * devices is signed in can be read after a recovery-key sign-in. There is no off switch,
 * as in Element: a reset deletes the device and the next start replaces it.
 */
@Injectable({ providedIn: 'root' })
export class TrustDehydrationService {
  private readonly preferences = inject(PreferenceStoreService);
  /** Clients already resumed: each resume uploads a device. */
  private readonly resumed = new WeakSet<TrustMatrixClient>();
  /** The last start of each client, which the next one waits for. */
  private readonly starts = new WeakMap<TrustMatrixClient, Promise<void>>();

  /** Best effort: dehydration must never fail the setup, recovery or reset around it. */
  start(client: TrustMatrixClient, how: DehydrationStart): Promise<void> {
    if (how === 'resume') {
      if (this.resumed.has(client)) return Promise.resolve();
      this.resumed.add(client);
    }
    // One at a time: an overlapping start would replace the device being rehydrated, and the
    // SDK leaks a rotation timer when two overlap.
    const run = (this.starts.get(client) ?? Promise.resolve()).then(() =>
      this.run(client, how),
    );
    this.starts.set(client, run);
    return run;
  }

  private async run(
    client: TrustMatrixClient,
    how: DehydrationStart,
  ): Promise<void> {
    try {
      const crypto = client.getCrypto();
      const accountId = client.getUserId();
      if (!crypto || !accountId) return;
      const context = { kind: 'account', accountId } as const;
      // Recorded before the first request, so a reload or a failure can't lose it.
      if (how === 'unlocked') await this.setUnfinished(context, true);
      const unfinished = await firstValueFrom(
        this.preferences.readSaved(REHYDRATION_UNFINISHED_PREFERENCE, context),
      );
      if (await crypto.isDehydrationSupported()) {
        await crypto.startDehydration(
          START_OPTIONS[how === 'resume' && unfinished ? 'unlocked' : how],
        );
      }
      if (unfinished) await this.setUnfinished(context, false);
    } catch (error) {
      // Often expected (recovery not set up yet, offline), so the next resume tries again.
      this.resumed.delete(client);
      console.debug("Couldn't start the dehydrated device.", error);
    }
  }

  private async setUnfinished(
    context: PreferenceContext,
    unfinished: boolean,
  ): Promise<void> {
    await firstValueFrom(
      this.preferences.setPreference(
        REHYDRATION_UNFINISHED_PREFERENCE,
        context,
        unfinished,
      ),
    );
  }
}
