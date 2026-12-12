import { ChangeDetectionStrategy, Component } from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnIconComponent } from '@trinity/components/foundations';

/**
 * The "drop them here" sheet shown over the conversation while files are dragged across it.
 * Stateless: whether to render it is the drop directive's `active`.
 */
@Component({
  selector: 'trn-drop-overlay',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('timeline')],
  imports: [TranslocoDirective, TrnIconComponent],
  templateUrl: './drop-overlay.component.html',
  styleUrl: './drop-overlay.component.scss',
})
export class DropOverlayComponent {}
