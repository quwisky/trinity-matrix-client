import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnSwitchComponent } from '@trinity/components/controls';
import { FeatureFlagsService } from '@trinity/platform-native';
import { filter, take } from 'rxjs';
import {
  TrnAlertService,
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
} from '@trinity/components/overlay';
import { settingsTranslator } from '../shared/settings-translator';

/** Experimental settings sub-page: opt-in feature flags. */
@Component({
  selector: 'trn-experimental-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './experimental-settings.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnSettingsRowComponent,
    TrnSettingsGroupComponent,
    TrnSwitchComponent,
  ],
})
export class ExperimentalSettingsComponent {
  private readonly alert = inject(TrnAlertService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();

  readonly flags = inject(FeatureFlagsService);

  /** Asks first; the switch snaps back by itself if the change is cancelled. */
  toggleSlidingSync(on: boolean): void {
    const text = this.translate();
    const key = on ? 'turnOn' : 'turnOff';
    this.alert
      .confirm$({
        header: text(`settings.experimental.slidingSync.${key}.header`),
        message: text(`settings.experimental.slidingSync.${key}.message`),
        confirmText: text(`settings.experimental.slidingSync.${key}.confirm`),
        variant: 'neutral',
      })
      .pipe(take(1), filter(Boolean), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.flags.setSlidingSync(on));
  }
}
