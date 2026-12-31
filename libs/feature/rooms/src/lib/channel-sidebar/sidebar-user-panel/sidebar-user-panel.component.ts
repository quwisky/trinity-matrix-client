import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AvatarComponent, TrnBadge } from '@trinity/components/generic-content';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { AppLockService } from '@trinity/data-access/app-lock';
import { TrnTooltip } from '@trinity/components/generic-content';
import { type IdentityProfile } from '@trinity/data-access/identity';
import { type AccountTrustSummary } from '@trinity/data-access/trust';
import {
  TrnDropdownMenu,
  TrnDropdownMenuCheckbox,
  TrnDropdownMenuCheckboxIndicatorComponent,
  TrnDropdownMenuItem,
  TrnDropdownMenuItemSubIndicatorComponent,
  TrnDropdownMenuLabel,
  TrnDropdownMenuSeparator,
  TrnDropdownMenuSub,
  TrnDropdownMenuSubTrigger,
  TrnDropdownMenuTrigger,
  TrnSurfaceService,
  type TrnDialogRef,
} from '@trinity/components/overlay';
import { isMobileOs } from '@trinity/platform-native';
import { BELOW_MD_QUERY, mediaQuerySignal } from '@trinity/util/ui';
import { type PresenceState, initialOf } from '@trinity/util/matrix';
import { AccountPickLabelComponent } from '../../shared/account-pick-label/account-pick-label.component';
import { roomsTranslator } from '../../shared/rooms-translator';
import { unreadBadgeLabel } from '../../shared/unread-badge';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  AccountMenuSheetComponent,
  type AccountMenuChoice,
} from '../account-menu-sheet/account-menu-sheet.component';

/** One signed-in account in the user-panel switcher: profile, unread total and trust. */
export interface AccountSummary extends IdentityProfile {
  /** Unread notification total for this account (drives the switcher badge). */
  unread: number;
  /** Whether this account's device here is verified; absent until Trust has read it. */
  trust?: AccountTrustSummary;
  /** Still restoring in the background after the start, so it cannot be switched to yet. */
  restoring?: boolean;
  /** Its homeserver has locked it: it stays signed in but cannot be used until unlocked. */
  serverLocked?: boolean;
}

/** The navigation shell's bottom user panel: the signed-in user plus account switcher. */
const PRESENCE_NAMES = {
  online: 'rooms.accounts.presence.online',
  unavailable: 'rooms.accounts.presence.away',
  offline: 'rooms.accounts.presence.offline',
} satisfies Record<PresenceState, string>;

@Component({
  selector: 'trn-sidebar-user-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  imports: [
    TranslocoDirective,
    AccountPickLabelComponent,
    NgTemplateOutlet,
    TrnActionAvailability,
    TrnButton,
    TrnTooltip,
    TrnBadge,
    AvatarComponent,
    TrnIconComponent,
    TrnDropdownMenuTrigger,
    TrnDropdownMenu,
    TrnDropdownMenuCheckbox,
    TrnDropdownMenuCheckboxIndicatorComponent,
    TrnDropdownMenuItem,
    TrnDropdownMenuItemSubIndicatorComponent,
    TrnDropdownMenuLabel,
    TrnDropdownMenuSeparator,
    TrnDropdownMenuSub,
    TrnDropdownMenuSubTrigger,
  ],
  templateUrl: './sidebar-user-panel.component.html',
  styleUrl: './sidebar-user-panel.component.scss',
})
export class SidebarUserPanelComponent {
  private readonly appLock = inject(AppLockService);
  private readonly surface = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly belowMd = mediaQuerySignal(BELOW_MD_QUERY, this.destroyRef);
  private menuSheet: TrnDialogRef<AccountMenuChoice> | null = null;

  /** Phones, tablets and anything below `md` get the menu as a bottom sheet (the surface rule). */
  protected readonly menuInSheet = computed(
    () => isMobileOs() || this.belowMd(),
  );
  protected readonly menuSheetOpen = signal(false);
  private readonly translate = roomsTranslator();

  /** "Lock Trinity Chat" is offered only while App lock is on. */
  protected readonly appLockOn = this.appLock.enabled;
  /** "Trinity Chat", or "Trinity Chat Next" in the desktop prerelease. */
  protected readonly appName = this.appLock.appName;

