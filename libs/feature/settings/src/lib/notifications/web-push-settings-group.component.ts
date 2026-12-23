import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnSwitchComponent } from '@trinity/components/controls';
import {
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import { WebPushService } from '@trinity/data-access/notifications';
import { finalize } from 'rxjs';
import { settingsTranslator } from '../shared/settings-translator';

/**
 * Web Push for the installed web app, for this browser only. Renders nothing where the
 * build has no VAPID key or the host cannot use Web Push; in an iOS browser tab it explains
 * that the app has to be on the Home Screen.
 */
@Component({
  selector: 'trn-web-push-settings-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './web-push-settings-group.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnSettingsGroupComponent,
    TrnSettingsRowComponent,
    TrnSwitchComponent,
  ],
})
export class WebPushSettingsGroupComponent {
  private readonly webPush = inject(WebPushService);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();
  /** The value being written, shown until the write settles. */
  private readonly pending = signal<boolean | null>(null);

  protected readonly availability = this.webPush.availability;
  protected readonly busy = computed(() => this.pending() !== null);
  protected readonly checked = computed(
    () => this.pending() ?? this.webPush.state() === 'on',
  );
  protected readonly denied = computed(() => this.webPush.state() === 'denied');

  protected toggle(on: boolean): void {
    if (this.busy()) return;
    this.pending.set(on);
    (on ? this.webPush.enable() : this.webPush.disable())
      .pipe(
        finalize(() => this.pending.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        error: () =>
          this.toast.show(
            this.translate()('settings.notifications.updateFailed'),
            { duration: 4000, variant: 'danger' },
          ),
      });
  }
}
