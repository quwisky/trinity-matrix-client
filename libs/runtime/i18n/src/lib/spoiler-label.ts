import { InjectionToken } from '@angular/core';
import {
  ENGLISH_SPOILER_LABEL,
  type SpoilerLabel,
  spoilerLabelOf,
} from '@trinity/util/matrix';
import { commonTranslator } from './common-translation';

/**
 * What a preview shows in place of a spoiler's text. In the user's language where
 * `provideTrinityI18n` is; English without it.
 */
export const SPOILER_LABEL = new InjectionToken<SpoilerLabel>('SPOILER_LABEL', {
  providedIn: 'root',
  factory: () => ENGLISH_SPOILER_LABEL,
});

export function translatedSpoilerLabel(): SpoilerLabel {
  return spoilerLabelOf(commonTranslator());
}
