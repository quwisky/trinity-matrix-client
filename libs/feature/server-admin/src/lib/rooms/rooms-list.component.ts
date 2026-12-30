import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnBadge } from '@trinity/components/generic-content';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { AdminListRowComponent } from '../shared/admin-list-row.component';
import { AdminListStatusComponent } from '../shared/admin-list-status.component';
import { AdminSearchFieldComponent } from '../shared/admin-search-field.component';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { roomLabel } from './room-text';
import { RoomsStore } from './rooms-store';

/** The rooms the acting account's server knows. */
@Component({
  selector: 'trn-server-admin-rooms',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './rooms-list.component.html',
  imports: [
    AdminListRowComponent,
    AdminListStatusComponent,
    AdminSearchFieldComponent,
    KeepListFocusDirective,
    TranslocoDirective,
    TrnBadge,
  ],
})
export class RoomsListComponent {
  protected readonly store = inject(RoomsStore);
  protected readonly list = this.store.list;
  protected readonly encodeRoomSegment = encodeRoomSegment;
  protected readonly roomLabel = roomLabel;
}
