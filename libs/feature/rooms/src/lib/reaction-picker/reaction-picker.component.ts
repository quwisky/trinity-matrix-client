import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import {
  TrnPickerComponent,
  type TrnPick,
  type TrnPickerImage,
  type TrnSkinTone,
} from '@trinity/components/controls';
import { RecentEmojiService } from '@trinity/data-access/media';
import { EmojiSkinTonePreference } from '@trinity/data-access/timeline';

/**
 * The emoji picker as a dialog, for reacting with any emoji beyond the six quick reactions in
 * the message toolbar. Closes with the chosen emoji, or `null` when dismissed; it sends no
 * reaction itself. Custom emoji are not offered, since a reaction cannot be one.
 */
@Component({
  selector: 'trn-reaction-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('composer')],
  imports: [TranslocoDirective, TrnDialogShellComponent, TrnPickerComponent],
  templateUrl: './reaction-picker.component.html',
  host: { class: 'block' },
})
export class ReactionPickerComponent {
  private readonly dialogRef =
    inject<TrnDialogRef<string | null>>(TrnDialogRef);
  private readonly recentEmoji = inject(RecentEmojiService);
  private readonly skinTone = inject(EmojiSkinTonePreference);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly recent = this.recentEmoji.recent;
  protected readonly tone = this.skinTone.tone;
  protected readonly sheet = this.dialogRef.presentation === 'sheet';

  constructor() {
    this.recentEmoji.run().pipe(takeUntilDestroyed()).subscribe();
    // No composer may have restored it, as in a room where you cannot write.
    this.skinTone.restore().pipe(takeUntilDestroyed()).subscribe();
  }

  protected onPicked(pick: TrnPick<TrnPickerImage, unknown>): void {
    if (pick.kind === 'emoji') {
      this.recentEmoji.record(pick.native);
      this.dialogRef.close(pick.native);
    }
  }

  protected rememberTone(tone: TrnSkinTone): void {
    this.skinTone
      .remember(tone)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }
}
