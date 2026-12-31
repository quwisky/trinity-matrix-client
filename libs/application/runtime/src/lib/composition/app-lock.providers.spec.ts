import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AppearanceEffects } from '@trinity/application/appearance';
import { QR_SCANNER_SUSPENDED } from '@trinity/components/controls';
import {
  APP_LOCK_PROMPT_REASON,
  AppLockService,
  type AppLockStatus,
  type NotificationText,
} from '@trinity/data-access/app-lock';
import {
  NOTIFICATION_TEXT,
  NotificationPolicy,
} from '@trinity/data-access/notifications';
import { provideHostCapabilities } from '@trinity/platform-native';
import {
  HOST_CAPABILITY_NEGOTIATOR,
  HostCapabilitiesService,
  unavailableHostManifest,
} from '@trinity/runtime/host';
import { desktopBridgeFixture } from '@trinity/testing';
import { commonTranslator } from '@trinity/runtime/i18n';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { PREFERENCE_STORAGE_ADAPTER } from '@trinity/runtime/preferences';
import {
  CONVERSATION_ATTENTION,
  SEARCH_MEMORY_LOCKED,
} from '@trinity/data-access/timeline';
import { MockProvider } from 'ng-mocks';
import { NEVER, Subject, firstValueFrom, of, tap, type Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appLockProviders, visibilityWhileLocked } from './app-lock.providers';

function setup(options: {
  hydrate: () => Observable<void>;
  status: 'off' | 'locked';
  applySaved?: () => Observable<void>;
}) {
  const status = signal<'unknown' | 'off' | 'locked'>('unknown');
  const applySaved = vi.fn(options.applySaved ?? (() => of(undefined)));
  TestBed.configureTestingModule({
    providers: [
      appLockProviders(),
      MockProvider(AppLockService, {
        status: status.asReadonly() as never,
        // The service decides as hydration completes.
        hydrate: () =>
          options
            .hydrate()
            .pipe(tap({ complete: () => status.set(options.status) })),
      }),
      MockProvider(AppearanceEffects, { applySaved }),
    ],
  });
  return { applySaved };
}

