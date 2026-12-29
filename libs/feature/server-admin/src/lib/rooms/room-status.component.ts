import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { EmptyStateComponent } from '@trinity/components/generic-content';
import { RoomState } from './room-state';

/** What a page shows while its {@link RoomState} has no room: loading, or why there is none. */
@Component({
  selector: 'trn-server-admin-room-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-status.component.html',
  host: { class: 'block' },
  imports: [
    EmptyStateComponent,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
  ],
})
export class RoomStatusComponent {
  protected readonly state = inject(RoomState);
}
