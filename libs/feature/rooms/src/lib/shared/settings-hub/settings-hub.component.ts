import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import type { TrnIconName } from '@trinity/components/foundations';
import {
  TrnSettingsLayoutComponent,
  TrnSettingsParts,
  type TrnSettingsLayoutSection,
} from '@trinity/components/overlay';
import { roomsTranslator } from '../rooms-translator';

export interface SettingsHubSection {
  readonly value: string;
  readonly labelKey: string;
  readonly descriptionKey: string;
  readonly icon: TrnIconName;
  readonly groupKey: string;
}

/** Room/Space context inside the same presentation shell as application Settings. */
@Component({
  selector: 'trn-settings-hub',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoDirective, TrnSettingsLayoutComponent],
  providers: [TrnSettingsParts, provideTranslocoScope('roomSettings')],
  templateUrl: './settings-hub.component.html',
  styleUrl: './settings-hub.component.scss',
})
export class SettingsHubComponent {
  private readonly translate = roomsTranslator('roomSettings');

  readonly testId = input.required<string>();
  readonly noun = input.required<'Room' | 'Space'>();
  readonly accountName = input.required<string>();
  readonly targetName = input.required<string>();
  readonly sections = input.required<readonly SettingsHubSection[]>();
  readonly selectedSection = input.required<string>();
  readonly sectionTitle = input.required<string>();
  readonly compactNavigation = input(false);
  readonly directoryVisible = input(false);
  readonly unavailableReason = input<string | null>(null);
  readonly navigation = computed<readonly TrnSettingsLayoutSection[]>(() =>
    this.sections().map(({ value, labelKey, icon, groupKey }) => ({
      id: value,
      label: this.translate()(labelKey),
      icon,
      group: this.translate()(groupKey),
    })),
  );
  readonly sectionDescription = computed(() => {
    const key = this.sections().find(
      ({ value }) => value === this.selectedSection(),
    )?.descriptionKey;
    return key && this.translate()(key);
  });

  readonly sectionSelected = output<string>();
  readonly directoryRequested = output<void>();
  readonly closeRequested = output<void>();
}
