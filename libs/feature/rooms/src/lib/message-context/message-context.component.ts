import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { TrnButton } from '@trinity/components/controls';
import {
  loadConversationContext,
  type ContextOutcome,
  type ConversationContextController,
} from '@trinity/data-access/timeline';
import { DateTimeFormatService } from '@trinity/platform-native';
import {
  EMPTY,
  Subject,
  catchError,
  finalize,
  from,
  map,
  merge,
  of,
  switchMap,
  type Observable,
} from 'rxjs';
import type { MatrixLinkClick } from '../matrix-link/matrix-link.directive';
import {
  MESSAGE_LIST_COMMANDS,
  type MessageListCommands,
} from '../message-list/message-list-commands';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { MessageListComponent } from '../message-list/message-list.component';
import { roomsTranslator } from '../shared/rooms-translator';
import { SidePanelEmptyComponent } from '../side-panel/side-panel-empty.component';
import { SidePanelComponent } from '../side-panel/side-panel.component';

type ContextFailure = Exclude<ContextOutcome['kind'], 'opened'>;

const FAILURE_KEY: Record<ContextFailure, string> = {
  'not-found': 'timeline.context.failure.notFound',
  forbidden: 'timeline.context.failure.forbidden',
  suspended: 'requestFailure.accountSuspended',
  unreadable: 'timeline.context.failure.unreadable',
  failed: 'timeline.context.failure.failed',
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

/** One message with the messages around it, read-only, from the focused conversation's history. */
@Component({
  selector: 'trn-message-context',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslocoDirective,
    SidePanelComponent,
    SidePanelEmptyComponent,
    MessageListComponent,
    TrnButton,
  ],
  providers: [
    provideTranslocoScope('timeline'),
    { provide: MESSAGE_LIST_COMMANDS, useValue: NO_COMMANDS },
  ],
  templateUrl: './message-context.component.html',
  styleUrl: './message-context.component.scss',
})
export class MessageContextComponent {
  private readonly injector = inject(Injector);
  /** Null until its code has loaded. */
  private readonly context = signal<ConversationContextController | null>(null);
  private readonly fmt = inject(DateTimeFormatService);
  private readonly translate = roomsTranslator('timeline');
  private readonly destroyRef = inject(DestroyRef);
  private readonly retries = new Subject<void>();
  /** Null while the window opens. */
  private readonly outcome = signal<ContextOutcome['kind'] | null>(null);
  private readonly paging = signal<'older' | 'newer' | null>(null);

  readonly roomId = input.required<string>();
  readonly eventId = input.required<string>();
  readonly backLabel = input.required<string>();
  /** Off where the room's timeline is known not to reach the message. */
  readonly canOpenInRoom = input(true);
  readonly back = output<void>();
  readonly openInRoom = output<string>();
  readonly matrixLink = output<MatrixLinkClick>();

  protected readonly opening = computed(() => this.outcome() === null);
  protected readonly opened = computed(() => this.outcome() === 'opened');
  protected readonly failure = computed(() => {
    const outcome = this.outcome();
    return outcome && outcome !== 'opened' ? outcome : null;
  });
  protected readonly failureHeading = computed(() => {
    const failure = this.failure();
    return failure ? this.translate()(FAILURE_KEY[failure]) : '';
  });
  protected readonly messages = computed(
    () => this.context()?.messages() ?? [],
  );
  protected readonly canLoadOlder = computed(
    () => this.context()?.canLoadOlder() ?? false,
  );
  protected readonly canLoadNewer = computed(
    () => this.context()?.canLoadNewer() ?? false,
  );
  protected readonly loadingOlder = computed(() => this.paging() === 'older');
  protected readonly loadingNewer = computed(() => this.paging() === 'newer');
  protected readonly oldestId = computed(() => this.messages()[0]?.id ?? null);
  protected readonly date = computed(() => {
    const id = this.context()?.targetId();
    const target = this.messages().find((message) => message.id === id);
    return target ? this.fmt.dateOnly(target.timestamp) : '';
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // This view takes the place of the list its trigger was in: without this, focus is left
    // on a hidden button. Focus held elsewhere (the composer) is not taken.
    afterNextRender(() => {
      const active = host.ownerDocument.activeElement;
      if (!active || active.getClientRects().length === 0) {
        host.querySelector<HTMLElement>('[data-right-panel-focus]')?.focus();
      }
    });
    merge(
      toObservable(this.eventId),
      this.retries.pipe(map(() => this.eventId())),
    )
      .pipe(
        switchMap((eventId) => {
          this.outcome.set(null);
          return this.loaded().pipe(
            switchMap((context) => context.open(eventId)),
            catchError(() => of({ kind: 'failed' } as const)),
          );
        }),
        takeUntilDestroyed(),
      )
      .subscribe(({ kind }) => this.outcome.set(kind));
  }

  retry(): void {
    this.retries.next();
  }

  goBack(): void {
    this.context()?.close();
    this.back.emit();
  }

  loadOlder(): void {
    this.page('older');
  }

  loadNewer(): void {
    this.page('newer');
  }

  private page(direction: 'older' | 'newer'): void {
    const context = this.context();
    if (this.paging() || !context) return;
    this.paging.set(direction);
    (direction === 'older' ? context.loadOlder() : context.loadNewer())
      .pipe(
        // The window stays as it was; paging again retries.
        catchError(() => EMPTY),
        finalize(() => this.paging.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }

  /** Built once, in this view's injection context, so the window closes when the view goes. */
  private loaded(): Observable<ConversationContextController> {
    return from(loadConversationContext()).pipe(
      map((Controller) => {
        const context =
          this.context() ??
          runInInjectionContext(this.injector, () => new Controller());
        this.context.set(context);
        return context;
      }),
    );
  }
}
