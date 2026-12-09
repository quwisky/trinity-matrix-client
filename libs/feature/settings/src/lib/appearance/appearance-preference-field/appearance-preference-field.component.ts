import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { provideTranslocoScope, TranslocoPipe } from '@jsverse/transloco';
import {
  TrnSelectComponent,
  type TrnSelectOption,
} from '@trinity/components/controls';
import { TrnFieldLockComponent } from '@trinity/components/generic-content';
import { TrnSettingsRowComponent } from '@trinity/components/overlay';
import {
  AppearanceSettingsController,
  type AppearanceAxisKey,
} from '../appearance-settings.controller';
import { SaveFailureComponent } from '../save-failure/save-failure.component';
import { settingsTranslator } from '../../shared/settings-translator';

export interface AppearancePreferenceField {
  readonly axis: Exclude<AppearanceAxisKey, 'trueBlack'>;
  readonly headingId: string;
  readonly testId: string;
  readonly optionTestIdPrefix: string;
}

/** One descriptor-owned Appearance select with local command feedback and retry. */
@Component({
  selector: 'trn-appearance-preference-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './appearance-preference-field.component.html',
  host: { class: 'block' },
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoPipe,
    TrnFieldLockComponent,
    SaveFailureComponent,
    TrnSelectComponent,
    TrnSettingsRowComponent,
  ],
})
export class AppearancePreferenceFieldComponent {
  private readonly controller = inject(AppearanceSettingsController);
  private readonly translate = settingsTranslator();

  protected readonly model = computed(
    () => this.controller.axes[this.field().axis],
  );
  protected readonly status = computed(
    () => this.controller.status[this.field().axis],
  );
  protected readonly options = computed<readonly TrnSelectOption<string>[]>(
    () => {
      const translate = this.translate();
      return this.model().editor.options.map(({ value, labelKey }) => ({
        value,
        label: translate(labelKey),
        testId: `${this.field().optionTestIdPrefix}-${value}`,
      }));
    },
  );
  protected readonly hydrationBusy = this.controller.hydrationBusy;

  protected update(value: string | null | undefined): void {
    if (value !== null && value !== undefined) {
      this.controller.update(this.field().axis, value);
    }
  }

  protected retry(): void {
    this.controller.retry(this.field().axis);
  }

  readonly field = input.required<AppearancePreferenceField>();
}
