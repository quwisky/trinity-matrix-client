import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import {
  takeUntilDestroyed,
  toObservable,
  toSignal,
} from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import {
  TrnInsetGroup,
  TrnInsetNote,
  TrnInsetRow,
  TrnInsetRowContentComponent,
  TrnSettingsGroupComponent,
  TrnSurfaceService,
} from '@trinity/components/overlay';
import { AuthService } from '@trinity/data-access/auth';
import { ExternalBrowserService } from '@trinity/platform-native';
import { Subject, of, startWith, switchMap, takeUntil, tap } from 'rxjs';
import { PageFocus } from '../shared/page-focus';
import { pageOpenFailure } from '../shared/page-open-failure';
import { SettingsRetryComponent } from '../shared/settings-retry/settings-retry.component';
import { settingsTranslator } from '../shared/settings-translator';
import { ShownAccount } from '../shared/shown-account';
import { ChangePasswordSheetComponent } from './change-password-sheet/change-password-sheet.component';
import { PasswordChange } from './change-password-sheet/password-change';
import { DeleteAccountGroupComponent } from './delete-account/delete-account-group.component';
import { serverNameOf } from './delete-account/delete-account.copy';
import { EmailAddressesGroupComponent } from './email-addresses/email-addresses-group.component';

/**
 * Settings › Account. On a server using the legacy account API it changes the account's
 * password in a sheet; on an OAuth 2.0 server (whose provider owns credentials and device
 * management) it links out to the provider's account-management page instead.
 */
@Component({
  selector: 'trn-account-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './account-section.component.html',
  providers: [
    provideTranslocoScope('settings'),
    PageFocus,
    PasswordChange,
    ShownAccount,
  ],
  imports: [
    TranslocoDirective,
    DeleteAccountGroupComponent,
    EmailAddressesGroupComponent,
    SettingsRetryComponent,
    TrnButton,
    TrnInsetGroup,
    TrnInsetNote,
    TrnInsetRow,
    TrnInsetRowContentComponent,
    TrnSettingsGroupComponent,
  ],
})
export class AccountSectionComponent {
  private readonly auth = inject(AuthService);
  private readonly account = inject(ShownAccount);
  private readonly externalBrowser = inject(ExternalBrowserService);
  private readonly focus = inject(PageFocus);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly sayPageNotOpened = pageOpenFailure();
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly retries = new Subject<void>();
  private readonly translate = settingsTranslator();
  private readonly passwordRow =
    viewChild<ElementRef<HTMLButtonElement>>('passwordRow');
  /** What a screen reader hears about Try again; the visible text alone isn't announced. */
  protected readonly announcement = signal('');

  /** The account this section shows. */
  readonly accountId = this.account.id;

  /** The server's account API; null until it has answered. */
  readonly serverApi = toSignal(
    toObservable(this.accountId).pipe(
      tap(() => this.announcement.set('')),
      switchMap((id) =>
        id
          ? this.retries.pipe(
              startWith(undefined),
              // A retry keeps the current answer while it asks, so Try again keeps focus.
              switchMap((_, retry) => {
                const api = this.auth.accountManagementFor(id);
                return retry === 0
                  ? api.pipe(startWith(null))
                  : api.pipe(
                      tap(({ kind }) =>
                        this.announcement.set(
                          this.translate()(
                            kind === 'unknown'
                              ? 'settings.account.optionsStillFailed'
                              : 'settings.account.optionsLoaded',
                          ),
                        ),
                      ),
                    );
              }),
            )
          : of(null),
      ),
    ),
    { initialValue: null },
  );

  protected readonly server = computed(() => {
    const id = this.accountId();
    return id ? serverNameOf(id) : '';
  });

  /** The provider's account-management surface on an OAuth server, else null. */
  readonly accountManagement = computed(() => {
    const api = this.serverApi();
    return api?.kind === 'oauth' ? api.management : null;
  });

  /** Null when the provider's page has no readable host. */
  protected readonly accountManagementHost = computed(() => {
    try {
      return new URL(this.accountManagement()?.url ?? '').host || null;
    } catch {
      return null;
    }
  });

  /** Ask the server again after it could not be reached. */
  retryServerApi(): void {
    this.announcement.set(this.translate()('settings.account.tryingAgain'));
    this.retries.next();
  }

  /** Open the provider's account-management page (system browser on every platform). */
  openAccountManagement(): void {
    const management = this.accountManagement();
    if (management) {
      this.externalBrowser
        .open(management.url)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((opened) => {
          if (!opened) this.sayPageNotOpened();
        });
    }
  }

  protected openPasswordSheet(): void {
    const accountId = this.accountId();
    if (!accountId) {
      return;
    }
    const ref = this.surfaces.open<null, ChangePasswordSheetComponent>(
      ChangePasswordSheetComponent,
      {
        autoFocus: '[data-autofocus]',
        dismissGuard: (sheet) => sheet?.canDismiss() ?? true,
        injector: this.injector,
        inputs: { accountId },
      },
    );
    // With a result the guard is not asked: the sheet closes while a change runs too.
    this.account
      .switchedFrom(accountId)
      .pipe(takeUntil(ref.closed))
      .subscribe(() => ref.close(null));
    ref.closed
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() =>
        this.focus.restoreFocus(() => this.passwordRow()?.nativeElement),
      );
  }
}
