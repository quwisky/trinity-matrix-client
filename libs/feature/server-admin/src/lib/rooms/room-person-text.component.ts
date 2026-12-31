import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';

/** The name and ID of somebody in a room, for beside their picture. A badge in it goes beside the name. */
@Component({
  selector: 'trn-server-admin-room-person-text',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-person-text.component.html',
  host: { class: 'flex min-w-0 flex-col gap-0.5' },
  imports: [TranslocoDirective],
})
export class RoomPersonTextComponent {
  readonly userId = input.required<string>();
  readonly displayName = input<string | null>(null);
  /** Shown for somebody from another server. */
  readonly server = input<string | null>(null);
}
