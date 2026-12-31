import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
} from '@angular/core';
import { AvatarComponent } from '@trinity/components/generic-content';
import { initialOf } from '@trinity/util/matrix';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { RoomPersonTextComponent } from './room-person-text.component';

/** Somebody in a room: their picture, name and ID. A badge in it goes beside the name. */
@Component({
  selector: 'trn-server-admin-room-person',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-person.component.html',
  host: { class: 'flex min-w-0 flex-1 items-center gap-3' },
  imports: [AvatarComponent, RoomPersonTextComponent],
})
export class RoomPersonComponent {
  protected readonly nav = inject(ServerAdminNavigation);

  readonly userId = input.required<string>();
  readonly displayName = input<string | null>(null);
  readonly avatarMxc = input<string | null>(null);
  /** Shown for somebody from another server. */
  readonly server = input<string | null>(null);

  protected readonly initialOf = initialOf;
}
