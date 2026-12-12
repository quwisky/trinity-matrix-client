import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  viewChild,
  input,
  model,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoPipe } from '@jsverse/transloco';
import { TrnButton, TrnInput } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import type { SettingsSearchResult } from '../../settings-sections';
import { EmptyStateComponent } from '@trinity/components/generic-content';
import { settingsTranslator } from '../settings-translator';

@Component({
  selector: 'trn-settings-directory-search',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoPipe,
    EmptyStateComponent,
    TrnButton,
    TrnInput,
    TrnIconComponent,
  ],
  templateUrl: './settings-directory-search.component.html',
  host: { class: 'block min-w-0 py-2' },
})
export class SettingsDirectorySearchComponent {
  private readonly translate = settingsTranslator();
  private readonly search =
    viewChild.required<ElementRef<HTMLInputElement>>('search');

  readonly query = model('');
  readonly count = input(0);
  /** The current matches; only the ones naming a part are listed here, sections are the nav. */
  readonly results = input<readonly SettingsSearchResult[]>([]);
  readonly resultSelected = output<SettingsSearchResult>();

  protected readonly partResults = computed(() => {
    const text = this.translate();
    return this.results().flatMap((result) =>
      result.part
        ? [
            {
              result,
              label: text('settings.shell.search.partResult', {
                section: text(result.section.labelKey),
                part: text(result.part.labelKey),
              }),
            },
          ]
        : [],
    );
  });

  focus(): void {
    this.search().nativeElement.focus();
  }
}
