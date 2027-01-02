import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  linkedSignal,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormField,
  FormRoot,
  form,
  pattern,
  required,
} from '@angular/forms/signals';
import { map, of, switchMap, take, type Observable } from 'rxjs';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnActionAvailability,
  TrnButton,
  TrnFieldImports,
  TrnInput,
} from '@trinity/components/controls';
import {
  TrnAlertService,
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnInsetGroup,
  TrnInsetRow,
  TrnInsetRowContentComponent,
  type ConfirmOptions,
} from '@trinity/components/overlay';
import {
  IdentityServerService,
  type IdentityServerRefusal,
} from '@trinity/data-access/contact-addresses';
import { serverNameOf } from '../delete-account/delete-account.copy';
import { settingsTranslator } from '../../shared/settings-translator';
import { ShownAccount } from '../../shared/shown-account';
import { hostOf } from './email-addresses.copy';

/**
 * What the sheet closes with: the server was saved, the person wants to turn it off, or addresses
 * were unpublished but saving failed.
 */
export type IdentityServerClosed =
  | { readonly kind: 'changed' }
  | { readonly kind: 'turn-off' }
  | { readonly kind: 'partial'; readonly message: string };

/** Settings › Account › Identity server: use another one, or ask the opener to turn it off. */
@Component({
  selector: 'trn-identity-server-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './identity-server-sheet.component.html',
  // Its own account, so that `switchedFrom` also emits when the sheet goes.
  providers: [provideTranslocoScope('settings'), ShownAccount],
  imports: [
    TranslocoDirective,
    FormField,
    FormRoot,
    TrnActionAvailability,
    TrnButton,
    TrnDialogShellComponent,
    TrnFieldImports,
    TrnInput,
    TrnInsetGroup,
    TrnInsetRow,
    TrnInsetRowContentComponent,
  ],
})
export class IdentityServerSheetComponent {
  private readonly identity = inject(IdentityServerService);
  private readonly alert = inject(TrnAlertService);
  private readonly sheet =
    inject<TrnDialogRef<IdentityServerClosed | null>>(TrnDialogRef);
  private readonly account = inject(ShownAccount);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();
  private readonly model = linkedSignal(() => ({
    url: this.current() || this.suggested(),
  }));

  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly urlForm = form(this.model, (path) => {
    required(path.url);
    pattern(path.url, /^https:\/\/\S+$/i);
  });

  readonly accountId = input.required<string>();
  /** The server the account chose, or empty when it chose none. */
  readonly current = input('');
  /** The addresses `current` lets people find the account by. */
  readonly published = input<readonly string[]>([]);
  /** The homeserver's suggestion, filled in when `current` is empty and not contacted before use. */
  readonly suggested = input('');

  canDismiss(): boolean {
    return !this.busy();
  }

  protected turnOff(): void {
    this.sheet.close({ kind: 'turn-off' });
  }

  protected submit(): void {
    if (this.busy()) return;
    this.urlForm.url().value.update((value) => value.trim());
    if (this.urlForm().invalid()) {
      this.error.set(this.translate()('settings.account.emails.notHttps'));
      // The same text again isn't announced, but the field is described by it.
      this.urlForm.url().focusBoundControl();
      return;
    }
    this.error.set('');
    const accountId = this.accountId();
    const old = this.current();
    const published = this.published();
    const text = this.translate();
    if (old && normalizeUrl(this.model().url) === normalizeUrl(old)) {
      this.sheet.close();
      return;
    }
    const use$ = (next: string) =>
      this.identity
        .use(accountId, next)
        .pipe(map((used) => ({ kind: 'used', used, next }) as const));
    this.busy.set(true);
    this.identity
      .check(this.model().url)
      .pipe(
        switchMap((checked) => {
          if (checked.kind === 'refused') {
            return of({ kind: 'invalid', refusal: checked } as const);
          }
          const next = checked.url;
          if (published.length === 0) return use$(next);
          this.busy.set(false);
          return this.ask$({
            header: text('settings.account.emails.changeServerQuestion'),
            message: text('settings.account.emails.unpublishBody', {
              host: hostOf(old),
              count: published.length,
            }),
            confirmText: text('settings.account.emails.changeButton'),
          }).pipe(
            switchMap((yes) => {
              if (!yes) return of({ kind: 'cancelled' } as const);
              this.busy.set(true);
              // The identity server URL is shared client state, so the old server finishes first.
              return this.identity.unpublishAll(accountId, old, published).pipe(
                switchMap((released) => {
                  if (released.kind === 'unpublished') return use$(next);
                  this.busy.set(false);
                  return this.ask$({
                    header: text('settings.account.emails.changeAnywayTitle'),
                    message: text('settings.account.emails.mayStillFindAll', {
                      host: hostOf(old),
                    }),
                    confirmText: text('settings.account.emails.changeAnyway'),
                  }).pipe(
                    switchMap((anyway) => {
                      if (!anyway) {
                        return of({ kind: 'unpublish-refused' } as const);
                      }
                      this.busy.set(true);
                      return use$(next);
                    }),
                  );
                }),
              );
            }),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((outcome) => {
        this.busy.set(false);
        if (!this.isShownAccount()) {
          this.sheet.close(null);
          return;
        }
        const partial = published.length > 0;
        switch (outcome.kind) {
          case 'cancelled':
            return;
          case 'invalid':
            this.error.set(
              this.message(outcome.refusal.reason, this.model().url),
            );
            return;
          case 'unpublish-refused':
            this.stop(
              text('settings.account.emails.serverUnreachable', {
                host: hostOf(old),
              }),
              partial,
            );
            return;
          case 'used':
            if (outcome.used.kind === 'saved') {
              this.sheet.close({ kind: 'changed' });
            } else {
              this.stop(
                this.message(outcome.used.reason, outcome.next),
                partial,
              );
            }
        }
      });
  }

  /** False once another account is active: a sheet that was working outlives the switch. */
  private isShownAccount(): boolean {
    return this.account.id() === this.accountId();
  }

  /** Counts as "no" when the sheet goes or its account isn't shown any more. */
  private ask$(question: ConfirmOptions): Observable<boolean> {
    if (!this.isShownAccount()) return of(false);
    return this.alert
      .confirm$({
        ...question,
        cancelText: this.translate()('settings.account.cancel'),
        closeWhen: this.account.switchedFrom(this.accountId()),
      })
      .pipe(take(1));
  }

  /** After addresses were unpublished, the row must reload even though the change failed. */
  private stop(message: string, partial: boolean): void {
    if (!partial) {
      this.error.set(message);
      return;
    }
    this.sheet.close({ kind: 'partial', message });
  }

  private message(reason: IdentityServerRefusal, url: string): string {
    const text = this.translate();
    switch (reason) {
      case 'not-https':
        return text('settings.account.emails.notHttps');
      case 'not-identity-server':
        return text('settings.account.emails.notIdentityServer');
      case 'unreachable':
        return text('settings.account.emails.serverUnreachable', {
          host: hostOf(url),
        });
      default:
        return text('settings.account.emails.saveFailed', {
          server: serverNameOf(this.accountId()),
        });
    }
  }
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}
