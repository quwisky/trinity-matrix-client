import {
  ClientEvent,
  ConnectionError,
  EventStatus,
  MatrixEvent,
  MatrixEventEvent,
  RoomEvent,
  SyncState,
  createClient,
} from 'matrix-js-sdk';
import { SlidingSync } from 'matrix-js-sdk/lib/sliding-sync';
import { firstValueFrom } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { FeatureFlagsService } from '@trinity/platform-native';
import { pauseClientSync, resumeClientSync } from './outgoing-work';
import { SLIDING_SYNC_FEATURE } from './sliding-sync';
import {
  SESSION,
  SESSION_B,
  fakeClient,
  setup,
  startAccount,
} from './matrix-client.spec-harness';

// Spies that still run the real functions: the sliding sync tests watch who is paused.
vi.mock('./outgoing-work', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./outgoing-work')>();
  return {
    ...actual,
    pauseClientSync: vi.fn(actual.pauseClientSync),
    resumeClientSync: vi.fn(actual.resumeClientSync),
  };
});

// A controllable fake sync store (the real IndexedDBStore needs a browser IDB).
const storeMock = vi.hoisted(() => ({ startup: vi.fn(), destroy: vi.fn() }));

// Keep the real enums (ClientEvent/SyncState) but stub the client factory + store.
vi.mock('matrix-js-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('matrix-js-sdk')>();
  return {
    ...actual,
    createClient: vi.fn(),
    IndexedDBStore: class {
      startup = storeMock.startup;
      destroy = storeMock.destroy;
    },
  };
});

// The WASM preload is a no-op in tests (no real crypto engine). preloadCryptoWasm
// now lives in @trinity/util/matrix; partial-mock so its other exports stay real.
vi.mock('@trinity/util/matrix', async (importOriginal) => {
  const { of: rxOf } = await import('rxjs');
  return {
    ...(await importOriginal<typeof import('@trinity/util/matrix')>()),
    preloadCryptoWasm: () => rxOf(undefined),
  };
});

