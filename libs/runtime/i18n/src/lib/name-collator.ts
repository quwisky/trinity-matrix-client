import { Signal, computed, inject } from '@angular/core';

import { LocaleService } from './locale.service';

/**
 * Collator for user-visible names; rebuilt when the format locale changes.
 * Pass `options` only to keep an existing call site's collation rules.
 */
export function injectNameCollator(
  options?: Intl.CollatorOptions,
): Signal<Intl.Collator> {
  const locale = inject(LocaleService);
  return computed(() => new Intl.Collator(locale.formatLocales(), options));
}
