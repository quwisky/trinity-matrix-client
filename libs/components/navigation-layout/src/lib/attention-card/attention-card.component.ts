import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { TrnButton } from '@trinity/components/controls';
import {
  TrnIconComponent,
  type TrnIconName,
} from '@trinity/components/foundations';
import { commonTranslator } from '@trinity/runtime/i18n';
import { TrnCardImports } from '../card/trn-card';

let nextId = 0;

/**
 * One notice asking for attention: an icon, a title, an optional sentence, the caller's
 * actions (projected with `trnAttentionActions`) and a dismiss button named after the title.
 */
@Component({
  selector: 'trn-attention-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TrnButton, TrnIconComponent, TrnCardImports],
  templateUrl: './attention-card.component.html',
  styleUrl: './attention-card.component.scss',
})
export class AttentionCardComponent {
  protected readonly t = commonTranslator();
  protected readonly titleId = `attention-card-${nextId++}`;

  readonly icon = input.required<TrnIconName>();
  readonly title = input.required<string>();
  readonly body = input('');
  readonly dismissed = output<void>();
}
