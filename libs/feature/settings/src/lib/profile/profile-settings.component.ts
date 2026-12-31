import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  type Type,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
  TrnSettingsGroupComponent,
  TrnSurfaceService,
  TrnToastService,
  type TrnSurfaceOptions,
  copyText,
} from '@trinity/components/overlay';
import {
  IdentityPresenceService,
  IdentityService,
} from '@trinity/data-access/identity';
import { TrackFileChooserDirective } from '@trinity/platform-native';
import { commonTranslator } from '@trinity/runtime/i18n';
import { errorText } from '@trinity/util/matrix';
import { runWithBusy } from '@trinity/util/ui';
import { settingsTranslator } from '../shared/settings-translator';
import { AvailabilitySheetComponent } from './availability-sheet/availability-sheet.component';
import { NameSheetComponent } from './name-sheet/name-sheet.component';
import { OwnPresenceEditor } from './own-presence-editor';
import { PRESENCE_CHOICES } from './presence-choices';
import { ProfileCardComponent } from './profile-card/profile-card.component';
import { ProfilePictureActions } from './profile-picture-actions';
import { ProfileRowTextComponent } from './profile-row-text.component';
import { StatusSheetComponent } from './status-sheet/status-sheet.component';
import { OwnTimeZoneState } from './time-zone/own-time-zone-state';
import { zoneLabel } from './time-zone/time-zone-labels';
import { TimeZoneSheetComponent } from './time-zone/time-zone-sheet.component';

/** Settings › Profile: everything other people see about you. Each row opens one sheet. */
@Component({
  selector: 'trn-profile-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile-settings.component.html',
  providers: [
    provideTranslocoScope('settings'),
    OwnPresenceEditor,
    OwnTimeZoneState,
  ],
  imports: [
    NgTemplateOutlet,
    ProfileCardComponent,
    ProfileRowTextComponent,
    TrackFileChooserDirective,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
    TrnSettingsGroupComponent,
  ],
})
export class ProfileSettingsComponent {
  private readonly identity = inject(IdentityService);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly toast = inject(TrnToastService);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly timeZone = inject(OwnTimeZoneState);
  private readonly common = commonTranslator();
  private readonly pictureInput =
    viewChild.required<ElementRef<HTMLInputElement>>('pictureInput');
  /** The sheet or picture list opened last; closing it again does nothing. */
  private openSurface: { close(): void } | null = null;

  protected readonly text = settingsTranslator();
  protected readonly profile = this.identity.profile;
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly picture = new ProfilePictureActions();
  protected readonly presence = inject(OwnPresenceEditor);
  protected readonly presenceFailed = inject(IdentityPresenceService)
    .presenceFailed;
  protected readonly differingDeviceZone = this.timeZone.differingDeviceZone;
  protected readonly timeZoneView = this.timeZone.view;
  protected readonly sharedZone = computed(() => {
    const view = this.timeZoneView();
    return view.kind === 'loaded' ? view.timeZone : null;
  });
  /** Neither the profile nor the time zone row is still about to appear. */
  protected readonly rowsSettled = computed(
    () =>
      (this.profile() !== null || !this.loading()) &&
      (this.timeZoneView().kind !== 'hidden' || !this.timeZone.loading()),
  );

  protected readonly pictureValue = computed(() => {
    const text = this.text();
    switch (this.picture.current()) {
      case 'uploading':
        return text('settings.profile.pictureUploading');
      case 'removing':
        return text('settings.profile.pictureRemoving');
      default:
        return this.profile()?.avatarMxc
          ? text('settings.profile.pictureAdded')
          : text('settings.profile.pictureNone');
    }
  });
  protected readonly timeZoneValue = computed(() => {
    const text = this.text();
    const view = this.timeZoneView();
    if (view.kind !== 'loaded') {
      return text('settings.profile.timeZone.notLoaded');
    }
    if (view.timeZone !== null) {
      return zoneLabel(view.timeZone);
    }
    return view.hasUnreadableValue
      ? text('settings.profile.timeZone.notReadable')
      : text('settings.profile.timeZone.notShared');
  });
  protected readonly availability = computed(() =>
    PRESENCE_CHOICES.find(
      ({ state }) => state === this.presence.selectedState(),
    ),
  );

  constructor() {
    effect((onCleanup) => {
      this.identity.activeUserId();
      const load = untracked(() => this.load());
      // Runs when the active account changes and when the page closes.
      onCleanup(() => {
        load.unsubscribe();
        this.openSurface?.close();
      });
    });
  }

  protected openName(name: string): void {
    this.openSheet(NameSheetComponent, {
      inputs: { name },
      autoFocus: '[data-autofocus]',
    });
  }

  protected openTimeZone(): void {
    this.openSheet(TimeZoneSheetComponent);
  }

  protected openAvailability(): void {
    this.openSheet(AvailabilitySheetComponent);
  }

  protected openStatus(): void {
    this.openSheet(StatusSheetComponent, { autoFocus: '[data-autofocus]' });
  }

  protected changePicture(row: HTMLElement): void {
    if (!this.profile()?.avatarMxc) {
      this.choosePicture();
      return;
    }
    const text = this.text();
    this.openSurface = this.surfaces.openActions(
      {
        header: text('settings.profile.pictureTitle'),
        buttons: [
          {
            text: text('settings.profile.choosePicture'),
            icon: 'image',
            testId: 'picture-choose',
            handler: () => this.choosePicture(),
          },
          {
            text: text('settings.profile.removePicture'),
            icon: 'trash-2',
            variant: 'danger',
            testId: 'picture-remove',
            handler: () => this.picture.remove(),
          },
          { text: this.common('components.cancel'), role: 'cancel' },
        ],
      },
      { anchor: row },
    );
  }

  protected onPicturePicked(input: HTMLInputElement): void {
    const file = input.files?.[0];
    input.value = ''; // the same file can be picked again
    if (file) {
      this.picture.upload(file);
    }
  }

  protected copyUserId(userId: string): void {
    const text = this.text();
    copyText(
      userId,
      {
        copied: text('settings.profile.userIdCopied'),
        failed: text('settings.profile.userIdCopyFailed'),
      },
      this.toast,
    );
  }

  private load() {
    this.timeZone.load();
    return runWithBusy(this.identity.load(), {
      busy: this.loading,
      error: this.error,
      destroyRef: this.destroyRef,
      formatError: (error) => errorText(error, this.text()),
    }).subscribe();
  }

  private choosePicture(): void {
    this.pictureInput().nativeElement.click();
  }

  private openSheet(
    sheet: Type<object>,
    options: TrnSurfaceOptions = {},
  ): void {
    this.openSurface = this.surfaces.open(sheet, {
      ...options,
      injector: this.injector,
    });
  }
}
