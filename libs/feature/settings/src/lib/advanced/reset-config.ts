import type { TrnAlertService } from '@trinity/components/overlay';
import {
  RESET_CONFIG_CONFIRMATION_WORD,
  RESET_CONFIG_CONSEQUENCES,
  RESET_CONFIG_MISTYPED_MESSAGE,
  classifyResetConfigIntent,
  type ResetConfigIntent,
} from '@trinity/platform-native';
import { map, type Observable } from 'rxjs';
import type { SettingsTranslate } from '../shared/settings-translator';

export {
  RESET_CONFIG_CONFIRMATION_WORD,
  RESET_CONFIG_CONSEQUENCES,
  RESET_CONFIG_MISTYPED_MESSAGE,
};
export type { ResetConfigIntent };

/**
 * Ask for the confirmation word before anything is overwritten.
 *
 * The confirm button stays enabled and the word is checked after the dialog closes, matching
 * the two existing gates: a live-disabled button hides *why* nothing happened, and this flow
 * needs to tell "changed my mind" apart from "typed it wrong".
 */
export function confirmResetConfigIntent$(
  alert: TrnAlertService,
  text: SettingsTranslate,
): Observable<ResetConfigIntent> {
  return alert
    .prompt$({
      header: text('settings.advanced.reset.confirm.header'),
      message: `${RESET_CONFIG_CONSEQUENCES}\n\n${text(
        'settings.advanced.reset.confirm.typeToConfirm',
        { word: RESET_CONFIG_CONFIRMATION_WORD },
      )}`,
      placeholder: RESET_CONFIG_CONFIRMATION_WORD,
      inputLabel: text('settings.advanced.reset.confirm.inputLabel', {
        word: RESET_CONFIG_CONFIRMATION_WORD,
      }),
      confirmText: text('settings.advanced.reset.confirm.confirm'),
      cancelText: text('settings.advanced.reset.confirm.cancel'),
      variant: 'danger',
    })
    .pipe(map(classifyResetConfigIntent));
}
