import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import {
  TrnEmojiPickerComponent,
  type TrnEmojiPick,
} from '@trinity/components/controls';
import { RecentEmojiService } from '@trinity/data-access/media';

/**
 * The full `emoji-mart` picker presented as a dialog for reacting with any emoji,
 * beyond the six quick reactions in the message toolbar. Opened by
 * {@link ReactionPickerService}; closes with the chosen native emoji, or `null` when
 * dismissed. Presentational: it renders the picker and reports a pick, but sends no
 * reaction itself — the host does that with the returned emoji.
 */
@Component({
  selector: 'trn-reaction-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('composer')],
  imports: [
    TranslocoDirective,
    TrnDialogShellComponent,
    TrnEmojiPickerComponent,
  ],
  templateUrl: './reaction-picker.component.html',
  styleUrl: './reaction-picker.component.scss',
})
export class ReactionPickerComponent {
  private readonly dialogRef =
    inject<TrnDialogRef<string | null>>(TrnDialogRef);
  private readonly recentEmoji = inject(RecentEmojiService);

  protected readonly recent = this.recentEmoji.recent;
  protected readonly sheet = this.dialogRef.presentation === 'sheet';

  constructor() {
    this.recentEmoji.run().pipe(takeUntilDestroyed()).subscribe();
  }

  /**
   * A reaction was chosen: close with its character. The wrapper drops a pick that has no
   * `native`, so anything arriving here is insertable.
   */
  onSelect(pick: TrnEmojiPick): void {
    this.recentEmoji.record(pick.native);
    this.dialogRef.close(pick.native);
  }
}
