import { signal } from '@angular/core';
import { liveConsumers } from '@trinity/testing';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router, type Event } from '@angular/router';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { TrnToastService } from '@trinity/components/overlay';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import {
  AppLockService,
  type AppLockStatus,
  type NotificationText,
} from '@trinity/data-access/app-lock';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  NativePushLifetime,
  NotificationService,
  PushHandoffService,
  invitationEventId,
  type NativePushActivation,
  type NativePushLifetimeEvent,
  type NotificationRuntimeEvent,
} from '@trinity/data-access/notifications';
import { UnreadAggregatorService } from '@trinity/data-access/room-library';
import { ConversationRuntime } from '@trinity/data-access/timeline';
import { HostLifecycleService } from '@trinity/runtime/host';
import { MockProvider } from 'ng-mocks';
import {
  BehaviorSubject,
  EMPTY,
  Subject,
  type Subscription,
  filter,
  map,
  of,
  take,
  throwError,
  type Observable,
} from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CapabilityHealthService } from '../capability-health.service';
import { NotificationSessionService } from './notification-session.service';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';

interface FocusedConversation {
  readonly key: { readonly accountId: string; readonly roomId: string };
}

/**
 * App lock's state, with `whenUnlocked` following it as the real service's does, and its
 * effective Notification text.
 */
function fakeAppLock(initial: AppLockStatus, text: NotificationText = 'show') {
  const status = signal(initial);
  const changes = new BehaviorSubject(initial);
  const mode = signal<NotificationText>(text);
  return {
    mode,
    set(next: AppLockStatus): void {
      status.set(next);
      changes.next(next);
    },
    provider: MockProvider(AppLockService, {
      status: status.asReadonly() as never,
      effectiveNotificationText: mode.asReadonly() as never,
      whenUnlocked: () =>
        changes.pipe(
          filter((next) => next === 'off' || next === 'unlocked'),
          take(1),
          map(() => undefined),
        ),
    }),
  };
}

let lifetime: Subscription | undefined;

