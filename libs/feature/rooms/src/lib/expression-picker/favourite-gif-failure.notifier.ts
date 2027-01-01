import { Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TrnToastService } from '@trinity/components/overlay';
import { FavouriteGifsService } from '@trinity/data-access/gif';
import { injectRoomsTranslate } from '../shared/rooms-translator';

/** Says that a favourite could not be saved: once however many pickers there are, or none any more. */
@Injectable({ providedIn: 'root' })
export class FavouriteGifFailureNotifier {
  constructor() {
    const toast = inject(TrnToastService);
    const translate = injectRoomsTranslate();
    inject(FavouriteGifsService)
      .saveFailed.pipe(takeUntilDestroyed())
      .subscribe(() =>
        toast.show(translate('composer.gif.favouriteFailed'), {
          duration: 4000,
          variant: 'danger',
        }),
      );
  }
}
