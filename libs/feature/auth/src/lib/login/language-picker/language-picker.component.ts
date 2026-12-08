import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslocoPipe, translateSignal } from '@jsverse/transloco';
import {
  TrnSelectComponent,
  type TrnSelectOption,
} from '@trinity/components/controls';
import { LocaleService, SYSTEM_LANGUAGE } from '@trinity/runtime/i18n';

/** A compact language choice on the sign-in screen; hidden while only one language ships. */
@Component({
  selector: 'trn-language-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './language-picker.component.html',
  imports: [TranslocoPipe, TrnSelectComponent],
})
export class LanguagePickerComponent {
  private readonly destroyRef = inject(DestroyRef);
  private readonly locale = inject(LocaleService);
  private readonly systemDefault = translateSignal('language.systemDefault');
  private readonly select = viewChild.required(TrnSelectComponent);

  protected readonly shown = this.locale.languages.length > 1;
  protected readonly options = computed<readonly TrnSelectOption<string>[]>(
    () => [
      { value: SYSTEM_LANGUAGE, label: this.systemDefault() },
      ...this.locale.languages.map(({ tag, endonym }) => ({
        value: tag,
        label: endonym,
      })),
    ],
  );
  protected readonly choice = this.locale.choice;
  protected readonly failed = signal(false);

  protected choose(choice: string | null): void {
    if (choice === null) return;
    this.failed.set(false);
    this.locale
      .setChoice(choice)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcome) => {
        if (outcome.kind !== 'completed') {
          // The stored choice did not change, so its binding will not reset the select.
          this.select().value.set(this.locale.choice());
          this.failed.set(true);
        }
      });
  }
}
