import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import {
  takeUntilDestroyed,
  toObservable,
  toSignal,
} from '@angular/core/rxjs-interop';
import { FormField, FormRoot, form } from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnButton,
  TrnCheckboxComponent,
  TrnInput,
  TrnLabel,
} from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import {
  ACCOUNT_DELETION_CONFIRMATION_WORD,
  ACCOUNT_LIFECYCLE_PORT,
  classifyAccountDeletionIntent,
} from '@trinity/data-access/accounts';
import {
  ACCOUNT_DELETION_LAUNCHER,
  ACCOUNT_REMOVAL_LAUNCHER,
  type AccountDeletionOutcome,
  type AccountDeletionRefusal,
} from '@trinity/platform-native';
import { switchMap } from 'rxjs';
import { ReauthBrowserStepComponent } from '../reauth/reauth-browser-step.component';
import { ReauthPasswordStepComponent } from '../reauth/reauth-password-step.component';
import { ReauthPrompts, type ReauthStep } from '../reauth/reauth-prompts';
import { settingsTranslator } from '../../shared/settings-translator';
import { canRetry, refusalMessage, serverNameOf } from './delete-account.copy';

/** Where the deletion dialog is; each step is one screen of the same dialog. */
export type DeleteAccountStep =
  | { readonly kind: 'confirm' }
  | ReauthStep
  | { readonly kind: 'deleting' }
  | {
      readonly kind: 'stopped';
      readonly reason: AccountDeletionRefusal;
      readonly retryAfterMs?: number;
    }
  | { readonly kind: 'unconfirmed'; readonly checking: boolean };

/**
 * Settings › Account › Delete account. It only collects the person's choices and answers
 * the server's re-authentication; the deletion launcher owns every request and, once the
 * server has deleted the account, closes this dialog and Settings itself.
 */
@Component({
  selector: 'trn-delete-account-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './delete-account-dialog.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    FormField,
    FormRoot,
    ReauthBrowserStepComponent,
    ReauthPasswordStepComponent,
    TrnButton,
    TrnCheckboxComponent,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
    TrnInput,
    TrnLabel,
  ],
})
export class DeleteAccountDialogComponent {
  private readonly launcher = inject(ACCOUNT_DELETION_LAUNCHER);
  private readonly removal = inject(ACCOUNT_REMOVAL_LAUNCHER);
  private readonly lifecycle = inject(ACCOUNT_LIFECYCLE_PORT);
  private readonly ref = inject(TrnDialogRef, { optional: true });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly prompts = new ReauthPrompts((step) => this.step.set(step));
  private readonly translate = settingsTranslator();

  protected readonly confirmationWord = ACCOUNT_DELETION_CONFIRMATION_WORD;

  /** The account being deleted, fixed when the dialog opened. */
  readonly accountId = input.required<string>();

  readonly step = signal<DeleteAccountStep>({ kind: 'confirm' });
  readonly erase = signal(true);
  readonly mistyped = signal(false);

  private readonly confirmation = signal({ typed: '' });
  readonly confirmForm = form(this.confirmation);

  /** Removing a deleted account takes its record of mentions with it, even on an unread count. */
  protected readonly hasMentionHistory = toSignal(
    toObservable(this.accountId).pipe(
      switchMap((accountId) =>
        this.lifecycle.hasMentionHistory(accountId, true),
      ),
    ),
    { initialValue: false },
  );

