import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import {
  provideTranslocoScope,
  TranslocoDirective,
  TranslocoPipe,
} from '@jsverse/transloco';
import { SidePanelComponent } from '../side-panel/side-panel.component';
import { SidePanelEmptyComponent } from '../side-panel/side-panel-empty.component';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DateTimeFormatService } from '@trinity/platform-native';
import { TrnButton } from '@trinity/components/controls';
import { TrnTooltip } from '@trinity/components/generic-content';
import {
  TrnToastService,
  releaseInputTargetOnDestroy,
} from '@trinity/components/overlay';
import { ConversationRuntime } from '@trinity/data-access/timeline';
import { initialOf } from '@trinity/util/matrix';
import { AvatarComponent } from '@trinity/components/generic-content';
import { TrnIconComponent } from '@trinity/components/foundations';
import type { MatrixLinkClick } from '../matrix-link/matrix-link.directive';
import { MessageContextComponent } from '../message-context/message-context.component';
import { UnencryptedMarkComponent } from '../shared/unencrypted-mark/unencrypted-mark.component';

/**
 * Pinned-messages panel: every `m.room.pinned_events` entry for the active room, in pin
 * order, each row showing the sender, a short preview and the pin timestamp. Reads the live
 * pinned-message projection from Conversation Runtime, so it reacts to remote pins/unpins.
 *
 * Presentational, like {@link ThreadsListComponent}: it owns no panel state. A row tap emits
 * {@link selected} (the event id, for the host to jump to) and the close button emits
 * {@link dismissed}. Each row's inline Unpin (gated to users who may edit pinned events)
 * acts in place and announces nothing, so the panel stays open.
 */
@Component({
  selector: 'trn-pinned-messages-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('timeline')],
  imports: [
    TranslocoDirective,
    TranslocoPipe,
    MessageContextComponent,
    UnencryptedMarkComponent,
    SidePanelComponent,
    SidePanelEmptyComponent,
    AvatarComponent,
    TrnIconComponent,
    TrnButton,
    TrnTooltip,
  ],
  templateUrl: './pinned-messages-panel.component.html',
  styleUrl: './pinned-messages-panel.component.scss',
})
export class PinnedMessagesPanelComponent {
  /** Timestamps go through the app-wide format preference, never a DatePipe. */
  readonly fmt = inject(DateTimeFormatService);

  private readonly pins = inject(ConversationRuntime).pins;
  private readonly toast = inject(TrnToastService);
  private readonly translate = injectRoomsTranslate();
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private jumpedFrom: HTMLElement | null = null;

  readonly pinned = this.pins.messages;
  protected readonly initialOf = initialOf;
  /** Every pin is still being fetched, so there is nothing yet to show in its place. */
  protected readonly loading = computed(() => {
    const pins = this.pinned();
    return pins.length > 0 && pins.every((pin) => pin.status === 'loading');
  });
  readonly canPin = this.pins.canMutate;

  readonly roomId = input.required<string>();
  /** A picked pin the timeline cannot reach, shown in context; the list stays mounted, hidden, underneath. */
  readonly farTarget = input<string | null>(null);
  /** The user picked a pinned message: its event id, for the host to jump to. */
  readonly selected = output<string>();
  readonly farTargetClosed = output<void>();
  readonly matrixLink = output<MatrixLinkClick>();
  /** The user closed the panel without picking a pinned message. */
  readonly dismissed = output<void>();

  constructor() {
    // Reopening the panel retries pins whose fetch failed.
    this.pins.retryFailed();
    // Closed or replaced after a press or key inside it, the panel would otherwise stay in
    // memory, detached, as the CDK's last input target until the next one.
    releaseInputTargetOnDestroy();
  }

  /** Fetch the pins that failed to load again. */
  retry(): void {
    this.pins.retryFailed();
  }

  jumpTo(eventId: string, from: HTMLElement): void {
    this.jumpedFrom = from;
    this.selected.emit(eventId);
  }

  protected closeContext(): void {
    this.farTargetClosed.emit();
    const from = this.jumpedFrom;
    afterNextRender(() => from?.focus(), { injector: this.injector });
  }

  /** Unpin a message in place; the live projection drops the row on success. */
  unpin(eventId: string): void {
    this.pins
      .unpin(eventId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (outcome) => {
          if (outcome.kind === 'rejected') {
            this.showFailure();
          }
        },
        error: () => this.showFailure(),
      });
  }

  private showFailure(): void {
    this.toast.show(this.translate('timeline.pinned.unpinFailed'), {
      duration: 4000,
      variant: 'danger',
    });
  }

  close(): void {
    this.dismissed.emit();
  }
}
