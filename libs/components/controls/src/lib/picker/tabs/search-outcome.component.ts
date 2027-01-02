import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { commonTranslator } from '@trinity/runtime/i18n';
import { debounceTime } from 'rxjs';

const ANNOUNCE_DELAY_MS = 500;

/** Says that a tab has nothing to show, and announces what a search found once the typing rests. */
@Component({
  selector: 'trn-search-outcome',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './search-outcome.component.html',
  host: { class: 'contents' },
})
export class SearchOutcomeComponent {
  private readonly t = commonTranslator();

  /** Null without a search to report. */
  readonly count = input.required<number | null>();
  readonly isEmpty = input.required<boolean>();
  readonly emptyText = input.required<string>();

  private readonly resultText = computed(() => {
    const count = this.count();
    if (count === null) {
      return '';
    }
    return count
      ? this.t('components.picker.results', { count })
      : this.emptyText();
  });
  protected readonly announcement = toSignal(
    toObservable(this.resultText).pipe(debounceTime(ANNOUNCE_DELAY_MS)),
    { initialValue: '' },
  );
}
