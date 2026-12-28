import {
  inject,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
  type EnvironmentProviders,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';
import { TrnToastService } from '@trinity/components/overlay';
import { ExternalLinksService } from '@trinity/platform-native';
import { throttleTime } from 'rxjs';

const TOAST_MS = 4000;

/** Says when no app on the device could open a link the person tapped. */
export function provideLinkOpenFailure(): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideEnvironmentInitializer(() => {
      const toast = inject(TrnToastService);
      const transloco = inject(TranslocoService);
      inject(ExternalLinksService)
        .notOpened.pipe(throttleTime(TOAST_MS), takeUntilDestroyed())
        .subscribe(() =>
          toast.show(transloco.translate('notice.linkNotOpened'), {
            duration: TOAST_MS,
            variant: 'danger',
          }),
        );
    }),
  ]);
}
