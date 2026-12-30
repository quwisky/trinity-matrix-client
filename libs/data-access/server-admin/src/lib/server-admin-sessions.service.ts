import {
  Injectable,
  effect,
  inject,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { FeatureFlagsService } from '@trinity/platform-native';
import { HttpApiEvent, type MatrixClient } from 'matrix-js-sdk';
import { Observable, Subject } from 'rxjs';
import { ACCOUNT_RESTORE } from './account-restore.port';
import { createAdminSession, type AdminSession } from './admin-session-client';
import type { AdminGrant } from './server-sign-in.port';

/** The separate admin access of each account that signed in for one, held in memory only. */
@Injectable({ providedIn: 'root' })
export class ServerAdminSessionsService {
  private readonly matrix = inject(MatrixClientService);
  private readonly flags = inject(FeatureFlagsService);
  private readonly restore = inject(ACCOUNT_RESTORE);

  private readonly sessions = signal<ReadonlyMap<string, AdminSession>>(
    new Map(),
  );
  private readonly _endedByServer = signal<ReadonlySet<string>>(new Set());
  private readonly _ended = new Subject<string>();

  /** Accounts the server ended the access of, until they sign in as admin again. */
  readonly endedByServer: Signal<ReadonlySet<string>> =
    this._endedByServer.asReadonly();
  /** Each account whose access has just ended, however it did. */
  readonly ended$: Observable<string> = this._ended.asObservable();

  constructor() {
    effect(() => {
      for (const accountId of this.sessions().keys()) {
        if (!this.flags.serverAdmin() || this.hasLeft(accountId)) {
          untracked(() => this.end(accountId));
        }
      }
    });
  }

  /** Replaces and revokes an earlier one. */
  begin(grant: AdminGrant): void {
    const { accountId } = grant;
    const replaced = this.sessions().get(accountId);
    const session = createAdminSession(grant);
    session.client.on(HttpApiEvent.SessionLoggedOut, () =>
      this.refused(accountId, session.client),
    );
    this.sessions.update((held) => new Map(held).set(accountId, session));
    this._endedByServer.update(
      (ended) => new Set([...ended].filter((id) => id !== accountId)),
    );
    if (replaced) revoke(replaced);
  }

  /** Forgets it at once and revokes it without waiting. */
  end(accountId: string): void {
    const session = this.sessions().get(accountId);
    if (!session) return;
    this.sessions.update(
      (held) => new Map([...held].filter(([id]) => id !== accountId)),
    );
    revoke(session);
    this._ended.next(accountId);
  }

  /** The server no longer accepts `client`; ignored if it isn't the held one. */
  refused(accountId: string, client: MatrixClient): void {
    if (this.sessions().get(accountId)?.client !== client) return;
    this._endedByServer.update((ended) => new Set(ended).add(accountId));
    this.end(accountId);
  }

  /** Reads a signal. */
  sessionOf(accountId: string): AdminSession | null {
    return this.sessions().get(accountId) ?? null;
  }

  /** Its admin client, else its chat client. */
  clientFor(accountId: string): MatrixClient | null {
    return (
      this.sessionOf(accountId)?.client ?? this.matrix.clientFor(accountId)
    );
  }

  /** On the web an admin sign-in reloads Trinity, so it is back before the accounts are. */
  private hasLeft(accountId: string): boolean {
    return (
      !this.matrix.accountIds().includes(accountId) &&
      !this.matrix.restarting().has(accountId) &&
      !this.restore.restoringAccountIds().has(accountId) &&
      !this.isStartUndecided()
    );
  }

  /**
   * `authGuard`'s rule, except that `restoring` goes on once the Active Account is back: the other
   * accounts join `restoringAccountIds` only when it settles.
   */
  private isStartUndecided(): boolean {
    const { phase } = this.restore.state();
    return (
      phase === 'restoring' ||
      (!this.restore.hasActiveAccount() &&
        ['idle', 'cancelled', 'failed'].includes(phase))
    );
  }
}

/** Best effort: nobody has the tokens any more. */
function revoke({ client }: AdminSession): void {
  void client.http.revokeOAuthTokens().catch(() => undefined);
}
