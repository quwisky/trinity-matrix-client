import { Injectable, Injector, effect, inject, untracked } from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { UnreadAggregatorService } from '@trinity/data-access/room-library';
import type { HostOperationOutcome } from '@trinity/runtime/host';
import { Observable, Subject, catchError, of, switchMap } from 'rxjs';
import { BADGE_SINK } from './badge-sink';

/**
 * Aggregates Room Library unread state and mirrors it to exactly one host sink.
 * Conversation read-position changes remain Conversation-owned; their authoritative
 * receipt updates flow into Room Library's aggregate without a dependency from Badge.
 */
@Injectable({ providedIn: 'root' })
export class BadgeCoordinator {
  private readonly unread = inject(UnreadAggregatorService);
  private readonly matrix = inject(MatrixClientService);
  private readonly sink = inject(BADGE_SINK);
  private readonly injector = inject(Injector);

  /**
   * Application Runtime owns this cold stream for one restartable session. Writes each new
   * total, and the same one again once an account has caught up: while a phone kept the app
   * suspended, pushes changed the icon.
   */
  run(): Observable<HostOperationOutcome> {
    return new Observable((subscriber) => {
      const totals = new Subject<number>();
      const writes = totals
        .pipe(
          switchMap((total) =>
            this.sink.write(total).pipe(
              catchError(() =>
                of({
                  kind: 'rejected',
                  diagnostic: { code: 'badge-sink-failed' },
                } as const),
              ),
            ),
          ),
        )
        .subscribe(subscriber);
      let written: number | null = null;
      let current: readonly string[] = [];
      const unreadEffect = effect(
        () => {
          const total = this.unread.totalUnread();
          const before = current;
          current = this.matrix
            .accountIds()
            .filter((userId) => this.matrix.roomsCurrent(userId));
          const caughtUp = current.some((userId) => !before.includes(userId));
          if (total === written && !caughtUp) return;
          written = total;
          // Synchronous sink outcomes must not add their consumers' health
          // signals to the unread effect and feed writes back into themselves.
          untracked(() => totals.next(total));
        },
        { injector: this.injector },
      );
      return () => {
        unreadEffect.destroy();
        writes.unsubscribe();
        totals.complete();
      };
    });
  }
}
