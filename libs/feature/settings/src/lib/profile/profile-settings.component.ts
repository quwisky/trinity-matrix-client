import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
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
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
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
  type ActionSheetButton,
  type TrnDialogRef,
  type TrnSurfaceOptions,
  copyText,
} from '@trinity/components/overlay';
import {
  IdentityPresenceService,
  IdentityService,
} from '@trinity/data-access/identity';
import { commonTranslator } from '@trinity/runtime/i18n';
import { errorText, type PresenceState } from '@trinity/util/matrix';
import { runWithBusy } from '@trinity/util/ui';
import { ChoiceSheetComponent } from '../shared/choice-sheet/choice-sheet.component';
import { RowTextComponent } from '../shared/row-text.component';
import { settingsTranslator } from '../shared/settings-translator';
import { NameSheetComponent } from './name-sheet/name-sheet.component';
import { OwnPresenceEditor } from './own-presence-editor';
import { PictureEditorComponent } from './picture-editor/picture-editor.component';
import {
  PictureSourceComponent,
  type PickedPicture,
} from './picture-source/picture-source.component';
import { PRESENCE_CHOICES, availabilityChoices } from './presence-choices';
import { ProfileCardComponent } from './profile-card/profile-card.component';
import { ProfilePictureActions } from './profile-picture-actions';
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
    ProfilePictureActions,
  ],
  imports: [
    NgTemplateOutlet,
    PictureSourceComponent,
    ProfileCardComponent,
    RowTextComponent,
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
  private readonly pictureSource = viewChild.required(PictureSourceComponent);
  /** The sheet, picture menu or picture editor opened last; closing it again does nothing. */
  private openSurface: { close(): void } | null = null;

  protected readonly text = settingsTranslator();
  protected readonly userId = computed(
    () => this.identity.activeUserId() ?? '',
  );
  protected readonly profile = this.identity.profile;
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly picture = inject(ProfilePictureActions);
  protected readonly presence = inject(OwnPresenceEditor);
  protected readonly presenceFailed = inject(IdentityPresenceService)
    .presenceFailed;
  protected readonly differingDeviceZone = this.timeZone.differingDeviceZone;
  protected readonly timeZoneView = this.timeZone.view;
  protected readonly timeZoneLoading = this.timeZone.loading;
  protected readonly sharedZone = computed(() => {
    const view = this.timeZoneView();
    return view.kind === 'loaded' ? view.timeZone : null;
  });

  /** The value of a row is empty until it is known. */
  protected readonly nameValue = computed(() => {
    const profile = this.profile();
    return profile
      ? profile.displayName || this.text()('settings.profile.notSet')
      : '';
  });
  protected readonly timeZoneValue = computed(() => {
    const text = this.text();
    const view = this.timeZoneView();
    if (view.kind === 'hidden') {
      return '';
    }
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

  protected openName(): void {
    this.openSheet(NameSheetComponent, {
      inputs: { name: this.profile()?.displayName ?? '' },
      autoFocus: '[data-autofocus]',
    });
  }

  protected openTimeZone(): void {
    this.openSheet(TimeZoneSheetComponent);
  }

  protected openAvailability(): void {
    const text = this.text();
    this.openSheet<PresenceState>(ChoiceSheetComponent, {
      inputs: {
        title: text('settings.presence.availability'),
        choices: availabilityChoices(text),
        current: this.presence.selectedState(),
      },
    })
      .closed.pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((state) => {
        if (state && state !== this.presence.selectedState()) {
          this.presence.choose(state);
        }
      });
  }

  protected openStatus(): void {
    this.openSheet(StatusSheetComponent, { autoFocus: '[data-autofocus]' });
  }

  protected changePicture(button: HTMLElement): void {
    const source = this.pictureSource();
    const hasPicture = Boolean(this.profile()?.avatarMxc);
    if (!hasPicture && !source.canTakePhoto) {
      // Safari doesn't focus a pressed button, and closing the editor returns focus to what had it.
      button.focus();
      source.choose();
      return;
    }
    const text = this.text();
    const buttons: ActionSheetButton[] = [];
    if (source.canTakePhoto) {
      buttons.push({
        text: text('settings.profile.takePhoto'),
        icon: 'camera',
        testId: 'picture-take',
        handler: () => source.takePhoto(),
      });
    }
    buttons.push({
      text: text('settings.profile.choosePicture'),
      icon: 'image',
      testId: 'picture-choose',
      handler: () => source.choose(),
    });
    if (hasPicture) {
      buttons.push({
        text: text('settings.profile.removePicture'),
        icon: 'trash-2',
        variant: 'danger',
        testId: 'picture-remove',
        handler: () => this.picture.remove(),
      });
    }
    buttons.push({ text: this.common('components.cancel'), role: 'cancel' });
    this.openSurface = this.surfaces.openActions(
      { header: text('settings.profile.pictureTitle'), buttons },
      { anchor: button },
    );
  }

  protected openPictureEditor(first: PickedPicture): void {
    // Some browsers leave the page usable behind the file chooser, so a sheet can be open.
    this.openSurface?.close();
    this.openSheet(PictureEditorComponent, {
      kind: this.surfaces.prefersSheet() ? 'fullscreen' : 'auto',
      inputs: { first },
      autoFocus: '[data-autofocus]',
    });
  }

  protected copyUserId(): void {
    const text = this.text();
    copyText(
      this.userId(),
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

  private openSheet<R>(
    sheet: Type<object>,
    options: TrnSurfaceOptions = {},
  ): TrnDialogRef<R> {
    const ref = this.surfaces.open<R>(sheet, {
      ...options,
      injector: this.injector,
    });
    this.openSurface = ref;
    return ref;
  }
}
