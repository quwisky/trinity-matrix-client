import { inject } from '@angular/core';
import { TrnToastService } from '@trinity/components/overlay';
import { settingsTranslator } from './settings-translator';

/** Says that the browser page did not open. Call it in an injection context. */
export function pageOpenFailure(): () => void {
  const toast = inject(TrnToastService);
  const translate = settingsTranslator();
  return () =>
    toast.show(translate()('settings.account.reauth.openFailed'), {
      duration: 4000,
      variant: 'danger',
    });
}
