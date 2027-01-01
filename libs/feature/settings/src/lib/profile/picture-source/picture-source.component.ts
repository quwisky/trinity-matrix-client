import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  output,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TrnToastService } from '@trinity/components/overlay';
import { IdentityService } from '@trinity/data-access/identity';
import {
  CapturePermissionDeniedError,
  MediaPickerService,
  NoCameraError,
  PrivacySettingsService,
  TrackFileChooserDirective,
  captureModeFor,
  isMobileOs,
} from '@trinity/platform-native';
import { finalize } from 'rxjs';
import { settingsTranslator } from '../../shared/settings-translator';

export interface PickedPicture {
  readonly file: File;
  readonly from: 'file' | 'camera';
}

/**
 * Gets a picture from the file chooser or the camera. A picture or a camera failure that
 * arrives after the active account changed is dropped. Call both methods straight from a
 * press: a browser opens a file input only from a user gesture.
 */
@Component({
  selector: 'trn-picture-source',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './picture-source.component.html',
  imports: [TrackFileChooserDirective],
})
export class PictureSourceComponent {
  private readonly identity = inject(IdentityService);
  private readonly picker = inject(MediaPickerService);
  private readonly privacy = inject(PrivacySettingsService);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();
  private readonly fileInput =
    viewChild.required<ElementRef<HTMLInputElement>>('fileInput');
  private readonly cameraInput =
    viewChild.required<ElementRef<HTMLInputElement>>('cameraInput');
  private readonly captureMode = captureModeFor(
    this.picker.captureSupported,
    isMobileOs(),
  );
  /** Whose picture is being picked in a file input. */
  private pickingAccountId: string | null = null;
  private capturing = false;

  /** False on computers, which offer only the file chooser. */
  readonly canTakePhoto = this.captureMode !== 'none';
  readonly picked = output<PickedPicture>();

  choose(): void {
    this.openInput(this.fileInput());
  }

  takePhoto(): void {
    if (this.captureMode === 'web') {
      this.openInput(this.cameraInput());
    } else if (this.captureMode === 'native' && !this.capturing) {
      this.capture();
    }
  }

  protected onPicked(
    input: HTMLInputElement,
    from: PickedPicture['from'],
  ): void {
    const file = input.files?.[0];
    input.value = ''; // the same file can be picked again
    if (file) {
      this.emit({ file, from }, this.pickingAccountId);
    }
  }

  private openInput(input: ElementRef<HTMLInputElement>): void {
    this.pickingAccountId = this.identity.activeUserId();
    input.nativeElement.click();
  }

  private capture(): void {
    const accountId = this.identity.activeUserId();
    this.capturing = true;
    this.picker
      .capturePhoto({
        saveToGallery: this.privacy.saveCapturesToGallery(),
        front: true,
      })
      .pipe(
        finalize(() => (this.capturing = false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (captured) => {
          if (captured) {
            this.emit({ file: captured.file, from: 'camera' }, accountId);
          }
        },
        error: (error: unknown) => this.report(error, accountId),
      });
  }

  private emit(picture: PickedPicture, accountId: string | null): void {
    if (accountId === this.identity.activeUserId()) {
      this.picked.emit(picture);
    }
  }

  private report(error: unknown, accountId: string | null): void {
    if (accountId === this.identity.activeUserId()) {
      this.toast.show(this.translate()(failureKey(error)), {
        duration: 4000,
        variant: 'danger',
      });
    }
  }
}

function failureKey(error: unknown): string {
  if (error instanceof CapturePermissionDeniedError) {
    return error.permission === 'camera'
      ? 'settings.profile.cameraDenied'
      : 'settings.profile.photosDenied';
  }
  return error instanceof NoCameraError
    ? 'settings.profile.noCamera'
    : 'settings.profile.photoFailed';
}
