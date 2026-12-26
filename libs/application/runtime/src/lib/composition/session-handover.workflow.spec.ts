import { ErrorHandler, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnSurfaceService } from '@trinity/components/overlay';
import {
  MatrixClientService,
  type PendingTextMessage,
} from '@trinity/data-access/matrix-client';
import {
  AccountRuntimeService,
  type AccountLifecycleState,
  type AccountRuntimeState,
} from '@trinity/data-access/accounts';
import {
  AppRestartService,
  SESSION_CHANNEL_FACTORY,
  SESSION_HANDOVER_TIMEOUT_MS,
  SESSION_LOCK_REQUIRED,
  SESSION_LOCKS,
  SessionLockService,
  type SessionChannel,
} from '@trinity/platform-native';
import { TrustUnfinishedWorkService } from '@trinity/data-access/trust';
import { MockProvider } from 'ng-mocks';
import { Subject, defer, firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SESSION_HANDOVER_DRAIN_MS,
  SessionHandoverWorkflow,
} from './session-handover.workflow';
import { UnsentDraftsWriter } from './unsent-drafts.writer';

const HANDED_OVER = [
  'pause-sync',
  'read-unsent',
  'stop',
  'close-dialogs',
  'write-drafts',
  'reload',
] as const;

const UNSENT: PendingTextMessage = {
  accountId: '@me:hs',
  roomId: '!room:hs',
  threadRootId: null,
  text: 'see you',
};

function setup(
  options: {
    readonly outgoing?: () => boolean;
    readonly pauseFails?: boolean;
    readonly readFails?: boolean;
    readonly stopFails?: boolean;
    readonly closeFails?: boolean;
    readonly unsent?: () => readonly PendingTextMessage[];
    readonly lifecycleBusy?: boolean;
    readonly restoringAccounts?: boolean;
    readonly reloadFails?: boolean;
    readonly restartFails?: boolean;
    /** The real lock service over a lock this tab holds, instead of a bare request stream. */
    readonly realLock?: boolean;
  } = {},
) {
  const steps: string[] = [];
  const lifecycleBusy = signal(options.lifecycleBusy ?? false);
  const restoringAccounts = signal(options.restoringAccounts ?? false);
  const busyFails = signal(false);
  const runtimeState = signal<AccountRuntimeState>({ phase: 'idle' });
  const lifecycle = signal<AccountLifecycleState>({ phase: 'idle' });
  const requests = new Subject<void>();
  let channel: SessionChannel | null = null;
  const lockProviders = options.realLock
    ? [
        {
          provide: SESSION_LOCKS,
          useValue: {
            request: (
              _name: string,
              _options: LockOptions,
              callback: (lock: Lock | null) => Promise<void> | undefined,
            ) => Promise.resolve(callback({} as Lock)),
          },
        },
        { provide: SESSION_LOCK_REQUIRED, useValue: true },
        {
          provide: SESSION_CHANNEL_FACTORY,
          useValue: (): SessionChannel => {
            channel = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
            return channel;
          },
        },
      ]
    : [
        MockProvider(SessionLockService, {
          handoverRequests: requests.asObservable(),
        }),
      ];
  /** Another tab's "Use here", over the channel when the lock is real. */
  const requestHandover = () =>
    channel
      ? channel.onmessage?.({
          data: { type: 'handover-request', id: crypto.randomUUID() },
        } as MessageEvent<unknown>)
      : requests.next();
  const matrix = {
    pauseSync: vi.fn(() => {
      steps.push('pause-sync');
      if (options.pauseFails) throw new Error('the sync loop would not stop');
    }),
    hasOutgoingWork: vi.fn(options.outgoing ?? (() => false)),
    pendingTextMessages: vi.fn(() => {
      steps.push('read-unsent');
      if (options.readFails) throw new Error('a room could not be read');
      return options.unsent?.() ?? [];
    }),
    stop: vi.fn(() =>
      defer(() => {
        steps.push('stop');
        return options.stopFails
          ? throwError(() => new Error('stop failed'))
          : of(undefined);
      }),
    ),
    reset: vi.fn(),
    remove: vi.fn(),
    signOutAll: vi.fn(),
  };
  const closeAll = vi.fn(() => {
    steps.push('close-dialogs');
    if (options.closeFails) throw new Error('a dialog would not close');
  });
  const reload = vi.fn(() => {
    steps.push('reload');
    if (options.reloadFails) throw new Error('the reload was refused');
  });
  const restart = vi.fn(() => {
    steps.push('restart-at-root');
    if (options.restartFails) throw new Error('the navigation was refused');
  });
  const handleError = vi.fn();
  const writeBack = vi.fn((_messages: readonly PendingTextMessage[]) => {
    steps.push('write-drafts');
    return Promise.resolve();
  });
  TestBed.configureTestingModule({
    providers: [
      SessionHandoverWorkflow,
      ...lockProviders,
      MockProvider(MatrixClientService, matrix),
      MockProvider(TrnSurfaceService, { closeAll }),
      MockProvider(AppRestartService, { reload, restart }),
      MockProvider(UnsentDraftsWriter, { writeBack }),
      { provide: ErrorHandler, useValue: { handleError } },
      MockProvider(AccountRuntimeService, {
        lifecycleBusy: lifecycleBusy.asReadonly(),
        lifecycle: lifecycle.asReadonly(),
        restoringInBackground: () => {
          if (busyFails())
            throw new Error('the restore state could not be read');
          return restoringAccounts();
        },
        state: runtimeState.asReadonly(),
      }),
    ],
  });
  const lifetime = TestBed.inject(SessionHandoverWorkflow).run().subscribe();
  return {
    steps,
    requests,
    requestHandover,
    matrix,
    reload,
    restart,
    writeBack,
    lifetime,
    lifecycleBusy,
    restoringAccounts,
    busyFails,
    runtimeState,
    lifecycle,
    handleError,
  };
}

