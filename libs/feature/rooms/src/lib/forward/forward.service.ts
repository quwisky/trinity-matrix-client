import { Injectable, inject } from '@angular/core';
import { TrnToastService } from '@trinity/components/overlay';
import { TimelineActionsService } from '@trinity/data-access/timeline';
import {
  EMPTY,
  catchError,
  filter,
  map,
  switchMap,
  tap,
  type Observable,
} from 'rxjs';
import { QuickSwitcherService } from '../quick-switcher/quick-switcher.service';
import { injectRoomsTranslate } from '../shared/rooms-translator';

/**
 * Forwards a message to another conversation: reuses the quick switcher as a room picker,
 * hands the send to {@link TimelineActionsService.forwardMessage} and toasts the outcome.
 * Only a room or DM is a valid target.
 *
 * The picker is scoped to the ACTIVE account: forwarding sends immediately through the
 * active client, so a mixed-in account's room would be a destination the sender isn't a
 * member of (a 403 the user could not explain). Silently sending as the other identity
 * is not an option.
 */
@Injectable({ providedIn: 'root' })
export class ForwardService {
  private readonly switcher = inject(QuickSwitcherService);
  private readonly timelineActions = inject(TimelineActionsService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = injectRoomsTranslate();

  forward$(sourceRoomId: string, eventId: string): Observable<void> {
    return this.switcher.pick$({ activeAccountOnly: true }).pipe(
      filter((selection) => selection?.kind === 'conversation'),
      switchMap((selection) =>
        this.timelineActions.forwardMessage(
          sourceRoomId,
          eventId,
          selection.roomId,
        ),
      ),
      tap(() =>
        this.toast.show(this.translate('composer.forward.done'), {
          duration: 3000,
          variant: 'success',
        }),
      ),
      map(() => undefined),
      catchError(() => {
        this.toast.show(this.translate('composer.forward.failed'), {
          duration: 4000,
          variant: 'danger',
        });
        return EMPTY;
      }),
    );
  }
}
