import { NgTemplateOutlet } from '@angular/common';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { EmptyStateComponent } from '@trinity/components/generic-content';
import { TrnButton } from '@trinity/components/controls';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnInsetGroup,
} from '@trinity/components/overlay';
import {
  ConversationRuntime,
  type ReactionDetail,
} from '@trinity/data-access/timeline';
import { AvatarComponent } from '@trinity/components/generic-content';
import {
  BELOW_MD_QUERY,
  mediaQuerySignal,
  textScaledViewportSignal,
} from '@trinity/util/ui';

/**
 * Dialog listing everyone who reacted to a message, one section per emoji. Reads the reactors
 * once from the focused Conversation timeline when it opens: a snapshot, not a live tally,
 * because re-ordering the list under the reader's finger while they scan for a name is worse
 * than showing the moment they asked about. The pills under the message stay live.
 */
@Component({
  selector: 'trn-reactions-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('timeline')],
  templateUrl: './reactions-dialog.component.html',
  styleUrl: './reactions-dialog.component.scss',
  imports: [
    TranslocoDirective,
    EmptyStateComponent,
    AvatarComponent,
    TrnButton,
    TrnDialogShellComponent,
    TrnInsetGroup,
    NgTemplateOutlet,
  ],
})
export class ReactionsDialogComponent implements OnInit {
  private readonly timeline = inject(ConversationRuntime).timeline;
  private readonly ref = inject(TrnDialogRef, { optional: true });
  private readonly phone = mediaQuerySignal(BELOW_MD_QUERY, inject(DestroyRef));

  /** Cards are the sheet look; a desktop dialog keeps its plain list. */
  protected readonly sheet = this.ref?.presentation === 'sheet';

  readonly eventId = input.required<string>();

  /** The reactors, grouped by reaction key, as they stood when the dialog opened. */
  readonly sections = signal<ReactionDetail[]>([]);

  /** The key whose reactors are listed, or null before the snapshot is read. */
  readonly selectedKey = signal<string | null>(null);

  readonly selected = computed<ReactionDetail | null>(
    () =>
      this.sections().find((s) => s.key === this.selectedKey()) ??
      this.sections()[0] ??
      null,
  );

  readonly total = computed(() =>
    this.sections().reduce((sum, s) => sum + s.reactors.length, 0),
  );

  /** Keep the directory and detail panes together only when the text scale permits it. */
  readonly wide = textScaledViewportSignal(48, inject(DestroyRef));

  /** A phone detent sheet sizes the list to its content; elsewhere it keeps its fixed height. */
  readonly fitContent = computed(
    () => !!this.ref?.detents.length && this.phone(),
  );

  // Read here, not in the constructor: TrnSurfaceService sets the inputs after creation but
  // before the first change detection. Nothing to react to afterwards; the list is a snapshot.
  ngOnInit(): void {
    const sections = this.timeline.reactionDetails(this.eventId());
    this.sections.set(sections);
    this.selectedKey.set(sections[0]?.key ?? null);
  }

  select(key: string): void {
    this.selectedKey.set(key);
  }
}