describe('NotificationSessionService', () => {
  afterEach(() => {
    lifetime?.unsubscribe();
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  type LifecycleEvent = { readonly kind: 'active' | 'background' };

  function setup(
    options: {
      status?: AppLockStatus;
      text?: NotificationText;
      /** The account's own membership in the tapped room; null while its cache lacks the room. */
      membership?: string | null;
      /** The accounts with a live client. */
      live?: readonly string[];
      restoring?: readonly string[];
      writeNotificationText?: (mode: NotificationText) => Observable<void>;
      notificationTextLost?: Observable<void>;
      beforeRun?: (
        lifecycle: Subject<LifecycleEvent>,
        appLock: ReturnType<typeof fakeAppLock>,
      ) => void;
    } = {},
  ) {
    const appLock = fakeAppLock(options.status ?? 'off', options.text);
    const notifications = new Subject<NotificationRuntimeEvent>();
    const pushes = new Subject<NativePushLifetimeEvent>();
    const lifecycle = new Subject<LifecycleEvent>();
    options.beforeRun?.(lifecycle, appLock);
    const writeNotificationText = vi.fn(
      options.writeNotificationText ??
        ((_mode: NotificationText): Observable<void> => of(void 0)),
    );
    const clearDelivered = vi.fn((): Observable<void> => of(void 0));
    const view = signal({});
    const committed = { inApp: false };
    const routes = new Subject<Event>();
    const surfaceOpened = new Subject<unknown>();
    const live = signal(options.live ?? ['@me:hs']);
    const restoring = signal<ReadonlySet<string>>(new Set(options.restoring));
    const room = {
      membership:
        options.membership === undefined ? 'join' : options.membership,
    };
    const serverSynced = signal(false);
    const current = signal<ReadonlySet<string>>(new Set());
    const softLoggedOut = signal<readonly string[]>([]);
    const unread = signal<ReadonlyMap<string, number>>(new Map());
    const writeUnread = vi.fn(
      (_counts: ReadonlyMap<string, number>): Observable<void> => of(void 0),
    );
    const focused = signal<FocusedConversation | null>(null);
    const navigate = vi.fn((_intent: unknown) =>
      of({ kind: 'ready' as const }),
    );
    const report = vi.fn();
    const incident = vi.fn();
    const clearRoom = vi.fn(
      (_userId: string, _roomId: string): Observable<void> => of(void 0),
    );
    const refreshBeforeBackground = vi.fn((): Observable<void> => of(void 0));
    const adoptOnResume = vi.fn((): Observable<void> => of(void 0));
    const bringForward = vi
      .spyOn(window, 'focus')
      .mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        NotificationSessionService,
        MockProvider(MatrixClientService, {
          accountIds: live,
          clientFor: (accountId: string) =>
            live().includes(accountId)
              ? ({
                  getRoom: () =>
                    room.membership
                      ? { getMyMembership: () => room.membership }
                      : null,
                } as never)
              : null,
          serverSynced: () => serverSynced(),
          roomsCurrent: (id) => current().has(id),
          softLoggedOut: softLoggedOut.asReadonly(),
        }),
        MockProvider(AccountRuntimeService, {
          restoringAccountIds: restoring,
        }),
        MockProvider(NotificationService, {
          run: () => notifications as never,
        }),
        MockProvider(NativePushLifetime, { run: () => pushes as never }),
        MockProvider(PushHandoffService, {
          run: () => EMPTY,
          clearRoom,
          refreshBeforeBackground,
          adoptOnResume,
          writeNotificationText,
          writeUnread,
          clearDelivered,
          notificationTextLost: options.notificationTextLost ?? EMPTY,
        }),
        MockProvider(UnreadAggregatorService, {
          unreadByAccount: unread.asReadonly(),
        }),
        MockProvider(ConversationRuntime, {
          focused: focused.asReadonly() as never,
        }),
        MockProvider(HostLifecycleService, {
          events: lifecycle.asObservable(),
        }),
        MockProvider(WorkspaceNavigationService, {
          navigate: navigate as never,
          view: view as never,
          applicationSurfaceOpened: surfaceOpened,
          get committedInApp() {
            return committed.inApp;
          },
        }),
        MockProvider(Router, { events: routes }),
        MockProvider(CapabilityHealthService, { report, incident }),
        MockProvider(TrnToastService),
        appLock.provider,
      ],
    });
    const open = (accountId: string, roomId: string): void => {
      focused.set({ key: { accountId, roomId } });
      TestBed.tick();
    };
    lifetime = TestBed.inject(NotificationSessionService).run().subscribe();
    TestBed.tick();
    /**
     * Workspace commits a view: one the person opened, or the start restoring its own. The
     * command that asked for it settles in the same turn, before any effect runs.
     */
    const commitView = (by: 'person' | 'start', settle?: () => void): void => {
      committed.inApp = by === 'person';
      view.set({});
      settle?.();
      TestBed.tick();
    };
    const tap = (roomId: string, eventId = '$e'): void =>
      notifications.next({
        kind: 'activated',
        destination: { accountId: '@me:hs', roomId, eventId },
      });
    return {
      focused,
      lifecycle,
      clearRoom,
      refreshBeforeBackground,
      adoptOnResume,
      open,
      lifetime,
      appLock,
      writeNotificationText,
      current,
      softLoggedOut,
      unread,
      writeUnread,
      clearDelivered,
      notifications,
      pushes,
      navigate,
      restoring,
      room,
      serverSynced,
      report,
      incident,
      commitView,
      routes,
      surfaceOpened,
      bringForward,
      tap,
    };
  }

  describe('the unread count mirror', () => {
    const last = (h: ReturnType<typeof setup>) =>
      Object.fromEntries(h.writeUnread.mock.lastCall?.[0] ?? []);

    it('writes the count of each account once its rooms are current', () => {
      const h = setup();
      h.unread.set(
        new Map([
          ['@me:hs', 3],
          ['@b:hs', 1],
        ]),
      );
      TestBed.tick();
      expect(last(h)).toEqual({});

      h.current.set(new Set(['@me:hs']));
      TestBed.tick();
      expect(last(h)).toEqual({ '@me:hs': 3 });

      h.current.set(new Set(['@me:hs', '@b:hs']));
      TestBed.tick();
      expect(last(h)).toEqual({ '@me:hs': 3, '@b:hs': 1 });
    });

    it('corrects an unchanged count after a resume and as the app leaves', () => {
      const h = setup();
      h.unread.set(new Map([['@me:hs', 3]]));
      h.current.set(new Set(['@me:hs']));
      TestBed.tick();

      h.current.set(new Set());
      TestBed.tick();
      h.lifecycle.next({ kind: 'background' });
      expect(last(h)).toEqual({});

      h.current.set(new Set(['@me:hs']));
      TestBed.tick();
      expect(last(h)).toEqual({ '@me:hs': 3 });

      h.writeUnread.mockClear();
      h.lifecycle.next({ kind: 'background' });
      expect(last(h)).toEqual({ '@me:hs': 3 });
    });

    it('counts nothing for an account that must sign in again', () => {
      const h = setup();
      h.softLoggedOut.set(['@me:hs']);
      TestBed.tick();
      expect(last(h)).toEqual({ '@me:hs': 0 });
    });
  });

  describe('the notification text mirror', () => {
    it('mirrors the notification text and clears notifications only when it gets more private', () => {
      const { appLock, writeNotificationText, clearDelivered } = setup({
        text: 'show',
      });
      expect(writeNotificationText).toHaveBeenCalledOnce();
      expect(writeNotificationText).toHaveBeenLastCalledWith('show');
      expect(clearDelivered).not.toHaveBeenCalled();

      appLock.mode.set('hide-on-lock-screen');
      TestBed.tick();
      expect(writeNotificationText).toHaveBeenLastCalledWith(
        'hide-on-lock-screen',
      );
      expect(clearDelivered).toHaveBeenCalledOnce();

      appLock.mode.set('always-hide');
      TestBed.tick();
      expect(writeNotificationText).toHaveBeenLastCalledWith('always-hide');
      expect(clearDelivered).toHaveBeenCalledTimes(2);
      expect(writeNotificationText.mock.invocationCallOrder[2]).toBeLessThan(
        clearDelivered.mock.invocationCallOrder[1],
      );

      appLock.mode.set('show');
      TestBed.tick();
      expect(writeNotificationText).toHaveBeenLastCalledWith('show');
      expect(clearDelivered).toHaveBeenCalledTimes(2);
    });

    it('writes nothing until App lock has loaded, then the loaded mode', () => {
      const { appLock, writeNotificationText } = setup({
        status: 'unknown',
        text: 'always-hide',
      });
      expect(writeNotificationText).not.toHaveBeenCalled();

      appLock.mode.set('hide-on-lock-screen');
      appLock.set('locked');
      TestBed.tick();
      expect(writeNotificationText).toHaveBeenCalledOnce();
      expect(writeNotificationText).toHaveBeenLastCalledWith(
        'hide-on-lock-screen',
      );
    });

    it('writes nothing again for the same mode, and nothing after the session ends', () => {
      const { appLock, writeNotificationText, lifetime } = setup();
      appLock.set('locked');
      TestBed.tick();
      appLock.set('unlocked');
      TestBed.tick();
      expect(writeNotificationText).toHaveBeenCalledOnce();

      lifetime.unsubscribe();
      appLock.mode.set('always-hide');
      TestBed.tick();
      expect(writeNotificationText).toHaveBeenCalledOnce();
    });

    it('writes a refused mode again when App lock reports in again', async () => {
      let refuse = true;
      const { appLock, writeNotificationText } = setup({
        writeNotificationText: () =>
          refuse ? throwError(() => new Error('refused')) : of(void 0),
      });
      expect(writeNotificationText).toHaveBeenCalledOnce();
      refuse = false;
      await Promise.resolve();

      appLock.set('locked');
      TestBed.tick();
      expect(writeNotificationText).toHaveBeenCalledTimes(2);
      expect(writeNotificationText).toHaveBeenLastCalledWith('show');

      appLock.set('unlocked');
      TestBed.tick();
      expect(writeNotificationText).toHaveBeenCalledTimes(2);
    });

    it('writes the mode again after the store lost it', () => {
      const lost = new Subject<void>();
      const { appLock, writeNotificationText } = setup({
        notificationTextLost: lost,
      });
      expect(writeNotificationText).toHaveBeenCalledOnce();
      lost.next();

      appLock.set('locked');
      TestBed.tick();
      expect(writeNotificationText).toHaveBeenCalledTimes(2);
      expect(writeNotificationText).toHaveBeenLastCalledWith('show');
    });

    it('still clears on a more private change after an earlier write was refused', async () => {
      let refuse = true;
      const { appLock, writeNotificationText, clearDelivered } = setup({
        writeNotificationText: () =>
          refuse ? throwError(() => new Error('refused')) : of(void 0),
      });
      refuse = false;
      await Promise.resolve();

      appLock.mode.set('always-hide');
      TestBed.tick();
      expect(writeNotificationText).toHaveBeenLastCalledWith('always-hide');
      expect(clearDelivered).toHaveBeenCalledOnce();
    });

    it('still clears delivered notifications, and keeps mirroring, after a write fails', () => {
      let fail = false;
      const { appLock, writeNotificationText, clearDelivered } = setup({
        writeNotificationText: () =>
          fail ? throwError(() => new Error('refused')) : of(void 0),
      });
      fail = true;
      appLock.mode.set('always-hide');
      TestBed.tick();
      expect(writeNotificationText).toHaveBeenLastCalledWith('always-hide');
      expect(clearDelivered).toHaveBeenCalledOnce();

      fail = false;
      appLock.mode.set('show');
      TestBed.tick();
      expect(writeNotificationText).toHaveBeenLastCalledWith('show');
      expect(writeNotificationText).toHaveBeenCalledTimes(3);
    });
  });

  it("clears a room's delivered notifications once each time it becomes the active room", () => {
    const { focused, clearRoom, open, lifetime } = setup();
    expect(clearRoom).not.toHaveBeenCalled();

    open('@me:hs', '!a:hs');
    // Workspace re-focusing the same room is not a new activation.
    open('@me:hs', '!a:hs');
    open('@me:hs', '!b:hs');
    focused.set(null);
    TestBed.tick();
    open('@me:hs', '!a:hs');

    expect(clearRoom.mock.calls).toEqual([
      ['@me:hs', '!a:hs'],
      ['@me:hs', '!b:hs'],
      ['@me:hs', '!a:hs'],
    ]);

    lifetime.unsubscribe();
    open('@me:hs', '!c:hs');
    expect(clearRoom).toHaveBeenCalledTimes(3);
  });

  it('clears the open room again when the app returns to the foreground', () => {
    const { lifecycle, clearRoom, open, lifetime } = setup();
    open('@me:hs', '!a:hs');
    clearRoom.mockClear();

    // Pushes for the open room arrived as native notifications while the app was hidden.
    lifecycle.next({ kind: 'background' });
    expect(clearRoom).not.toHaveBeenCalled();
    lifecycle.next({ kind: 'active' });
    expect(clearRoom.mock.calls).toEqual([['@me:hs', '!a:hs']]);

    lifetime.unsubscribe();
    lifecycle.next({ kind: 'background' });
    lifecycle.next({ kind: 'active' });
    expect(clearRoom).toHaveBeenCalledOnce();
  });

  it('clears nothing on return to the foreground when no room is open', () => {
    const { lifecycle, clearRoom } = setup();

    lifecycle.next({ kind: 'background' });
    lifecycle.next({ kind: 'active' });

    expect(clearRoom).not.toHaveBeenCalled();
  });

  it('refreshes tokens for the push handoff each time the app goes to the background', () => {
    const { lifecycle, refreshBeforeBackground, lifetime } = setup();

    lifecycle.next({ kind: 'background' });
    lifecycle.next({ kind: 'active' });
    lifecycle.next({ kind: 'background' });
    expect(refreshBeforeBackground).toHaveBeenCalledTimes(2);

    lifetime.unsubscribe();
    lifecycle.next({ kind: 'background' });
    expect(refreshBeforeBackground).toHaveBeenCalledTimes(2);
  });

  it('does not start a second refresh while the first is still running', () => {
    const { lifecycle, refreshBeforeBackground } = setup();
    const pending = new Subject<void>();
    refreshBeforeBackground.mockReturnValueOnce(pending);

    lifecycle.next({ kind: 'background' });
    lifecycle.next({ kind: 'active' });
    lifecycle.next({ kind: 'background' });
    expect(refreshBeforeBackground).toHaveBeenCalledOnce();

    pending.complete();
    lifecycle.next({ kind: 'background' });
    expect(refreshBeforeBackground).toHaveBeenCalledTimes(2);
  });

  it('keeps refreshing and clearing after a refresh fails', () => {
    const { lifecycle, refreshBeforeBackground, clearRoom, open } = setup();
    open('@me:hs', '!a:hs');
    clearRoom.mockClear();
    refreshBeforeBackground.mockReturnValueOnce(
      throwError(() => new Error('offline')),
    );

    lifecycle.next({ kind: 'background' });
    lifecycle.next({ kind: 'active' });
    lifecycle.next({ kind: 'background' });

    expect(refreshBeforeBackground).toHaveBeenCalledTimes(2);
    expect(clearRoom.mock.calls).toEqual([['@me:hs', '!a:hs']]);
  });

  it('adopts native tokens when the app returns to the foreground', () => {
    const { lifecycle, adoptOnResume, lifetime } = setup();

    lifecycle.next({ kind: 'background' });
    expect(adoptOnResume).not.toHaveBeenCalled();
    lifecycle.next({ kind: 'active' });
    lifecycle.next({ kind: 'active' });
    expect(adoptOnResume).toHaveBeenCalledTimes(2);

    lifetime.unsubscribe();
    lifecycle.next({ kind: 'active' });
    expect(adoptOnResume).toHaveBeenCalledTimes(2);
  });

  it('does not start a second adoption while the first is still running', () => {
    const { lifecycle, adoptOnResume } = setup();
    const pending = new Subject<void>();
    adoptOnResume.mockReturnValueOnce(pending);

    lifecycle.next({ kind: 'active' });
    lifecycle.next({ kind: 'active' });
    expect(adoptOnResume).toHaveBeenCalledOnce();

    pending.complete();
    lifecycle.next({ kind: 'active' });
    expect(adoptOnResume).toHaveBeenCalledTimes(2);
  });

  it('keeps adopting after an adoption fails', () => {
    const { lifecycle, adoptOnResume } = setup();
    adoptOnResume.mockReturnValueOnce(throwError(() => new Error('offline')));

    lifecycle.next({ kind: 'active' });
    lifecycle.next({ kind: 'active' });

    expect(adoptOnResume).toHaveBeenCalledTimes(2);
  });

  describe('while saved accounts still restore', () => {
    it('opens a tapped notification once its account has restored', () => {
      const { navigate, restoring, bringForward, tap } = setup({
        restoring: ['@me:hs', '@alt:hs'],
      });

      tap('!r:hs');
      TestBed.tick();
      expect(bringForward).toHaveBeenCalledOnce();
      expect(navigate).not.toHaveBeenCalled();

      restoring.set(new Set(['@alt:hs']));
      TestBed.tick();
      expect(navigate).toHaveBeenCalledExactlyOnceWith({
        kind: 'notification',
        accountId: '@me:hs',
        roomId: '!r:hs',
        eventId: '$e',
      });
    });

    it('opens only the latest notification tapped meanwhile', () => {
      const { navigate, restoring, tap } = setup({ restoring: ['@me:hs'] });

      tap('!a:hs');
      tap('!b:hs');
      restoring.set(new Set());
      TestBed.tick();

      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ roomId: '!b:hs' }),
      );
    });
  });

  describe('a tap that waits while the person opens something else', () => {
    it.each<[string, (h: ReturnType<typeof setup>) => void, number]>([
      ['is dropped for another room', (h) => h.commitView('person'), 0],
      [
        'is dropped for a page outside the rooms',
        (h) => h.routes.next(new NavigationEnd(2, '/settings', '/settings')),
        0,
      ],
      [
        'is dropped for a dialog over the rooms',
        (h) => h.surfaceOpened.next(null),
        0,
      ],
      [
        'still opens when it was the start that opened its first view',
        (h) => {
          h.routes.next(new NavigationEnd(1, '/', '/rooms'));
          h.commitView('start');
        },
        1,
      ],
    ])('%s', (_name, meanwhile, opened) => {
      const h = setup({ restoring: ['@me:hs'] });
      h.tap('!r:hs');
      TestBed.tick();

      meanwhile(h);
      h.restoring.set(new Set());
      TestBed.tick();

      expect(h.navigate).toHaveBeenCalledTimes(opened);
      expect(h.incident).not.toHaveBeenCalled();
    });
  });

  it('still opens a later tap that waits while an earlier one opens', () => {
    const h = setup({ live: ['@me:hs', '@alt:hs'], restoring: ['@alt:hs'] });
    const earlier = new Subject<{ kind: 'ready' }>();
    h.navigate.mockReturnValueOnce(earlier);
    h.tap('!a:hs');
    h.pushes.next({
      kind: 'activated',
      destination: { accountId: '@alt:hs', roomId: '!b:hs' },
    });
    TestBed.tick();

    h.commitView('person', () => {
      earlier.next({ kind: 'ready' });
      earlier.complete();
    });
    h.restoring.set(new Set());
    TestBed.tick();

    expect(h.navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ roomId: '!b:hs' }),
    );
  });

  it('stops watching for a tap once it opened', () => {
    const { restoring, tap } = setup();
    restoring.set(new Set(['@me:hs']));
    TestBed.tick();
    const before = liveConsumers(restoring);

    tap('!r:hs');
    TestBed.tick();
    expect(liveConsumers(restoring)).toBeGreaterThan(before);
    restoring.set(new Set());
    TestBed.tick();

    expect(liveConsumers(restoring)).toBe(before);
  });

  describe('a tapped push that names no account to open it in', () => {
    const push = (destination: NativePushActivation) =>
      ({ kind: 'activated', destination }) as const;

    it('says it could not be opened when its account is not on this device', () => {
      const { navigate, incident, pushes } = setup();

      pushes.next(push({ accountId: '@gone:hs', roomId: '!r:hs' }));

      expect(navigate).not.toHaveBeenCalled();
      expect(incident).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code: 'notification-navigation-rejected' }),
      );
    });

    it('opens the room when there is only one account', () => {
      const { navigate, pushes } = setup();

      pushes.next(push({ roomId: '!r:hs' }));

      expect(navigate).toHaveBeenCalledExactlyOnceWith({
        kind: 'notification',
        roomId: '!r:hs',
      });
    });

    it.each([
      ['live', { live: ['@me:hs', '@alt:hs'] }],
      ['still starting', { restoring: ['@alt:hs'] }],
    ])(
      'says it could not be opened when a second account is %s',
      (_name, accounts) => {
        const { navigate, incident, pushes } = setup(accounts);

        pushes.next(push({ roomId: '!r:hs' }));

        expect(navigate).not.toHaveBeenCalled();
        expect(incident).toHaveBeenCalledOnce();
      },
    );
  });

  describe('while the tapped room is not known yet', () => {
    afterEach(() => vi.useRealTimers());

    it('shows the invitation once the first sync brought it', () => {
      const { navigate, room, serverSynced, tap } = setup({ membership: null });

      tap('!r:hs');
      TestBed.tick();
      expect(navigate).not.toHaveBeenCalled();

      room.membership = 'invite';
      serverSynced.set(true);
      TestBed.tick();
      expect(navigate).toHaveBeenCalledExactlyOnceWith({
        kind: 'account',
        accountId: '@me:hs',
      });
    });

    it('opens the room after ten seconds without a sync', () => {
      vi.useFakeTimers();
      const { navigate, tap } = setup({ membership: null });

      tap('!r:hs');
      vi.advanceTimersByTime(9_999);
      expect(navigate).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);

      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ kind: 'notification', roomId: '!r:hs' }),
      );
    });

    it('opens the room at once when a sync did not bring it', () => {
      const { navigate, serverSynced, tap } = setup({ membership: null });
      serverSynced.set(true);

      tap('!r:hs');

      expect(navigate).toHaveBeenCalledOnce();
    });
  });

  describe('while App lock covers the app', () => {
    it('opens the room list for a room the account is only invited to', () => {
      const { navigate, tap } = setup({ membership: 'invite' });

      tap('!r:hs');

      expect(navigate).toHaveBeenCalledExactlyOnceWith({
        kind: 'account',
        accountId: '@me:hs',
      });
    });

    it('opens the room of an invitation that was accepted meanwhile', () => {
      const { navigate, tap } = setup({ membership: 'join' });

      tap('!r:hs', invitationEventId('!r:hs'));

      expect(navigate).toHaveBeenCalledExactlyOnceWith({
        kind: 'notification',
        accountId: '@me:hs',
        roomId: '!r:hs',
      });
    });

    it('opens a tapped notification only once App lock is unlocked', () => {
      const { appLock, navigate, bringForward, tap } = setup({
        status: 'locked',
      });

      tap('!r:hs');
      expect(bringForward).toHaveBeenCalledOnce(); // forward, to the lock screen
      expect(navigate).not.toHaveBeenCalled();

      appLock.set('unlocked');
      expect(navigate).toHaveBeenCalledExactlyOnceWith({
        kind: 'notification',
        accountId: '@me:hs',
        roomId: '!r:hs',
        eventId: '$e',
      });
    });

    it('opens a tapped push notification only once App lock is unlocked', () => {
      const { appLock, pushes, navigate } = setup({
        status: 'locked',
      });

      pushes.next({
        kind: 'activated',
        destination: { accountId: '@me:hs', roomId: '!r:hs', eventId: '$e' },
      });
      expect(navigate).not.toHaveBeenCalled();

      appLock.set('unlocked');
      expect(navigate).toHaveBeenCalledExactlyOnceWith({
        kind: 'notification',
        accountId: '@me:hs',
        roomId: '!r:hs',
        eventId: '$e',
      });
    });

    it('waits until the lock state is known before opening a tap', () => {
      const { appLock, navigate, tap } = setup({ status: 'unknown' });

      tap('!r:hs');
      expect(navigate).not.toHaveBeenCalled();

      appLock.set('off');
      expect(navigate).toHaveBeenCalledOnce();
    });

    it('opens only the latest notification tapped while locked', () => {
      const { appLock, navigate, tap } = setup({ status: 'locked' });

      tap('!a:hs');
      tap('!b:hs');
      appLock.set('unlocked');

      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ roomId: '!b:hs' }),
      );
    });

    it('keeps reporting notification health while a tap waits', () => {
      const { notifications, report, tap } = setup({
        status: 'locked',
      });
      const fact = { context: Symbol('presentation'), generation: 1 };

      tap('!r:hs');
      notifications.next({ kind: 'health', fact } as never);

      expect(report).toHaveBeenCalledOnce();
    });

    it('keeps the open room’s notifications on a return to the lock screen, and clears them after unlock', () => {
      const { appLock, lifecycle, focused, clearRoom } = setup({
        status: 'unlocked',
      });
      focused.set({ key: { accountId: '@me:hs', roomId: '!r:hs' } });
      TestBed.tick();
      expect(clearRoom).toHaveBeenCalledOnce();

      appLock.set('locked');
      TestBed.tick();
      lifecycle.next({ kind: 'active' }); // back to the lock screen
      TestBed.tick();
      expect(clearRoom).toHaveBeenCalledOnce();

      appLock.set('unlocked');
      TestBed.tick();
      expect(clearRoom).toHaveBeenCalledTimes(2);
      expect(clearRoom).toHaveBeenLastCalledWith('@me:hs', '!r:hs');
    });

    // The away timer locks on the same `active` event; which of the two hears it first is
    // up to subscription order, so the session must not depend on it.
    it.each(['before', 'after'] as const)(
      'keeps the open room’s notifications when the return itself locks (away timer subscribed %s)',
      async (order) => {
        const awayTimer = (
          lifecycle: Subject<LifecycleEvent>,
          appLock: ReturnType<typeof fakeAppLock>,
        ) =>
          lifecycle.subscribe((event) => {
            if (event.kind === 'active') appLock.set('locked');
          });
        let away: Subscription | undefined;
        const { appLock, lifecycle, focused, clearRoom } = setup({
          status: 'unlocked',
          beforeRun:
            order === 'before'
              ? (events, lock) => (away = awayTimer(events, lock))
              : undefined,
        });
        if (order === 'after') away = awayTimer(lifecycle, appLock);
        focused.set({ key: { accountId: '@me:hs', roomId: '!r:hs' } });
        TestBed.tick();
        expect(clearRoom).toHaveBeenCalledOnce();

        lifecycle.next({ kind: 'active' });
        await new Promise((resolve) => setTimeout(resolve, 20));
        TestBed.tick();
        expect(clearRoom).toHaveBeenCalledOnce();

        appLock.set('unlocked');
        TestBed.tick();
        expect(clearRoom).toHaveBeenCalledTimes(2);
        away?.unsubscribe();
      },
    );

    it('clears the open room on a return that does not lock, once the event is over', async () => {
      const { lifecycle, focused, clearRoom } = setup({
        status: 'unlocked',
      });
      focused.set({ key: { accountId: '@me:hs', roomId: '!r:hs' } });
      TestBed.tick();
      clearRoom.mockClear();

      lifecycle.next({ kind: 'active' });
      await vi.waitFor(() =>
        expect(clearRoom).toHaveBeenCalledExactlyOnceWith('@me:hs', '!r:hs'),
      );
    });

    it('does not clear a room selected while locked until unlock', () => {
      const { appLock, focused, clearRoom } = setup({
        status: 'locked',
      });
      focused.set({ key: { accountId: '@me:hs', roomId: '!b:hs' } });
      TestBed.tick();
      expect(clearRoom).not.toHaveBeenCalled();

      appLock.set('unlocked');
      TestBed.tick();
      expect(clearRoom).toHaveBeenCalledExactlyOnceWith('@me:hs', '!b:hs');
    });
  });
});
