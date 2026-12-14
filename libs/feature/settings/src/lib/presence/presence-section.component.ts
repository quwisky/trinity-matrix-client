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
import { isImeKeydown } from '@trinity/util/ui';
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
  private readonly translate = settingsTranslator();

  /**
   * The availability chosen here and not published yet, with the account it was chosen
   * for; the newest choice wins.
   */
  private readonly pendingState = signal<{
    readonly state: PresenceState;
    readonly accountId: string | null;
  } | null>(null);
  /**
   * The availability whose publish failed. A change of the published availability, here
   * or on another device, makes it out of date; a status message does not.
   */
  private readonly failedState = linkedSignal<
    PresenceState,
    PresenceState | null
  >({
    source: this.presence.myPresence,
    computation: () => null,
  });
  /** One publish at a time: each sends both values, so two at once could cross. */
  private readonly publishing = signal(false);
  /** The text of the save in flight, as it was typed; null when none is. */
  private sentStatus: string | null = null;
  /** What the user typed after that save was sent; null when nothing. */
  private typedSinceSent: string | null = null;
  /** The account a waiting save was asked for. */
  private saveAccountId: string | null = null;
  private destroyed = false;

  readonly maxLength = MAX_STATUS_LENGTH;
  readonly presenceFailed = this.presence.presenceFailed;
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
    () => this.pendingState()?.state ?? this.publishedState(),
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
   * change while the form is open: Save must not publish the old text over it. The one
   * exception is this form's own save landing after the user typed more, which keeps the
   * typing; text another device put there meanwhile is not the user's and gives way.
   */
  readonly statusDraft = linkedSignal<string, string>({
    source: this.presence.myStatusMessage,
    computation: (published, previous) =>
      previous !== undefined &&
      this.sentStatus !== null &&
      published === this.sentStatus.trim() &&
      previous.value === this.typedSinceSent
        ? previous.value
        : published,
  });
  readonly statusDirty = computed(
    () => this.statusDraft().trim() !== this.presence.myStatusMessage(),
  );
  /** A save was asked for and has not settled: it is in flight, or waits its turn. */
  readonly saving = signal(false);
  readonly statusFailed = signal(false);
  readonly justSaved = signal(false);

  constructor() {
    this.presence.loadOwnPresence();
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
  }

  chooseState(state: PresenceState): void {
    this.failedState.set(null);
    this.pendingState.set({ state, accountId: this.identity.activeUserId() });
    this.publishNext();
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
    if (!isImeKeydown(event)) {
      this.save();
    }
  }

  save(): void {
    if (!this.statusDirty() || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.saveAccountId = this.identity.activeUserId();
    this.statusFailed.set(false);
    this.publishNext();
  }

  private editStatus(text: string): void {
    this.statusDraft.set(text);
    this.typedSinceSent = text;
    this.justSaved.set(false);
    this.statusFailed.set(false);
  }

  /**
   * Whether something that waited its turn may still be sent. Not once the form is closed:
   * a reopened form has its own queue, and the two would cross. Not for another account
   * than the one it was asked for.
   */
  private stillWanted(accountId: string | null): boolean {
    return !this.destroyed && accountId === this.identity.activeUserId();
  }

  /** Starts what waits, unless a publish is in flight: a chosen availability, then a save. */
  private publishNext(): void {
    if (this.publishing()) {
      return;
    }
    const pending = this.pendingState();
    if (
      pending &&
      this.stillWanted(pending.accountId) &&
      pending.state !== this.publishedState()
    ) {
      this.publish(pending.state, this.presence.myStatusMessage(), (failed) => {
        // A newer choice replaces this one, and a failure of this one no longer matters.
        if (this.pendingState() === pending) {
          this.pendingState.set(null);
          this.failedState.set(
            // The availability can be published even though the write then failed to
            // finish; saying it couldn't switch would contradict the selection.
            failed &&
              this.stillWanted(pending.accountId) &&
              pending.state !== this.publishedState()
              ? pending.state
              : null,
          );
        }
      });
      return;
    }
    this.pendingState.set(null);
    if (!this.saving()) {
      return;
    }
    if (this.stillWanted(this.saveAccountId)) {
      this.publishStatus();
    } else {
      this.saving.set(false);
    }
  }

  private publishStatus(): void {
    if (!this.statusDirty()) {
      // Edited back, or published from another device, while the save waited its turn.
      this.saving.set(false);
      return;
    }
    const sent = this.statusDraft();
    this.sentStatus = sent;
    this.typedSinceSent = null;
    this.publish(this.publishedState(), sent, (failed) => {
      // Read before the save is forgotten: the draft decides lazily whether to follow it.
      const edited = this.statusDraft().trim() !== sent.trim();
      this.sentStatus = null;
      this.saving.set(false);
      // The outcome is about the text that was sent; text typed since has none yet.
      this.statusFailed.set(failed && !edited);
      this.justSaved.set(!failed && !edited);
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
      this.publishNext();
    };
    // Not bound to the component's lifetime: closing Settings must not cancel a write that
    // is on its way. Settling only sets signals; what waited behind it is dropped.
    this.presence
      .setOwnPresence(state, status)
      .subscribe({ error: () => settle(true), complete: () => settle(false) });
  }
}
