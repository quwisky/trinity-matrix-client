import { Injectable, Injector, computed, inject } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { type Observable, ignoreElements, tap } from 'rxjs';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { DraftStoreService } from '@trinity/platform-native';
import { CONVERSATION_TEXT_SENDER } from './conversation-text-sender.service';

/**
 * Puts the messages a restart found waiting to send back in their rooms, opened or not, so that
 * they count as waiting and the next sync sends them.
 */
@Injectable({ providedIn: 'root' })
export class WaitingMessages {
  private readonly injector = inject(Injector);
  private readonly matrix = inject(MatrixClientService);
  private readonly drafts = inject(DraftStoreService);
  private readonly sender = inject(CONVERSATION_TEXT_SENDER);

  /** Owned by the Application Runtime session. */
  run(): Observable<never> {
    // Again after the first server sync, which may bring a room the cache does not have.
    const ready = computed(() =>
      this.matrix
        .accountIds()
        .filter((accountId) => this.matrix.roomsPrepared(accountId))
        .map((accountId) => ({
          accountId,
          synced: this.matrix.serverSynced(accountId),
        })),
    );
    return toObservable(ready, { injector: this.injector }).pipe(
      tap((accounts) => {
        for (const { accountId } of accounts) this.restore(accountId);
      }),
      ignoreElements(),
    );
  }

  private restore(accountId: string): void {
    const deviceId = this.matrix.clientFor(accountId)?.getDeviceId() ?? null;
    for (const roomId of this.drafts.waitingRooms(accountId, deviceId)) {
      this.sender.restore?.({ accountId, roomId });
    }
  }
}
