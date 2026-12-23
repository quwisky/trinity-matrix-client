import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  viewChild,
} from '@angular/core';
import { FormRoot } from '@angular/forms/signals';
import {
  TrnButton,
  TrnCheckboxComponent,
  TrnRadioGroupComponent,
  TrnRadioComponent,
  type TrnRadioOption,
} from '@trinity/components/controls';
import {
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
} from '@trinity/components/overlay';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import type { RoomNotifyMode } from '@trinity/data-access/notifications';
import { RoomSettingsDraftService } from '../room-settings-draft.service';
import { RoomOwnProfileComponent } from './room-own-profile.component';
import { RoomSettingsForYouDraftService } from './room-settings-for-you-draft.service';
import { SettingsLoadStateCardComponent } from '../../shared/settings-load-state-card/settings-load-state-card.component';

const NOTIFICATION_OPTIONS: readonly (Omit<
  TrnRadioOption<RoomNotifyMode>,
  'label'
> & { readonly labelKey: string })[] = [
  {
    value: 'all',
    labelKey: 'notifyAll',
    testId: 'room-settings-notify-all',
  },
  {
    value: 'mentions',
    labelKey: 'notifyMentions',
    testId: 'room-settings-notify-mentions',
  },
  {
    value: 'mute',
    labelKey: 'notifyMute',
    testId: 'room-settings-notify-mute',
  },
];

/** Personal Room preferences for the immutable opening Account. */
@Component({
  selector: 'trn-room-settings-for-you',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    FormRoot,
    TrnButton,
    TrnCheckboxComponent,
    TrnRadioComponent,
    TrnRadioGroupComponent,
    TrnSettingsGroupComponent,
    TrnSettingsRowComponent,
    SettingsLoadStateCardComponent,
    RoomOwnProfileComponent,
  ],
  templateUrl: './room-settings-for-you.component.html',
  styleUrl: './room-settings-for-you.component.scss',
})
export class RoomSettingsForYouComponent {
  private readonly ownProfile = viewChild(RoomOwnProfileComponent);

  readonly room = inject(RoomSettingsDraftService);
  readonly draft = inject(RoomSettingsForYouDraftService);
  readonly notificationOptions = NOTIFICATION_OPTIONS;
  /** A typed name for this room that "Save preferences" does not cover. */
  readonly ownProfileDirty = computed(
    () => this.ownProfile()?.nameDirty() ?? false,
  );

  discardOwnProfile(): void {
    this.ownProfile()?.discardName();
  }
}
