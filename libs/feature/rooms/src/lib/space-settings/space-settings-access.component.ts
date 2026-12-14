import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import {
  provideTranslocoScope,
  TranslocoDirective,
  TranslocoPipe,
} from '@jsverse/transloco';
import { FormField, FormRoot } from '@angular/forms/signals';
import {
  TrnActionAvailability,
  TrnButton,
  TrnSelectComponent,
} from '@trinity/components/controls';
import {
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
} from '@trinity/components/overlay';
import {
  TrnFieldLockComponent,
  TrnTooltip,
} from '@trinity/components/generic-content';
import { SpaceSettingsDraftService } from './space-settings-draft.service';

/** Existing Space join policy, isolated from Room history and restriction creation. */
@Component({
  selector: 'trn-space-settings-access',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    TranslocoPipe,
    TrnFieldLockComponent,
    FormField,
    FormRoot,
    TrnActionAvailability,
    TrnButton,
    TrnSelectComponent,
    TrnSettingsGroupComponent,
    TrnSettingsRowComponent,
    TrnTooltip,
  ],
  templateUrl: './space-settings-access.component.html',
  styleUrl: './space-settings-access.component.scss',
})
export class SpaceSettingsAccessComponent {
  readonly draft = inject(SpaceSettingsDraftService);
}
