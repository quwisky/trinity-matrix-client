import { inject } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';

export type CryptoText = (
  key: string,
  params?: Readonly<Record<string, unknown>>,
) => string;

/**
 * Translates a `crypto` key for text set from code: an error, an announcement, an alert.
 * The scope has loaded by then, since the routes and the dialog loaders wait for it. Not a
 * direct call on the service, whose keys the key finder files under the global scope;
 * scripts/i18n-contract.mjs checks these. Call it in an injection context.
 */
export function cryptoText(): CryptoText {
  const transloco = inject(TranslocoService);
  return (key, params) => transloco.translate(key, { ...params });
}
