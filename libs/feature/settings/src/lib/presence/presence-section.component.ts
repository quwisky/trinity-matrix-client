import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnInput } from '@trinity/components/controls';
import {
  TrnRadioGroupComponent,
  type TrnRadioOption,
} from '@trinity/components/controls';
import { IdentityPresenceService } from '@trinity/data-access/identity';
import type { PresenceState } from '@trinity/util/matrix';
import { runWithBusy } from '@trinity/util/ui';
import {
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
} from '@trinity/components/overlay';
import { settingsTranslator } from '../shared/settings-translator';

/** The presence states a user can set for themselves (Matrix has no "invisible"). */
const PRESENCE_OPTIONS: readonly PresenceState[] = [
  'online',
  'unavailable',
  'offline',
];

/** Longest status message we send — the same 60 the composer/room prompts cap at. */
const MAX_STATUS_LENGTH = 60;

/**
 * Presence settings: set your own online state (Online / Away / Offline) and an
 * optional status message, published via {@link IdentityPresenceService.setOwnPresence}
 * (`m.presence`). Complements the presence dots shown for other people.
 */
@Component({
  selector: 'trn-presence-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './presence-section.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnSettingsRowComponent,
    TrnSettingsGroupComponent,
    TrnButton,
    TrnInput,
    TrnRadioGroupComponent,
  ],
})
export class PresenceSectionComponent {
  private readonly presence = inject(IdentityPresenceService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();

  /** The same states, in the shape the radio group takes. */
  readonly presenceOptions = computed<readonly TrnRadioOption<PresenceState>[]>(
    () => {
      const translate = this.translate();
      return PRESENCE_OPTIONS.map((state) => ({
        value: state,
        label: translate(`settings.presence.state.${state}`),
        testId: `presence-${state}`,
      }));
    },
  );
  readonly maxLength = MAX_STATUS_LENGTH;

  /**
   * Local drafts, committed on Save. They follow the published status, which another device
   * can change while the form is open: Save must not publish the old values over it.
   */
  readonly stateDraft = linkedSignal(() => this.presence.myPresence());
  readonly statusDraft = linkedSignal(() => this.presence.myStatusMessage());
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  readonly justSaved = signal(false);

  /** Whether the draft differs from what's published (enables Save). */
  readonly dirty = computed(
    () =>
      this.stateDraft() !== this.presence.myPresence() ||
      this.statusDraft().trim() !== this.presence.myStatusMessage(),
  );

  constructor() {
    this.presence.loadOwnPresence();
  }

  onStateChange(value: string): void {
    if (this.isPresenceState(value)) {
      this.stateDraft.set(value);
      this.justSaved.set(false);
    }
  }

  onStatusInput(event: Event): void {
    this.statusDraft.set((event.target as HTMLInputElement).value);
    this.justSaved.set(false);
  }

  save(): void {
    runWithBusy(
      this.presence.setOwnPresence(this.stateDraft(), this.statusDraft()),
      { busy: this.saving, error: this.error, destroyRef: this.destroyRef },
    ).subscribe(() => this.justSaved.set(true));
  }

  private isPresenceState(value: string): value is PresenceState {
    return (PRESENCE_OPTIONS as readonly string[]).includes(value);
  }
}
