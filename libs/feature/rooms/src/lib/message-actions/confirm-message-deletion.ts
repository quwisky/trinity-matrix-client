import { type TrnAlertService } from '@trinity/components/overlay';
import { filter, take, type Observable } from 'rxjs';
import type { RoomsTranslate } from '../shared/rooms-translator';

/** One Conversations-owned confirmation policy for deleting a message. */
export function confirmMessageDeletion$(
  alert: TrnAlertService,
  translate: RoomsTranslate,
): Observable<true> {
  return alert
    .confirm$({
      cancelText: translate('timeline.list.cancel'),
      header: translate('timeline.list.delete.header'),
      message: translate('timeline.list.delete.message'),
      confirmText: translate('timeline.list.delete.confirm'),
      variant: 'danger',
    })
    .pipe(
      filter((confirmed): confirmed is true => confirmed),
      take(1),
    );
}