  /** The signed-in user (name + handle + avatar) for the panel trigger. */
  readonly user = input<IdentityProfile>({
    userId: '',
    displayName: '',
    avatarMxc: null,
  });
  /** The signed-in user's presence for the avatar dot; null (unknown) draws no dot. */
  readonly presence = input<PresenceState | null>(null);
  /** First letter of the display name, for the avatar fallback. */
  readonly userInitial = computed(() => initialOf(this.user().displayName));
  /** Every signed-in account, for the switcher list. */
  readonly accounts = input<AccountSummary[]>([]);
  /** The user id of the account currently in view (marked with a check). */
  readonly activeUserId = input<string | null>(null);
  /** User ids of accounts the server signed out that need re-authentication. */
  readonly reauthAccounts = input<readonly string[]>([]);
  /** While other accounts restore in the background, adding or removing one is refused. */
  readonly accountsRestoring = input(false);
  /** The accounts the room list currently draws from. Drives the picker's ticks; defaults to empty so the panel renders standalone. */
  readonly shownAccountIds = input<ReadonlySet<string>>(new Set());

  /** The picker is only meaningful with more than one account signed in. */
  readonly canPickAccounts = computed(() => this.accounts().length > 1);
  /** Signed-in accounts besides the one in view; the "+N" badge shows when above zero. */
  readonly otherAccountCount = computed(() =>
    Math.max(this.accounts().length - 1, 0),
  );
  /** The "+N" badge in words, read as part of the account menu's name. */
  readonly otherAccountsLabel = computed(() => {
    return this.translate()('rooms.accounts.more', {
      count: this.otherAccountCount(),
    });
  });
  /** Starts with the visible name (label in name), then presence, other accounts and the mixed state. */
  readonly accountSummaryLabel = computed(() => {
    const shown = this.shownAccountIds().size;
    const presence = this.presence();
    const text = this.translate();
    return [
      this.user().displayName || text('rooms.accounts.menu'),
      presence && text(PRESENCE_NAMES[presence]),
      this.otherAccountCount() > 0 && this.otherAccountsLabel(),
      shown >= 2 && text('rooms.accounts.showing', { count: shown }),
    ]
      .filter(Boolean)
      .join(', ');
  });
  /** Gear — open the settings page. */
  readonly openSettings = output<void>();
  readonly hasSystemStatusProblems = input(false);
  /** Notices waiting in the Needs attention list; the shield counts them and opens it. */
  readonly attentionCount = input(0);
  protected readonly shieldLabel = computed(() => {
    const text = this.translate();
    return this.attentionCount() > 0
      ? text('rooms.attention.shieldLabel', { count: this.attentionCount() })
      : text('rooms.accounts.systemStatus');
  });
  /** The count badge pulses once when the count rises after the first render. */
  protected readonly countPulse = signal(false);
  readonly openSystemStatus = output<void>();
  readonly openAttention = output<void>();

  /** The user ticked/unticked an account in the "Accounts in view" picker. */
  readonly toggleAccountShown = output<string>();
  /** Switch the active account to the given user id (a switcher row that isn't active). */
  readonly switchAccount = output<string>();
  /** Re-authenticate a soft-logged-out account by its user id. */
  readonly reauthAccount = output<string>();
  /** "Add account" — start a login in add mode. */
  readonly addAccount = output<void>();
  /** Sign out the given account (the active one). */
  readonly logout = output<string>();
  /** Cap an unread count for a switcher badge, Discord-style ("99+"). */
  readonly badgeLabel = unreadBadgeLabel;

  constructor() {
    this.destroyRef.onDestroy(() => this.menuSheet?.close());
    let shownCount: number | null = null;
    effect(() => {
      const count = this.attentionCount();
      if (shownCount !== null && count > shownCount) this.countPulse.set(true);
      shownCount = count;
    });
  }

  protected openMenuSheet(): void {
    if (this.menuSheet) return;
    const ref = this.surface.open<AccountMenuChoice, AccountMenuSheetComponent>(
      AccountMenuSheetComponent,
      {
        inputs: {
          accounts: this.accounts,
          activeUserId: this.activeUserId,
          reauthAccounts: this.reauthAccounts,
          accountsRestoring: this.accountsRestoring,
        },
      },
    );
    this.menuSheet = ref;
    this.menuSheetOpen.set(true);
    ref.closed.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((choice) => {
      this.menuSheet = null;
      this.menuSheetOpen.set(false);
      this.act(choice);
    });
  }

  private act(choice: AccountMenuChoice | null | undefined): void {
    switch (choice?.kind) {
      case 'lock':
        return this.lockNow();
      case 'switch':
        return this.switchAccount.emit(choice.userId);
      case 'reauth':
        return this.reauthAccount.emit(choice.userId);
      case 'add':
        return this.addAccount.emit();
      case 'logout':
        return this.logout.emit(this.activeUserId() ?? '');
    }
  }

  /** Lock now; the cover takes over at once. */
  protected lockNow(): void {
    this.appLock.lockNow();
  }

  /** First letter of an account's display name, for its avatar fallback. */
  initialFor(account: AccountSummary): string {
    return initialOf(account.displayName);
  }

  /** First letter of a signed-out account's Matrix ID for its avatar fallback. */
  initialForUserId(userId: string): string {
    return initialOf(userId);
  }
}
