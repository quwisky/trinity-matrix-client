import { DestroyRef, Injectable, inject } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ReplaySubject, filter, merge, type Observable } from 'rxjs';

/**
 * The account a settings page shows, and when it stops showing it. Provide it on the page, or on
 * a part of it that can go away first.
 */
@Injectable()
export class ShownAccount {
  private readonly activeUserId = inject(MatrixClientService).activeUserId;
  private readonly activeUserId$ = toObservable(this.activeUserId);
  private readonly providerLeft = new ReplaySubject<void>(1);

  readonly id = this.activeUserId;
  /** Emits when what provides this goes away. Replays, so a question asked only after that closes at once. */
  readonly left$ = this.providerLeft.asObservable();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.providerLeft.next());
  }

  /**
   * Emits once `accountId` is no longer on screen, to close a dialog opened for it. On a
   * phone a settings section is a routed page: a switch navigates away and destroys it, which
   * would otherwise leave its prompt open over the other Account's room.
   */
  switchedFrom(accountId: string): Observable<unknown> {
    return merge(
      this.activeUserId$.pipe(filter((active) => active !== accountId)),
      this.left$,
    );
  }
}
