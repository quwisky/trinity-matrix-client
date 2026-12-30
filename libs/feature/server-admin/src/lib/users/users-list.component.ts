import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnBadge, TrnTooltip } from '@trinity/components/generic-content';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { AdminListRowComponent } from '../shared/admin-list-row.component';
import { AdminListStatusComponent } from '../shared/admin-list-status.component';
import { AdminSearchFieldComponent } from '../shared/admin-search-field.component';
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
  protected readonly store = inject(UsersStore);
  protected readonly list = this.store.list;
  protected readonly encodeRoomSegment = encodeRoomSegment;
}