describe('MatrixClientService outgoing work', () => {
  beforeEach(() => {
    vi.mocked(createClient).mockReset();
    storeMock.startup.mockReset().mockResolvedValue(undefined);
    storeMock.destroy.mockReset().mockResolvedValue(undefined);
  });

  describe('counting messages waiting to send', () => {
    function waiting(body: string, offline = true): MatrixEvent {
      const echo = new MatrixEvent({
        type: 'm.room.message',
        content: { msgtype: 'm.text', body },
      });
      echo.status = EventStatus.NOT_SENT;
      echo.error = (
        offline ? new ConnectionError('offline') : new Error('refused')
      ) as never;
      return echo;
    }

    const room = (
      roomId: string,
      events: MatrixEvent[],
      inFlight: MatrixEvent[] = [],
    ) => ({
      roomId,
      txnToEvent: new Map(inFlight.map((event, i) => [`t${i}`, event])),
      getLiveTimeline: () => ({ getEvents: () => events }),
      getThreads: () => [{ liveTimeline: { getEvents: () => inFlight } }],
    });

    function clientWith(...rooms: ReturnType<typeof room>[]) {
      return { ...fakeClient(), getRooms: vi.fn().mockReturnValue(rooms) };
    }

    /** Report a local-echo change, as the SDK does through the client. */
    const echoUpdated = (
      client: ReturnType<typeof fakeClient>,
      event: MatrixEvent,
      oldStatus: EventStatus | null = null,
    ): void =>
      (
        client.on.mock.calls.find(
          ([evt]) => evt === RoomEvent.LocalEchoUpdated,
        )![1] as (
          event: MatrixEvent,
          room: unknown,
          oldEventId?: string,
          oldStatus?: EventStatus | null,
        ) => void
      )(event, {}, undefined, oldStatus);

    it('counts the waiting messages of every room', async () => {
      const client = clientWith(
        room('!a:hs', [waiting('one'), waiting('refused', false)]),
        room('!b:hs', [waiting('two')]),
      );
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION, 'replace'));

      echoUpdated(client, waiting('one'));

      expect(svc.waitingCount()).toBe(2);
    });

    it('counts a thread echo once', async () => {
      const reply = waiting('in a thread');
      const client = clientWith(room('!a:hs', [], [reply]));
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION, 'replace'));

      echoUpdated(client, reply);

      expect(svc.waitingCount()).toBe(1);
    });

    it('drops when a message is sent or cancelled', async () => {
      const sent = waiting('sent');
      const cancelled = waiting('cancelled');
      const client = clientWith(room('!a:hs', [sent, cancelled]));
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION, 'replace'));
      echoUpdated(client, sent);
      expect(svc.waitingCount()).toBe(2);

      sent.status = EventStatus.SENT;
      echoUpdated(client, sent, EventStatus.NOT_SENT);
      expect(svc.waitingCount()).toBe(1);

      cancelled.status = EventStatus.CANCELLED;
      echoUpdated(client, cancelled, EventStatus.NOT_SENT);
      expect(svc.waitingCount()).toBe(0);
    });

    it('follows the active account and stops listening when it is removed', async () => {
      const mine = clientWith(room('!a:hs', [waiting('mine')]));
      const yours = clientWith(
        room('!b:hs', [waiting('y1'), waiting('y2'), waiting('y3')]),
      );
      const { svc } = setup(mine, yours);
      await firstValueFrom(startAccount(svc, SESSION, 'replace'));
      await firstValueFrom(startAccount(svc, SESSION_B));
      echoUpdated(mine, waiting('m'));
      echoUpdated(yours, waiting('y'));

      svc.setActive(SESSION.userId);
      expect(svc.waitingCount()).toBe(1);
      svc.setActive(SESSION_B.userId);
      expect(svc.waitingCount()).toBe(3);

      await firstValueFrom(svc.remove(SESSION_B.userId));
      expect(yours.off).toHaveBeenCalledWith(
        RoomEvent.LocalEchoUpdated,
        expect.any(Function),
      );
    });

    it('does not rescan the rooms while an ordinary send goes through', async () => {
      const client = clientWith(room('!a:hs', []));
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION, 'replace'));
      const send = new MatrixEvent({
        type: 'm.room.message',
        content: { msgtype: 'm.text', body: 'hi' },
      });
      client.getRooms.mockClear();

      for (const [status, old] of [
        [EventStatus.ENCRYPTING, null],
        [EventStatus.SENDING, EventStatus.ENCRYPTING],
        [EventStatus.SENT, EventStatus.SENDING],
        [null, EventStatus.SENT],
      ] as const) {
        send.status = status;
        echoUpdated(client, send, old);
      }

      expect(client.getRooms).not.toHaveBeenCalled();
    });

    it('stops listening when the client stops', async () => {
      const client = clientWith();
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION, 'replace'));

      await firstValueFrom(svc.stop());

      expect(client.off).toHaveBeenCalledWith(
        RoomEvent.LocalEchoUpdated,
        expect.any(Function),
      );
    });

    it('stops listening when the start fails', async () => {
      const client = clientWith();
      client.startClient.mockRejectedValue(new Error('no'));
      const { svc } = setup(client);

      await expect(
        firstValueFrom(startAccount(svc, SESSION, 'replace')),
      ).rejects.toThrow();

      expect(client.off).toHaveBeenCalledWith(
        RoomEvent.LocalEchoUpdated,
        expect.any(Function),
      );
    });

    describe('encrypted non-messages', () => {
      const listenerOf = (client: ReturnType<typeof clientWith>) =>
        client.on.mock.calls.find(
          ([event]) => event === MatrixEventEvent.Decrypted,
        )?.[1];

      it('remembers them from before the client starts', async () => {
        const client = clientWith();
        const { svc } = setup(client);
        client.startClient.mockImplementation(async () => {
          expect(listenerOf(client)).toBeDefined();
        });

        await firstValueFrom(startAccount(svc, SESSION, 'replace'));

        expect(client.startClient).toHaveBeenCalled();
      });

      it('stops remembering when the account is removed', async () => {
        const client = clientWith();
        const { svc } = setup(client);
        await firstValueFrom(startAccount(svc, SESSION, 'replace'));

        await firstValueFrom(svc.remove(SESSION.userId));

        expect(client.off).toHaveBeenCalledWith(
          MatrixEventEvent.Decrypted,
          listenerOf(client),
        );
      });

      it('stops remembering when the runtime stops', async () => {
        const client = clientWith();
        const { svc } = setup(client);
        await firstValueFrom(startAccount(svc, SESSION, 'replace'));

        await firstValueFrom(svc.stop());

        expect(client.off).toHaveBeenCalledWith(
          MatrixEventEvent.Decrypted,
          listenerOf(client),
        );
      });

      it('stops remembering when the start fails', async () => {
        const client = clientWith();
        client.startClient.mockRejectedValue(new Error('no'));
        const { svc } = setup(client);

        await expect(
          firstValueFrom(startAccount(svc, SESSION, 'replace')),
        ).rejects.toThrow();

        expect(client.off).toHaveBeenCalledWith(
          MatrixEventEvent.Decrypted,
          listenerOf(client),
        );
      });
    });
  });

  describe('resending messages that failed offline', () => {
    function waiting(body: string): MatrixEvent {
      const echo = new MatrixEvent({
        type: 'm.room.message',
        content: { msgtype: 'm.text', body },
      });
      echo.status = EventStatus.NOT_SENT;
      echo.error = new ConnectionError('offline') as never;
      return echo;
    }

    /** A live client whose one room holds `count` texts that failed with a ConnectionError. */
    async function offlineClient(count = 1) {
      const echoes = Array.from({ length: count }, (_, i) => waiting(`m${i}`));
      const room = {
        roomId: '!room:hs',
        getLiveTimeline: () => ({ getEvents: () => echoes }),
        getThreads: () => [],
        // Joined and already encrypted, so the encryption repair a sync runs passes it over.
        getMyMembership: () => 'join',
        hasEncryptionStateEvent: () => true,
      };
      const client = {
        ...fakeClient(),
        getRooms: vi.fn().mockReturnValue([room]),
        resendEvent: vi.fn().mockResolvedValue(undefined),
      };
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION, 'replace'));
      const onSync = client.on.mock.calls.find(
        ([evt]) => evt === ClientEvent.Sync,
      )![1] as (state: SyncState, previous: SyncState | null) => void;
      let current: SyncState | null = null;
      /** Report each state in turn, as the SDK does, with the one before it. */
      const sync = (...states: SyncState[]): void => {
        for (const state of states) {
          onSync(state, current);
          current = state;
        }
      };
      const onEcho = client.on.mock.calls.find(
        ([evt]) => evt === RoomEvent.LocalEchoUpdated,
      )![1] as (
        event: MatrixEvent,
        room: unknown,
        oldEventId: string | undefined,
        oldStatus: EventStatus,
      ) => void;
      /** Report each echo's send failing, as the SDK does, so the account counts it waiting. */
      const fail = (): void => {
        for (const echo of echoes) {
          onEcho(echo, room, undefined, EventStatus.SENDING);
        }
      };
      return { svc, client, sync, fail };
    }

    /** A `resendEvent` result the test settles itself. */
    function pending() {
      let release!: () => void;
      const promise = new Promise<void>((resolve) => (release = resolve));
      return { promise, release };
    }

    const flush = () => new Promise((resolve) => setTimeout(resolve));

    it.each([SyncState.Reconnecting, SyncState.Error, SyncState.Catchup])(
      'resends once when sync returns from %s',
      async (lost) => {
        const { client, sync } = await offlineClient();

        sync(SyncState.Prepared, SyncState.Syncing, lost, SyncState.Syncing);
        await vi.waitFor(() => expect(client.resendEvent).toHaveBeenCalled());
        sync(SyncState.Syncing);
        await flush();

        expect(client.resendEvent).toHaveBeenCalledOnce();
      },
    );

    it('resends once when the app started offline and its first sync arrives', async () => {
      const { client, sync } = await offlineClient();

      // The cached sync prepares; the first /sync that gets through prepares again.
      sync(
        SyncState.Prepared,
        SyncState.Error,
        SyncState.Prepared,
        SyncState.Syncing,
      );
      await flush();

      expect(client.resendEvent).toHaveBeenCalledOnce();
    });

    it('lets a second reconnect resend only after the first run ends', async () => {
      const { client, sync } = await offlineClient();
      const first = pending();
      client.resendEvent.mockReturnValueOnce(first.promise);

      sync(SyncState.Reconnecting, SyncState.Syncing);
      await vi.waitFor(() => expect(client.resendEvent).toHaveBeenCalled());
      sync(SyncState.Error, SyncState.Syncing);
      await flush();
      expect(client.resendEvent).toHaveBeenCalledOnce();

      first.release();
      await vi.waitFor(() =>
        expect(client.resendEvent).toHaveBeenCalledTimes(2),
      );
    });

    it('resends a message that failed while sync stayed up, on the next sync', async () => {
      const { client, sync, fail } = await offlineClient();
      sync(SyncState.Prepared, SyncState.Syncing);

      fail();
      sync(SyncState.Syncing);
      await flush();

      expect(client.resendEvent).toHaveBeenCalledOnce();
    });

    it('chains no resend on a sync while the account has nothing waiting', async () => {
      // The room still lists an echo, but the account's count says none waits.
      const { client, sync } = await offlineClient();

      sync(SyncState.Prepared, SyncState.Syncing, SyncState.Syncing);
      await flush();

      expect(client.resendEvent).not.toHaveBeenCalled();
    });

    it('queues at most one more resend however many syncs arrive mid-run', async () => {
      const { client, sync, fail } = await offlineClient();
      const first = pending();
      client.resendEvent.mockReturnValueOnce(first.promise);
      sync(SyncState.Prepared, SyncState.Syncing);
      fail();

      sync(SyncState.Syncing);
      await vi.waitFor(() => expect(client.resendEvent).toHaveBeenCalled());
      sync(SyncState.Syncing, SyncState.Syncing, SyncState.Syncing);
      first.release();
      await flush();

      // The run in flight, then the one queued behind it; the rest were not added.
      expect(client.resendEvent).toHaveBeenCalledTimes(2);
    });

    it('pauses before it resends again after a send that failed for now', async () => {
      vi.useFakeTimers();
      try {
        const { client, sync, fail } = await offlineClient();
        client.resendEvent.mockRejectedValue(new ConnectionError('down'));
        sync(SyncState.Prepared, SyncState.Syncing);
        fail();

        // The second sync arrives while the first run is under way.
        sync(SyncState.Syncing, SyncState.Syncing);
        await vi.advanceTimersByTimeAsync(29_000);
        sync(SyncState.Syncing);
        await vi.advanceTimersByTimeAsync(0);
        expect(client.resendEvent).toHaveBeenCalledOnce();

        await vi.advanceTimersByTimeAsync(1_000);
        sync(SyncState.Syncing);
        await vi.advanceTimersByTimeAsync(0);
        expect(client.resendEvent).toHaveBeenCalledTimes(2);

        // Back from a disconnect: whatever failed the sends may be over.
        sync(SyncState.Reconnecting, SyncState.Syncing);
        await vi.advanceTimersByTimeAsync(0);
        expect(client.resendEvent).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not resend on the first sync', async () => {
      const { client, sync } = await offlineClient();

      sync(SyncState.Prepared, SyncState.Syncing);
      await flush();

      expect(client.resendEvent).not.toHaveBeenCalled();
    });

    it('does not resend on a sync that follows another', async () => {
      const { client, sync } = await offlineClient();

      sync(SyncState.Syncing, SyncState.Syncing);
      await flush();

      expect(client.resendEvent).not.toHaveBeenCalled();
    });

    it('sends nothing more once the account is removed mid-run', async () => {
      const { svc, client, sync } = await offlineClient(2);
      const first = pending();
      client.resendEvent.mockReturnValueOnce(first.promise);

      sync(SyncState.Reconnecting, SyncState.Syncing);
      await vi.waitFor(() => expect(client.resendEvent).toHaveBeenCalled());
      await firstValueFrom(svc.remove('@me:hs'));
      first.release();
      await flush();

      expect(client.resendEvent).toHaveBeenCalledOnce();
    });

    it('sends nothing more once sync is paused mid-run', async () => {
      const { svc, client, sync } = await offlineClient(2);
      const first = pending();
      client.resendEvent.mockReturnValueOnce(first.promise);

      sync(SyncState.Reconnecting, SyncState.Syncing);
      await vi.waitFor(() => expect(client.resendEvent).toHaveBeenCalled());
      svc.pauseSync();
      first.release();
      await flush();

      expect(client.resendEvent).toHaveBeenCalledOnce();
    });

    it('never runs a queued resend after stop()', async () => {
      const { svc, client, sync } = await offlineClient();
      const first = pending();
      client.resendEvent.mockReturnValueOnce(first.promise);

      sync(SyncState.Reconnecting, SyncState.Syncing);
      await vi.waitFor(() => expect(client.resendEvent).toHaveBeenCalled());
      sync(SyncState.Reconnecting, SyncState.Syncing);
      await firstValueFrom(svc.stop());
      first.release();
      await flush();

      expect(client.resendEvent).toHaveBeenCalledOnce();
    });
  });

  describe('pausing a sliding sync', () => {
    function slidingClient() {
      return {
        ...fakeClient(),
        getVersions: vi.fn().mockResolvedValue({
          versions: [],
          unstable_features: { [SLIDING_SYNC_FEATURE]: true },
        }),
      };
    }

    async function slidingAccount() {
      const client = slidingClient();
      const { svc } = setup(client as never);
      TestBed.inject(FeatureFlagsService).setSlidingSync(true);
      await firstValueFrom(startAccount(svc, SESSION, 'replace'));
      const sliding = svc.slidingSyncFor(SESSION.userId);
      expect(sliding).toBeInstanceOf(SlidingSync);
      const stop = vi.spyOn(sliding!, 'stop').mockImplementation(() => {});
      return { svc, client, stop };
    }

    beforeEach(() => {
      vi.mocked(pauseClientSync).mockClear();
      vi.mocked(resumeClientSync).mockClear();
    });

    it('pauseSync stops a sliding sync', async () => {
      const { svc, client, stop } = await slidingAccount();

      svc.pauseSync();

      expect(stop).toHaveBeenCalledOnce();
      expect(pauseClientSync).not.toHaveBeenCalledWith(client);
    });

    it('suspending pauses each sliding sync account', async () => {
      const { svc, client, stop } = await slidingAccount();
      const pause = vi
        .spyOn(svc.slidingSyncFor(SESSION.userId)!, 'pause')
        .mockImplementation(() => {});

      svc.suspendSync();

      expect(pause).toHaveBeenCalledOnce();
      expect(stop).not.toHaveBeenCalled();
      expect(pauseClientSync).not.toHaveBeenCalledWith(client);
    });

    it('resuming restarts sliding sync, the active account first, and marks it catching up', async () => {
      const { svc } = setup(slidingClient() as never, slidingClient() as never);
      TestBed.inject(FeatureFlagsService).setSlidingSync(true);
      await firstValueFrom(startAccount(svc, SESSION, 'replace'));
      await firstValueFrom(startAccount(svc, SESSION_B));
      svc.setActive(SESSION_B.userId);
      const started: string[] = [];
      for (const { userId } of [SESSION, SESSION_B]) {
        const sliding = svc.slidingSyncFor(userId)!;
        vi.spyOn(sliding, 'pause').mockImplementation(() => {});
        vi.spyOn(sliding, 'start').mockImplementation(async () => {
          started.push(userId);
        });
      }

      svc.suspendSync();
      expect(started).toEqual([]);
      svc.resumeSync();

      expect(started).toEqual([SESSION_B.userId, SESSION.userId]);
      expect(svc.catchingUp()).toBe(true);
    });

    it('resuming without a suspension leaves sliding sync alone', async () => {
      const { svc } = await slidingAccount();
      const start = vi
        .spyOn(svc.slidingSyncFor(SESSION.userId)!, 'start')
        .mockResolvedValue();

      svc.resumeSync();

      expect(start).not.toHaveBeenCalled();
    });

    it('a sliding account that finishes starting while suspended starts paused', async () => {
      const client = slidingClient();
      const { svc } = setup(client as never);
      TestBed.inject(FeatureFlagsService).setSlidingSync(true);
      const pause = vi
        .spyOn(SlidingSync.prototype, 'pause')
        .mockImplementation(() => {});
      const start = vi
        .spyOn(SlidingSync.prototype, 'start')
        .mockResolvedValue();
      svc.suspendSync();

      await firstValueFrom(startAccount(svc, SESSION, 'replace'));

      expect(pause).toHaveBeenCalledOnce();
      expect(pauseClientSync).not.toHaveBeenCalledWith(client);
      start.mockClear();
      svc.resumeSync();
      expect(start).toHaveBeenCalledOnce();
      pause.mockRestore();
      start.mockRestore();
    });

    it('a handover pause still stops sliding sync for good', async () => {
      const { svc, stop } = await slidingAccount();
      const start = vi
        .spyOn(svc.slidingSyncFor(SESSION.userId)!, 'start')
        .mockResolvedValue();

      svc.pauseSync();
      svc.resumeSync();

      expect(stop).toHaveBeenCalledOnce();
      expect(start).not.toHaveBeenCalled();
    });

    it('a sliding sync that finishes starting during a handover is stopped', async () => {
      const client = slidingClient();
      const { svc } = setup(client as never);
      TestBed.inject(FeatureFlagsService).setSlidingSync(true);
      const stop = vi
        .spyOn(SlidingSync.prototype, 'stop')
        .mockImplementation(() => {});
      svc.pauseSync();

      await firstValueFrom(startAccount(svc, SESSION, 'replace'));

      expect(stop).toHaveBeenCalledOnce();
      expect(pauseClientSync).not.toHaveBeenCalledWith(client);
      stop.mockRestore();
    });

    describe('with a classic account beside it', () => {
      async function both() {
        const classic = { ...fakeClient(), syncApi: { stop: vi.fn() } };
        const sliding = slidingClient();
        const { svc } = setup(classic as never, sliding as never);
        await firstValueFrom(startAccount(svc, SESSION, 'replace'));
        // Flagged only now, so the first account started on classic sync.
        TestBed.inject(FeatureFlagsService).setSlidingSync(true);
        await firstValueFrom(startAccount(svc, SESSION_B));
        expect(svc.slidingSyncFor(SESSION.userId)).toBeNull();
        const stop = vi
          .spyOn(svc.slidingSyncFor(SESSION_B.userId)!, 'stop')
          .mockImplementation(() => {});
        return { svc, classic, stop };
      }

      it('pauseSync pauses the classic one and stops the sliding one', async () => {
        const { svc, classic, stop } = await both();

        svc.pauseSync();

        expect(pauseClientSync).toHaveBeenCalledWith(classic);
        expect(stop).toHaveBeenCalledOnce();
      });

      it('suspend and resume pause and restart each in its own way', async () => {
        const { svc, classic, stop } = await both();
        const sliding = svc.slidingSyncFor(SESSION_B.userId)!;
        const pause = vi.spyOn(sliding, 'pause').mockImplementation(() => {});
        const start = vi.spyOn(sliding, 'start').mockResolvedValue();

        svc.suspendSync();
        svc.resumeSync();

        expect(pauseClientSync).toHaveBeenCalledWith(classic);
        expect(resumeClientSync).toHaveBeenCalledWith(classic);
        expect(pauseClientSync).toHaveBeenCalledTimes(1);
        expect(pause).toHaveBeenCalledOnce();
        expect(start).toHaveBeenCalledOnce();
        expect(stop).not.toHaveBeenCalled();
      });
    });
  });
});
