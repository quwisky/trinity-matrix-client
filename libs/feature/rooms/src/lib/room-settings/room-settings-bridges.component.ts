import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import type { RoomBridge } from '@trinity/data-access/room-administration';
import { ExternalBrowserService } from '@trinity/platform-native';
import { injectRoomsTranslate } from '../shared/rooms-translator';

/**
 * The bridges one Room's state names, read-only. Every name comes from a state event any
 * permitted member can write, so it is shown as plain text beside the event's sender.
 */
@Component({
  selector: 'trn-room-settings-bridges',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    TrnSettingsGroupComponent,
    TrnSettingsRowComponent,
  ],
  templateUrl: './room-settings-bridges.component.html',
  host: { class: 'block min-w-0' },
})
export class RoomSettingsBridgesComponent {
  private readonly externalBrowser = inject(ExternalBrowserService);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = injectRoomsTranslate();

  readonly bridges = input.required<readonly RoomBridge[]>();

  /** "IRC · Libera Chat", or whichever of the two the bridge names; null when neither. */
  networkOf(bridge: RoomBridge): string | null {
    const names = [bridge.protocol, bridge.network].filter(
      (name) => name !== null,
    );
    return names.length > 0 ? names.join(' · ') : null;
  }

  /** Keep link affordances while routing an intentional tap through platform browser UI. */
  openChannel(event: Event, url: string): void {
    event.preventDefault();
    this.externalBrowser
      .open(url)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((opened) => {
        if (!opened) {
          this.toast.show(
            this.translate('roomSettings.bridges.browserFailed'),
            { duration: 4000, variant: 'danger' },
          );
        }
      });
  }
}
