import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnInsetNote } from '@trinity/components/overlay';
import { AppLockService } from '@trinity/data-access/app-lock';
import {
  HostCapabilitiesService,
  HostScreenPrivacyService,
} from '@trinity/runtime/host';
import { catchError, of } from 'rxjs';
import { settingsTranslator } from '../../shared/settings-translator';

/** While App lock is on: what else it does on this device, and what this device is missing. */
@Component({
  selector: 'trn-app-lock-notes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app-lock-notes.component.html',
  host: { class: 'block' },
  providers: [provideTranslocoScope('settings')],
  imports: [TranslocoDirective, TrnInsetNote],
})
export class AppLockNotesComponent {
  private readonly appLock = inject(AppLockService);
  private readonly translate = settingsTranslator();
  /** The host's negotiated operations; none until it answers or if it can't. */
  private readonly manifest = toSignal(
    inject(HostCapabilitiesService)
      .manifest()
      .pipe(catchError(() => of(null))),
    { initialValue: null },
  );
  /** What the host's app-switcher cover does; none until it answers or if it can't. */
  private readonly screenPrivacy = toSignal(
    inject(HostScreenPrivacyService)
      .support()
      .pipe(catchError(() => of(null))),
    { initialValue: null },
  );

  protected readonly appName = this.appLock.appName;
  protected readonly pinState = this.appLock.pinState;
  /** What the app-switcher cover does, where the host has one. */
  protected readonly screenPrivacyNote = computed(() => {
    const cover = this.screenPrivacy();
    return this.manifest()?.operations['screen-privacy'].kind === 'supported' &&
      cover?.kind === 'supported'
      ? this.translate()(
          // A cover that also blocks capture says so: people would take it for a fault.
          cover.blocksCapture
            ? 'settings.security.appLock.screenPrivacyBlocksCapture'
            : 'settings.security.appLock.screenPrivacyCover',
          { appName: this.appName },
        )
      : null;
  });
  /** On, with no PIN and no system prompt: nothing here can confirm a change. */
  protected readonly noPinToCheck = computed(
    () => this.pinState() === 'not-set' && !this.appLock.systemAvailable(),
  );
  protected readonly noScreenLock = computed(() => {
    const system = this.appLock.support().system;
    return (
      system.kind === 'unavailable' && system.reason === 'no-device-credential'
    );
  });
}
