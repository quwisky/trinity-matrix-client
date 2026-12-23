import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import {
  provideTranslocoScope,
  TranslocoDirective,
  TranslocoPipe,
} from '@jsverse/transloco';
import { TrnCheckboxComponent } from '@trinity/components/controls';
import {
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
} from '@trinity/components/overlay';
import { RoomSettingsServerAclDraftService } from './room-settings-server-acl-draft.service';
import { RoomSettingsServerAclListComponent } from './room-settings-server-acl-list.component';

/** How many affected servers the warning names before it only counts the rest. */
const AFFECTED_SERVERS_SHOWN = 5;

/** Which servers may take part in the room, staged with the rest of the Access section. */
@Component({
  selector: 'trn-room-settings-server-acl',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    RoomSettingsServerAclListComponent,
    TranslocoDirective,
    TranslocoPipe,
    TrnCheckboxComponent,
    TrnSettingsGroupComponent,
    TrnSettingsRowComponent,
  ],
  templateUrl: './room-settings-server-acl.component.html',
})
export class RoomSettingsServerAclComponent {
  protected readonly affectedServersShown = AFFECTED_SERVERS_SHOWN;
  readonly acl = inject(RoomSettingsServerAclDraftService);
}
