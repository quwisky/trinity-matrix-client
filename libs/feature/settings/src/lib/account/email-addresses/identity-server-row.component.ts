import {
  ChangeDetectionStrategy,
  DestroyRef,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  effect,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter, map, of, switchMap, take } from 'rxjs';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import {
  TrnAlertService,
  TrnSettingsRowComponent,
  TrnSurfaceService,
} from '@trinity/components/overlay';
import {
  IdentityServerService,
  type IdentityServerChoice,
} from '@trinity/data-access/contact-addresses';
import {
  ChangeIdentityServerDialogComponent,
  type IdentityServerClosed,
} from './change-identity-server-dialog.component';
import { serverNameOf } from '../delete-account/delete-account.copy';
import { settingsTranslator } from '../../shared/settings-translator';
import { hostOf } from './email-addresses.copy';

/** Settings › Account › Email addresses › Identity server: which server lets people find you. */
@Component({
  selector: 'trn-identity-server-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './identity-server-row.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [TranslocoDirective, TrnButton, TrnSettingsRowComponent],
})
export class IdentityServerRowComponent {
  private readonly identity = inject(IdentityServerService);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly alert = inject(TrnAlertService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly changeButton =
    viewChild<ElementRef<HTMLElement>>('changeButton');
  private readonly translate = settingsTranslator();

  protected readonly error = signal('');
  protected readonly busy = signal(false);

  readonly accountId = input.required<string>();
  readonly choice = input.required<IdentityServerChoice>();
  /** The addresses the current server lets people find the account by. */
  readonly published = input<readonly string[]>([]);
  /** Set while a toggle in the group holds the identity server. */
  readonly disabled = input(false);
  readonly changed = output<void>();
  /** Whether Turn off is working, so the group can hold its Findable switches. */
  readonly busyChange = output<boolean>();

  protected readonly value = computed(() => {
    const choice = this.choice();
    switch (choice.kind) {
      case 'set':
        return hostOf(choice.url);
      case 'off':
        return this.translate()('settings.account.emails.identityServerOff');
      case 'none':
        return this.translate()('settings.account.emails.identityServerNone');
    }
  });

  constructor() {
    effect(() => this.busyChange.emit(this.busy()));
  }

  change(): void {
    const choice = this.choice();
    // Only the account's own server is "old": typing the homeserver's suggestion is a choice to save.
    const own = choice.kind === 'set' && choice.source === 'account';
    this.open(own ? choice.url : '', own ? this.published() : []);
  }

  turnOff(): void {
    const choice = this.choice();
    if (choice.kind !== 'set' || this.busy() || this.disabled()) return;
    const accountId = this.accountId();
    const published = this.published();
    const host = hostOf(choice.url);
    const text = this.translate();
    this.error.set('');
    this.alert
      .confirm$({
        header: text('settings.account.emails.turnOffTitle'),
        message:
          published.length === 0
            ? text('settings.account.emails.turnOffBody')
            : text('settings.account.emails.unpublishBody', {
                host,
                count: published.length,
              }),
        confirmText: text('settings.account.emails.turnOffButton'),
        cancelText: text('settings.account.cancel'),
        variant: 'danger',
      })
      .pipe(
        take(1),
        filter(Boolean),
        switchMap(() => {
          this.busy.set(true);
          const released$ =
            published.length === 0
              ? of({ kind: 'unpublished' } as const)
              : this.identity.unpublishAll(accountId, choice.url, published);
          const turnOff$ = () =>
            this.identity
              .turnOff(accountId)
              .pipe(map((saved) => ({ stage: 'save', saved }) as const));
          return released$.pipe(
            switchMap((released) => {
              if (released.kind === 'unpublished') return turnOff$();
              this.busy.set(false);
              return this.alert
                .confirm$({
                  header: text('settings.account.emails.turnOffAnywayTitle'),
                  message: text('settings.account.emails.mayStillFindAll', {
                    host,
                  }),
                  confirmText: text('settings.account.emails.turnOffAnyway'),
                  cancelText: text('settings.account.cancel'),
                  variant: 'danger',
                })
                .pipe(
                  take(1),
                  switchMap((anyway) => {
                    if (!anyway) return of({ stage: 'unpublish' } as const);
                    this.busy.set(true);
                    return turnOff$();
                  }),
                );
            }),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((outcome) => {
        this.busy.set(false);
        if (outcome.stage === 'unpublish') {
          this.error.set(
            text('settings.account.emails.serverUnreachable', { host }),
          );
        } else if (outcome.saved.kind === 'saved') {
          this.focusChange();
        } else {
          this.error.set(
            text('settings.account.emails.saveFailed', {
              server: serverNameOf(accountId),
            }),
          );
        }
        // Some addresses may already be unpublished, so the group re-reads what is findable.
        if (
          published.length > 0 ||
          (outcome.stage === 'save' && outcome.saved.kind === 'saved')
        ) {
          this.changed.emit();
        }
      });
  }

  /** Turn off disappears once the server is off, so focus moves to the control that stays. */
  private focusChange(): void {
    afterNextRender(() => this.changeButton()?.nativeElement.focus(), {
      injector: this.injector,
    });
  }

  private open(current: string, published: readonly string[]): void {
    this.surfaces
      .open<IdentityServerClosed, ChangeIdentityServerDialogComponent>(
        ChangeIdentityServerDialogComponent,
        {
          autoFocus: '[data-autofocus]',
          inputs: { accountId: this.accountId(), current, published },
          dismissGuard: (dialog) => dialog?.canDismiss() ?? true,
        },
      )
      .closed.pipe(take(1), takeUntilDestroyed(this.destroyRef))
      .subscribe((result) => {
        if (!result) return;
        this.error.set(result.kind === 'partial' ? result.message : '');
        this.changed.emit();
      });
  }
}
