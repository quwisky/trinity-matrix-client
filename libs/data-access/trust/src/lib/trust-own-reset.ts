import { Injectable, inject } from '@angular/core';
import { EventType } from 'matrix-js-sdk';
import {
  catchError,
  firstValueFrom,
  map,
  of,
  switchMap,
  type Observable,
} from 'rxjs';
import type { TrustMatrixClient } from '@trinity/data-access/matrix-client';
import {
  PreferenceStoreService,
  definePreference,
  type PreferenceValidation,
} from '@trinity/runtime/preferences';
import {
  holdKeysAtOwnReset,
  keysAtOwnReset,
  masterKeyOf,
  type KeysAtOwnReset,
} from '@trinity/util/matrix';

function validateKeys(value: unknown): PreferenceValidation<KeysAtOwnReset> {
  return typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((key) => typeof key === 'string')
    ? { kind: 'accepted', value: value as KeysAtOwnReset }
    : {
        kind: 'rejected',
        diagnostic: { code: 'trust-keys-at-own-reset-rejected' },
      };
}

/** By user id, the master key each person was verified with when the Account's identity was reset here. */
export const KEYS_AT_OWN_RESET_PREFERENCE = definePreference<KeysAtOwnReset>({
  id: 'trust.keys-at-own-reset',
  owner: 'trust',
  section: 'trust',
  order: 50,
  scope: 'account',
  defaultValue: {},
  sensitivity: 'private',
  storage: 'device-preferences',
  export: 'excluded',
  editor: { kind: 'none' },
  persistence: {
    key: 'trinity.trust.keys-at-own-reset',
    migration: {
      currentVersion: 1,
      migrate: (stored) => validateKeys(stored.value),
    },
  },
  validate: validateKeys,
});

/**
 * Remembers whom this Account had verified, and with which key, when this app reset its own
 * identity. Only that can tell a verification the reset ended from an identity that changed:
 * the crypto library does not keep the key a person was verified with. Best effort: without
 * an entry the person counts as changed.
 */
@Injectable({ providedIn: 'root' })
export class TrustOwnResetService {
  private readonly preferences = inject(PreferenceStoreService);

  /** Make the saved keys known to `lostVerificationToOwnReset`. */
  load(client: TrustMatrixClient): void {
    const crypto = client.getCrypto();
    const accountId = client.getUserId();
    if (!crypto || !accountId || keysAtOwnReset(crypto)) return;
    holdKeysAtOwnReset(
      crypto,
      firstValueFrom(
        this.preferences.readSaved(KEYS_AT_OWN_RESET_PREFERENCE, {
          kind: 'account',
          accountId,
        }),
      ).catch(() => ({})),
    );
  }

  /**
   * The people verified now, with their keys. Read before a reset, which ends it.
   * shortcut: looks at the people with a direct chat, as verifying someone starts one; go
   * through every tracked user if people without one should get the softer wording too.
   */
  async verifiedKeys(client: TrustMatrixClient): Promise<KeysAtOwnReset> {
    const crypto = client.getCrypto();
    if (!crypto) return {};
    const own = client.getUserId();
    const direct = client.getAccountData(EventType.Direct)?.getContent() ?? {};
    const keys: Record<string, string> = {};
    for (const userId of Object.keys(direct)) {
      if (userId === own) continue;
      try {
        const key = await masterKeyOf(crypto, userId);
        const status = await crypto.getUserVerificationStatus(userId);
        // Read twice: a key that changed around the status is not the one it speaks of.
        if (
          key &&
          status.isCrossSigningVerified() &&
          key === (await masterKeyOf(crypto, userId))
        ) {
          keys[userId] = key;
        }
      } catch {
        // Not a user id, or an unreadable store: this person counts as changed.
      }
    }
    return keys;
  }

  /** Add `keys` once the reset is published. Never rejects. */
  record(client: TrustMatrixClient, keys: KeysAtOwnReset): Promise<void> {
    return this.change(client, (known) => ({ ...known, ...keys }));
  }

  /** Forget a person who was verified again or whose verification was withdrawn. Never rejects. */
  forget(client: TrustMatrixClient, userId: string): Promise<void> {
    return this.change(client, (known) => {
      if (!(userId in known)) return known;
      const { [userId]: _forgotten, ...rest } = known;
      return rest;
    });
  }

  /** Forget everyone, once the Account left this device. Never errors. */
  forgetAccount(accountId: string): Observable<void> {
    const context = { kind: 'account', accountId } as const;
    return this.preferences
      .readSaved(KEYS_AT_OWN_RESET_PREFERENCE, context)
      .pipe(
        switchMap((keys) =>
          Object.keys(keys).length > 0
            ? this.preferences.setPreference(
                KEYS_AT_OWN_RESET_PREFERENCE,
                context,
                {},
              )
            : of(undefined),
        ),
        map(() => undefined),
        catchError(() => of(undefined)),
      );
  }

  private async change(
    client: TrustMatrixClient,
    apply: (known: KeysAtOwnReset) => KeysAtOwnReset,
  ): Promise<void> {
    const crypto = client.getCrypto();
    const accountId = client.getUserId();
    if (!crypto || !accountId) return;
    this.load(client);
    const before = keysAtOwnReset(crypto);
    const after = Promise.resolve(before).then((known) => apply(known ?? {}));
    holdKeysAtOwnReset(crypto, after);
    const keys = await after;
    if (keys === (await before)) return;
    await firstValueFrom(
      this.preferences.setPreference(
        KEYS_AT_OWN_RESET_PREFERENCE,
        { kind: 'account', accountId },
        keys,
      ),
    ).catch(() => undefined);
  }
}
