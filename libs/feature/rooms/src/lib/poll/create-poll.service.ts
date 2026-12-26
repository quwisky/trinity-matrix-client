import { Injectable, inject } from '@angular/core';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import {
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { TimelineActionsService } from '@trinity/data-access/timeline';
import { EMPTY, catchError, type Observable } from 'rxjs';
import {
  CreatePollDialogComponent,
  type NewPoll,
} from './create-poll-dialog.component';

/**
 * Presents {@link CreatePollDialogComponent} and, on confirm, starts the poll in the
 * room it was opened from via {@link TimelineActionsService.createPoll}, toasting a failure. Owns
 * presentation + orchestration so the composer just triggers it.
 */
@Injectable({ providedIn: 'root' })
export class CreatePollService {
  private readonly dialog = inject(TrnSurfaceService);
  private readonly timelineActions = inject(TimelineActionsService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = injectRoomsTranslate();

  /** Open the poll composer; on create, send the poll to the room it was opened from. */
  open$(): Observable<void> {
    const written = this.dialog.openAndWait$<
      NewPoll,
      CreatePollDialogComponent
    >(CreatePollDialogComponent, {
      autoFocus: '[data-testid=poll-question]',
    });
    return this.timelineActions.createPoll(written).pipe(
      catchError(() => {
        this.toast.show(this.translate('timeline.poll.create.failed'), {
          duration: 4000,
          variant: 'danger',
        });
        return EMPTY;
      }),
    );
  }
}