describe('SessionHandoverWorkflow', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('stops syncing at once, then stops the clients, closes dialogs and reloads in place, wiping nothing', async () => {
    const { steps, requests, matrix, restart, lifetime } = setup();

    requests.next();

    expect(steps).toEqual(['pause-sync']);
    await vi.advanceTimersByTimeAsync(100);
    expect(steps).toEqual(HANDED_OVER);
    expect(matrix.remove).not.toHaveBeenCalled();
    expect(matrix.signOutAll).not.toHaveBeenCalled();
    // A reload keeps the route; a restart at `/` would lose the room this tab showed.
    expect(restart).not.toHaveBeenCalled();
    lifetime.unsubscribe();
  });

  it('waits for messages and uploads already on their way before stopping the clients', async () => {
    const outgoing = vi
      .fn<() => boolean>()
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true)
      .mockReturnValue(false);
    const { steps, requests, lifetime } = setup({ outgoing });

    requests.next();
    await vi.advanceTimersByTimeAsync(650);
    expect(steps).toEqual(['pause-sync']);
    await vi.advanceTimersByTimeAsync(200);

    expect(steps).toEqual(HANDED_OVER);
    lifetime.unsubscribe();
  });

  it('stops the clients after five seconds even if a send never settles', async () => {
    const { steps, requests, matrix, lifetime } = setup({
      outgoing: () => true,
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(SESSION_HANDOVER_DRAIN_MS - 100);
    expect(steps).toEqual(['pause-sync']);
    await vi.advanceTimersByTimeAsync(200);

    expect(steps).toEqual(HANDED_OVER);
    // It polls at a fixed interval rather than busy-waiting: once at the start, then every 250 ms.
    expect(matrix.hasOutgoingWork.mock.calls.length).toBeLessThanOrEqual(21);
    lifetime.unsubscribe();
  });

  it('still reloads when stopping the clients fails', async () => {
    const { steps, requests, lifetime } = setup({ stopFails: true });

    requests.next();
    await vi.advanceTimersByTimeAsync(100);

    expect(steps).toEqual(HANDED_OVER);
    lifetime.unsubscribe();
  });

  it('still writes the drafts and reloads when a dialog will not close', async () => {
    const { steps, requests, writeBack, lifetime } = setup({
      closeFails: true,
      unsent: () => [UNSENT],
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(100);

    expect(steps).toEqual(HANDED_OVER);
    expect(writeBack).toHaveBeenCalledExactlyOnceWith([UNSENT]);
    lifetime.unsubscribe();
  });

  it('puts the text still unsent after the drain back in its draft, read before the clients stop', async () => {
    const { steps, requests, writeBack, lifetime } = setup({
      unsent: () => [UNSENT],
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(100);

    expect(writeBack).toHaveBeenCalledExactlyOnceWith([UNSENT]);
    expect(steps.indexOf('read-unsent')).toBeLessThan(steps.indexOf('stop'));
    expect(steps.indexOf('write-drafts')).toBeLessThan(steps.indexOf('reload'));
    lifetime.unsubscribe();
  });

  it('does not write back a message that reached the server during the drain', async () => {
    let onItsWay: readonly PendingTextMessage[] = [UNSENT];
    const outgoing = vi
      .fn<() => boolean>()
      .mockImplementationOnce(() => true)
      .mockImplementation(() => {
        // The server accepted it inside the grace: no longer pending.
        onItsWay = [];
        return false;
      });
    const { requests, writeBack, lifetime } = setup({
      outgoing,
      unsent: () => onItsWay,
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(600);

    expect(writeBack).toHaveBeenCalledExactlyOnceWith([]);
    lifetime.unsubscribe();
  });

  it('still reloads when the drafts cannot be written', async () => {
    const { steps, requests, writeBack, lifetime } = setup({
      unsent: () => [UNSENT],
    });
    writeBack.mockImplementationOnce(() => {
      steps.push('write-drafts');
      return Promise.reject(new Error('quota'));
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(100);

    expect(steps).toEqual(HANDED_OVER);
    lifetime.unsubscribe();
  });

  it('still reloads when writing the drafts throws before it returns a promise', async () => {
    const { steps, requests, writeBack, lifetime } = setup({
      unsent: () => [UNSENT],
    });
    writeBack.mockImplementationOnce(() => {
      steps.push('write-drafts');
      throw new Error('a draft key could not be built');
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(100);

    expect(steps).toEqual(HANDED_OVER);
    lifetime.unsubscribe();
  });

  it('still reads the unsent text, stops the clients and reloads when sync will not pause', async () => {
    const { steps, requests, writeBack, lifetime } = setup({
      pauseFails: true,
      unsent: () => [UNSENT],
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(100);

    expect(steps).toEqual(HANDED_OVER);
    expect(writeBack).toHaveBeenCalledExactlyOnceWith([UNSENT]);
    lifetime.unsubscribe();
  });

  it('still stops the clients and reloads when the unsent text cannot be read', async () => {
    const { steps, requests, writeBack, lifetime } = setup({
      readFails: true,
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(100);

    expect(steps).toEqual(HANDED_OVER);
    expect(writeBack).toHaveBeenCalledExactlyOnceWith([]);
    lifetime.unsubscribe();
  });

  it('ends the drain and hands over when the outgoing work cannot be read', async () => {
    const { steps, requests, writeBack, lifetime } = setup({
      outgoing: () => {
        throw new Error('a room could not be read');
      },
      unsent: () => [UNSENT],
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(100);

    expect(steps).toEqual(HANDED_OVER);
    expect(writeBack).toHaveBeenCalledExactlyOnceWith([UNSENT]);
    lifetime.unsubscribe();
  });

  it('hands over once when another request arrives during the drain', async () => {
    const { requests, matrix, reload, lifetime } = setup({
      outgoing: () => true,
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(1_000);
    requests.next();
    await vi.advanceTimersByTimeAsync(SESSION_HANDOVER_DRAIN_MS + 1_000);

    expect(matrix.pauseSync).toHaveBeenCalledOnce();
    expect(matrix.stop).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
    lifetime.unsubscribe();
  });

  it('restarts the app at its root when the reload in place fails, so the lock is still freed', async () => {
    const { steps, requests, handleError, lifetime } = setup({
      reloadFails: true,
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(100);

    expect(steps).toEqual([...HANDED_OVER, 'restart-at-root']);
    expect(handleError).not.toHaveBeenCalled();
    lifetime.unsubscribe();
  });

  it('reports through the error handler when neither the reload nor the restart works', async () => {
    const { steps, requestHandover, handleError, lifetime } = setup({
      reloadFails: true,
      restartFails: true,
      realLock: true,
    });
    const sessionLock = TestBed.inject(SessionLockService);
    await firstValueFrom(sessionLock.acquire());

    requestHandover();
    await vi.advanceTimersByTimeAsync(100);

    expect(steps).toEqual([...HANDED_OVER, 'restart-at-root']);
    expect(handleError).toHaveBeenCalledOnce();
    // The handover still ends: the lifetime keeps answering requests.
    expect(lifetime.closed).toBe(false);
    // Its clients are stopped: held, the rooms page would send it to sign-in.
    expect(sessionLock.state()).toBe('releasing');
    lifetime.unsubscribe();
  });

  it('waits for the accounts still restoring in the background, then hands over', async () => {
    const { steps, requests, restoringAccounts, lifetime } = setup({
      restoringAccounts: true,
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(steps).toEqual([]);

    restoringAccounts.set(false);
    await vi.advanceTimersByTimeAsync(500);

    expect(steps).toEqual(HANDED_OVER);
    lifetime.unsubscribe();
  });

  it('waits for the Active Account restore of a start, then hands over', async () => {
    const { steps, requests, runtimeState, lifetime } = setup();
    runtimeState.set({
      phase: 'restoring',
      activeAccountId: '@me:hs',
      totalAccounts: 1,
      outcomes: [],
    });

    requests.next();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(steps).toEqual([]);

    runtimeState.set({
      phase: 'settled',
      result: { kind: 'no-accounts', accounts: [] },
    });
    await vi.advanceTimersByTimeAsync(500);

    expect(steps).toEqual(HANDED_OVER);
    lifetime.unsubscribe();
  });

  describe('while recovery is being set up or its new key is not confirmed as saved', () => {
    it('waits until the key is confirmed as saved, then hands over', async () => {
      const { steps, requests, lifetime } = setup();
      const release = TestBed.inject(TrustUnfinishedWorkService).hold(
        () => true,
      );

      requests.next();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(steps).toEqual([]);

      release();
      await vi.advanceTimersByTimeAsync(500);

      expect(steps).toEqual(HANDED_OVER);
      lifetime.unsubscribe();
    });

    it('keeps the session once the other tab has stopped waiting', async () => {
      const { steps, requestHandover, lifetime } = setup({ realLock: true });
      const sessionLock = TestBed.inject(SessionLockService);
      await firstValueFrom(sessionLock.acquire());
      const release = TestBed.inject(TrustUnfinishedWorkService).hold(
        () => true,
      );

      requestHandover();
      await vi.advanceTimersByTimeAsync(SESSION_HANDOVER_TIMEOUT_MS + 100);
      release();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(steps).toEqual([]);
      expect(sessionLock.state()).toBe('held');
      lifetime.unsubscribe();
    });
  });

  describe('while an erase or a sign-out is under way in this tab', () => {
    it('waits for it to settle, then hands over', async () => {
      const { steps, requests, lifecycleBusy, lifecycle, lifetime } = setup({
        lifecycleBusy: true,
      });

      requests.next();
      await vi.advanceTimersByTimeAsync(2_000);
      // Nothing paused, stopped or written while the destructive work runs.
      expect(steps).toEqual([]);

      lifecycle.set({
        phase: 'settled',
        attempt: 1,
        operation: 'signing-out-account',
        outcome: {
          kind: 'ready',
          accountId: '@me:hs',
          activeAccountId: null,
          remainingAccountIds: [],
        },
      });
      lifecycleBusy.set(false);
      await vi.advanceTimersByTimeAsync(500);

      expect(steps).toEqual(HANDED_OVER);
      lifetime.unsubscribe();
    });

    it('does not hand over at all when the erase it waited for restarts the app', async () => {
      const { steps, requests, reload, lifecycleBusy, lifecycle, lifetime } =
        setup({ lifecycleBusy: true });

      requests.next();
      await vi.advanceTimersByTimeAsync(1_000);
      lifecycle.set({
        phase: 'settled',
        attempt: 1,
        operation: 'resetting-installation',
        outcome: { kind: 'ready' },
      });
      lifecycleBusy.set(false);
      await vi.advanceTimersByTimeAsync(SESSION_HANDOVER_DRAIN_MS + 1_000);

      expect(steps).toEqual([]);
      expect(reload).not.toHaveBeenCalled();
      lifetime.unsubscribe();
    });

    it('hands over after an erase that left residue, which keeps the app running', async () => {
      const { steps, requests, lifecycleBusy, lifecycle, lifetime } = setup({
        lifecycleBusy: true,
      });

      requests.next();
      await vi.advanceTimersByTimeAsync(1_000);
      lifecycle.set({
        phase: 'settled',
        attempt: 1,
        operation: 'resetting-installation',
        outcome: {
          kind: 'partial-cleanup',
          issues: [{ scope: 'indexed-db', recovery: 'restart-application' }],
        },
      });
      lifecycleBusy.set(false);
      await vi.advanceTimersByTimeAsync(500);

      expect(steps).toEqual(HANDED_OVER);
      lifetime.unsubscribe();
    });

    it('gives up when it is still running after the handover timeout, and answers the next request', async () => {
      const { steps, requests, lifecycleBusy, lifetime } = setup({
        lifecycleBusy: true,
      });

      requests.next();
      await vi.advanceTimersByTimeAsync(SESSION_HANDOVER_TIMEOUT_MS - 100);
      expect(steps).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      // The requester has shown "Try again" by now; this tab never hands over half-wiped.
      lifecycleBusy.set(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(steps).toEqual([]);

      requests.next();
      expect(steps).toEqual(['pause-sync']);
      await vi.advanceTimersByTimeAsync(100);
      expect(steps).toEqual(HANDED_OVER);
      lifetime.unsubscribe();
    });

    it('answers the next request with the real session lock after giving up on one', async () => {
      const { steps, requestHandover, lifecycleBusy, lifetime } = setup({
        lifecycleBusy: true,
        realLock: true,
      });
      const sessionLock = TestBed.inject(SessionLockService);
      await firstValueFrom(sessionLock.acquire());

      requestHandover();
      expect(sessionLock.state()).toBe('releasing');
      await vi.advanceTimersByTimeAsync(SESSION_HANDOVER_TIMEOUT_MS + 100);
      expect(sessionLock.state()).toBe('held');
      lifecycleBusy.set(false);

      requestHandover();
      await vi.advanceTimersByTimeAsync(100);
      expect(steps).toEqual(HANDED_OVER);
      lifetime.unsubscribe();
    });

    it('answers a "Try again" that came while it waited, once it gives up, without another click', async () => {
      const { steps, requestHandover, lifecycleBusy, lifetime } = setup({
        lifecycleBusy: true,
        realLock: true,
      });
      const sessionLock = TestBed.inject(SessionLockService);
      await firstValueFrom(sessionLock.acquire());

      requestHandover();
      await vi.advanceTimersByTimeAsync(1_000);
      requestHandover();
      await vi.advanceTimersByTimeAsync(SESSION_HANDOVER_TIMEOUT_MS);
      expect(steps).toEqual([]);
      expect(sessionLock.state()).toBe('releasing');

      lifecycleBusy.set(false);
      await vi.advanceTimersByTimeAsync(500);
      expect(steps).toEqual(HANDED_OVER);
      lifetime.unsubscribe();
    });

    it('gives up on a remembered "Try again" too while it is still running, and holds the session', async () => {
      const { steps, requestHandover, writeBack, reload, lifetime } = setup({
        lifecycleBusy: true,
        realLock: true,
      });
      const sessionLock = TestBed.inject(SessionLockService);
      await firstValueFrom(sessionLock.acquire());

      requestHandover();
      await vi.advanceTimersByTimeAsync(1_000);
      requestHandover();
      await vi.advanceTimersByTimeAsync(SESSION_HANDOVER_TIMEOUT_MS);
      expect(sessionLock.state()).toBe('releasing');
      await vi.advanceTimersByTimeAsync(SESSION_HANDOVER_TIMEOUT_MS);

      expect(sessionLock.state()).toBe('held');
      expect(steps).toEqual([]);
      expect(writeBack).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
      lifetime.unsubscribe();
    });
  });

  it('reports a failure before the handover, holds the session again and hears the next request', async () => {
    const { steps, requestHandover, busyFails, handleError, lifetime } = setup({
      realLock: true,
    });
    const sessionLock = TestBed.inject(SessionLockService);
    await firstValueFrom(sessionLock.acquire());
    busyFails.set(true);

    requestHandover();
    await vi.advanceTimersByTimeAsync(100);

    expect(handleError).toHaveBeenCalledOnce();
    expect(steps).toEqual([]);
    expect(sessionLock.state()).toBe('held');

    busyFails.set(false);
    requestHandover();
    await vi.advanceTimersByTimeAsync(100);
    expect(steps).toEqual(HANDED_OVER);
    lifetime.unsubscribe();
  });
});