  protected readonly server = computed(() => serverNameOf(this.accountId()));
  protected readonly title = computed(() => {
    const text = this.translate();
    switch (this.step().kind) {
      case 'password':
        return text('settings.account.reauth.passwordTitle');
      case 'browser':
        return text('settings.account.reauth.browserTitle');
      case 'unconfirmed':
        return text('settings.account.delete.unconfirmedTitle');
      case 'stopped':
        return text('settings.account.delete.stoppedTitle');
      default:
        return text('settings.account.delete.confirmTitle', {
          accountId: this.accountId(),
        });
    }
  });
  protected readonly stoppedMessage = computed(() => {
    const step = this.step();
    return step.kind === 'stopped'
      ? refusalMessage(
          this.translate(),
          step.reason,
          this.server(),
          step.retryAfterMs,
        )
      : '';
  });
  protected readonly passwordRejected = computed(() => {
    const step = this.step();
    return step.kind === 'password' && step.rejected;
  });
  protected readonly browserUrl = computed(() => {
    const step = this.step();
    return step.kind === 'browser' ? step.url : '';
  });
  protected readonly browserPending = computed(() => {
    const step = this.step();
    return step.kind === 'browser' && step.pending;
  });
  protected readonly checking = computed(() => {
    const step = this.step();
    return step.kind === 'unconfirmed' && step.checking;
  });
  protected readonly retryable = computed(() => {
    const step = this.step();
    return step.kind === 'stopped' && canRetry(step.reason);
  });

  constructor() {
    let first = true;
    effect(() => {
      const step = this.step();
      if (first) {
        first = false;
        return;
      }
      untracked(() => this.focusStep(step));
    });
    this.destroyRef.onDestroy(() => this.prompts.dispose());
  }

  /** Escape and the close control are ignored once the request cannot be called back. */
  canDismiss(): boolean {
    return this.step().kind !== 'deleting';
  }

  submitConfirmation(): void {
    const intent = classifyAccountDeletionIntent(this.confirmation().typed);
    this.mistyped.set(intent === 'mistyped');
    if (intent === 'mistyped') {
      this.focus('#delete-account-confirm-input');
      return;
    }
    this.start();
  }

  submitPassword(password: string): void {
    if (this.prompts.answerPassword(password))
      this.step.set({ kind: 'deleting' });
  }

  confirmInBrowserDone(): void {
    if (this.prompts.answerBrowser(true)) this.step.set({ kind: 'deleting' });
  }

  /** Back to the first step; the workflow sees the re-authentication cancelled. */
  back(): void {
    this.prompts.abandon();
  }

  close(): void {
    if (this.canDismiss()) this.ref?.close();
  }

  tryAgain(): void {
    this.start();
  }

  checkAgain(): void {
    this.step.set({ kind: 'unconfirmed', checking: true });
    this.launcher
      .checkDeletion(this.accountId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcome) => this.settle(outcome));
  }

  /** The ordinary removal flow, with its own questions, for an account left in doubt. */
  removeFromDevice(): void {
    const accountId = this.accountId();
    this.ref?.close();
    this.removal.remove(accountId).subscribe();
  }

  private start(): void {
    this.step.set({ kind: 'deleting' });
    this.launcher
      .delete({
        accountId: this.accountId(),
        erase: this.erase(),
        prompts: this.prompts,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcome) => this.settle(outcome));
  }

  private settle(outcome: AccountDeletionOutcome): void {
    switch (outcome.kind) {
      case 'deleted':
        // With a result, so the dismiss guard that holds it open while deleting lets go.
        this.ref?.close(outcome.kind);
        return;
      case 'unconfirmed':
        this.step.set({ kind: 'unconfirmed', checking: false });
        return;
      case 'kept':
        this.step.set(
          outcome.reason === 'cancelled'
            ? { kind: 'confirm' }
            : {
                kind: 'stopped',
                reason: outcome.reason,
                retryAfterMs: outcome.retryAfterMs,
              },
        );
    }
  }

  /** A field step focuses its field; any other step its heading, so the change is announced. */
  private focusStep(step: DeleteAccountStep): void {
    if (step.kind === 'password') {
      this.focus('#delete-account-password');
    } else {
      this.focus('h2', true);
    }
  }

  private focus(selector: string, heading = false): void {
    afterNextRender(
      () => {
        const target =
          this.host.nativeElement.querySelector<HTMLElement>(selector);
        if (heading) target?.setAttribute('tabindex', '-1');
        target?.focus();
      },
      { injector: this.injector },
    );
  }
}
