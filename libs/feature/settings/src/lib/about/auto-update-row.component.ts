import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnSwitchComponent } from '@trinity/components/controls';
import { TrnSettingsRowComponent } from '@trinity/components/overlay';
import { getTrinityDesktopBridge } from '@trinity/platform-native';
import { SaveFailureComponent } from '../appearance/save-failure/save-failure.component';

/**
 * Desktop-only "Download updates automatically" switch. The host stores it; the row shows
 * only on installs that update themselves, so it never offers a choice with no effect.
 */
@Component({
  selector: 'trn-auto-update-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './auto-update-row.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    SaveFailureComponent,
    TrnSwitchComponent,
    TrnSettingsRowComponent,
  ],
})
export class AutoUpdateRowComponent {
  private readonly autoUpdate =
    getTrinityDesktopBridge()?.capabilities.autoUpdate;
  private saving = false;

  /** `null` until the host answers, and for good where the install never updates itself. */
  protected readonly enabled = signal<boolean | null>(null);
  protected readonly failed = signal(false);

  constructor() {
    let destroyed = false;
    inject(DestroyRef).onDestroy(() => (destroyed = true));
    this.autoUpdate
      ?.get()
      .then(
        (state) =>
          !destroyed && state.available && this.enabled.set(state.enabled),
      )
      // An unanswerable host leaves the setting hidden rather than guessing.
      .catch(() => undefined);
  }

  protected async onChange(value: boolean): Promise<void> {
    if (!this.autoUpdate || this.saving) return;
    this.saving = true;
    this.failed.set(false);
    this.enabled.set(value);
    let completed = false;
    try {
      completed = (await this.autoUpdate.set(value)).kind === 'completed';
    } catch {
      completed = false;
    }
    this.saving = false;
    if (!completed) {
      this.enabled.set(!value);
      this.failed.set(true);
    }
  }
}
