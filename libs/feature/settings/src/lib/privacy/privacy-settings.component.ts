import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  MediaPickerService,
  PrivacySettingsService,
} from '@trinity/platform-native';
import { UrlPreviewService } from '@trinity/data-access/timeline';
import { PreferenceCatalogSectionComponent } from '../shared/preference-catalog-section/preference-catalog-section.component';
import { TrnSettingsGroupComponent } from '@trinity/components/overlay';
import { BanListsComponent } from './ban-lists.component';
import { BlockedUsersComponent } from './blocked-users.component';
import { InvitePermissionSettingComponent } from './invite-permission-setting.component';

/** Privacy settings: device-scoped toggles, then the active account's invite, block and ban-list settings. */
@Component({
  selector: 'trn-privacy-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './privacy-settings.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnSettingsGroupComponent,
    PreferenceCatalogSectionComponent,
    InvitePermissionSettingComponent,
    BlockedUsersComponent,
    BanListsComponent,
  ],
})
export class PrivacySettingsComponent {
  readonly privacy = inject(PrivacySettingsService);

  /**
   * Whether the homeserver provides link previews (`false` once it's known not to), so the
   * page can explain that the previews toggle has no effect on this server.
   */
  readonly previewsSupported = inject(UrlPreviewService).supported;

  /** Saving to the gallery is a camera-plugin option, so it exists only on iOS/Android. */
  protected readonly captureSupported =
    inject(MediaPickerService).captureSupported === true;
}
