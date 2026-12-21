import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { map, of, switchMap, timer } from 'rxjs';
import { WORKSPACE_SYSTEM_STATUS } from '@trinity/application/workspace';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { BannerComponent } from '@trinity/components/generic-content';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { roomsTranslator } from '../shared/rooms-translator';

/** A catch-up shorter than this shows nothing, so a fast start does not flash the banner. */
export const UPDATING_NOTICE_DELAY_MS = 1_000;

/**
 * The rooms shell's one status bar, by priority: a blocking problem (with Details, which opens
 * System status), then a lost sync connection, then a catch-up on its way or messages waiting
 * to send. Renders nothing when nothing blocks, the app is up to date and nothing is waiting.
 */
@Component({
  selector: 'trn-shell-status-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  imports: [TranslocoDirective, TrnButton, TrnIconComponent, BannerComponent],
  templateUrl: './shell-status-bar.component.html',
})
export class ShellStatusBarComponent {
  private readonly matrix = inject(MatrixClientService);
  private readonly translate = roomsTranslator();

  protected readonly systemStatus = inject(WORKSPACE_SYSTEM_STATUS);

  readonly offline = computed(() => this.matrix.connectivity() === 'offline');

  /** Late to appear ({@link UPDATING_NOTICE_DELAY_MS}), gone at once; offline says more. */
  readonly updating = toSignal(
    toObservable(
      computed(() => this.matrix.catchingUp() && !this.offline()),
    ).pipe(
      switchMap((catchingUp) =>
        catchingUp
          ? timer(UPDATING_NOTICE_DELAY_MS).pipe(map(() => true))
          : of(false),
      ),
    ),
    { initialValue: false },
  );

  readonly waitingText = computed(() => {
    const count = this.matrix.waitingCount();
    if (count === 0) return '';
    return this.translate()('rooms.connectivity.waiting', { count });
  });

  readonly blockingMessage = this.systemStatus.blockingMessage;

  /**
   * Offline waits for the next page or room switch on a phone, so it never moves a row being
   * read. Messages waiting mean the person just tried to send, so that shows at once; so does
   * updating, which starts as the app opens or returns, before a row is being read, and a
   * blocking problem.
   */
  readonly shown = this.systemStatus.settleBanner(
    computed(
      () =>
        this.blockingMessage() !== null ||
        this.offline() ||
        this.updating() ||
        this.waitingText() !== '',
    ),
    computed(
      () =>
        this.blockingMessage() !== null ||
        this.updating() ||
        this.waitingText() !== '',
    ),
  );

  readonly liveText = computed(() => {
    const text = this.translate();
    return [
      this.offline() ? text('rooms.connectivity.offline') : '',
      this.updating() ? text('rooms.connectivity.updating') : '',
      this.waitingText(),
    ]
      .filter(Boolean)
      .join(' ');
  });
}
