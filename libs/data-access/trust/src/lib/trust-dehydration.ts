import { Injectable, inject } from '@angular/core';
import { ClientEvent, SyncState } from 'matrix-js-sdk';
import {
  CryptoEvent,
  type StartDehydrationOpts,
} from 'matrix-js-sdk/lib/crypto-api';
import { defer, firstValueFrom } from 'rxjs';
import type { TrustMatrixClient } from '@trinity/data-access/matrix-client';
import {
  PreferenceStoreService,
  definePreference,
  type PreferenceDescriptor,
  type PreferenceValidation,
} from '@trinity/runtime/preferences';
import { isTransientMatrixError, retryTransient } from '@trinity/util/matrix';

/**
 * Why dehydration starts: `resume` on start-up, once the key is cached here; `unlocked`
 * after a recovery-key unlock, which rehydrates (as does a resume while that is unfinished); `new-key` after setup or a reset.
 */
export type DehydrationStart = 'resume' | 'unlocked' | 'new-key';

/** A yes/no this device remembers for an Account about work a start has still to finish. */
function defineUnfinishedWork(
  name: string,
  key: string,
  order: number,
): PreferenceDescriptor<boolean> {
  const validate = (value: unknown): PreferenceValidation<boolean> =>
    typeof value === 'boolean'
      ? { kind: 'accepted', value }
      : { kind: 'rejected', diagnostic: { code: `trust-${name}-rejected` } };
  return definePreference<boolean>({
    id: `trust.${name}`,
    owner: 'trust',
    section: 'trust',
    order,
    scope: 'account',
    defaultValue: false,
    sensitivity: 'private',
    storage: 'device-preferences',
    export: 'excluded',
    editor: { kind: 'none' },
    persistence: {
      key,
      migration: {
        currentVersion: 1,
        migrate: (stored) => validate(stored.value),
      },
    },
    validate,
  });
}

/**
 * Whether the keys queued for the dehydrated device have still to be fetched on this device.
 * Until they are, a new dehydrated device would make the server delete them for good.
 */
export const REHYDRATION_UNFINISHED_PREFERENCE = defineUnfinishedWork(
  'rehydration-unfinished',
  'trinity.trust.rehydration-unfinished',
  30,
);

/**
 * Whether a setup or reset has still to store its new dehydration key. Until it does, the key
 * saved on this device, if any, is one the Account's recovery key can't get at.
 */
export const DEHYDRATION_KEY_OWED_PREFERENCE = defineUnfinishedWork(
  'dehydration-key-owed',
  'trinity.trust.dehydration-key-owed',
  40,
);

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
  /** How often each client came to owe a new key, so a start knows of a reset made meanwhile. */
  private readonly timesOwed = new WeakMap<TrustMatrixClient, number>();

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

  /**
   * Note that a reset replaced the identity, so no later start uses the key saved here. Called
   * before the reset's other steps, any of which can fail. Never rejects.
   */
  async oweNewKey(client: TrustMatrixClient): Promise<void> {
    this.timesOwed.set(client, (this.timesOwed.get(client) ?? 0) + 1);
    const accountId = client.getUserId();
    if (!accountId) return;
    await firstValueFrom(
      this.preferences.setPreference(
        DEHYDRATION_KEY_OWED_PREFERENCE,
        { kind: 'account', accountId },
        true,
      ),
    ).catch(() => undefined);
  }

  private async run(
    client: TrustMatrixClient,
    how: DehydrationStart,
  ): Promise<void> {
    let keyOwed = false;
    let onKeyStored = (): void => undefined;
    const timesOwed = this.timesOwed.get(client);
    try {
      const crypto = client.getCrypto();
      const accountId = client.getUserId();
      if (!crypto || !accountId) return;
      const context = { kind: 'account', accountId } as const;
      const saved = (work: PreferenceDescriptor<boolean>) =>
        firstValueFrom(this.preferences.readSaved(work, context));
      const save = (work: PreferenceDescriptor<boolean>, value: boolean) =>
        firstValueFrom(this.preferences.setPreference(work, context, value));

      const unfinished =
        how === 'unlocked' || (await saved(REHYDRATION_UNFINISHED_PREFERENCE));
      keyOwed =
        how === 'new-key' || (await saved(DEHYDRATION_KEY_OWED_PREFERENCE));
      // Recorded before the first request, so a reload or a failure can't lose it.
      if (unfinished) await save(REHYDRATION_UNFINISHED_PREFERENCE, true);
      if (keyOwed) await save(DEHYDRATION_KEY_OWED_PREFERENCE, true);

      // Said once the key is both in secret storage and saved here, before the device is
      // uploaded: from then on only the upload is missing, and any start can repeat that.
      // After a reset made meanwhile, the key may be in the secret storage it replaces.
      onKeyStored = () => {
        if (!keyOwed || this.timesOwed.get(client) !== timesOwed) return;
        keyOwed = false;
        save(DEHYDRATION_KEY_OWED_PREFERENCE, false).catch(() => undefined);
      };
      client.on(CryptoEvent.DehydrationKeyCached, onKeyStored);

      // A setup or reset leaves no earlier device to fetch from, and looking for one fails on
      // the old dehydration key, which the new recovery key can't open.
      const rehydrate = unfinished && !keyOwed;
      const options = (): StartDehydrationOpts => ({
        ...(keyOwed && { createNewKey: true }),
        ...(!keyOwed && !unfinished && { onlyIfKeyCached: true }),
        ...(!rehydrate && { rehydrate: false }),
      });
      await firstValueFrom(
        defer(async () => {
          if (await crypto.isDehydrationSupported())
            await crypto.startDehydration(options());
        }).pipe(retryTransient()),
      );
      if (unfinished) await save(REHYDRATION_UNFINISHED_PREFERENCE, false);
    } catch (error) {
      // Often expected (recovery not set up yet, offline), so the next resume tries again.
      this.resumed.delete(client);
      if (isTransientMatrixError(error)) this.resumeOnceSyncing(client);
      console.debug("Couldn't start the dehydrated device.", error);
    } finally {
      client.off(CryptoEvent.DehydrationKeyCached, onKeyStored);
    }
  }

  /**
   * A single Account never comes back on screen, so the end of an outage starts it again.
   * shortcut: an outage of the dehydration endpoint alone never interrupts syncing, so it waits
   * for the next sync outage, Account switch or restart; add a timer if servers fail that way.
   */
  private resumeOnceSyncing(client: TrustMatrixClient): void {
    const onSync = (state: SyncState, previous: SyncState | null): void => {
      if (state !== SyncState.Syncing || previous === SyncState.Syncing) return;
      client.off(ClientEvent.Sync, onSync);
      void this.start(client, 'resume');
    };
    client.on(ClientEvent.Sync, onSync);
  }
}
