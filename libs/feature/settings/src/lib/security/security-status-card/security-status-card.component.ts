import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import {
  TrnIconComponent,
  type TrnIconName,
} from '@trinity/components/foundations';
import { TrnInsetGroup } from '@trinity/components/overlay';
import type {
  SecurityCard,
  SecurityCardAction,
  SecurityCardName,
} from '../security-status';

/** Says whether messages are safe, and offers the one next step. */
@Component({
  selector: 'trn-security-status-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './security-status-card.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
    TrnInsetGroup,
  ],
  host: { class: '@container block' },
})
export class SecurityStatusCardComponent {
  private readonly name = computed(() => this.card().name);

  readonly card = input.required<SecurityCard>();
  /** A key file is being written. */
  readonly busy = input(false);

  readonly pressed = output<SecurityCardAction>();

  protected readonly text = computed(() => TEXT[this.name()]);
  protected readonly look = computed(() => LOOK[this.card().look]);
  protected readonly button = computed(() => {
    const action = this.card().action;
    return action && { action, ...BUTTON[action] };
  });
  protected readonly blocked = computed(
    () => this.busy() && this.card().action === 'save-keys',
  );
  /** False until the card first changes, so opening the page announces nothing. */
  protected readonly changed = linkedSignal<SecurityCardName, boolean>({
    source: this.name,
    computation: (_name, previous) => previous !== undefined,
  });
}

const TEXT: Readonly<
  Record<
    SecurityCardName,
    { readonly title: string; readonly body: string; readonly testId?: string }
  >
> = {
  protected: { title: 'protected.title', body: 'protected.body' },
  protectedHere: { title: 'protectedHere.title', body: 'protectedHere.body' },
  noBackup: { title: 'noBackup.title', body: 'noBackup.body' },
  needsSetup: { title: 'needsSetup.title', body: 'needsSetup.body' },
  setupElsewhere: {
    title: 'setupElsewhere.title',
    body: 'setupElsewhere.body',
    testId: 'security-setup-elsewhere',
  },
  needsRecovery: { title: 'needsRecovery.title', body: 'needsRecovery.body' },
  needsVerification: {
    title: 'needsVerification.title',
    body: 'needsVerification.body',
    testId: 'security-needs-verification',
  },
  unavailable: {
    title: 'unavailable.title',
    body: 'unavailable.body',
    testId: 'security-encryption-unavailable',
  },
  stale: {
    title: 'stale.title',
    body: 'stale.body',
    testId: 'security-encryption-unavailable',
  },
};

const LOOK = {
  ok: {
    icon: 'shield-check',
    tone: 'bg-[color-mix(in_oklab,var(--trinity-success)_22%,transparent)] text-[var(--trinity-success)]',
  },
  attention: {
    icon: 'shield-alert',
    tone: 'bg-[color-mix(in_oklab,var(--trinity-warning)_22%,transparent)] text-[var(--trinity-warning)]',
  },
  unknown: {
    icon: 'shield-question',
    tone: 'bg-[color-mix(in_oklab,currentColor_12%,transparent)] text-muted-foreground',
  },
} as const satisfies Record<
  SecurityCard['look'],
  { readonly icon: TrnIconName; readonly tone: string }
>;

const BUTTON = {
  'set-up': { label: 'action.setUp', testId: 'security-setup' },
  unlock: { label: 'action.unlock', testId: 'security-unlock' },
  verify: { label: 'action.verify', testId: 'security-verify-device' },
  'save-keys': { label: 'action.saveKeys', testId: 'security-save-keys' },
} as const satisfies Record<
  SecurityCardAction,
  { readonly label: string; readonly testId: string }
>;
