import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import {
  Observable,
  Subject,
  firstValueFrom,
  of,
  throwError,
  timer,
} from 'rxjs';
import { map } from 'rxjs/operators';
import { describe, expect, it, vi } from 'vitest';
import type {
  MediaTransferEvent,
  StagedMediaReference,
} from '@trinity/data-access/media';
import {
  batchFailureToast,
  sendMediaBatch,
  sendViaCapability,
  type BatchItem,
  type BatchProgress,
} from './send-media-batch';
import type { RoomsTranslate } from './rooms-translator';

const item = (name: string): BatchItem => ({
  id: `id-${name}`,
  file: new File(['x'], name, { type: 'image/png' }),
  media: { id: `staged-${name}` } as unknown as StagedMediaReference,
});

/** A sender whose per-file duration is scripted, so ordering can actually be observed. */
function scriptedSender(durations: Record<string, number>) {
  const started: string[] = [];
  const finished: string[] = [];
  const send = vi.fn((file: File): Observable<void> => {
    started.push(file.name);
    return timer(durations[file.name] ?? 0).pipe(
      map(() => {
        finished.push(file.name);
      }),
    );
  });
  return { send, started, finished };
}

/** A batch of two whose transfers are driven by hand and whose files can be withdrawn. */
function withdrawableBatch() {
  const transfers = [
    new Subject<MediaTransferEvent>(),
    new Subject<MediaTransferEvent>(),
  ];
  const controllers = transfers.map(() => new AbortController());
  const started: string[] = [];
  const outcomes = vi.fn();
  const items = ['one.png', 'two.png'].map((name, index) => ({
    ...item(name),
    withdrawn: controllers[index].signal,
  }));
  sendMediaBatch(
    items,
    '',
    (file, _caption, progress) => {
      const transfer = transfers[started.push(file.name) - 1];
      return sendViaCapability(transfer, progress);
    },
    () => undefined,
  ).subscribe(outcomes);
  return { transfers, controllers, started, outcomes };
}

const sent: MediaTransferEvent = { kind: 'sent', eventId: '$sent' };
const ONE_WITHDRAWN = [
  { id: 'id-one.png', failed: false, withdrawn: true },
  { id: 'id-two.png', failed: false },
];

describe('withdrawing a file from a running batch', () => {
  it('stops its upload, sends the next file and reports it as withdrawn', () => {
    const { transfers, controllers, started, outcomes } = withdrawableBatch();
    transfers[0].next({ kind: 'progress', phase: 'uploading', fraction: 0.5 });

    controllers[0].abort();

    expect(transfers[0].observed).toBe(false);
    expect(started).toEqual(['one.png', 'two.png']);
    transfers[1].next(sent);
    expect(outcomes).toHaveBeenCalledExactlyOnceWith(ONE_WITHDRAWN);
  });

  it('never starts one that was still waiting', () => {
    const { transfers, controllers, started, outcomes } = withdrawableBatch();

    controllers[1].abort();
    transfers[0].next(sent);

    expect(started).toEqual(['one.png']);
    expect(outcomes).toHaveBeenCalledExactlyOnceWith([
      { id: 'id-one.png', failed: false },
      { id: 'id-two.png', failed: false, withdrawn: true },
    ]);
  });

  it('lets one finish whose message is already being sent', () => {
    const { transfers, controllers, started, outcomes } = withdrawableBatch();
    transfers[0].next({ kind: 'progress', phase: 'sending', fraction: 1 });

    controllers[0].abort();

    expect(transfers[0].observed).toBe(true);
    expect(started).toEqual(['one.png']);
    transfers[0].next(sent);
    transfers[1].next(sent);
    expect(outcomes).toHaveBeenCalledExactlyOnceWith([
      { id: 'id-one.png', failed: false },
      { id: 'id-two.png', failed: false },
    ]);
  });

  it('does not report one as failed when its message fails after all', () => {
    // Its row is gone, so "still in the composer" would be false; the timeline shows the message.
    const { transfers, controllers, outcomes } = withdrawableBatch();
    transfers[0].next({ kind: 'progress', phase: 'sending', fraction: 1 });
    controllers[0].abort();

    transfers[0].next({
      kind: 'rejected',
      failure: 'send-rejected',
      retryable: true,
    });
    transfers[1].next(sent);

    expect(outcomes).toHaveBeenCalledExactlyOnceWith(ONE_WITHDRAWN);
  });
});

