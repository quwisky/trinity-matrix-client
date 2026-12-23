import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnTooltip } from '@trinity/components/generic-content';
import {
  TrnDropdownMenu,
  TrnDropdownMenuItem,
  TrnDropdownMenuLabel,
  TrnDropdownMenuSeparator,
  TrnDropdownMenuTrigger,
} from '@trinity/components/overlay';
import type { JitsiJoin } from '@trinity/data-access/widgets';
import type { RoomHeaderAction } from '../room-header.component';

/** The room header's call button and its menu of ways to start or join the call. */
@Component({
  selector: 'trn-room-call-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  imports: [
    TranslocoDirective,
    TrnButton,
    TrnActionAvailability,
    TrnDropdownMenu,
    TrnDropdownMenuItem,
    TrnDropdownMenuLabel,
    TrnDropdownMenuSeparator,
    TrnDropdownMenuTrigger,
    TrnTooltip,
    TrnIconComponent,
  ],
  templateUrl: './room-call-button.component.html',
  // The button stays a direct item of the header's actions row.
  host: { class: 'contents' },
})
export class RoomCallButtonComponent {
  /** People in the room's call right now; above zero the button offers to join. */
  readonly callParticipants = input(0);
  readonly callAvailable = input(true);
  readonly legacyCallAvailable = input(false);
  /** The room's Jitsi conference; it opens in the browser, so no call setup here gates it. */
  readonly jitsi = input<JitsiJoin | null>(null);

  readonly action =
    output<Extract<RoomHeaderAction, { type: 'call' | 'jitsi' }>>();
}
