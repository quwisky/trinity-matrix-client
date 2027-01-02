import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnInsetNote } from '@trinity/components/overlay';
import { AppSettingsService } from '@trinity/platform-native';
import { HostLifecycleService } from '@trinity/runtime/host';
import { EMPTY, catchError, filter, map, of, startWith, switchMap } from 'rxjs';

/**
 * Below the Notification text choices on a phone: "Hide on the lock screen" follows the
 * phone's own setting, so this says when that setting shows previews, and links to it.
 */
@Component({
  selector: 'trn-app-lock-notification-notes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app-lock-notification-notes.component.html',
  host: { class: 'block' },
  providers: [provideTranslocoScope('settings')],
  imports: [TranslocoDirective, TrnButton, TrnInsetNote],
})
export class AppLockNotificationNotesComponent {
  private readonly appSettings = inject(AppSettingsService);
  private readonly lifecycle = inject(HostLifecycleService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canOpenSettings = this.appSettings.available;
  /**
   * iOS shows previews on the lock screen (Show Previews: Always), where nothing can hide
   * them there. Read again whenever the app comes back, as the link leads to that setting.
   */
  protected readonly previewsShown = toSignal(
    this.appSettings.available
      ? this.lifecycle.events.pipe(
          // A lifecycle that fails still leaves the first read.
          catchError(() => EMPTY),
          filter((event) => event.kind === 'active'),
          startWith(null),
          switchMap(() => this.appSettings.previewSetting()),
          map((setting) => setting === 'always'),
        )
      : of(false),
    { initialValue: false },
  );

  protected openSettings(): void {
    this.appSettings
      .openNotificationSettings()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }
}
