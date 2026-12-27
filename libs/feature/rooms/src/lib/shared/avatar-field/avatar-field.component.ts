import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnTooltip } from '@trinity/components/generic-content';
import { TrnToastService } from '@trinity/components/overlay';
import { UnsupportedPhotoError } from '@trinity/data-access/media';
import { RoomSettingsService } from '@trinity/data-access/room-administration';
import {
  AvatarComponent,
  type AvatarShape,
} from '@trinity/components/generic-content';
import { TrackFileChooserDirective } from '@trinity/platform-native';
import { errorText } from '@trinity/util/matrix';
import type { Observable } from 'rxjs';
import { roomsTranslator } from '../rooms-translator';

/**
 * Matrix caps an avatar at the homeserver's upload limit; 8 MB is the common Synapse default and is
 * well past what an avatar needs. Checked here so the message names the actual problem.
 */
const MAX_AVATAR_BYTES = 8 * 1024 * 1024;

/**
 * The avatar row of a settings dialog: the current image, a "Change photo" button, and the upload.
 *
 * Uploads on pick rather than on Save, unlike the other fields: the user has already decided in the
 * native file dialog, and holding the bytes to batch them with a name change buys nothing.
 *
 * Shared by the room and space dialogs, which differ only in wording (`noun`); `testid` keeps each
 * dialog's own selector.
 */
@Component({
  selector: 'trn-avatar-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    TrackFileChooserDirective,
    AvatarComponent,
    TrnButton,
    TrnActionAvailability,
    TrnTooltip,
  ],
  templateUrl: './avatar-field.component.html',
  styleUrl: './avatar-field.component.scss',
})
export class AvatarFieldComponent {
  private readonly settings = inject(RoomSettingsService);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = roomsTranslator('roomSettings');

  /** The room or space whose avatar this writes. */
  readonly roomId = input.required<string>();
  /** When present, pins the upload and state write to this exact Account. */
  readonly accountId = input<string | null>(null);
  readonly name = input('');
  readonly avatarMxc = input<string | null>(null);
  readonly initial = input('');
  /** Room/space settings default to place geometry; callers may override explicitly. */
  readonly shape = input<AvatarShape>('place');
  /** False hides the button entirely — the image still shows. */
  readonly editable = input(false);
  /** How the surface names itself in a toast: "room", "space" or "profile". */
  readonly noun = input('room');
  /** The opening dialog's own testid for the button, so each stays independently drivable. */
  readonly testid = input('avatar-field');
  /** True while the caller runs a write this upload must not overlap. */
  readonly busy = input(false);
  /** Replaces the room-avatar write, for a picture that is not the room's own. */
  readonly upload = input<((file: File) => Observable<unknown>) | null>(null);

  protected readonly savingAvatar = signal(false);
  protected readonly avatarFeedback = signal<{
    readonly tone: 'pending' | 'success' | 'danger';
    readonly message: string;
  } | null>(null);
  protected readonly unavailableReason = computed(() =>
    this.translate()('roomSettings.avatar.roleCannotChange', {
      kind: this.kind(),
    }),
  );
  private readonly avatarInput =
    viewChild<ElementRef<HTMLInputElement>>('avatarInput');

  /** Open the hidden file input to choose a new photo. */
  pickAvatar(): void {
    if (!this.editable()) {
      return;
    }
    this.avatarInput()?.nativeElement.click();
  }

  /** Validate + upload the picked image; toast the outcome. */
  onAvatarPicked(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-picking the same file
    if (!file) {
      return;
    }
    // accept="image/*" is only a picker hint — validate before uploading.
    if (!file.type.startsWith('image/')) {
      this.showError(this.translate()('roomSettings.avatar.notImage'));
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      this.showError(this.translate()('roomSettings.avatar.tooLarge'));
      return;
    }
    this.savingAvatar.set(true);
    this.avatarFeedback.set({
      tone: 'pending',
      message: this.translate()('roomSettings.avatar.uploadingPhoto', {
        kind: this.kind(),
      }),
    });
    const accountId = this.accountId();
    const upload =
      this.upload() ??
      ((picked: File) =>
        this.settings.setAvatar(
          accountId ? { accountId, roomId: this.roomId() } : this.roomId(),
          picked,
        ));
    upload(file)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.savingAvatar.set(false);
          const message = this.translate()('roomSettings.avatar.updated', {
            kind: this.kind(),
          });
          this.avatarFeedback.set({ tone: 'success', message });
          this.toast.show(message, {
            duration: 3000,
            variant: 'success',
          });
        },
        error: (error: unknown) => {
          this.savingAvatar.set(false);
          const message =
            error instanceof UnsupportedPhotoError
              ? errorText(error, this.translate())
              : this.translate()('roomSettings.avatar.updateFailed', {
                  kind: this.kind(),
                });
          this.avatarFeedback.set({ tone: 'danger', message });
          this.showError(message);
        },
      });
  }

  private kind(): string {
    return this.noun().toLowerCase();
  }

  private showError(message: string): void {
    this.avatarFeedback.set({ tone: 'danger', message });
    this.toast.show(message, { duration: 4000, variant: 'danger' });
  }
}