describe('sendMediaBatch', () => {
  it('sends in the order given, even when a later file uploads faster', async () => {
    // The whole reason this is `concatMap`. With concurrent uploads the SDK still orders the
    // `sendMessage` CALLS — but each call only happens after its own upload resolves, so the
    // small file's event would land first and the SDK would faithfully preserve that.
    const { send, started, finished } = scriptedSender({
      'big.png': 30,
      'small.png': 1,
    });

    await firstValueFrom(
      sendMediaBatch(
        [item('big.png'), item('small.png')],
        '',
        send,
        () => undefined,
      ),
    );

    expect(started).toEqual(['big.png', 'small.png']);
    expect(finished).toEqual(['big.png', 'small.png']);
  });

  it('never has two uploads in flight at once', async () => {
    // Depth 1 is what stops one hard failure taking already-uploaded siblings with it: the
    // SDK's scheduler rejects every event queued behind a failing one, not just that one.
    let inFlight = 0;
    let peak = 0;
    const send = vi.fn((): Observable<void> => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      return timer(2).pipe(
        map(() => {
          inFlight--;
        }),
      );
    });

    await firstValueFrom(
      sendMediaBatch(
        [item('a.png'), item('b.png'), item('c.png')],
        '',
        send,
        () => undefined,
      ),
    );

    expect(peak).toBe(1);
  });

  it('keeps going when one file fails, and says which', async () => {
    const send = vi.fn((file: File): Observable<void> =>
      file.name === 'bad.png'
        ? throwError(() => new Error('upload exploded'))
        : of(undefined),
    );

    const outcomes = await firstValueFrom(
      sendMediaBatch(
        [item('a.png'), item('bad.png'), item('c.png')],
        '',
        send,
        () => undefined,
      ),
    );

    expect(send).toHaveBeenCalledTimes(3); // the failure did not cancel the third
    expect(outcomes).toEqual([
      { id: 'id-a.png', failed: false },
      { id: 'id-bad.png', failed: true },
      { id: 'id-c.png', failed: false },
    ]);
  });

  it.each([
    ['one file is uploading', 1, 'uploading', [[false]]],
    ['the event of one file is being sent', 1, 'sending', [[true]]],
    ['an event of several files is being sent', 2, 'sending', [[false]]],
  ] as const)(
    'says whether the caption is on its way when stopped while %s',
    (_l, count, phase, calls) => {
      const transfer = new Subject<MediaTransferEvent>();
      const onStopped = vi.fn();
      const batch = sendMediaBatch(
        ['a.png', 'b.png'].slice(0, count).map(item),
        'caption',
        (_file, _caption, progress) => sendViaCapability(transfer, progress),
        () => undefined,
        onStopped,
      ).subscribe();
      transfer.next({ kind: 'progress', phase, fraction: 0.5 });
      expect(onStopped).not.toHaveBeenCalled();

      batch.unsubscribe();

      expect(onStopped.mock.calls).toEqual(calls);
    },
  );

  it('is not stopped when it settles', async () => {
    const onStopped = vi.fn();
    await firstValueFrom(
      sendMediaBatch(
        [item('a.png')],
        '',
        () => of(undefined),
        () => undefined,
        onStopped,
      ),
    );
    expect(onStopped).not.toHaveBeenCalled();
  });

  it('never rejects, whatever the sender does', async () => {
    const send = vi.fn(() =>
      throwError(() => new Error('everything is broken')),
    );

    await expect(
      firstValueFrom(
        sendMediaBatch(
          [item('a.png'), item('b.png')],
          '',
          send,
          () => undefined,
        ),
      ),
    ).resolves.toEqual([
      { id: 'id-a.png', failed: true },
      { id: 'id-b.png', failed: true },
    ]);
  });

  it('reports which file of how many, and clears when the batch ends', async () => {
    const seen: (BatchProgress | null)[] = [];
    const send = vi.fn(
      (
        _file: File,
        _caption: string,
        progress?: (f: number, phase: 'uploading') => void,
      ) => {
        progress?.(0.5, 'uploading');
        return of(undefined);
      },
    );

    await firstValueFrom(
      sendMediaBatch([item('a.png'), item('b.png')], '', send, (p) =>
        seen.push(p),
      ),
    );

    expect(seen).toEqual([
      { index: 1, total: 2, fraction: 0 },
      { index: 1, total: 2, fraction: 0.5 },
      { index: 2, total: 2, fraction: 0 },
      { index: 2, total: 2, fraction: 0.5 },
      null, // cleared, so the bar goes away rather than sticking at 100%
    ]);
  });

  it('gives the caption to the media event only when there is exactly one file', async () => {
    // The batch case sends the text as its own message afterwards, which is the caller's job.
    const single = vi.fn((_file: File, _caption: string) => of(undefined));
    await firstValueFrom(
      sendMediaBatch([item('a.png')], 'hello', single, () => undefined),
    );
    expect(single.mock.calls[0][1]).toBe('hello');

    const many = vi.fn((_file: File, _caption: string) => of(undefined));
    await firstValueFrom(
      sendMediaBatch(
        [item('a.png'), item('b.png')],
        'hello',
        many,
        () => undefined,
      ),
    );
    expect(many.mock.calls.map((call) => call[1])).toEqual(['', '']);
  });

  it('does nothing at all for an empty batch', async () => {
    const send = vi.fn(() => of(undefined));
    const seen: (BatchProgress | null)[] = [];

    await expect(
      firstValueFrom(sendMediaBatch([], 'hello', send, (p) => seen.push(p))),
    ).resolves.toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect(seen).toEqual([null]); // still clears, so a stale bar cannot survive
  });

  it('issues nothing until it is subscribed', async () => {
    // Cold, like every other one-shot action in this workspace: building the batch must not
    // start uploading it.
    const send = vi.fn(() => of(undefined));

    const batch = sendMediaBatch([item('a.png')], '', send, () => undefined);
    expect(send).not.toHaveBeenCalled();

    await firstValueFrom(batch);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('sendViaCapability', () => {
  it('forwards progress and resolves on the sent event', async () => {
    const fractions: number[] = [];
    const events = of(
      { kind: 'progress' as const, phase: 'uploading' as const, fraction: 0.4 },
      { kind: 'sent' as const, eventId: '$e' },
    );

    await firstValueFrom(sendViaCapability(events, (f) => fractions.push(f)));

    expect(fractions).toEqual([0.4]);
  });

  it('fails on a rejection and reports its failure code', async () => {
    const seen: string[] = [];
    const events = of({
      kind: 'rejected' as const,
      failure: 'conversation-unavailable' as const,
      retryable: false,
    });

    await expect(
      firstValueFrom(
        sendViaCapability(events, undefined, (failure) => seen.push(failure)),
      ),
    ).rejects.toThrow('conversation-unavailable');
    expect(seen).toEqual(['conversation-unavailable']);
  });
});

const translate: RoomsTranslate = (key, params) =>
  TestBed.inject(TranslocoService).translate(key, params);

describe('batchFailureToast', () => {
  it('says the files are still in the composer when they only failed', () => {
    expect(batchFailureToast(1, 0, 'room', translate)).toBe(
      'One attachment could not be sent. It is still in the composer.',
    );
    expect(batchFailureToast(3, 0, 'room', translate)).toBe(
      '3 attachments could not be sent. They are still in the composer.',
    );
  });

  it('names the place left when files were abandoned', () => {
    expect(batchFailureToast(1, 1, 'thread', translate)).toBe(
      '1 attachment was not sent — you left the thread before they went out.',
    );
    expect(batchFailureToast(2, 2, 'room', translate)).toBe(
      '2 attachments were not sent — you left the room before they went out.',
    );
  });

  it('separates abandoned from failed uploads in one batch', () => {
    expect(batchFailureToast(3, 2, 'room', translate)).toBe(
      '2 attachments not sent — you left the room before they went out — and 1 could not be uploaded.',
    );
  });
});
