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
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterOutlet } from '@angular/router';
import { NgTemplateOutlet } from '@angular/common';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { AvatarComponent, TrnBadge } from '@trinity/components/generic-content';
import {
  TrnDropdownMenuImports,
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
  TrnInsetRowContentComponent,
  TrnSettingsLayoutComponent,
  TrnSurfaceService,
} from '@trinity/components/overlay';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  ServerAdminAccessService,
  ServerAdminOfferService,
  ServerAdminSessionsService,
} from '@trinity/data-access/server-admin';
import { initialOf } from '@trinity/util/matrix';
import { markRoutedPage } from '@trinity/util/ui';
import { ReportsStore } from './reports/reports-store';
import { RoomAdminsStore } from './rooms/room-admins-store';
import { RoomMembersStore } from './rooms/room-members-store';
import { RoomsStore } from './rooms/rooms-store';
import {
  END_ACCESS,
  isServerAdminSection,
  serverAdminDirectory,
} from './server-admin-directory';
import { ServerAdminStatusComponent } from './server-admin-status.component';
import { ServerAdminNavigation } from './server-admin-navigation';
import { serverAdminTranslator } from './shared/server-admin-translator';
import { AdminSignInComponent } from './sign-in/admin-sign-in.component';
import { UserRoomsStore } from './users/user-rooms-store';
import { UsersStore } from './users/users-store';

/**
 * The server administration area: which account it acts as, its sections, and the open page. An
 * account that is not an admin gets what its check answered instead.
 */
@Component({
  selector: 'trn-server-admin',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './server-admin.page.html',
  host: { class: 'overflow-hidden' },
  providers: [
    ServerAdminNavigation,
    ReportsStore,
    UsersStore,
    RoomsStore,
    RoomMembersStore,
    RoomAdminsStore,
    UserRoomsStore,
    provideTranslocoScope('serverAdmin'),
  ],
  imports: [
    AdminSignInComponent,
    AvatarComponent,
    NgTemplateOutlet,
    RouterOutlet,
    ServerAdminStatusComponent,
    TranslocoDirective,
    TrnActionAvailability,
    TrnBadge,
    TrnButton,
    TrnDropdownMenuImports,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
    TrnInsetRowContentComponent,
    TrnSettingsLayoutComponent,
  ],
})
export class ServerAdminPage {
  private readonly matrix = inject(MatrixClientService);
  private readonly access = inject(ServerAdminAccessService);
  private readonly sessions = inject(ServerAdminSessionsService);
  private readonly offers = inject(ServerAdminOfferService);
  private readonly identities = inject(AccountIdentitiesService);
  private readonly surfaces = inject(WorkspaceApplicationSurfaceService);
  private readonly dialogs = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly translate = serverAdminTranslator();
  private readonly layout = viewChild(TrnSettingsLayoutComponent);

  protected readonly nav = inject(ServerAdminNavigation);
  protected readonly markRoutedPage = markRoutedPage;
  protected readonly initialOf = initialOf;

  /** What the acting account's check answered. */
  protected readonly state = computed(() => {
    const accountId = this.nav.accountId();
    return (accountId && this.access.access().get(accountId)) || 'checking';
  });
  protected readonly isAdmin = computed(() => this.state() === 'admin');

  protected readonly acting = computed(() => {
    const accountId = this.nav.accountId();
    return accountId === null ? null : this.accountView(accountId);
  });
  private readonly admins = computed(() =>
    this.matrix
      .accountIds()
      .filter((accountId) => this.access.access().get(accountId) === 'admin'),
  );
  /** The accounts to pick from; empty while there is no other to change to. */
  protected readonly choices = computed(() =>
    this.admins().some((accountId) => accountId !== this.nav.accountId())
      ? this.admins().map((accountId) => this.accountView(accountId))
      : [],
  );

  /** On a phone the message takes the place of the directory, where the picker is otherwise. */
  protected readonly pickerInMessage = computed(
    () => !this.nav.wide() && !this.isAdmin() && this.choices().length > 0,
  );

  protected readonly hasSeparateAccess = computed(() => {
    const accountId = this.nav.accountId();
    return accountId !== null && this.sessions.sessionOf(accountId) !== null;
  });
  protected readonly directory = computed(() =>
    this.isAdmin()
      ? serverAdminDirectory(this.translate(), this.hasSeparateAccess())
      : [],
  );
  protected readonly sectionName = computed(
    () =>
      this.directory().find(({ id }) => id === this.nav.section())?.label ??
      null,
  );
  /** The open item's ID or what stands in for it, unless it already is the heading. */
  protected readonly itemDetail = computed(() => {
    const item = this.nav.itemIdentity();
    const detail = item?.detail ?? item?.id;
    return this.isAdmin() && detail !== this.nav.itemTitle() ? detail : null;
  });
  protected readonly badges = computed(() =>
    this.isAdmin() ? (this.nav.itemIdentity()?.badges ?? []) : [],
  );
  /**
   * What the page shows, whatever the language: a change moves focus. Null for the directory,
   * which takes it only from a message.
   */
  private readonly focusSubject = computed(() =>
    this.isAdmin()
      ? (this.nav.itemTitle() ?? (this.nav.path() || null))
      : 'state',
  );

  constructor() {
    effect(() => {
      // Read here so an account that signs in, also as admin, while the area is open is checked too.
      for (const accountId of this.matrix.accountIds()) {
        this.sessions.sessionOf(accountId);
      }
      untracked(() =>
        this.access
          .loadAll()
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe(),
      );
    });
    effect(() => {
      const accountId = this.nav.accountId();
      if (accountId === null || !this.isAdmin()) return;
      // Also so again with another admin access.
      if (this.offers.offerOf(accountId).accounts !== 'checking') return;
      untracked(() =>
        this.offers
          .load(accountId)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe(),
      );
    });
    let focusedSubject: string | null = null;
    effect(() => {
      const subject = this.focusSubject();
      // Settings can change what the page shows from on top of it: focus waits for it to
      // close, as it would otherwise leave the dialog for the page it hides.
      if (subject === focusedSubject || this.dialogs.openState()) return;
      const previousSubject = focusedSubject;
      focusedSubject = subject;
      if (subject === null && previousSubject !== 'state') return;
      afterNextRender(() => this.focusRowOrHeading(), {
        injector: this.injector,
      });
    });
  }

  /** On return from an item its row takes focus, if the list still has it. */
  private focusRowOrHeading(): void {
    const row =
      this.host.nativeElement.querySelector<HTMLElement>('[data-route-focus]');
    if (row) row.focus();
    else this.layout()?.focusSectionHeading();
  }

  protected openSection(id: string): void {
    if (id === END_ACCESS) {
      this.endAccess();
    } else if (isServerAdminSection(id)) {
      this.nav.openSection(id);
    }
  }

  protected endAccess(): void {
    const accountId = this.nav.accountId();
    if (accountId === null) return;
    this.sessions.end(accountId);
    // The pressed row goes, and a page that is about the state both times moves no focus.
    afterNextRender(() => this.focusRowOrHeading(), {
      injector: this.injector,
    });
  }

  protected openServerSettings(): void {
    this.surfaces
      .open({ surface: { kind: 'settings', section: 'server' } })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  private accountView(userId: string) {
    const colon = userId.indexOf(':');
    const { displayName, avatarMxc } = this.identities.identityOf(userId);
    return {
      userId,
      server: userId.slice(colon + 1),
      /** `@alice`, for beside the server name. */
      handle: userId.slice(0, colon),
      displayName,
      initial: initialOf(displayName),
      avatarMxc,
    };
  }
}
