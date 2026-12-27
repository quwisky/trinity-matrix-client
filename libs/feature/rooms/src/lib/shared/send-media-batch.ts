import {
  NEVER,
  Observable,
  catchError,
  concatMap,
  defaultIfEmpty,
  filter,
  finalize,
  from,
  fromEvent,
  map,
  mergeMap,
  of,
  take,
  takeUntil,
  tap,
  throwError,
  toArray,
} from 'rxjs';
import {
  type MediaTransferEvent,
  type StagedMediaReference,
} from '@trinity/data-access/media';
import type { Mention } from '@trinity/util/matrix';
import type { RoomsTranslate } from './rooms-translator';

/** One file in a batch, carrying the id the composer knows it by. */
export interface BatchItem {
  readonly id: string;
  readonly file: File;
  readonly media: StagedMediaReference;
  /** Aborts when the person takes the file out of the composer while its batch is going out. */
  readonly withdrawn?: AbortSignal;
}

/** What the composer shows while a batch is going out: "2 of 5", plus that file's fraction. */
export interface BatchProgress {
  /** 1-based position of the file currently uploading. */
  readonly index: number;
  readonly total: number;
  /** Upload fraction in [0, 1] for THIS file, not for the batch. */
  readonly fraction: number;
}

/** How one item finished. */
export interface BatchOutcome {
  readonly id: string;
  readonly failed: boolean;
  /** Not sent because the person took it back, which is not a failure. */
  readonly withdrawn?: true;
}

/** Files going out together, as the composer hands them to its host. */
export interface MediaBatch {
  readonly items: readonly BatchItem[];
  readonly caption: string;
  /** Who the caption mentions. */
  readonly mentions?: readonly Mention[];
  /**
   * Tells the composer which files failed, so they stay staged, and lets it send again. The host
   * MUST call it when the batch settles.
   */
  readonly onOutcomes: (outcomes: readonly BatchOutcome[]) => void;
  /**
   * Called instead of {@link onOutcomes} when the host goes away first and ends the batch;
   * `captionLeft` says that the event carrying the caption was already being sent.
   */
  readonly onStopped?: (captionLeft: boolean) => void;
}

type MediaTransferPhase = Extract<
  MediaTransferEvent,
  { kind: 'progress' }
>['phase'];

/** Sends one file through either a Conversation or exact-thread media capability. */
export type SendOneMedia = (
  file: File,
  caption: string,
  progress: (fraction: number, phase: MediaTransferPhase) => void,
  media: StagedMediaReference,
) => Observable<void>;

/**
 * Send a batch of files as N events, **strictly one at a time** (`concatMap`). The sequencing is
 * the substance, not style:
 *
 * - **Order.** The SDK orders `sendMessage` *calls*, but a call only happens after that file's own
 *   upload resolves, so concurrent uploads send fastest-file-first and the SDK preserves the wrong
 *   order. Sequencing upload-then-send pairs is what makes "in the order staged" true.
 * - **A failure cannot take siblings with it.** The SDK's scheduler rejects *every* queued event in
 *   a room's queue when one hard-fails. Depth 1 sidesteps that.
 * - **Memory.** Encrypting holds the plaintext, the ciphertext and a Blob of the same bytes at once;
 *   sequential caps that at one file.
 * - **Timeouts.** The SDK aborts an upload with no progress for 30s, which parallel uploads on a
 *   starved connection invite.
 *
 * One item failing does not stop the rest: its outcome is recorded, so a batch of five with a bad
 * third delivers four and leaves one to retry.
 *
 * A withdrawn item ends its own upload, or never starts it. Once its event is with the SDK the
 * cancel is no longer certain, so that one finishes.
 */
export function sendMediaBatch(
  items: readonly BatchItem[],
  caption: string,
  send: SendOneMedia,
  onProgress: (progress: BatchProgress | null) => void,
  onStopped?: MediaBatch['onStopped'],
): Observable<readonly BatchOutcome[]> {
  let settled = false;
  let captionLeft = false;
  // No `defer` wrapper: each host subscribes once, and every side effect lives inside `concatMap`'s projection.
  return from(items).pipe(
    concatMap((item, position) => {
      const { id, withdrawn } = item;
      const takenBack: BatchOutcome = { id, failed: false, withdrawn: true };
      if (withdrawn?.aborted) return of(takenBack);
      const index = position + 1;
      let sending = false;
      onProgress({ index, total: items.length, fraction: 0 });
      // The caption rides the media event only for exactly one file; a batch sends it as its own message afterwards (the caller's job).
      return send(
        item.file,
        items.length === 1 ? caption : '',
        (fraction, phase) => {
          sending = phase === 'sending';
          captionLeft = sending && items.length === 1;
          onProgress({ index, total: items.length, fraction });
        },
        item.media,
      ).pipe(
        map((): BatchOutcome => ({ id, failed: false })),
        takeUntil(
          withdrawn
            ? fromEvent(withdrawn, 'abort').pipe(filter(() => !sending))
            : NEVER,
        ),
        defaultIfEmpty(takenBack),
        // Per item, so one failure is recorded and the rest still go (`save-fields.ts` does the same with `forkJoin`).
        catchError(() =>
          of(withdrawn?.aborted ? takenBack : { id, failed: true }),
        ),
      );
    }),
    toArray(),
    tap(() => (settled = true)),
    finalize(() => {
      onProgress(null);
      if (!settled) onStopped?.(captionLeft);
    }),
  );
}

/**
 * Drive one capability `media.send(...)` stream to a single outcome: progress events feed
 * `progress`, the first terminal event ends it, and anything but `sent` becomes an error.
 * `onFailure` sees the failure code first, so a host can count it as abandoned.
 */
export function sendViaCapability(
  events: Observable<MediaTransferEvent>,
  progress?: (fraction: number, phase: MediaTransferPhase) => void,
  onFailure?: (failure: string) => void,
): Observable<void> {
  return events.pipe(
    tap((event) => {
      if (event.kind === 'progress') {
        progress?.(event.fraction, event.phase);
      }
    }),
    filter((event) => event.kind !== 'progress'),
    take(1),
    mergeMap((event) => {
      if (event.kind === 'sent') return of(void 0);
      onFailure?.(event.failure);
      return throwError(() => new Error(event.failure));
    }),
  );
}

/**
 * The toast for a batch with failures. Two fates are counted apart: the composer drops its staging
 * on leaving `place`, so "still in the composer" is true for a failed upload and false for one
 * abandoned by leaving.
 */
export function batchFailureToast(
  failed: number,
  abandoned: number,
  place: 'room' | 'thread',
  translate: RoomsTranslate,
): string {
  const upload = failed - abandoned;
  if (!abandoned) return translate('rooms.shared.batch.failed', { upload });
  const room = place === 'room';
  return upload
    ? translate(
        room
          ? 'rooms.shared.batch.mixedRoom'
          : 'rooms.shared.batch.mixedThread',
        { abandoned, upload },
      )
    : translate(
        room
          ? 'rooms.shared.batch.abandonedRoom'
          : 'rooms.shared.batch.abandonedThread',
        { abandoned },
      );
}
