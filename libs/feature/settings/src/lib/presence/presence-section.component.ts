import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnButton,
  TrnInput,
  TrnRadioComponent,
  TrnRadioGroupComponent,
} from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { AvatarComponent } from '@trinity/components/generic-content';
import { TrnSettingsGroupComponent } from '@trinity/components/overlay';
import {
  AccountIdentitiesService,
  IdentityPresenceService,
  IdentityService,
} from '@trinity/data-access/identity';
import { initialOf, type PresenceState } from '@trinity/util/matrix';
import { settingsTranslator } from '../shared/settings-translator';

interface PresenceChoice {
  readonly state: PresenceState;
  readonly labelKey: string;
  readonly descriptionKey: string;
  /** The message shown when switching to this state failed. */
  readonly failedKey: string;
  /** Draws the state's dot, in the colours the avatar dot uses. */
  readonly dotClass: string;
}

/** The presence states a user can set for themselves (Matrix has no "invisible"). */
const PRESENCE_CHOICES: readonly PresenceChoice[] = [
  {
    state: 'online',
    labelKey: 'settings.presence.state.online',
    descriptionKey: 'settings.presence.stateDescription.online',
    failedKey: 'settings.presence.switchFailed.online',
    dotClass: 'bg-success',
  },
  {
    state: 'unavailable',
    labelKey: 'settings.presence.state.unavailable',
    descriptionKey: 'settings.presence.stateDescription.unavailable',
    failedKey: 'settings.presence.switchFailed.unavailable',
    dotClass: 'bg-warning',
  },
  {
    state: 'offline',
    labelKey: 'settings.presence.state.offline',
    descriptionKey: 'settings.presence.stateDescription.offline',
    failedKey: 'settings.presence.switchFailed.offline',
    dotClass: 'border-2 border-solid border-muted-foreground',
  },
];

/** Longest status message we send — the same 60 the composer/room prompts cap at. */
const MAX_STATUS_LENGTH = 60;

/**
 * Presence settings: an availability (Online / Away / Offline) that applies when it is
 * chosen, and a status message with its own Save. Both publish through
 * {@link IdentityPresenceService.setOwnPresence}, which always sends the pair, so each
 * sends the other's published value and the two never run at the same time.
 */
@Component({
  selector: 'trn-presence-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './presence-section.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnSettingsGroupComponent,
    AvatarComponent,
    TrnButton,
    TrnIconComponent,
    TrnInput,
    TrnRadioComponent,
    TrnRadioGroupComponent,
  ],
})
export class PresenceSectionComponent {
  private readonly presence = inject(IdentityPresenceService);
  private readonly identity = inject(IdentityService);
  private readonly identities = inject(AccountIdentitiesService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();

  /** The availability chosen here and not published yet; the newest choice wins. */
  private readonly pendingState = signal<PresenceState | null>(null);
  /** The availability whose publish failed; cleared by the next choice. */
  private readonly failedState = signal<PresenceState | null>(null);
  /** One publish at a time: each sends both values, so two at once could cross. */
  private readonly publishing = signal(false);

  readonly maxLength = MAX_STATUS_LENGTH;
  readonly presenceAvailable = this.presence.presenceAvailable;
  readonly publishedState = this.presence.myPresence;

  readonly choices = computed(() => {
    const text = this.translate();
    return PRESENCE_CHOICES.map((choice) => ({
      state: choice.state,
      label: text(choice.labelKey),
      description: text(choice.descriptionKey),
      dotClass: choice.dotClass,
    }));
  });

  readonly selectedState = computed(
    () => this.pendingState() ?? this.publishedState(),
  );

  readonly stateError = computed(() => {
    const failed = PRESENCE_CHOICES.find(
      (choice) => choice.state === this.failedState(),
    );
    return failed ? this.translate()(failed.failedKey) : null;
  });

  /** The signed-in user as other people see them. */
  readonly me = computed(() =>
    this.identities.identityOf(this.identity.activeUserId() ?? ''),
  );
  readonly initial = computed(() => initialOf(this.me().displayName));
  readonly previewText = computed(() => {
    const text = this.translate();
    const state = text(`settings.presence.state.${this.publishedState()}`);
    const status = this.presence.myStatusMessage();
    return status
      ? text('settings.presence.previewWithStatus', { state, status })
      : state;
  });

  /**
   * The text being typed. It follows the published message, which another device can
   * change while the form is open: Save must not publish the old text over it.
   */
  readonly statusDraft = linkedSignal(() => this.presence.myStatusMessage());
  readonly statusDirty = computed(
    () => this.statusDraft().trim() !== this.presence.myStatusMessage(),
  );
  readonly canSave = computed(() => this.statusDirty() && !this.publishing());
  /** A status save is on its way; a rate-limiting server can hold it for some seconds. */
  readonly saving = signal(false);
  readonly statusFailed = signal(false);
  readonly justSaved = signal(false);

  constructor() {
    this.presence.loadOwnPresence();
  }

  chooseState(state: PresenceState): void {
    this.failedState.set(null);
    this.pendingState.set(state);
    if (!this.publishing()) {
      this.publishPendingState();
    }
  }

  onStatusInput(event: Event): void {
    this.editStatus((event.target as HTMLInputElement).value);
  }

  clearStatus(input: HTMLInputElement): void {
    this.editStatus('');
    // The clear button leaves the page with the text, and focus would go with it.
    input.focus();
  }

  saveOnEnter(event: Event): void {
    // Enter that confirms an input-method composition is not a save.
    if (!(event as KeyboardEvent).isComposing) {
      this.save();
    }
  }

  save(): void {
    if (!this.canSave()) {
      return;
    }
    this.statusFailed.set(false);
    this.saving.set(true);
    this.publish(this.publishedState(), this.statusDraft(), (failed) => {
      this.saving.set(false);
      this.statusFailed.set(failed);
      this.justSaved.set(!failed);
      this.publishPendingState();
    });
  }

  private editStatus(text: string): void {
    this.statusDraft.set(text);
    this.justSaved.set(false);
    this.statusFailed.set(false);
  }

  private publishPendingState(): void {
    const target = this.pendingState();
    if (target === null || target === this.publishedState()) {
      this.pendingState.set(null);
      return;
    }
    this.publish(target, this.presence.myStatusMessage(), (failed) => {
      if (this.pendingState() !== target) {
        // Another availability was chosen meanwhile; a failure of this one no longer matters.
        this.publishPendingState();
        return;
      }
      this.pendingState.set(null);
      this.failedState.set(failed ? target : null);
    });
  }

  private publish(
    state: PresenceState,
    status: string,
    settled: (failed: boolean) => void,
  ): void {
    this.publishing.set(true);
    const settle = (failed: boolean): void => {
      this.publishing.set(false);
      settled(failed);
    };
    this.presence
      .setOwnPresence(state, status)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ error: () => settle(true), complete: () => settle(false) });
  }
}