describe('appLockProviders', () => {
  afterEach(() => vi.useRealTimers());

  it('resolves the lock state before the first render', async () => {
    const hydrated = new Subject<void>();
    TestBed.configureTestingModule({
      providers: [
        appLockProviders(),
        MockProvider(AppLockService, {
          hydrate: () => hydrated,
          status: signal('off').asReadonly() as never,
        }),
        MockProvider(AppearanceEffects, { applySaved: () => of(undefined) }),
      ],
    });
    const init = TestBed.inject(ApplicationInitStatus);
    let done = false;
    void init.donePromise.then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    hydrated.next();
    hydrated.complete();
    await init.donePromise;
    expect(done).toBe(true);
  });

  it('paints a locked start in the saved appearance before the first render', async () => {
    const saved = new Subject<void>();
    const hydrated = new Subject<void>();
    const { applySaved } = setup({
      hydrate: () => hydrated,
      status: 'locked',
      applySaved: () => saved,
    });
    const init = TestBed.inject(ApplicationInitStatus);
    let done = false;
    void init.donePromise.then(() => (done = true));
    hydrated.complete();
    await Promise.resolve();
    expect(applySaved).toHaveBeenCalledOnce();
    expect(done).toBe(false);
    saved.next();
    saved.complete();
    await init.donePromise;
    expect(done).toBe(true);
  });

  it('does not wait more than half a second for the saved appearance', async () => {
    // RxJS `timeout` schedules through `setInterval`: fake it too, so the bound is pinned in
    // fake time rather than passing on real time.
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'Date',
      ],
    });
    const hydrated = new Subject<void>();
    const { applySaved } = setup({
      hydrate: () => hydrated,
      status: 'locked',
      applySaved: () => NEVER,
    });
    const init = TestBed.inject(ApplicationInitStatus);
    let done = false;
    void init.donePromise.then(() => (done = true));
    hydrated.complete();
    await vi.advanceTimersByTimeAsync(499);
    expect(applySaved).toHaveBeenCalledOnce();
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await init.donePromise;
    expect(done).toBe(true);
  });

  it('starts even if the saved appearance cannot be read', async () => {
    setup({
      hydrate: () => of(undefined),
      status: 'locked',
      applySaved: () => {
        throw new Error('storage');
      },
    });
    await expect(
      TestBed.inject(ApplicationInitStatus).donePromise,
    ).resolves.toBeUndefined();
  });

  it('reads presence support again once a failed negotiation is retried', async () => {
    const refreshSupport = vi.fn(() => NEVER);
    const negotiate = vi
      .fn(() => of(unavailableHostManifest('not-supported')))
      .mockReturnValueOnce(of(unavailableHostManifest('host-rejected')));
    TestBed.configureTestingModule({
      providers: [
        appLockProviders(),
        MockProvider(AppLockService, {
          hydrate: () => of(undefined),
          status: signal('locked').asReadonly() as never,
          refreshSupport,
        }),
        MockProvider(AppearanceEffects, { applySaved: () => of(undefined) }),
        {
          provide: HOST_CAPABILITY_NEGOTIATOR,
          useValue: { manifest: negotiate },
        },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const host = TestBed.inject(HostCapabilitiesService);

    await firstValueFrom(host.manifest());
    expect(refreshSupport).not.toHaveBeenCalled();
    await firstValueFrom(host.manifest());
    expect(refreshSupport).toHaveBeenCalledOnce();
    await firstValueFrom(host.manifest());
    expect(refreshSupport).toHaveBeenCalledOnce();
  });

  it('reads presence support once when the first negotiation succeeds', async () => {
    const refreshSupport = vi.fn(() => NEVER);
    TestBed.configureTestingModule({
      providers: [
        appLockProviders(),
        MockProvider(AppLockService, {
          hydrate: () => of(undefined),
          status: signal('off').asReadonly() as never,
          refreshSupport,
        }),
        MockProvider(AppearanceEffects, { applySaved: () => of(undefined) }),
        {
          provide: HOST_CAPABILITY_NEGOTIATOR,
          useValue: {
            manifest: () => of(unavailableHostManifest('not-supported')),
          },
        },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;

    await firstValueFrom(TestBed.inject(HostCapabilitiesService).manifest());
    expect(refreshSupport).not.toHaveBeenCalled();
  });

  it('leaves the appearance to the usual startup when nothing is locked', async () => {
    const { applySaved } = setup({
      hydrate: () => of(undefined),
      status: 'off',
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    expect(applySaved).not.toHaveBeenCalled();
  });
});

describe('the system prompt reason', () => {
  it('words it in the app language and keeps the app name', () => {
    TestBed.configureTestingModule({
      providers: [appLockProviders(), provideI18nTesting(['common'])],
    });
    const reason = TestBed.inject(APP_LOCK_PROMPT_REASON);

    expect(reason('unlock', 'Trinity Chat Next')).toBe(
      'Unlock Trinity Chat Next',
    );
    expect(reason('enable', 'Trinity Chat')).toBe('Turn on app lock');
    expect(reason('change', 'Trinity Chat')).toBe('Change app lock settings');
  });
});

describe('visibilityWhileLocked', () => {
  const open = {
    foreground: true,
    hidden: false,
    conversation: { accountId: '@me:hs', roomId: '!r:hs' },
  };

  it('treats a locked app as nobody looking, so the open room still notifies', () => {
    expect(visibilityWhileLocked(open, true)).toEqual({
      foreground: false,
      hidden: false,
      conversation: null,
    });
    expect(visibilityWhileLocked(open, false)).toBe(open);
  });
});

describe('conversation attention', () => {
  afterEach(() => TestBed.resetTestingModule());

  function attentionFor(status: AppLockStatus) {
    const state = signal<AppLockStatus>(status);
    TestBed.configureTestingModule({
      providers: [
        appLockProviders(),
        MockProvider(AppLockService, {
          hydrate: () => of(undefined),
          status: state.asReadonly() as never,
        }),
        MockProvider(AppearanceEffects, { applySaved: () => of(undefined) }),
      ],
    });
    return { state, attention: TestBed.inject(CONVERSATION_ATTENTION) };
  }

  it('follows the lock', () => {
    const { state, attention } = attentionFor('locked');
    expect(attention.attentive()).toBe(false);
    state.set('unlocked');
    expect(attention.attentive()).toBe(true);
    state.set('locked');
    expect(attention.attentive()).toBe(false);
    state.set('off');
    expect(attention.attentive()).toBe(true);
  });

  it('fails closed until the lock state is known', () => {
    const { state, attention } = attentionFor('unknown');
    expect(attention.attentive()).toBe(false);
    state.set('off');
    expect(attention.attentive()).toBe(true);
  });
});

describe('QR scanner suspension', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('suspends every QR scanner while the app is locked', () => {
    const locked = signal(true);
    TestBed.configureTestingModule({
      providers: [
        appLockProviders(),
        MockProvider(AppLockService, {
          hydrate: () => of(undefined),
          locked: locked.asReadonly() as never,
        }),
        MockProvider(AppearanceEffects, { applySaved: () => of(undefined) }),
      ],
    });
    const suspended = TestBed.inject(QR_SCANNER_SUSPENDED);
    expect(suspended()).toBe(true);
    locked.set(false);
    expect(suspended()).toBe(false);
  });
});

describe('search memory lock', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('tells the scanned-history store when the app locks, so it empties', () => {
    const locked = signal(false);
    TestBed.configureTestingModule({
      providers: [
        appLockProviders(),
        MockProvider(AppLockService, {
          hydrate: () => of(undefined),
          locked: locked.asReadonly() as never,
        }),
        MockProvider(AppearanceEffects, { applySaved: () => of(undefined) }),
      ],
    });
    const searchLocked = TestBed.inject(SEARCH_MEMORY_LOCKED);
    expect(searchLocked()).toBe(false);
    locked.set(true);
    expect(searchLocked()).toBe(true);
  });
});

describe('notification text port', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('reports the effective mode, as it changes', () => {
    const mode = signal<NotificationText>('show');
    TestBed.configureTestingModule({
      providers: [
        appLockProviders(),
        MockProvider(AppLockService, {
          hydrate: () => of(undefined),
          status: signal<AppLockStatus>('off').asReadonly() as never,
          effectiveNotificationText: mode.asReadonly() as never,
        }),
        MockProvider(AppearanceEffects, { applySaved: () => of(undefined) }),
      ],
    });
    const port = TestBed.inject(NOTIFICATION_TEXT);
    expect(port.mode()).toBe('show');
    mode.set('always-hide');
    expect(port.mode()).toBe('always-hide');
    mode.set('hide-on-lock-screen');
    expect(port.mode()).toBe('hide-on-lock-screen');
  });
});

describe('App lock on a desktop whose first host negotiation fails', () => {
  afterEach(() => {
    delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
    TestBed.resetTestingModule();
  });

  /** The real service and Electron adapters; the retried negotiation grants user presence. */
  async function start(options: {
    setting: 'unreadable' | 'off';
    pinSet: boolean;
  }) {
    (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
      desktopBridgeFixture({
        negotiate: vi
          .fn(async () => ({
            kind: 'accepted',
            protocolVersion: 1,
            operations: {
              ...unavailableHostManifest('not-supported').operations,
              'user-presence': { kind: 'supported' },
            },
          }))
          .mockRejectedValueOnce(new Error('main is not ready')),
        capabilities: {
          userPresence: {
            support: async () => ({
              system: { kind: 'unavailable', reason: 'not-supported' },
              pin: {
                kind: 'available',
                set: options.pinSet,
                nextAttemptAt: null,
              },
            }),
          } as never,
        },
      });
    TestBed.configureTestingModule({
      providers: [
        appLockProviders(),
        provideI18nTesting(['common']),
        {
          provide: PREFERENCE_STORAGE_ADAPTER,
          useValue: {
            read: () =>
              of(
                options.setting === 'unreadable'
                  ? { kind: 'unavailable', diagnostic: { code: 'io' } }
                  : { kind: 'missing' },
              ),
            write: () => NEVER,
          },
        },
        provideHostCapabilities(),
        MockProvider(AppearanceEffects, { applySaved: () => of(undefined) }),
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const appLock = TestBed.inject(AppLockService);
    const retryNegotiation = async (): Promise<void> => {
      await firstValueFrom(TestBed.inject(HostCapabilitiesService).manifest());
      await new Promise((resolve) => setTimeout(resolve));
    };
    return { appLock, retryNegotiation };
  }

  it('locks when the setting cannot be read either, and stays locked once the host shows a PIN', async () => {
    const { appLock, retryNegotiation } = await start({
      setting: 'unreadable',
      pinSet: true,
    });
    expect(appLock.status()).toBe('locked');

    await retryNegotiation();

    expect(appLock.status()).toBe('locked');
    expect(appLock.pinState()).toBe('ready');
  });

  it('releases that lock once the host shows no PIN was ever set', async () => {
    const { appLock, retryNegotiation } = await start({
      setting: 'unreadable',
      pinSet: false,
    });
    expect(appLock.status()).toBe('locked');

    await retryNegotiation();

    expect(appLock.status()).toBe('off');
  });

  it('never locks someone whose readable setting says App lock is off', async () => {
    const { appLock, retryNegotiation } = await start({
      setting: 'off',
      pinSet: false,
    });
    expect(appLock.status()).toBe('off');

    await retryNegotiation();

    expect(appLock.status()).toBe('off');
  });
});

describe('notification text before App lock has loaded', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('hides sender, room and text until the settings are known', () => {
    // The real service over a settings store that never answers: hydrate() hasn't decided.
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        appLockProviders(),
        {
          provide: PREFERENCE_STORAGE_ADAPTER,
          useValue: { read: () => NEVER, write: () => NEVER },
        },
        MockProvider(AppearanceEffects, { applySaved: () => of(undefined) }),
      ],
    });
    const appLock = TestBed.inject(AppLockService);
    const port = TestBed.inject(NOTIFICATION_TEXT);
    expect(appLock.status()).toBe('unknown');

    const decision = TestBed.inject(NotificationPolicy).decide({
      event: {
        accountId: '@alice:example.org',
        roomId: '!room:example.org',
        eventId: '$event',
        senderId: '@bob:example.org',
        senderName: 'Bob',
        roomName: 'General',
        body: 'Hello',
        kind: 'message',
      },
      viewerId: '@alice:example.org',
      rules: { notify: true, silent: false },
      visibility: { foreground: false, hidden: false, conversation: null },
      duplicate: false,
      takenByPush: false,
      translate: TestBed.runInInjectionContext(commonTranslator),
      textMode: port.mode(),
      appName: appLock.appName,
    });

    expect(decision).toMatchObject({
      kind: 'present',
      intent: { title: appLock.appName, body: 'New message' },
    });
    const text = JSON.stringify(decision);
    expect(text.includes('Bob')).toBe(false);
    expect(text.includes('General')).toBe(false);
    expect(text.includes('Hello')).toBe(false);
  });
});
