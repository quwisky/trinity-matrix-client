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
  TrnToastService,
} from '@trinity/components/overlay';
import type {
  RoomBridge,
  RoomBridges,
} from '@trinity/data-access/room-administration';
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
  imports: [TranslocoDirective, TrnSettingsGroupComponent],
  templateUrl: './room-settings-bridges.component.html',
  host: { class: 'block min-w-0' },
})
export class RoomSettingsBridgesComponent {
  private readonly externalBrowser = inject(ExternalBrowserService);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = injectRoomsTranslate();

  /** A term beside its details from 40rem up, as in Advanced; stacked below that. */
  protected readonly rowClass =
    'grid min-w-0 grid-cols-1 items-center gap-x-4 gap-y-1 border-b border-[var(--trinity-border-subtle)] py-4 sm:grid-cols-[minmax(0,1fr)_auto]';
  protected readonly termClass =
    'font-semibold text-[var(--trinity-text-bright)]';
  protected readonly detailsClass =
    'm-0 flex min-w-0 flex-col gap-1 sm:items-end sm:text-end';
  protected readonly valueClass =
    '[overflow-wrap:anywhere] text-[var(--trinity-text)] select-text';
  protected readonly warningClass = 'text-sm text-[var(--trinity-warning)]';

  readonly bridges = input.required<RoomBridges>();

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
