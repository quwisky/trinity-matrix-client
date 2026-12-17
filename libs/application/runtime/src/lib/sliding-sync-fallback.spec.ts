import { ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { AppRestartService } from '@trinity/platform-native';
import { MockProvider } from 'ng-mocks';
import { Subject, firstValueFrom } from 'rxjs';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { SESSION_HANDOVER_DRAIN_MS } from './composition/session-handover.workflow';
import { UnsentDraftsWriter } from './composition/unsent-drafts.writer';
import { SlidingSyncFallback } from './sliding-sync-fallback';

describe('SlidingSyncFallback', () => {
  let outgoing: Set<string>;
  let restart: Subject<{ readonly kind: 'ready' }>;
  let restartAccount: ReturnType<typeof vi.fn>;
  let handleError: ReturnType<typeof vi.fn>;
  let reload: Mock<() => void>;
  let pending: { readonly accountId: string; readonly text: string }[];
  let writeBack: Mock<(messages: readonly unknown[]) => Promise<void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    outgoing = new Set();
    restart = new Subject();
    restartAccount = vi.fn(() => restart);
    handleError = vi.fn();
    reload = vi.fn();
    pending = [];
    writeBack = vi.fn(() => Promise.resolve());
    TestBed.configureTestingModule({
      providers: [
        MockProvider(MatrixClientService, {
          hasOutgoingWorkFor: (userId: string) => outgoing.has(userId),
          hasOutgoingWork: () => outgoing.size > 0,
          pendingTextMessages: () => pending as never,
        }),
        MockProvider(UnsentDraftsWriter, { writeBack }),
        MockProvider(AccountRuntimeService, { restartAccount } as never),
        MockProvider(AppRestartService, { reload }),
        { provide: ErrorHandler, useValue: { handleError } },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("switchToClassic waits for that account's outgoing work before restarting", async () => {
    const fallback = TestBed.inject(SlidingSyncFallback);
    outgoing.add('@me:hs');
    outgoing.add('@other:hs');

    const switched = firstValueFrom(fallback.switchToClassic('@me:hs'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(restartAccount).not.toHaveBeenCalled();
    expect(fallback.switching()).toEqual(new Set(['@me:hs']));

    // Another account's sends don't hold it back.
    outgoing.delete('@me:hs');
    await vi.advanceTimersByTimeAsync(300);
    expect(restartAccount).toHaveBeenCalledExactlyOnceWith('@me:hs');
    expect(fallback.switching()).toEqual(new Set(['@me:hs']));

    restart.next({ kind: 'ready' });
    restart.complete();
    await expect(switched).resolves.toBeUndefined();
    expect(fallback.switching().size).toBe(0);
  });

  it('restarts anyway once the wait runs out', async () => {
    const fallback = TestBed.inject(SlidingSyncFallback);
    outgoing.add('@me:hs');

    fallback.switchToClassic('@me:hs').subscribe();
    await vi.advanceTimersByTimeAsync(SESSION_HANDOVER_DRAIN_MS - 100);
    expect(restartAccount).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);

    expect(restartAccount).toHaveBeenCalledExactlyOnceWith('@me:hs');
  });

  it('only completes for its caller when the restart throws', async () => {
    const fallback = TestBed.inject(SlidingSyncFallback);

    const switched = firstValueFrom(fallback.switchToClassic('@me:hs'), {
      defaultValue: undefined,
    });
    await vi.advanceTimersByTimeAsync(0);
    restart.error(new Error('defect'));

    await expect(switched).resolves.toBeUndefined();
    expect(handleError).toHaveBeenCalledExactlyOnceWith(new Error('defect'));
    expect(fallback.switching().size).toBe(0);
  });

  it('joins a second press, and keeps going after the caller leaves', async () => {
    const fallback = TestBed.inject(SlidingSyncFallback);

    const first = fallback.switchToClassic('@me:hs').subscribe();
    const second = fallback.switchToClassic('@me:hs').subscribe();
    await vi.advanceTimersByTimeAsync(0);
    first.unsubscribe();
    second.unsubscribe();

    expect(restartAccount).toHaveBeenCalledOnce();
    // A banner closing mid-restart must not cancel it: the start would roll the account back.
    expect(restart.observed).toBe(true);
    restart.next({ kind: 'ready' });
    restart.complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(fallback.switching().size).toBe(0);
  });

  it("restartApp reloads once every account's outgoing work is through", async () => {
    const fallback = TestBed.inject(SlidingSyncFallback);
    outgoing.add('@me:hs');
    outgoing.add('@other:hs');

    fallback.restartApp().subscribe();
    outgoing.delete('@me:hs');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reload).not.toHaveBeenCalled();

    outgoing.delete('@other:hs');
    await vi.advanceTimersByTimeAsync(300);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('restartApp reloads anyway once the wait runs out', async () => {
    const fallback = TestBed.inject(SlidingSyncFallback);
    outgoing.add('@me:hs');

    fallback.restartApp().subscribe();
    await vi.advanceTimersByTimeAsync(SESSION_HANDOVER_DRAIN_MS - 100);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);

    expect(reload).toHaveBeenCalledOnce();
  });

  it("keeps that account's unsent texts as drafts once the restart has replaced its client", async () => {
    const fallback = TestBed.inject(SlidingSyncFallback);
    pending = [
      { accountId: '@me:hs', text: 'failed' },
      { accountId: '@other:hs', text: 'not mine' },
    ];

    fallback.switchToClassic('@me:hs').subscribe();
    await vi.advanceTimersByTimeAsync(0);
    expect(restartAccount).toHaveBeenCalledExactlyOnceWith('@me:hs');
    // Read before the restart, written after it.
    pending = [];
    expect(writeBack).not.toHaveBeenCalled();

    restart.next({ kind: 'ready' });
    restart.complete();
    await vi.advanceTimersByTimeAsync(0);

    expect(writeBack).toHaveBeenCalledExactlyOnceWith([
      { accountId: '@me:hs', text: 'failed' },
    ]);
  });

  it('leaves the texts on the live client when the restart is refused', async () => {
    const fallback = TestBed.inject(SlidingSyncFallback);
    pending = [{ accountId: '@me:hs', text: 'failed' }];

    fallback.switchToClassic('@me:hs').subscribe();
    await vi.advanceTimersByTimeAsync(0);
    restart.next({ kind: 'transition-in-progress' } as never);
    restart.complete();
    await vi.advanceTimersByTimeAsync(0);

    expect(writeBack).not.toHaveBeenCalled();
    expect(fallback.switching().size).toBe(0);
  });

  it("reloads only once every account's unsent texts are written", async () => {
    const fallback = TestBed.inject(SlidingSyncFallback);
    pending = [
      { accountId: '@me:hs', text: 'one' },
      { accountId: '@other:hs', text: 'two' },
    ];
    let written!: () => void;
    writeBack.mockReturnValueOnce(
      new Promise<void>((resolve) => (written = resolve)),
    );

    fallback.restartApp().subscribe();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeBack).toHaveBeenCalledExactlyOnceWith(pending);
    expect(reload).not.toHaveBeenCalled();

    written();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads anyway when the write fails or never settles', async () => {
    const fallback = TestBed.inject(SlidingSyncFallback);
    writeBack.mockRejectedValueOnce(new Error('storage'));
    fallback.restartApp().subscribe();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledOnce();

    writeBack.mockReturnValueOnce(new Promise<void>(() => undefined));
    fallback.restartApp().subscribe();
    await vi.advanceTimersByTimeAsync(SESSION_HANDOVER_DRAIN_MS);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
