import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { TrnAlertService, TrnToastService } from '@trinity/components/overlay';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { TrustService } from '@trinity/data-access/trust';
import { HostFileExportService } from '@trinity/runtime/host';
import { errorText } from '@trinity/util/matrix';
import {
  type MonoTypeOperatorFunction,
  type Observable,
  filter,
  finalize,
  from,
  map,
  of,
  switchMap,
  tap,
} from 'rxjs';
import { settingsTranslator } from '../shared/settings-translator';

/**
 * Saves the active account's message keys to a passphrase-encrypted file and loads them
 * back. Page-scoped: provide it on the page, not in root.
 */
@Injectable()
export class MessageKeys {
  private readonly crypto = inject(TrustService);
  private readonly alert = inject(TrnAlertService);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly files = inject(HostFileExportService);
  private readonly accountId = inject(MatrixClientService).activeUserId;
  private readonly accountId$ = toObservable(this.accountId);
  private readonly translate = settingsTranslator();
  private readonly running = signal(false);
  /** The Account shown when the key file chooser was opened. */
  private keyFileAccount: string | null = null;

  /** True while keys are being saved or loaded. */
  readonly busy = this.running.asReadonly();

  /** Save this device's message keys to a passphrase-encrypted file. */
  save(): void {
    const account = this.accountId();
    if (!account) {
      return;
    }
    const text = this.translate();
    const pin = this.pinTo(account, text('settings.security.exportSwitched'));
    // The file is named for its Account; ":" is not allowed in a file name everywhere.
    const owner = account.replace(/^@/, '').replace(/[^\w.-]/g, '_');
    this.alert
      .prompt$({
        header: text('settings.security.exportKeys'),
        message: text('settings.security.exportPassphraseMessage'),
        placeholder: text('settings.security.passphrase'),
        inputLabel: text('settings.security.passphrase'),
        inputType: 'password',
        confirmText: text('settings.security.export'),
        cancelText: text('settings.security.cancel'),
        closeWhen: pin.switched,
      })
      .pipe(
        pin.whileShown(),
        filter((passphrase): passphrase is string => Boolean(passphrase)),
        // The input is masked and a mistyped passphrase makes a file nobody can open.
        switchMap((passphrase) =>
          this.alert
            .prompt$({
              header: text('settings.security.exportKeys'),
              message: text('settings.security.exportRepeatMessage'),
              placeholder: text('settings.security.repeatPassphrase'),
              inputLabel: text('settings.security.repeatPassphrase'),
              inputType: 'password',
              required: true,
              confirmText: text('settings.security.export'),
              cancelText: text('settings.security.cancel'),
              closeWhen: pin.switched,
            })
            .pipe(
              pin.whileShown(),
              filter((repeated): repeated is string => Boolean(repeated)),
              filter((repeated) => {
                const matches = repeated === passphrase;
                if (!matches) {
                  this.toast.show(
                    text('settings.security.passphraseMismatch'),
                    { duration: 4000, variant: 'danger' },
                  );
                }
                return matches;
              }),
            ),
        ),
        tap(() => this.running.set(true)),
        switchMap((passphrase) => this.crypto.exportRoomKeys(passphrase)),
        pin.whileShown(),
        switchMap((armored) =>
          this.files.save({
            bytes: new Blob([armored], { type: 'text/plain' }),
            filename: `trinity-room-keys-${owner}.txt`,
          }),
        ),
        finalize(() => this.running.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (outcome) => {
          if (outcome.kind === 'cancelled') return;
          this.toast.show(
            outcome.kind === 'completed'
              ? text('settings.security.exported', { account })
              : text('settings.security.exportFailed', { account }),
            {
              duration: outcome.kind === 'completed' ? 3000 : 4000,
              variant: outcome.kind === 'completed' ? 'success' : 'danger',
            },
          );
        },
        error: () => {
          this.toast.show(text('settings.security.exportFailed', { account }), {
            duration: 4000,
            variant: 'danger',
          });
        },
      });
  }

  /** Remembers the account shown when the file chooser opened. */
  choosingFile(): void {
    this.keyFileAccount = this.accountId();
  }

  /** Ask for the saved file's passphrase and load its message keys. */
  load(file: File): void {
    // The file was chosen for the Account shown when its chooser opened.
    const account = this.keyFileAccount ?? this.accountId();
    this.keyFileAccount = null;
    if (!account) {
      return;
    }
    const text = this.translate();
    const pin = this.pinTo(account, text('settings.security.importSwitched'));
    of(null)
      .pipe(
        pin.whileShown(),
        switchMap(() =>
          this.alert.prompt$({
            header: text('settings.security.importKeys'),
            message: text('settings.security.importPassphraseMessage'),
            placeholder: text('settings.security.passphrase'),
            inputType: 'password',
            confirmText: text('settings.security.import'),
            cancelText: text('settings.security.cancel'),
            closeWhen: pin.switched,
          }),
        ),
        pin.whileShown(),
        filter((passphrase): passphrase is string => Boolean(passphrase)),
        switchMap((passphrase) =>
          from(file.text()).pipe(map((armored) => ({ armored, passphrase }))),
        ),
        pin.whileShown(),
        tap(() => this.running.set(true)),
        switchMap(({ armored, passphrase }) =>
          this.crypto.importRoomKeys(armored, passphrase),
        ),
        finalize(() => this.running.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.toast.show(text('settings.security.imported', { account }), {
            duration: 3000,
            variant: 'success',
          });
        },
        error: (err: unknown) => {
          // Named, since the answer can arrive after another Account became the shown one.
          this.toast.show(
            err instanceof Error
              ? text('settings.security.importFailed', {
                  account,
                  error: errorText(err, text),
                })
              : text('settings.security.importUnreadable', { account }),
            { duration: 4000, variant: 'danger' },
          );
        },
      });
  }

  /**
   * Ties a key action to the Account it was started for. The dialog and its prompts outlive
   * an Account switch, and the keys go to or come from whichever Account is active when the
   * action runs: `whileShown` stops the action with `refusal` once that is another Account.
   */
  private pinTo(
    account: string,
    refusal: string,
  ): {
    switched: Observable<unknown>;
    whileShown: <T>() => MonoTypeOperatorFunction<T>;
  } {
    return {
      switched: this.accountId$.pipe(filter((id) => id !== account)),
      whileShown: () =>
        filter(() => {
          const shown = this.accountId() === account;
          if (!shown) {
            this.toast.show(refusal, { duration: 4000, variant: 'danger' });
          }
          return shown;
        }),
    };
  }
}
