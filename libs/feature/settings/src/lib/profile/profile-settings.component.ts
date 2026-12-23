import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton, TrnIconButton } from '@trinity/components/controls';
import { TrnTooltip } from '@trinity/components/generic-content';
import { TrnInput } from '@trinity/components/controls';
import { runWithBusy } from '@trinity/util/ui';
import { AvatarComponent } from '@trinity/components/generic-content';
import { IdentityService } from '@trinity/data-access/identity';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
} from '@trinity/components/overlay';
import { TrackFileChooserDirective } from '@trinity/platform-native';
import { settingsTranslator } from '../shared/settings-translator';
import { errorText } from '@trinity/util/matrix';
import { ProfileTimeZoneComponent } from './profile-time-zone.component';

/** Profile settings sub-page: avatar (with a corner change badge) + display name. */
@Component({
  selector: 'trn-profile-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile-settings.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrackFileChooserDirective,
    TrnSettingsRowComponent,
    TrnSettingsGroupComponent,
    AvatarComponent,
    TrnIconComponent,
    TrnIconButton,
    TrnButton,
    TrnTooltip,
    TrnInput,
    ProfileTimeZoneComponent,
  ],
})
export class ProfileSettingsComponent {
  private readonly profileSvc = inject(IdentityService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();

  readonly profile = this.profileSvc.profile;
  readonly nameDraft = signal('');
  readonly loading = signal(false);
  readonly savingName = signal(false);
  readonly savingAvatar = signal(false);
  readonly error = signal<string | null>(null);

  /** Whether the draft name differs from the saved one (enables Save). */
  readonly nameDirty = computed(
    () => this.nameDraft().trim() !== (this.profile()?.displayName ?? ''),
  );

  /** Fallback-avatar initial from the display name (or user id when unnamed). */
  readonly initial = computed(() => {
    const p = this.profile();
    const name = (p?.displayName || p?.userId || '').replace(/^[@#!]+/, '');
    return name.charAt(0).toUpperCase() || '?';
  });

  private readonly avatarInput =
    viewChild<ElementRef<HTMLInputElement>>('avatarInput');

  constructor() {
    // Load the profile on open; seed the editable name from the result.
    runWithBusy(this.profileSvc.load(), {
      busy: this.loading,
      error: this.error,
      destroyRef: this.destroyRef,
      formatError: (error) => errorText(error, this.translate()),
    }).subscribe((profile) => this.nameDraft.set(profile.displayName));
  }

  onNameInput(event: Event): void {
    this.nameDraft.set((event.target as HTMLInputElement).value);
  }

  saveName(): void {
    runWithBusy(this.profileSvc.setDisplayName(this.nameDraft()), {
      busy: this.savingName,
      error: this.error,
      destroyRef: this.destroyRef,
      formatError: (error) => errorText(error, this.translate()),
    }).subscribe();
  }

  /** Open the hidden file input to choose a new avatar. */
  pickAvatar(): void {
    this.avatarInput()?.nativeElement.click();
  }

  onAvatarPicked(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-picking the same file
    if (!file) {
      return;
    }
    // accept="image/*" is only a picker hint — validate before uploading.
    if (!file.type.startsWith('image/')) {
      this.error.set(this.translate()('settings.profile.notImage'));
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      this.error.set(this.translate()('settings.profile.tooLarge'));
      return;
    }
    runWithBusy(this.profileSvc.setAvatar(file), {
      busy: this.savingAvatar,
      error: this.error,
      destroyRef: this.destroyRef,
      formatError: (error) => errorText(error, this.translate()),
    }).subscribe();
  }
}

/** Reject avatar uploads larger than this (before hitting a server 413). */
const MAX_AVATAR_BYTES = 8 * 1024 * 1024;
