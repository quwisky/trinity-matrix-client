import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  signal,
  type Signal,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnBadge } from '@trinity/components/generic-content';
import { TrnIconComponent } from '@trinity/components/foundations';
import { WorkspaceBackService } from '@trinity/application/workspace';
import { of } from 'rxjs';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnSurfaceService,
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
} from '@trinity/components/overlay';
import { AppLockService } from '@trinity/data-access/app-lock';
import { AccountPickerComponent } from '../../account-picker/account-picker.component';
import { AccountPickLabelComponent } from '../../shared/account-pick-label/account-pick-label.component';
import { unreadBadgeLabel } from '../../shared/unread-badge';
import { type AccountSummary } from '../sidebar-user-panel/sidebar-user-panel.component';

/** What the user picked in the account sheet; the user panel acts on it. */
export type AccountMenuChoice =
  | { readonly kind: 'lock' }
  | { readonly kind: 'switch'; readonly userId: string }
  | { readonly kind: 'reauth'; readonly userId: string }
  | { readonly kind: 'add' }
  | { readonly kind: 'logout' };

/**
 * The phone form of the user panel's account menu: the same rows in a bottom sheet. It
 * takes the panel's live signals, so a background restore that finishes while it is open
 * enables its rows, and closes with the user's choice. "Accounts in view" opens in place,
 * with Back, as a settings section does.
 */
@Component({
  selector: 'trn-account-menu-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  imports: [
    TranslocoDirective,
    AccountPickerComponent,
    AccountPickLabelComponent,
    TrnActionAvailability,
    TrnBadge,
    TrnButton,
    TrnDialogShellComponent,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
  ],
  templateUrl: './account-menu-sheet.component.html',
  host: { '(keydown.escape)': 'onEscape($event)' },
})
export class AccountMenuSheetComponent {
  private readonly ref = inject<TrnDialogRef<AccountMenuChoice>>(TrnDialogRef);
  private readonly appLock = inject(AppLockService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly surfaces = inject(TrnSurfaceService);

  protected readonly appLockOn = this.appLock.enabled;
  protected readonly appName = this.appLock.appName;
  protected readonly badgeLabel = unreadBadgeLabel;
  protected readonly view = signal<'menu' | 'accounts'>('menu');

  readonly accounts = input.required<Signal<AccountSummary[]>>();
  readonly activeUserId = input.required<Signal<string | null>>();
  readonly reauthAccounts = input.required<Signal<readonly string[]>>();
  readonly accountsRestoring = input.required<Signal<boolean>>();

  constructor() {
    // Android Back and browser Back step back from Accounts in view, as in settings.
    const unregister = inject(WorkspaceBackService).register({
      surface: () =>
        this.view() === 'accounts'
          ? { layer: 'application', surface: { kind: 'account-menu' } }
          : null,
      dismiss: () => {
        this.show('menu');
        return of('dismissed' as const);
      },
      ownsTopmostOverlay: () => this.surfaces.isTopmost(this.ref),
    });
    inject(DestroyRef).onDestroy(unregister);
    // A soft logout can leave one account, which the page cannot change, so step back.
    effect(() => {
      if (this.view() === 'accounts' && this.accounts()().length < 2) {
        this.show('menu');
      }
    });
  }

  protected choose(choice: AccountMenuChoice): void {
    this.ref.close(choice);
  }

  /** Swap pages, then focus the page's natural start, since the row that had focus is gone. */
  protected show(view: 'menu' | 'accounts'): void {
    this.view.set(view);
    const target =
      view === 'accounts'
        ? '[data-testid="account-picker"] [data-autofocus]'
        : '[data-testid="show-accounts"]';
    afterNextRender(
      () => {
        // Under another dialog, stepping back must not pull focus out of it.
        if (!this.surfaces.isTopmost(this.ref)) return;
        const host = this.host.nativeElement;
        (
          host.querySelector<HTMLElement>(target) ??
          host.querySelector<HTMLElement>('button:not([disabled])')
        )?.focus();
      },
      { injector: this.injector },
    );
  }

  /** As in settings: Escape on the second page goes Back; on the menu the dialog closes. */
  protected onEscape(event: Event): void {
    if (
      event.defaultPrevented ||
      (event.target as Element | null)?.closest?.('[aria-expanded="true"]') ||
      this.view() !== 'accounts'
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.show('menu');
  }
}
