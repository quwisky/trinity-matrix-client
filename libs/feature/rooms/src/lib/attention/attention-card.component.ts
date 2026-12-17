import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import {
  TrnIconComponent,
  type TrnIconName,
} from '@trinity/components/foundations';
import { TrnCardImports } from '@trinity/components/navigation-layout';

let nextId = 0;

/**
 * One notice in the Needs attention list: an icon, a title, one sentence, the caller's
 * actions (projected with `trnAttentionActions`) and a dismiss button named after the title.
 */
@Component({
  selector: 'trn-attention-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  imports: [TranslocoDirective, TrnButton, TrnIconComponent, TrnCardImports],
  templateUrl: './attention-card.component.html',
  styleUrl: './attention-card.component.scss',
})
export class AttentionCardComponent {
  protected readonly titleId = `attention-card-${nextId++}`;

  readonly icon = input.required<TrnIconName>();
  readonly title = input.required<string>();
  readonly body = input.required<string>();
  readonly dismissed = output<void>();
}
