import { InjectionToken, type Signal } from '@angular/core';

/** Whether App lock is locked. Provided by the application, which may read App lock. */
export const SEARCH_MEMORY_LOCKED = new InjectionToken<Signal<boolean>>(
  'SEARCH_MEMORY_LOCKED',
);
