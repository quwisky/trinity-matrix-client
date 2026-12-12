import { ChangeDetectionStrategy, Component } from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnSettingsGroupComponent } from '@trinity/components/overlay';
import {
  AppearancePreferenceFieldComponent,
  type AppearancePreferenceField,
} from './appearance-preference-field/appearance-preference-field.component';

/**
 * How code inside messages is displayed, as its own block on the Appearance page: a coherent
 * group rather than another loose control among the mode and format pickers.
 */
@Component({
  selector: 'trn-code-appearance-block',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './code-appearance-block.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    AppearancePreferenceFieldComponent,
    TrnSettingsGroupComponent,
  ],
})
export class CodeAppearanceBlockComponent {
  readonly codeSizeField = {
    axis: 'codeSize',
    headingId: 'appearance-code-size-heading',
    testId: 'code-scale-select',
    optionTestIdPrefix: 'code-scale',
  } as const satisfies AppearancePreferenceField;
  readonly codeLinePresentationField = {
    axis: 'codeLinePresentation',
    headingId: 'appearance-code-lines-heading',
    testId: 'code-lines-select',
    optionTestIdPrefix: 'code-lines',
  } as const satisfies AppearancePreferenceField;
}
