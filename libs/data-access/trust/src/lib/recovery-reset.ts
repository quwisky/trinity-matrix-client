import type { UIAuthCallback } from 'matrix-js-sdk';
import type { GeneratedSecretStorageKey } from 'matrix-js-sdk/lib/crypto-api';
import type {
  TrustCryptoApi,
  TrustMatrixClient,
} from '@trinity/data-access/matrix-client';
import {
  driveUia,
  type PasswordPrompt,
  type UiaFallback,
} from '@trinity/util/matrix';
import { signThisDevice } from './cross-signing-repair';
import { withTimeout } from './with-timeout';

/**
 * How long each of the two steps after the identity upload may run before we stop waiting
 * and say so.
 *
 * Both are several echo-waiting account-data writes plus backup requests, and a /sync
 * long-poll that has died is not noticed for `pollTimeout` 30s + `BUFFER_PERIOD_MS` 80s. A
 * budget under ~110s would abort a step the sync loop was about to unblock on its own.
 */
const STEP_TIMEOUT_MS = 150_000;

const PARTIAL_RESET_MESSAGE =
  'The homeserver stopped responding while the reset was being finished, so it may have completed only partly. Check Settings → Security to see whether recovery is set up before starting another reset.';

/** Said instead when the tail had already minted the new key, which the user must save. */
const PARTIAL_RESET_WITH_KEY_MESSAGE =
  'Your identity was reset, but the homeserver stopped responding before recovery was fully set up. Save this recovery key now, because your account may already use it. Then check Settings → Security to see whether recovery is set up before starting another reset.';

/**
 * The irreversible tail started, so callers must offer inspection rather than blind retry.
 * Carries the new recovery key when one was minted: the account may already use it.
 */
export class PartialRecoveryResetError extends Error {
  override readonly name = 'PartialRecoveryResetError';

  constructor(readonly recoveryKey: string | null = null) {
    super(recoveryKey ? PARTIAL_RESET_WITH_KEY_MESSAGE : PARTIAL_RESET_MESSAGE);
  }
}

/** Another Account came on screen before the reset changed anything, so it stopped. */
export class ResetWithdrawnError extends Error {
  override readonly name = 'ResetWithdrawnError';

  constructor() {
    super('Nothing was reset: you switched account while this was open.');
  }
}

/** Everything the reset touches, captured once by the caller. */
export interface RecoveryResetContext {
  readonly crypto: TrustCryptoApi;
  readonly client: TrustMatrixClient;
  readonly userId: string;
  /** Whether this Account is still the one on screen. Read around the prompts only. */
  readonly stillRequested: () => boolean;
  /**
   * Runs once the server has the new identity and before this device takes it on, so what it
   * saves holds whichever later step fails. Must not reject.
   */
  readonly onPublished: () => Promise<void>;
  /** Recompute the caller's status signals; must not reject. */
  readonly refreshStatus: () => Promise<void>;
}

/**
 * Throw the account's encryption identity away and build a new one, for someone who has
 * lost their recovery key and has no other verified device. Resolves with the new
 * recovery key, exactly as first-device setup does, so the same shown-once display can
 * present it.
 *
 * **This destroys data and cannot be undone.** Every key-backup version on the account
 * goes, not just this device's view of it, so the user's other devices lose the shared
 * backup too — they keep whatever message keys are already in their local stores, stay
 * signed in, and lose only cross-signing trust. Anything not already decryptable
 * somewhere is gone. Callers must say so before calling this.
 *
 * `resetEncryption` uploads the new identity first, the one request that needs the person to confirm,
 * and deletes the old secret storage, dehydrated device and backups only once it is accepted.
 * So a reset refused, interrupted or offline before that has written nothing, here or on the
 * server, and there is nothing to roll back. An SDK update must keep that order.
 */
export async function runRecoveryReset(
  ctx: RecoveryResetContext,
  promptPassword: PasswordPrompt,
  confirmInBrowser: UiaFallback,
): Promise<string> {
  let markPublished!: () => void;
  const published = new Promise<void>((resolve) => (markPublished = resolve));
  const authorize: UIAuthCallback<void> = async (upload) => {
    await driveUia(upload, {
      password: {
        user: ctx.userId,
        prompt: () => whileRequested(ctx, promptPassword),
      },
      fallback: (step) => whileRequested(ctx, () => confirmInBrowser(step)),
    });
    await ctx.onPublished();
    markPublished();
  };
  const reset = ctx.crypto.resetEncryption(authorize);
  // Rejects only when the reset ended before the upload was accepted. The wait has no limit:
  // a person is confirming the reset.
  await Promise.race([published, reset]);

  // The old identity is gone, so every failure from here is a partial reset.
  let shownKey: string | null = null;
  try {
    await finishPublishedReset(ctx, reset);
    const recoveryKey = await ctx.crypto.createRecoveryKeyFromPassphrase();
    shownKey = encodedRecoveryKey(recoveryKey);
    // Makes the backup once more: only then does the SDK also put its key in secret storage
    // without depending on a read that can fail unnoticed.
    await withTimeout(
      ctx.crypto.bootstrapSecretStorage({
        setupNewSecretStorage: true,
        setupNewKeyBackup: true,
        createSecretStorageKey: async () => recoveryKey,
      }),
      STEP_TIMEOUT_MS,
    );
    return shownKey;
  } catch {
    // A key minted before the failure may already be the account's, so it goes with it.
    throw new PartialRecoveryResetError(shownKey);
  } finally {
    await ctx.refreshStatus();
  }
}

/**
 * Wait for the rest of the SDK's reset. When one of its steps failed, make sure this device
 * holds the published identity and is signed by it; new secret storage and a new backup,
 * which the caller makes next, replace whatever the other steps left.
 */
async function finishPublishedReset(
  { crypto, client, userId }: RecoveryResetContext,
  reset: Promise<void>,
): Promise<void> {
  const stalled = new PartialRecoveryResetError();
  try {
    await withTimeout(reset, STEP_TIMEOUT_MS, stalled);
  } catch (err) {
    // Still running: its late writes would undo anything made now.
    if (err === stalled) throw err;
    await withTimeout(crypto.userHasCrossSigningKeys(userId, true));
    if (!(await crypto.isCrossSigningReady())) throw err;
  }
  await signThisDevice(client, crypto);
}

/**
 * Ask the person, refused once another Account is on screen: before the question, and again
 * once it is answered, so a password typed over that Account's screen is dropped unsent.
 */
async function whileRequested<T>(
  { stillRequested }: RecoveryResetContext,
  ask: () => Promise<T>,
): Promise<T> {
  const requireRequested = (): void => {
    if (!stillRequested()) {
      throw new ResetWithdrawnError();
    }
  };
  requireRequested();
  const answer = await ask();
  requireRequested();
  return answer;
}

/** The encoded recovery key to show the user, or a clear failure if there isn't one. */
export function encodedRecoveryKey(key: GeneratedSecretStorageKey): string {
  if (!key.encodedPrivateKey) {
    throw new Error('Failed to generate a recovery key.');
  }
  return key.encodedPrivateKey;
}
