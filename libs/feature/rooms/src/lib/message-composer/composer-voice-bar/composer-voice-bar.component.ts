import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  input,
  output,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope } from '@jsverse/transloco';
import { roomsTranslator } from '../../shared/rooms-translator';
import { TrnIconButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';

/**
 * The recording bar that replaces the composer's input row while a voice clip is captured.
 *
 * Presentational: the composer owns the recorder and decides what cancel and send do. The host
 * is `display: contents`, so the bar remains a direct child of the composer element.
 */
@Component({
  selector: 'trn-composer-voice-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('composer')],
  imports: [TrnIconButton, TrnIconComponent],
  templateUrl: './composer-voice-bar.component.html',
  styleUrl: './composer-voice-bar.component.scss',
})
export class ComposerVoiceBarComponent {
  private readonly bar = viewChild.required<ElementRef<HTMLElement>>('bar');
  private readonly cancelButton =
    viewChild.required<ElementRef<HTMLButtonElement>>('cancelButton');

  /** Elapsed recording time, already formatted. */
  readonly timeLabel = input.required<string>();
  /** The microphone has stopped; the clip can still be sent. */
  readonly ended = input(false);
  readonly sendBlocked = input(false);

  readonly cancelRecording = output<void>();
  readonly sendRecording = output<void>();

  private readonly translate = roomsTranslator('composer');
  /** Read here, not through `*transloco`: {@link focusCancel} needs the button at once. */
  protected readonly copy = computed(() => {
    const t = this.translate();
    return {
      started: t('composer.voiceBar.started'),
      cancel: t('composer.voiceBar.cancel'),
      time: this.ended()
        ? t('composer.voiceBar.recorded', { time: this.timeLabel() })
        : t('composer.voiceBar.recording', { time: this.timeLabel() }),
      send: t('composer.voiceBar.send'),
    };
  });

  /** Land keyboard focus on cancel, the safe default for a bar that just appeared. */
  focusCancel(): void {
    this.cancelButton().nativeElement.focus();
  }

  hasFocus(): boolean {
    return this.bar().nativeElement.contains(document.activeElement);
  }
}
