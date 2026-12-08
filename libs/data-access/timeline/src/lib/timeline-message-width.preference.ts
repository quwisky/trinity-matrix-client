import { Injectable, computed, inject } from '@angular/core';
import {
  INSTALLATION_PREFERENCE_CONTEXT,
  PreferenceStoreService,
  type PreferenceCommandOutcome,
} from '@trinity/runtime/preferences';
import type { Observable } from 'rxjs';
import {
  MESSAGE_WIDTH_OPTIONS,
  MESSAGE_WIDTH_PREFERENCE,
} from './appearance-preferences';

/** Read model over the device's choice; hydrated with the appearance preferences. */
@Injectable({ providedIn: 'root' })
export class TimelineMessageWidthPreference {
  private readonly preferences = inject(PreferenceStoreService);
  private readonly state = this.preferences.stateFor(
    MESSAGE_WIDTH_PREFERENCE,
    INSTALLATION_PREFERENCE_CONTEXT,
  );

  readonly value = computed(() => this.state().value);

  /** The `--trinity-measure-prose` value for the choice; null leaves the token's default. */
  readonly measure = computed<string | null>(
    () =>
      MESSAGE_WIDTH_OPTIONS.find(({ id }) => id === this.value())?.measure ??
      null,
  );

  /** Write the choice; used by the config import. Settings writes through the catalog. */
  set(candidate: unknown): Observable<PreferenceCommandOutcome> {
    return this.preferences.setPreference(
      MESSAGE_WIDTH_PREFERENCE,
      INSTALLATION_PREFERENCE_CONTEXT,
      candidate,
    );
  }
}
