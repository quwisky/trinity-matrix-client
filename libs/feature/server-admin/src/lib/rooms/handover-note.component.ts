import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import type { Handover } from '@trinity/data-access/server-admin';

/** Why the server can't make anybody an admin of the room. Draws nothing when it can. */
@Component({
  selector: 'trn-server-admin-handover-note',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './handover-note.component.html',
  host: { class: 'block' },
  imports: [TranslocoDirective],
})
export class HandoverNoteComponent {
  readonly handover = input.required<Handover>();
}
