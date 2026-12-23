import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
} from '@angular/core';
import {
  provideTranslocoScope,
  TranslocoDirective,
  TranslocoPipe,
} from '@jsverse/transloco';
import { FormField, FormRoot } from '@angular/forms/signals';
import {
  TrnActionAvailability,
  TrnButton,
  TrnCheckboxComponent,
  TrnSelectComponent,
  TrnSwitchComponent,
} from '@trinity/components/controls';
import {
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
} from '@trinity/components/overlay';
import {
  TrnFieldLockComponent,
  TrnTooltip,
} from '@trinity/components/generic-content';
import { RoomSettingsDraftService } from './room-settings-draft.service';
import type { ParentSpace } from './room-settings.models';

/** Access editor backed by the hub's exact-target draft lifetime. */
@Component({
  selector: 'trn-room-settings-access',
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
    TrnCheckboxComponent,
    TrnSelectComponent,
    TrnSwitchComponent,
    TrnSettingsGroupComponent,
    TrnSettingsRowComponent,
    TrnTooltip,
  ],
  templateUrl: './room-settings-access.component.html',
  styleUrl: './room-settings-access.component.scss',
})
export class RoomSettingsAccessComponent {
  readonly parentSpaces = input<readonly ParentSpace[]>([]);
  readonly draft = inject(RoomSettingsDraftService);
}
