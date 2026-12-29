import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnButton, TrnInput } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnBadge, TrnTooltip } from '@trinity/components/generic-content';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { AdminListRowComponent } from '../shared/admin-list-row.component';
import { AdminListStatusComponent } from '../shared/admin-list-status.component';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { UsersStore } from './users-store';

/** The users on the acting account's server. */
@Component({
  selector: 'trn-server-admin-users',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './users-list.component.html',
  imports: [
    AdminListRowComponent,
    AdminListStatusComponent,
    KeepListFocusDirective,
    TranslocoDirective,
    TrnBadge,
    TrnButton,
    TrnIconComponent,
    TrnInput,
    TrnTooltip,
  ],
})
export class UsersListComponent {
  protected readonly store = inject(UsersStore);
  protected readonly list = this.store.list;
  protected readonly encodeRoomSegment = encodeRoomSegment;

  /**
   * The key of the text that announces the result. Null while loading, so that the same result
   * of another search is announced again.
   */
  protected readonly announcement = computed(() => {
    if (this.list.loading() || this.list.error() !== null) return null;
    return this.list.hasMore() ? 'shownFirst' : 'found';
  });
}
