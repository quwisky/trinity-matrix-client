import type {
  TrustCryptoApi,
  TrustMatrixClient,
} from '@trinity/data-access/matrix-client';
import { readNewestBackup } from './setup-guards';
import { withTimeout } from './with-timeout';

/**
 * Which clients' homeservers have said whether their Account has a key backup. The SDK alone
 * cannot tell: it also names no active backup while its check at start is running or failed.
 */
export class KeyBackupAnswer {
  private readonly answered = new WeakSet<TrustMatrixClient>();
  private readonly asking = new WeakSet<TrustMatrixClient>();

  isKnown(client: TrustMatrixClient): boolean {
    return this.answered.has(client);
  }

  /**
   * Ask the homeserver, and have the SDK switch on a trusted backup it reports. Resolves to
   * true once this request is answered; false when it failed or another one is running.
   */
  async ask(
    client: TrustMatrixClient,
    crypto: TrustCryptoApi,
  ): Promise<boolean> {
    if (this.asking.has(client)) return false;
    this.asking.add(client);
    try {
      const backup = await readNewestBackup(client);
      // Null here means that the SDK's own request for the reported backup failed.
      if (backup && !(await withTimeout(crypto.checkKeyBackupAndEnable()))) {
        return false;
      }
      this.answered.add(client);
      return true;
    } catch {
      return false;
    } finally {
      this.asking.delete(client);
    }
  }
}
