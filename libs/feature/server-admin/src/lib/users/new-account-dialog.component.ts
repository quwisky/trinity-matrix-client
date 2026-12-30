import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import {
  FormField,
  FormRoot,
  form,
  readonly,
  required,
  submit,
  validate,
} from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnActionAvailability,
  TrnButton,
  TrnFieldImports,
  TrnInput,
  TrnPasswordInputComponent,
} from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  ServerAdminUsersService,
  type NewAccount,
  type NewAccountAnswer,
} from '@trinity/data-access/server-admin';
import { shownError } from '@trinity/util/ui';
import { of, tap } from 'rxjs';
import { AdminAction } from '../shared/admin-action';
import { isUncertain } from '../shared/server-admin-failure';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { passwordRefusal } from './password-refusal';

/** What the server said against a username. */
type NameRefusal = Exclude<NewAccountAnswer['kind'], 'created' | 'under-way'>;

const EMPTY: NewAccount = { username: '', displayName: '', password: '' };

/** Creates an account while it is open, and closes with the new user's ID. */
@Component({
  selector: 'trn-server-admin-new-account-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './new-account-dialog.component.html',
  providers: [provideTranslocoScope('serverAdmin')],
  imports: [
    FormField,
    FormRoot,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
    TrnFieldImports,
    TrnInput,
    TrnPasswordInputComponent,
  ],
})
export class NewAccountDialogComponent {
  private readonly dialogRef = inject<TrnDialogRef<string>>(TrnDialogRef);
  private readonly users = inject(ServerAdminUsersService);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = serverAdminTranslator();
  private readonly passwordRefusal = passwordRefusal();
  private readonly model = signal(EMPTY);
  private readonly refusedName = signal<{
    readonly username: string;
    readonly refusal: NameRefusal;
  } | null>(null);

  protected readonly shownError = shownError;
  protected readonly action = new AdminAction(
    computed(() => ({ accountId: this.accountId() })),
  );
  protected readonly accountForm = form(this.model, (path) => {
    // The answer is shown beside what was sent; read-only fields, unlike disabled ones, keep focus.
    readonly(path, { when: () => this.action.busy() });
    validate(path.username, ({ value }) => {
      const username = value().trim();
      const refused = this.refusedName();
      const problem =
        usernameProblem(username) ??
        (refused?.username === username ? refused.refusal : null);
      return problem === null
        ? null
        : {
            kind: problem,
            message: this.translate()(`serverAdmin.newAccount.${problem}`),
          };
    });
    required(path.password, {
      message: () => this.translate()('serverAdmin.newAccount.noPassword'),
    });
  });
  /** Null while the username can't be used. */
  protected readonly newUserId = computed(() =>
    this.accountForm.username().valid()
      ? this.userIdOf(this.model().username.trim())
      : null,
  );

  readonly accountId = input.required<string>();
  /** Called once the server created the account or may have, even if the dialog is closed by then. */
  readonly mayHaveCreated = input.required<() => void>();

  constructor() {
    // However it closes, the password must not stay in the form.
    this.dialogRef.closed.subscribe(() => this.accountForm().reset(EMPTY));
  }

  protected submitAccount(): void {
    void submit(this.accountForm, {
      action: async () => this.create(),
      onInvalid: (submitted) =>
        submitted().errorSummary()[0]?.fieldTree().focusBoundControl(),
    });
  }

  protected cancel(): void {
    this.dialogRef.close();
  }

  private create(): void {
    const text = this.translate();
    const accountId = this.accountId();
    const { username, displayName, password } = this.model();
    const account: NewAccount = {
      username: username.trim(),
      displayName: displayName.trim(),
      password,
    };
    this.action.run({
      operation: 'create an account',
      subject: this.userIdOf(account.username),
      confirm$: () => of(account),
      request: () =>
        this.users.create(accountId, account).pipe(
          tap({
            next: (answer) => {
              if (answer.kind === 'created') {
                this.announceCreated(answer.userId);
                this.mayHaveCreated()();
              }
            },
            error: (error: unknown) => {
              if (isUncertain(error)) this.mayHaveCreated()();
            },
          }),
        ),
      notDone: ({ kind }) =>
        kind === 'under-way' ? text('serverAdmin.user.underWay') : null,
      done: (answer) => {
        if (answer.kind === 'created') {
          this.dialogRef.close(answer.userId);
        } else if (answer.kind !== 'under-way') {
          this.refuseName(account.username, answer.kind);
        }
      },
      afterLeaving: ({ kind }) =>
        kind === 'taken' || kind === 'refused'
          ? text(`serverAdmin.newAccount.${kind}`)
          : null,
      fallback: text('serverAdmin.newAccount.failed'),
      uncertain: text('serverAdmin.newAccount.uncertain'),
      reason: (error) => this.passwordRefusal(error, accountId),
    });
  }

  /** Once the dialog is gone another may be open for someone else, so the toast then says who. */
  private announceCreated(userId: string): void {
    const text = this.translate();
    const created = text('serverAdmin.newAccount.created');
    if (this.destroyRef.destroyed) {
      this.toast.show(
        text('serverAdmin.failureAbout', { subject: userId, failure: created }),
        { variant: 'success', duration: 0 },
      );
    } else {
      this.toast.show(created, { variant: 'success' });
    }
  }

  private refuseName(username: string, refusal: NameRefusal): void {
    this.refusedName.set({ username, refusal });
    this.accountForm.username().focusBoundControl();
  }

  private userIdOf(username: string): string {
    const accountId = this.accountId();
    return `@${username}${accountId.slice(accountId.indexOf(':'))}`;
  }
}

/** What is wrong with a username on any server; a key under `serverAdmin.newAccount`. */
function usernameProblem(
  username: string,
): 'noUsername' | 'characters' | 'underscore' | 'digits' | null {
  if (username === '') return 'noUsername';
  if (/[^a-z0-9._=\-/+]/.test(username)) return 'characters';
  if (username.startsWith('_')) return 'underscore';
  return /^\d+$/.test(username) ? 'digits' : null;
}
