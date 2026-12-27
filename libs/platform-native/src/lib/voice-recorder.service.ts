import { Injectable } from '@angular/core';
import { WAVEFORM_BUCKETS, downsampleWaveform } from '@trinity/util/matrix';

/** A finished recording: the encoded audio plus its duration and waveform. */
export interface VoiceRecording {
  blob: Blob;
  /** Recorded length in milliseconds. */
  durationMs: number;
  /** Downsampled amplitude waveform (MSC1767, `[0, 1024]`). */
  waveform: number[];
  /** Encoded MIME type (e.g. `audio/webm`). */
  mimeType: string;
}

/** Preferred container/codec order for the recording, best interop first. */
const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/ogg;codecs=opus',
  'audio/webm',
  'audio/mp4',
];

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) {
    return undefined;
  }
  return PREFERRED_MIME_TYPES.find((type) =>
    MediaRecorder.isTypeSupported(type),
  );
}

/**
 * Records a voice clip via `MediaRecorder` and derives its waveform with an `AudioContext`.
 * One recording at a time: {@link start}, then {@link stop} (resolves the clip) or
 * {@link cancel} (discards it).
 */
@Injectable({ providedIn: 'root' })
export class VoiceRecorderService {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  /** When the recorder stopped by itself; null while it runs. */
  private endedAt: number | null = null;
  private acquiring = false;

  /** Whether this platform can record (MediaRecorder + getUserMedia present). */
  get supported(): boolean {
    return (
      typeof MediaRecorder !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      !!navigator.mediaDevices?.getUserMedia
    );
  }

  /** Whether a recording is currently in progress. */
  get recording(): boolean {
    return this.recorder !== null;
  }

  /** A recording is running or its microphone is still being opened. */
  get busy(): boolean {
    return !!this.recorder || this.acquiring;
  }

  /**
   * Prompt for the mic and begin recording. Rejects when recording isn't supported
   * or the permission is denied. Rejects too while another recording is in progress or
   * starting: resolving would let a second composer stop and send the first one's clip.
   * `onFailure` runs if the recorder then fails or ends with no sound by itself, once the clip is gone and the mic released.
   * `onEnded` runs if the mic goes away instead: {@link stop} still resolves what was recorded.
   */
  async start(onFailure?: () => void, onEnded?: () => void): Promise<void> {
    if (this.busy) {
      throw new Error('A voice recording is already in progress.');
    }
    if (!this.supported) {
      throw new Error('Voice recording isn’t available on this device.');
    }
    this.acquiring = true;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } finally {
      this.acquiring = false;
    }
    this.stream = stream;
    try {
      this.begin(stream, onFailure, onEnded);
    } catch (error) {
      // A recorder that cannot be built or started must not keep the mic or the handle.
      this.teardown();
      throw error;
    }
  }

  private begin(
    stream: MediaStream,
    onFailure?: () => void,
    onEnded?: () => void,
  ): void {
    const mimeType = pickMimeType();
    const recorder = new MediaRecorder(
      stream,
      mimeType ? { mimeType } : undefined,
    );
    this.chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        this.chunks.push(event.data);
      }
    };
    // The recorder can die on its own (permission revoked mid-record, device grabbed by
    // another app). `start()` rejects while the handle is set, so a stale one would wedge
    // voice messaging for the session.
    recorder.onerror = () => {
      if (this.recorder === recorder) {
        this.teardown();
        onFailure?.();
      }
    };
    recorder.onstop = () => {
      if (this.recorder === recorder) {
        if (this.chunks.length === 0) {
          this.teardown();
          onFailure?.();
          return;
        }
        this.endedAt = performance.now();
        onEnded?.();
      }
    };
    this.recorder = recorder;
    recorder.start();
    this.startedAt = performance.now();
  }

  /**
   * Stop recording and resolve the clip with its duration + waveform, or null when
   * nothing was recording. The tracks are released regardless.
   */
  async stop(): Promise<VoiceRecording | null> {
    const recorder = this.recorder;
    if (!recorder) {
      return null;
    }
    const durationMs = Math.max(
      0,
      Math.round((this.endedAt ?? performance.now()) - this.startedAt),
    );
    recorder.onstop = null;
    let blob: Blob;
    try {
      // Already inactive: the tracks ended under us, so no 'stop' event is coming and stop()
      // would throw InvalidStateError.
      if (recorder.state === 'inactive') {
        blob = this.collect(recorder);
      } else {
        blob = await new Promise<Blob>((resolve, reject) => {
          recorder.onerror = () =>
            reject(new Error('The voice recorder failed.'));
          recorder.addEventListener(
            'stop',
            () => resolve(this.collect(recorder)),
            {
              once: true,
            },
          );
          try {
            recorder.stop();
          } catch {
            // Raced into 'inactive' between the check and the call; no event will fire.
            resolve(this.collect(recorder));
          }
        });
      }
    } finally {
      // On every exit path, or the mic stays live and `start()` rejects.
      this.teardown();
    }
    const waveform = await computeWaveform(blob);
    return { blob, durationMs, waveform, mimeType: blob.type || 'audio/webm' };
  }

  /** Abort the current recording, discarding the clip and releasing the mic. */
  cancel(): void {
    const recorder = this.recorder;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Already stopping; teardown still releases the tracks below.
      }
    }
    this.teardown();
  }

  private collect(recorder: MediaRecorder): Blob {
    return new Blob(this.chunks, { type: recorder.mimeType || 'audio/webm' });
  }

  private teardown(): void {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.recorder = null;
    this.endedAt = null;
    this.chunks = [];
  }
}

/** Decode a clip and downsample its first channel to a waveform; [] on failure. */
async function computeWaveform(blob: Blob): Promise<number[]> {
  const globals = globalThis as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const AudioCtx = globals.AudioContext ?? globals.webkitAudioContext;
  if (!AudioCtx) {
    return [];
  }
  const context = new AudioCtx();
  try {
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    return downsampleWaveform(buffer.getChannelData(0), WAVEFORM_BUCKETS);
  } catch {
    return [];
  } finally {
    void context.close();
  }
}
