import { ErrorHandler, Injectable, inject, signal } from '@angular/core';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { AppRestartService } from '@trinity/platform-native';
import {
  Observable,
  catchError,
  defer,
  finalize,
  from,
  map,
  of,
  shareReplay,
  switchMap,
} from 'rxjs';
import { drainOutgoingWork } from './composition/session-handover.workflow';
import { UnsentDraftsWriter } from './composition/unsent-drafts.writer';

/**
 * Moves an account whose server stopped offering sliding sync to classic sync without
 * reloading the app: once its sends and uploads are through, it starts the account again,
 * and that start chooses classic sync by itself.
 */
@Injectable({ providedIn: 'root' })
export class SlidingSyncFallback {
  private readonly matrix = inject(MatrixClientService);
  private readonly accounts = inject(AccountRuntimeService);
  private readonly appRestart = inject(AppRestartService);
  private readonly errors = inject(ErrorHandler);
  private readonly unsentDrafts = inject(UnsentDraftsWriter);
  private readonly inFlight = new Map<string, Observable<void>>();
  private readonly switchingIds = signal<ReadonlySet<string>>(new Set());

  /** The accounts waiting for their outgoing work or restarting. */
  readonly switching = this.switchingIds.asReadonly();

  /** Joins a switch of the same account already running; never errors. */
  switchToClassic(userId: string): Observable<void> {
    return defer(() => {
      const running = this.inFlight.get(userId);
      if (running) return running;
      const run = drainOutgoingWork(() =>
        this.matrix.hasOutgoingWorkFor(userId),
      ).pipe(
        switchMap(() => this.keepUnsent(userId)),
        switchMap(() => this.accounts.restartAccount(userId)),
        map((): void => undefined),
        // A failed restart reaches the account's health, which offers Retry.
        catchError((error: unknown) => {
          this.errors.handleError(error);
          return of(undefined);
        }),
        finalize(() => {
          this.inFlight.delete(userId);
          this.switchingIds.set(new Set(this.inFlight.keys()));
        }),
        // Runs to the end once pressed: a restart cut short would roll the account back.
        shareReplay({ bufferSize: 1, refCount: false }),
      );
      this.inFlight.set(userId, run);
      this.switchingIds.set(new Set(this.inFlight.keys()));
      return run;
    });
  }

  /** Reloads the app once the sends and uploads of every account are through, or after a wait. */
  restartApp(): Observable<void> {
    return drainOutgoingWork(() => this.matrix.hasOutgoingWork()).pipe(
      switchMap(() => this.keepUnsent()),
      map(() => this.appRestart.reload()),
    );
  }

  /**
   * Texts that failed or are still on their way go with the client, so they are kept as drafts
   * first, as a session handover does. A failed write must not stop the restart.
   */
  private keepUnsent(accountId?: string): Observable<void> {
    return defer(() => {
      const unsent = this.matrix
        .pendingTextMessages()
        .filter(
          (message) =>
            accountId === undefined || message.accountId === accountId,
        );
      return from(this.unsentDrafts.writeBack(unsent));
    }).pipe(catchError(() => of(undefined)));
  }
}
