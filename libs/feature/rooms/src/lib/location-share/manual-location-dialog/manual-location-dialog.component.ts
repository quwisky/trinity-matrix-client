import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { parseLocationInput, errorText } from '@trinity/util/matrix';
import { GeolocationService, type GeoPoint } from '@trinity/platform-native';
import { TrnButton } from '@trinity/components/controls';
import { TrnInput } from '@trinity/components/controls';
import { TrnLabel } from '@trinity/components/controls';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import { TrnIconComponent } from '@trinity/components/foundations';
import { injectRoomsTranslate } from '../../shared/rooms-translator';

/**
 * Desktop location picker: paste a map link or type `lat, lng`. Closes with the
 * resolved {@link GeoPoint} on share, or `null` when cancelled. Presented by
 * {@link LocationShareService} on the desktop shell, where Chromium's
 * `navigator.geolocation` can't resolve without an embedded Google API key. When the
 * shell exposes it, an opt-in button fills the field from an approximate (IP-based)
 * estimate — never invoked automatically. Sends nothing itself.
 */
@Component({
  selector: 'trn-manual-location-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('composer')],
  imports: [
    TranslocoDirective,
    TrnIconComponent,
    TrnButton,
    TrnInput,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
    TrnLabel,
    TrnSpinnerComponent,
  ],
  templateUrl: './manual-location-dialog.component.html',
})
export class ManualLocationDialogComponent {
  private readonly dialogRef =
    inject<TrnDialogRef<GeoPoint | null>>(TrnDialogRef);
  private readonly geo = inject(GeolocationService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = injectRoomsTranslate();
  private readonly destroyRef = inject(DestroyRef);

  readonly value = signal('');
  readonly coords = computed(() => parseLocationInput(this.value()));
  /** Whether the desktop shell can estimate an approximate location (gates the button). */
  readonly canLocate = this.geo.supportsApproximate();
  readonly locating = signal(false);
  /** Polite screen-reader announcement for the non-user-initiated approximate fill. */
  readonly status = signal('');

  onInput(event: Event): void {
    this.value.set((event.target as HTMLInputElement).value);
  }

  useApproximate(): void {
    if (this.locating()) {
      return;
    }
    this.locating.set(true);
    this.geo
      .approximateFromDesktop()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ lat, lng }) => {
          this.value.set(`${lat}, ${lng}`);
          this.locating.set(false);
          this.status.set(
            this.translate('composer.location.approximateSet', { lat, lng }),
          );
        },
        error: (err: unknown) => {
          this.locating.set(false);
          this.toast.show(
            err instanceof Error
              ? errorText(err, this.translate)
              : this.translate('composer.location.estimateFailed'),
            { duration: 4000, variant: 'danger' },
          );
        },
      });
  }

  share(): void {
    const point = this.coords();
    if (point) {
      this.dialogRef.close(point);
    }
  }

  cancel(): void {
    this.dialogRef.close(null);
  }
}
