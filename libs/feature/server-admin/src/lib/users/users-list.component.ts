import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnBadge, TrnTooltip } from '@trinity/components/generic-content';
import { TrnSurfaceService } from '@trinity/components/overlay';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { Subject } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { actingOffer } from '../shared/acting-offer';
import { AdminListRowComponent } from '../shared/admin-list-row.component';
import { AdminListStatusComponent } from '../shared/admin-list-status.component';
import { AdminSearchFieldComponent } from '../shared/admin-search-field.component';
import { askInDialog$ } from '../shared/ask-in-dialog';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { NewAccountDialogComponent } from './new-account-dialog.component';
import { UsersStore } from './users-store';

/** The users on the acting account's server. */
@Component({
  selector: 'trn-server-admin-users',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './users-list.component.html',
  imports: [
    AdminListRowComponent,
    AdminListStatusComponent,
    AdminSearchFieldComponent,
    KeepListFocusDirective,
    TranslocoDirective,
    TrnBadge,
    TrnButton,
    TrnIconComponent,
    TrnTooltip,
  ],
})
export class UsersListComponent {
  private readonly nav = inject(ServerAdminNavigation);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = serverAdminTranslator();
  private readonly offer = actingOffer();
  /** The acting account changed, or the section was left. */
  private readonly left$ = new Subject<void>();

  protected readonly store = inject(UsersStore);
  protected readonly list = this.store.list;
  protected readonly encodeRoomSegment = encodeRoomSegment;

  constructor() {
    effect(() => {
      // Read because `headingAction` starts over with the path.
      this.nav.path();
      this.nav.headingAction.set(
        this.offer()?.accounts === 'available'
          ? {
              text: this.translate()('serverAdmin.newAccount.title'),
              icon: 'user-plus',
              testId: 'server-admin-users-new',
              run: () => this.openNewAccount(),
            }
          : null,
      );
    });
    effect((onCleanup) => {
      this.nav.accountId();
      onCleanup(() => this.left$.next());
    });
  }

  private openNewAccount(): void {
    const accountId = this.nav.accountId();
    const offer = this.offer();
    if (accountId === null || offer === null) return;
    askInDialog$<string>(
      this.surfaces,
      NewAccountDialogComponent,
      {
        accountId,
        hasPasswords: offer.passwords,
        mayHaveCreated: () => this.store.reload(accountId),
      },
      this.left$,
    )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((userId) => {
        if (userId !== null) {
          this.nav.openItem('users', encodeRoomSegment(userId));
        }
      });
  }
}
