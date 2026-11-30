import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { TrnButton } from '@trinity/components/controls';
import {
  ConversationRuntime,
  type ContextOutcome,
} from '@trinity/data-access/timeline';
import { DateTimeFormatService } from '@trinity/platform-native';
import {
  EMPTY,
  Subject,
  catchError,
  finalize,
  map,
  merge,
  of,
  switchMap,
} from 'rxjs';
import type { MatrixLinkClick } from '../matrix-link/matrix-link.directive';
import {
  MESSAGE_LIST_COMMANDS,
  type MessageListCommands,
} from '../message-list/message-list-commands';
import { MessageListComponent } from '../message-list/message-list.component';
import { SidePanelEmptyComponent } from '../side-panel/side-panel-empty.component';
import { SidePanelComponent } from '../side-panel/side-panel.component';

type ContextFailure = Exclude<ContextOutcome['kind'], 'opened'>;

const FAILURE_COPY: Record<ContextFailure, string> = {
  'not-found': 'This message is no longer available.',
  forbidden: "You can't read this part of the room.",
  unreadable: "This message can't be shown on this device.",
  failed: 'Could not load this message.',
};

/** Nothing here is edited or replied to, whatever the room's composer holds. */
const NO_COMMANDS: MessageListCommands = {
  editingId: signal(null).asReadonly(),
  replyingToId: signal(null).asReadonly(),
  sending: signal(false).asReadonly(),
  beginEdit: () => undefined,
  beginReply: () => undefined,
  cancelEdit: () => undefined,
  cancelReply: () => undefined,
};

/** One message with the messages around it, read-only, from the conversation's context window. */
@Component({
  selector: 'trn-message-context',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    SidePanelComponent,
    SidePanelEmptyComponent,
    MessageListComponent,
    TrnButton,
  ],
  providers: [{ provide: MESSAGE_LIST_COMMANDS, useValue: NO_COMMANDS }],
  templateUrl: './message-context.component.html',
  styleUrl: './message-context.component.scss',
})
export class MessageContextComponent {
  private readonly context = inject(ConversationRuntime).context;
  private readonly fmt = inject(DateTimeFormatService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly retries = new Subject<void>();
  /** Null while the window opens. */
  private readonly outcome = signal<ContextOutcome['kind'] | null>(null);
  private readonly paging = signal<'older' | 'newer' | null>(null);

  readonly roomId = input.required<string>();
  readonly eventId = input.required<string>();
  readonly back = output<void>();
  readonly openInRoom = output<string>();
  readonly matrixLink = output<MatrixLinkClick>();

  protected readonly opening = computed(() => this.outcome() === null);
  protected readonly opened = computed(() => this.outcome() === 'opened');
  protected readonly failure = computed(() => {
    const outcome = this.outcome();
    return outcome && outcome !== 'opened' ? outcome : null;
  });
  protected readonly failureCopy = FAILURE_COPY;
  protected readonly messages = this.context.messages;
  protected readonly canLoadOlder = this.context.canLoadOlder;
  protected readonly canLoadNewer = this.context.canLoadNewer;
  protected readonly loadingOlder = computed(() => this.paging() === 'older');
  protected readonly loadingNewer = computed(() => this.paging() === 'newer');
  protected readonly oldestId = computed(() => this.messages()[0]?.id ?? null);
  protected readonly date = computed(() => {
    const id = this.context.targetId();
    const target = this.messages().find((message) => message.id === id);
    return target ? this.fmt.dateOnly(target.timestamp) : '';
  });

  constructor() {
    merge(
      toObservable(this.eventId),
      this.retries.pipe(map(() => this.eventId())),
    )
      .pipe(
        switchMap((eventId) => {
          this.outcome.set(null);
          return this.context
            .open(eventId)
            .pipe(catchError(() => of({ kind: 'failed' } as const)));
        }),
        takeUntilDestroyed(),
      )
      .subscribe(({ kind }) => this.outcome.set(kind));
    this.destroyRef.onDestroy(() => this.context.close());
  }

  retry(): void {
    this.retries.next();
  }

  goBack(): void {
    this.context.close();
    this.back.emit();
  }

  loadOlder(): void {
    this.page('older');
  }

  loadNewer(): void {
    this.page('newer');
  }

  private page(direction: 'older' | 'newer'): void {
    if (this.paging()) return;
    this.paging.set(direction);
    (direction === 'older'
      ? this.context.loadOlder()
      : this.context.loadNewer()
    )
      .pipe(
        // The window stays as it was; paging again retries.
        catchError(() => EMPTY),
        finalize(() => this.paging.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }
}
