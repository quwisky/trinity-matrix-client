import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import {
  TrnAlertService,
  TrnInsetGroup,
  TrnInsetRow,
  TrnInsetRowContentComponent,
  TrnSurfaceService,
} from '@trinity/components/overlay';
import { IdentityServerService } from '@trinity/data-access/contact-addresses';
import {
  filter,
  finalize,
  map,
  of,
  switchMap,
  take,
  takeUntil,
  type Observable,
} from 'rxjs';
import { PageFocus } from '../../shared/page-focus';
import { settingsTranslator } from '../../shared/settings-translator';
import { ShownAccount } from '../../shared/shown-account';
import { serverNameOf } from '../delete-account/delete-account.copy';
import { ContactAddressesState } from './contact-addresses-state';
import { hostOf } from './email-addresses.copy';
import {
  IdentityServerSheetComponent,
  type IdentityServerClosed,
} from './identity-server-sheet.component';

/**
 * Settings › Account › Finding you: the identity server, with its sheet and the turning off. The
 * page provides `PageFocus`, the group `ContactAddressesState`.
 */
@Component({
  selector: 'trn-identity-server-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './identity-server-row.component.html',
  host: { class: 'block' },
  // Its own account, so that `switchedFrom` also emits when the row goes and the page stays.
  providers: [provideTranslocoScope('settings'), ShownAccount],
  imports: [
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnInsetGroup,
    TrnInsetRow,
    TrnInsetRowContentComponent,
  ],
})
export class IdentityServerRowComponent {
  private readonly identity = inject(IdentityServerService);
  private readonly state = inject(ContactAddressesState);
  private readonly account = inject(ShownAccount);
  private readonly focus = inject(PageFocus);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly alert = inject(TrnAlertService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();
  private readonly row = viewChild<ElementRef<HTMLButtonElement>>('row');

  protected readonly isBlocked = computed(
    () => this.state.busyAddresses().size > 0 || this.state.serverBusy(),
  );
  protected readonly value = computed(() => {
    const choice = this.state.identity()?.choice;
    switch (choice?.kind) {
      case 'set':
        return hostOf(choice.url);
      case 'off':
        return this.translate()('settings.account.emails.identityServerOff');
      case 'none':
        return this.translate()('settings.account.emails.identityServerNone');
      default:
        return null;
    }
  });

  protected openSheet(): void {
    const accountId = this.state.accountId();
    const choice = this.state.identity()?.choice;
    if (!accountId || !choice) return;
    this.state.clearError();
    const url = choice.kind === 'set' ? choice.url : '';
    // Only the account's own server is "old": using the homeserver's suggestion is a choice to save.
    const isOwn = choice.kind === 'set' && choice.source === 'account';
    const ref = this.surfaces.open<
      IdentityServerClosed | null,
      IdentityServerSheetComponent
    >(IdentityServerSheetComponent, {
      ariaDescribedBy: 'identity-server-body',
      // With a server set, a phone's keyboard would cover "Turn off".
      autoFocus: url ? 'dialog' : '[data-autofocus]',
      inputs: {
        accountId,
        current: isOwn ? url : '',
        published: isOwn ? this.state.toUnpublish() : [],
        suggested: isOwn ? '' : url,
      },
      dismissGuard: (sheet) => sheet?.canDismiss() ?? true,
    });
    // Without a result, so that the guard keeps a sheet that is working until its answer.
    this.account
      .switchedFrom(accountId)
      .pipe(takeUntil(ref.closed))
      .subscribe(() => ref.close());
    ref.closed.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((result) => {
      this.restoreFocus();
      if (this.state.accountId() !== accountId) return;
      switch (result?.kind) {
        case 'turn-off':
          this.turnOff();
          return;
        case 'partial':
          this.state.fail(result.message);
          this.state.refresh();
          return;
        case 'changed':
          this.state.refresh();
      }
    });
  }

  /** Asks first, then takes the addresses from the server and turns it off. */
  private turnOff(): void {
    const accountId = this.state.accountId();
    const choice = this.state.identity()?.choice;
    if (!accountId || choice?.kind !== 'set' || this.isBlocked()) return;
    const published = this.state.toUnpublish();
    const host = hostOf(choice.url);
    const text = this.translate();
    this.state.serverBusy.set(true);
    this.ask$(
      accountId,
      text('settings.account.emails.turnOffTitle'),
      published.length === 0
        ? text('settings.account.emails.turnOffBody')
        : text('settings.account.emails.unpublishBody', {
            host,
            count: published.length,
          }),
      text('settings.account.emails.turnOffButton'),
    )
      .pipe(
        filter(Boolean),
        switchMap(() =>
          published.length === 0
            ? of({ kind: 'unpublished' } as const)
            : this.identity.unpublishAll(accountId, choice.url, published),
        ),
        switchMap((released) =>
          released.kind === 'unpublished'
            ? of(true)
            : this.ask$(
                accountId,
                text('settings.account.emails.turnOffAnywayTitle'),
                text('settings.account.emails.mayStillFindAll', { host }),
                text('settings.account.emails.turnOffAnyway'),
              ),
        ),
        switchMap((goesOn) =>
          goesOn
            ? this.identity.turnOff(accountId).pipe(map(({ kind }) => kind))
            : of('unreleased' as const),
        ),
        finalize(() => {
          this.state.serverBusy.set(false);
          this.restoreFocus();
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((outcome) => {
        // A switch withdraws the question, which reads as Cancel.
        if (this.state.accountId() !== accountId) return;
        if (outcome === 'unreleased') {
          this.state.fail(
            text('settings.account.emails.serverUnreachable', { host }),
          );
        } else if (outcome === 'refused') {
          this.state.fail(
            text('settings.account.emails.saveFailed', {
              server: serverNameOf(accountId),
            }),
          );
        }
        // After a refusal too: some addresses may already be unpublished.
        if (published.length > 0 || outcome === 'saved') {
          this.state.refresh();
        }
      });
  }

  private ask$(
    accountId: string,
    header: string,
    message: string,
    confirmText: string,
  ): Observable<boolean> {
    return this.alert
      .confirm$({
        header,
        message,
        confirmText,
        cancelText: this.translate()('settings.account.cancel'),
        variant: 'danger',
        closeWhen: this.account.switchedFrom(accountId),
      })
      .pipe(take(1));
  }

  private restoreFocus(): void {
    this.focus.restoreFocus(() => this.row()?.nativeElement);
  }
}
