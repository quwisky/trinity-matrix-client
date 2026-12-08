import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import {
  provideTranslocoScope,
  TranslocoPipe,
  TranslocoService,
} from '@jsverse/transloco';
import {
  TrnSelectComponent,
  type TrnSelectOption,
} from '@trinity/components/controls';
import { TrnSettingsRowComponent } from '@trinity/components/overlay';
import { LocaleService, SYSTEM_LANGUAGE } from '@trinity/runtime/i18n';
import { SaveFailureComponent } from './save-failure/save-failure.component';

/** The Language row of Appearance; hidden while only one language ships. */
@Component({
  selector: 'trn-language-block',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './language-block.component.html',
  host: { class: 'block' },
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoPipe,
    SaveFailureComponent,
    TrnSelectComponent,
    TrnSettingsRowComponent,
  ],
})
export class LanguageBlockComponent {
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly locale = inject(LocaleService);
  private readonly transloco = inject(TranslocoService);
  // translateSignal would prefix this common key with the component's `settings` scope.
  private readonly systemDefault = toSignal(
    this.transloco.selectTranslate('language.systemDefault'),
    { initialValue: '' },
  );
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
    // The revert below writes the stored choice back through the model, which emits again.
    if (choice === null || choice === this.locale.choice()) return;
    this.failed.set(false);
    this.locale
      .setChoice(choice)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcome) => {
        if (outcome.kind !== 'completed') {
          // The stored choice did not change, so its binding will not reset the select; and a
          // synchronous failure lands before the pick has rendered, so wait for that render.
          afterNextRender(() => this.select().value.set(this.locale.choice()), {
            injector: this.injector,
          });
          this.failed.set(true);
        }
      });
  }
}
