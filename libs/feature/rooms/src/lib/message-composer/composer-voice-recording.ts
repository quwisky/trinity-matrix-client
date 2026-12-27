import {
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TrnToastService } from '@trinity/components/overlay';
import { AppLockService } from '@trinity/data-access/app-lock';
import { VoiceRecorderService } from '@trinity/platform-native';
import { type VoiceHints } from '@trinity/data-access/media';
import {
  TimelineActionsService,
  VoiceNotUploadedError,
} from '@trinity/data-access/timeline';
import type { ComposerAttachmentsHost } from './composer-attachments.service';
import { conversationOf } from './composer-drafts';

/**
 * The voice-clip workflow of {@link ComposerAttachmentsService}: the microphone, the recording
 * timer and the send. Not injectable; the service constructs it in its own injection context,
 * so it shares the service's `DestroyRef` and the timer and the mic are released with the composer.
 */
export class ComposerVoiceRecording {
  private readonly voiceRecorder = inject(VoiceRecorderService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = injectRoomsTranslate();
  private readonly timelineActions = inject(TimelineActionsService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly appLock = inject(AppLockService);
  /** Elapsed recording time in seconds, for the live timer. */
  private readonly voiceElapsed = signal(0);
  /** Interval handle for the recording timer, cleared on stop/cancel/destroy. */
  private voiceTimer: ReturnType<typeof setInterval> | null = null;
  /** True between a start() call and its mic-acquisition resolving (re-entry guard). */
  private voiceStarting = false;
  /** Set on teardown so an in-flight mic acquisition can abort instead of orphaning. */
  private destroyed = false;

  /** True while a voice message is being recorded. */
  readonly recordingVoice: WritableSignal<boolean> = signal(false);
  /** True once the microphone stopped by itself and its clip waits to be sent. */
  readonly voiceEnded = signal(false);
  /** `m:ss` label for the running recording timer. */
  readonly voiceTimeLabel: Signal<string> = computed(() => {
    const total = this.voiceElapsed();
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  });

  constructor(
    private readonly host: () => ComposerAttachmentsHost,
    /** Hold a clip whose upload failed, so it can be sent again. */
    private readonly keepClip: (file: File, voice: VoiceHints) => void,
  ) {
    // Stop a running recording timer (and release the mic) if torn down mid-record.
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.clearVoiceTimer();
      if (this.recordingVoice() || this.voiceStarting) {
        this.voiceRecorder.cancel();
      }
    });
    // A lock only hides the composer: without this the mic records on behind the lock screen.
    effect(() => {
      if (this.appLock.locked()) {
        untracked(() => this.cancelVoiceRecording());
      }
    });
  }

  /** Whether this device can record voice (mic + MediaRecorder present). */
  get voiceSupported(): boolean {
    return this.voiceRecorder.supported;
  }

  /** Begin recording a voice message; toasts and resets if the mic is unavailable. */
  async startVoiceRecording(): Promise<void> {
    // Guard re-entry: `recordingVoice` isn't set until the async mic acquisition resolves, so a
    // second click would open a second mic stream and orphan the first. `voiceStarting` closes
    // that window synchronously.
    if (this.recordingVoice() || this.voiceStarting) {
      return;
    }
    // The recorder is shared: another composer may be recording or opening the mic.
    if (this.voiceRecorder.busy) {
      this.toast.show(this.translate('composer.recording.busy'), {
        duration: 4000,
      });
      return;
    }
    this.voiceStarting = true;
    const conversationAtStart = this.conversation();
    try {
      await this.voiceRecorder.start(
        () => this.recorderFailed(),
        () => this.microphoneEnded(),
      );
    } catch {
      this.voiceStarting = false;
      this.toast.show(this.translate('composer.recording.micFailed'), {
        duration: 4000,
        variant: 'danger',
      });
      return;
    }
    this.voiceStarting = false;
    // The view may have been torn down, the conversation switched or the app locked during
    // acquisition: don't leave a stream open, and never bind the clip to a conversation the user
    // has since left. The same room under another account is another conversation.
    if (
      this.destroyed ||
      this.conversation() !== conversationAtStart ||
      this.appLock.locked()
    ) {
      this.voiceRecorder.cancel();
      return;
    }
    this.voiceEnded.set(false);
    this.recordingVoice.set(true);
    // Recording replaces the input, so leave preview before the recording controls take over.
    this.host().leavePreview();
    this.voiceElapsed.set(0);
    this.voiceTimer = setInterval(
      () => this.voiceElapsed.update((s) => s + 1),
      1000,
    );
  }

  /** Stop recording and send the clip as a voice message. */
  stopVoiceRecording(): void {
    if (!this.recordingVoice()) {
      return;
    }
    this.clearVoiceTimer();
    this.recordingVoice.set(false);
    // A voice message is standalone: drop any active reply, as media does, now, while the reply
    // on screen is still this conversation's.
    this.host().endReply();
    const recordedIn = this.conversation();
    const clip = this.voiceRecorder.stop().catch(() => {
      this.reportUnfinished();
      return null;
    });
    // Subscribed now, while this is still the clip's conversation: the send resolves it on subscribe.
    this.timelineActions
      .sendVoiceMessage(clip)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: (error: unknown) => {
          // Another conversation's composer never gets the clip, as with a picked file.
          if (
            error instanceof VoiceNotUploadedError &&
            this.conversation() === recordedIn
          ) {
            this.keepClip(error.file, error.voice);
          }
          this.toast.show(this.translate('composer.recording.sendFailed'), {
            duration: 4000,
            variant: 'danger',
          });
        },
      });
  }

  /** Abort the recording, discarding the clip. */
  cancelVoiceRecording(): void {
    if (!this.recordingVoice()) {
      return;
    }
    this.clearVoiceTimer();
    this.recordingVoice.set(false);
    this.voiceRecorder.cancel();
  }

  /** The bar stays: what was recorded so far can still be sent or discarded. */
  private microphoneEnded(): void {
    this.clearVoiceTimer();
    this.voiceEnded.set(true);
    this.toast.show(this.translate('composer.recording.microphoneEnded'), {
      duration: 4000,
    });
  }

  /** The recorder failed: nothing is left to send, so the reply stays. */
  private recorderFailed(): void {
    this.host().keepVoiceBarFocus();
    this.clearVoiceTimer();
    this.recordingVoice.set(false);
    this.reportUnfinished();
  }

  private reportUnfinished(): void {
    this.toast.show(this.translate('composer.recording.finishFailed'), {
      duration: 4000,
      variant: 'danger',
    });
  }

  private conversation(): string {
    const host = this.host();
    return conversationOf(host.accountId(), host.roomId());
  }

  private clearVoiceTimer(): void {
    if (this.voiceTimer !== null) {
      clearInterval(this.voiceTimer);
      this.voiceTimer = null;
    }
  }
}
