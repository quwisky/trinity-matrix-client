import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  AppLockService,
  type AppLockCommandOutcome,
  type AppLockPinState,
  type GuardOutcome,
  type LockAfter,
  type NotificationText,
} from '@trinity/data-access/app-lock';
import { AppSettingsService } from '@trinity/platform-native';
import {
  HOST_OPERATIONS,
  HOST_USER_PRESENCE_OPERATION,
  HostCapabilitiesService,
  HostScreenPrivacyService,
  type HostCapabilityManifest,
  type HostOperation,
  type HostOperationOutcome,
  type HostPinOutcome,
  type HostPresenceOutcome,
  type HostUserPresenceOperation,
  type HostUserPresenceSupport,
} from '@trinity/runtime/host';
import { PREFERENCE_STORAGE_ADAPTER } from '@trinity/runtime/preferences';
import { fireEvent, render, screen } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { MockProvider } from 'ng-mocks';
import { Subject, of } from 'rxjs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { ChoiceSheetComponent } from '../../shared/choice-sheet/choice-sheet.component';
import { AppLockGroupComponent } from './app-lock-group.component';
import { AppLockNotificationNotesComponent } from './app-lock-notification-notes.component';

const PIN = '482913';
/** What the PIN dialog closes with. */
const NEW_PIN = { kind: 'pin', pin: PIN } as const;
const VERIFIED = { kind: 'verified' } as const;

/** One macrotask for the zoneless renderer. */
const tick = () => new Promise((resolve) => setTimeout(resolve));

async function click(element: Element): Promise<void> {
  fireEvent.click(element);
  await tick();
}

const FACE: HostUserPresenceSupport = {
  system: { kind: 'available', biometry: 'face' },
  pin: { kind: 'available', set: false, nextAttemptAt: null },
};
/** Face ID with a PIN stored: the lock is on. */
const FACE_ON: HostUserPresenceSupport = {
  ...FACE,
  pin: { kind: 'available', set: true, nextAttemptAt: null },
};
const PIN_ONLY: HostUserPresenceSupport = {
  system: { kind: 'unavailable', reason: 'not-supported' },
  pin: { kind: 'available', set: true, nextAttemptAt: null },
};
/** A PIN store that exists but cannot be read (a damaged record, a locked keyring). */
const PIN_UNREADABLE: HostUserPresenceSupport = {
  system: { kind: 'unavailable', reason: 'not-supported' },
  pin: { kind: 'unavailable', reason: 'secure-storage-unavailable' },
};
/** No PIN store: the web, or a desktop without usable encryption (Linux without a keyring). */
const NO_PIN_STORE: HostUserPresenceSupport = {
  system: { kind: 'unavailable', reason: 'not-supported' },
  pin: { kind: 'unavailable', reason: 'not-supported' },
};

type Command =
  | 'enable'
  | 'disable'
  | 'setLockAfter'
  | 'setNotificationText'
  | 'changePin'
  | 'clearUnreadablePin';

function pinStateOf(support: HostUserPresenceSupport): AppLockPinState {
  const pin = support.pin;
  if (pin.kind === 'available') return pin.set ? 'ready' : 'not-set';
  return pin.reason === 'not-supported' ? 'not-supported' : 'unreadable';
}

/** A host manifest with only `supported` negotiated. */
function manifestWith(
  ...supported: readonly HostOperation[]
): HostCapabilityManifest {
  return {
    protocolVersion: 1,
    operations: Object.fromEntries(
      HOST_OPERATIONS.map((operation) => [
        operation,
        supported.includes(operation)
          ? { kind: 'supported' }
          : { kind: 'unavailable', reason: 'not-supported' },
      ]),
    ) as HostCapabilityManifest['operations'],
  };
}

async function setup(
  options: {
    enabled?: boolean;
    lockAfter?: LockAfter;
    support?: HostUserPresenceSupport;
    /** Whether the host offers the user-presence operation (false on the web). */
    hostPresence?: boolean;
    /** Whether the host has the app-switcher cover (iOS and Android). */
    screenPrivacy?: boolean;
    /** Whether that cover also blocks screenshots and screen recording (Android). */
    blocksCapture?: boolean;
    /** What each sheet and PIN dialog closes with, in order. */
    dialogResults?: unknown[];
    /** Opens the real sheets and dialogs instead. */
    realSurfaces?: boolean;
    guard?: GuardOutcome;
    presence?: HostPresenceOutcome;
    recentlyVerified?: boolean | (() => boolean);
    failures?: Partial<Record<Command, AppLockCommandOutcome>>;
    appName?: string;
    /** What a successful clear of an unreadable PIN leaves the host reporting. */
    afterClear?: HostUserPresenceSupport;
    /** The system-only guard's answer (replacing an unreadable PIN). */
    systemGuard?: GuardOutcome;
    /** Whether the service allows clearing an unreadable PIN (a setting that was read). */
    canClear?: boolean;
    notificationText?: NotificationText;
    /** Whether "Hide on the lock screen" is offered (phones), as the service says. */
    lockScreenTextOffered?: boolean;
  } = {},
) {
  const support = signal(options.support ?? (options.enabled ? FACE_ON : FACE));
  const enabled = signal(options.enabled ?? false);
  const lockAfter = signal<LockAfter>(options.lockAfter ?? '1m');
  const notificationText = signal<NotificationText>(
    options.notificationText ?? 'show',
  );
  const results = [...(options.dialogResults ?? [])];
  const recent = options.recentlyVerified ?? true;
  const outcome = (
    command: Command,
    apply: () => void,
  ): ReturnType<AppLockService['enable']> => {
    const failure = options.failures?.[command];
    if (failure) return of(failure);
    apply();
    return of<AppLockCommandOutcome>({ kind: 'completed' });
  };
  const lock = {
    appName: options.appName ?? 'Trinity Chat',
    enabled: enabled.asReadonly(),
    lockAfter: lockAfter.asReadonly(),
    support: support.asReadonly(),
    offered: computed(() => support().pin.kind === 'available'),
    systemAvailable: computed(() => support().system.kind === 'available'),
    pinState: computed(() => pinStateOf(support())),
    refreshSupport: vi.fn(() => of(support())),
    canClearUnreadablePin: computed(
      () =>
        (options.canClear ?? true) &&
        !enabled() &&
        pinStateOf(support()) === 'unreadable',
    ),
    endGuardWindow: vi.fn(),
    recentlySystemVerified: vi.fn(() => false),
    verifyWithSystemForChange: vi.fn(() =>
      of<GuardOutcome>(options.systemGuard ?? 'verified'),
    ),
    clearUnreadablePin: vi.fn(() =>
      outcome('clearUnreadablePin', () =>
        support.set(
          options.afterClear ?? {
            ...support(),
            pin: { kind: 'available', set: false, nextAttemptAt: null },
          },
        ),
      ),
    ),
    recentlyVerified: vi.fn(
      typeof recent === 'function' ? recent : () => recent,
    ),
    confirmPresence: vi.fn(() =>
      of<HostPresenceOutcome>(options.presence ?? { kind: 'verified' }),
    ),
    enable: vi.fn((_pin: string) => outcome('enable', () => enabled.set(true))),
    verifyForChange: vi.fn(() => of<GuardOutcome>(options.guard ?? 'verified')),
    disable: vi.fn(() => outcome('disable', () => enabled.set(false))),
    setLockAfter: vi.fn((value: LockAfter) =>
      outcome('setLockAfter', () => lockAfter.set(value)),
    ),
    notificationText: notificationText.asReadonly(),
    lockScreenTextOffered: options.lockScreenTextOffered ?? true,
    setNotificationText: vi.fn((value: NotificationText) =>
      outcome('setNotificationText', () => notificationText.set(value)),
    ),
    changePin: vi.fn((_pin: string) => outcome('changePin', () => undefined)),
  };
  // A dialog takes focus from its opener, as the real surface does.
  const open = vi.fn(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    return { closed: of(results.shift()) };
  });
  const view = await render(AppLockGroupComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(AppLockService, lock as never),
      ...(options.realSurfaces
        ? []
        : [MockProvider(TrnSurfaceService, { open: open as never })]),
      MockProvider(TrnToastService),
      MockProvider(AppSettingsService, {
        available: true,
        openNotificationSettings: vi.fn(() => of(true)),
        previewSetting: () => of(null),
      }),
      MockProvider(HostCapabilitiesService, {
        manifest: () =>
          of(
            manifestWith(
              ...((options.hostPresence ?? true)
                ? (['user-presence'] as const)
                : []),
              ...(options.screenPrivacy ? (['screen-privacy'] as const) : []),
            ),
          ),
      }),
      MockProvider(HostScreenPrivacyService, {
        support: () =>
          of(
            options.screenPrivacy
              ? {
                  kind: 'supported' as const,
                  blocksCapture: options.blocksCapture ?? true,
                }
              : {
                  kind: 'unavailable' as const,
                  reason: 'not-supported' as const,
                },
          ),
      }),
    ],
  });
  return { enabled, lock, open, support, view };
}

function lockSwitch(name = 'Lock Trinity Chat'): HTMLInputElement {
  return screen.getByRole('switch', { name }) as HTMLInputElement;
}

const lockAfterRow = () => screen.getByTestId('app-lock-after');

function alertText(): string | undefined {
  return screen.queryByRole('alert')?.textContent?.trim();
}

const setDialog = (method: string | null) =>
  expect.objectContaining({ inputs: { mode: 'set', method } });
const verifyDialog = (method: string | null) =>
  expect.objectContaining({ inputs: { mode: 'verify', method } });

describe('AppLockGroupComponent', () => {
  describe('turning it on', () => {
    it('runs the system prompt, then asks for a PIN', async () => {
      const { lock, open } = await setup({ dialogResults: [NEW_PIN] });
      expect(lockSwitch().checked).toBe(false);
      await click(lockSwitch());
      expect(lock.confirmPresence).toHaveBeenCalledOnce();
      expect(open).toHaveBeenCalledWith(expect.anything(), setDialog('face'));
      expect(lock.enable).toHaveBeenCalledWith(PIN);
      expect(lockSwitch().checked).toBe(true);
      expect(alertText()).toBeUndefined();
    });

    it('goes straight to the PIN where there is no system prompt', async () => {
      const { lock, open } = await setup({
        support: { ...PIN_ONLY, pin: { ...PIN_ONLY.pin, set: false } as never },
        dialogResults: [NEW_PIN],
      });
      await click(lockSwitch());
      expect(lock.confirmPresence).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledWith(expect.anything(), setDialog(null));
      expect(lock.enable).toHaveBeenCalledWith(PIN);
    });

    it('stays off, saying nothing, when the system prompt is cancelled', async () => {
      const { lock, open } = await setup({ presence: { kind: 'cancelled' } });
      await click(lockSwitch());
      expect(open).not.toHaveBeenCalled();
      expect(lock.enable).not.toHaveBeenCalled();
      expect(alertText()).toBeUndefined();
      expect(lockSwitch().checked).toBe(false);
    });

    it.each<HostPresenceOutcome>([
      { kind: 'locked-out' },
      { kind: 'rejected', diagnostic: { code: 'presence-failed' } },
    ])(
      'stays off and says so when the system prompt gives $kind',
      async (presence) => {
        const { lock, open } = await setup({ presence });
        await click(lockSwitch());
        expect(open).not.toHaveBeenCalled();
        expect(lock.enable).not.toHaveBeenCalled();
        expect(alertText()).toBe(
          'Trinity Chat couldn’t confirm it’s you, so App lock is still off. Try again.',
        );
      },
    );

    it('falls back to the PIN alone when the system prompt turns out unavailable', async () => {
      const { lock, open } = await setup({
        presence: { kind: 'unavailable', reason: 'not-enrolled' },
        dialogResults: [NEW_PIN],
      });
      await click(lockSwitch());
      expect(open).toHaveBeenCalledOnce();
      expect(lock.enable).toHaveBeenCalledWith(PIN);
    });

    it('stays off when the PIN dialog is cancelled', async () => {
      const { lock } = await setup({ dialogResults: [undefined] });
      await click(lockSwitch());
      expect(lock.enable).not.toHaveBeenCalled();
      expect(lockSwitch().checked).toBe(false);
      expect(alertText()).toBeUndefined();
    });

    it('asks the system prompt again when the PIN took longer than the guard window', async () => {
      const { lock } = await setup({
        dialogResults: [NEW_PIN],
        // The window closed while the PIN was typed.
        recentlyVerified: false,
      });
      await click(lockSwitch());
      expect(lock.confirmPresence).toHaveBeenCalledTimes(2);
      expect(lock.enable).toHaveBeenCalledWith(PIN);
    });

    it.each<[AppLockCommandOutcome & { kind: 'failed' }, string]>([
      [
        { kind: 'failed', reason: 'not-offered' },
        'Trinity Chat can’t keep a PIN on this device right now, so App lock is still off.',
      ],
      [
        { kind: 'failed', reason: 'not-verified' },
        'Trinity Chat couldn’t confirm it’s you, so App lock is still off. Try again.',
      ],
      [
        { kind: 'failed', reason: 'pin-invalid' },
        'A PIN needs 4 to 16 digits, so App lock is still off. Try again.',
      ],
      [
        { kind: 'failed', reason: 'pin-not-saved' },
        'Trinity Chat couldn’t save your PIN, so App lock is still off. Try again.',
      ],
      [
        { kind: 'failed', reason: 'setting-not-saved' },
        'Trinity Chat couldn’t save this setting, so App lock is still off. Try again.',
      ],
    ])(
      'shows the switch off and says why when enable gives %o',
      async (failure, text) => {
        const { lock } = await setup({
          dialogResults: [NEW_PIN],
          failures: { enable: failure },
        });
        await click(lockSwitch());
        expect(alertText()).toBe(text);
        expect(lockSwitch().checked).toBe(false);
        expect(lockSwitch().disabled).toBe(false);
        // The group re-reads what the host can do, so its view follows the store.
        expect(lock.refreshSupport).toHaveBeenCalledTimes(2);
      },
    );

    it('clears an earlier message when the next attempt starts', async () => {
      await setup({
        dialogResults: [NEW_PIN, undefined],
        failures: { enable: { kind: 'failed', reason: 'pin-not-saved' } },
      });
      await click(lockSwitch());
      expect(alertText()).toBeTruthy();
      await click(lockSwitch());
      expect(alertText()).toBeUndefined();
    });
  });

  describe('turning it off', () => {
    it('turns off after the system prompt confirms it’s you', async () => {
      const { lock, open } = await setup({
        enabled: true,
        recentlyVerified: false,
      });
      await click(lockSwitch());
      expect(lock.verifyForChange).toHaveBeenCalledOnce();
      expect(open).not.toHaveBeenCalled();
      expect(lock.disable).toHaveBeenCalledOnce();
      expect(lockSwitch().checked).toBe(false);
    });

    it('asks for the current PIN when the system prompt cannot confirm a change', async () => {
      const { lock, open } = await setup({
        enabled: true,
        recentlyVerified: false,
        guard: 'use-pin',
        dialogResults: [VERIFIED],
      });
      await click(lockSwitch());
      expect(open).toHaveBeenCalledWith(
        expect.anything(),
        verifyDialog('face'),
      );
      expect(lock.disable).toHaveBeenCalledOnce();
    });

    it('needs no new check inside the guard window', async () => {
      const { lock } = await setup({ enabled: true, recentlyVerified: true });
      await click(lockSwitch());
      expect(lock.verifyForChange).not.toHaveBeenCalled();
      expect(lock.disable).toHaveBeenCalledOnce();
    });

    it('stays on when the check is cancelled', async () => {
      const { lock } = await setup({
        enabled: true,
        recentlyVerified: false,
        guard: 'cancelled',
      });
      await click(lockSwitch());
      expect(lock.disable).not.toHaveBeenCalled();
      expect(lockSwitch().checked).toBe(true);
      expect(alertText()).toBeUndefined();
    });

    it('stays on when the PIN dialog is cancelled', async () => {
      const { lock } = await setup({
        enabled: true,
        recentlyVerified: false,
        guard: 'use-pin',
        dialogResults: [undefined],
      });
      await click(lockSwitch());
      expect(lock.disable).not.toHaveBeenCalled();
      expect(lockSwitch().checked).toBe(true);
    });

    it.each<[AppLockCommandOutcome & { kind: 'failed' }, string]>([
      [
        { kind: 'failed', reason: 'not-verified' },
        'Trinity Chat couldn’t confirm it’s you, so App lock is still on. Try again.',
      ],
      [
        { kind: 'failed', reason: 'setting-not-saved' },
        'Trinity Chat couldn’t save this setting, so App lock is still on. Try again.',
      ],
    ])('stays on and says why when disable gives %o', async (failure, text) => {
      await setup({ enabled: true, failures: { disable: failure } });
      await click(lockSwitch());
      expect(alertText()).toBe(text);
      expect(lockSwitch().checked).toBe(true);
    });
  });

  describe('Lock after', () => {
    it('opens its choices with the stored one as the current', async () => {
      const { open } = await setup({
        enabled: true,
        lockAfter: '15m',
        dialogResults: [null],
      });

      await click(lockAfterRow());

      expect(open).toHaveBeenCalledExactlyOnceWith(ChoiceSheetComponent, {
        inputs: {
          title: 'Lock after',
          current: '15m',
          choices: [
            ['immediately', 'Immediately'],
            ['1m', '1 minute'],
            ['5m', '5 minutes'],
            ['15m', '15 minutes'],
            ['60m', '1 hour'],
          ].map(([value, label]) => ({
            value,
            label,
            testId: `app-lock-after-${value}`,
          })),
        },
      });
    });

    it('changes after a fresh check', async () => {
      const { lock } = await setup({
        enabled: true,
        recentlyVerified: false,
        dialogResults: ['5m'],
      });
      expect(lockAfterRow()).toHaveAccessibleName('Lock after 1 minute');

      await click(lockAfterRow());

      expect(lock.verifyForChange).toHaveBeenCalledOnce();
      expect(lock.setLockAfter).toHaveBeenCalledExactlyOnceWith('5m');
      expect(lockAfterRow()).toHaveAccessibleName('Lock after 5 minutes');
      expect(alertText()).toBeUndefined();
    });

    it.each([
      ['the current choice', '1m'],
      ['a dismissed sheet', null],
      ['a value it does not offer', '2h'],
    ])('runs nothing for %s', async (_name, result) => {
      const { lock } = await setup({
        enabled: true,
        recentlyVerified: false,
        dialogResults: [result],
      });

      await click(lockAfterRow());

      expect(lock.verifyForChange).not.toHaveBeenCalled();
      expect(lock.setLockAfter).not.toHaveBeenCalled();
      expect(lockAfterRow()).toHaveTextContent('1 minute');
    });

    it('shows the stored value until the change is confirmed', async () => {
      const { lock } = await setup({
        enabled: true,
        recentlyVerified: false,
        dialogResults: ['5m'],
      });
      const guard = new Subject<GuardOutcome>();
      lock.verifyForChange.mockReturnValue(guard);

      await click(lockAfterRow());
      expect(lockAfterRow()).toHaveTextContent('1 minute');

      guard.next('verified');
      await tick();
      expect(lockAfterRow()).toHaveTextContent('5 minutes');
    });

    it('keeps showing the old value, saying nothing, when the check is cancelled', async () => {
      const { lock } = await setup({
        enabled: true,
        recentlyVerified: false,
        guard: 'cancelled',
        dialogResults: ['immediately'],
      });

      await click(lockAfterRow());

      expect(lock.setLockAfter).not.toHaveBeenCalled();
      expect(lockAfterRow()).toHaveTextContent('1 minute');
      expect(alertText()).toBeUndefined();
    });

    it('keeps the old value and says so when it cannot be saved', async () => {
      await setup({
        enabled: true,
        dialogResults: ['60m'],
        failures: {
          setLockAfter: { kind: 'failed', reason: 'setting-not-saved' },
        },
      });

      await click(lockAfterRow());

      expect(alertText()).toBe(
        'Trinity Chat couldn’t save this setting, so Lock after hasn’t changed. Try again.',
      );
      expect(lockAfterRow()).toHaveTextContent('1 minute');
    });

    it('is shown only while the lock is on', async () => {
      await setup({ enabled: false });
      expect(screen.queryByTestId('app-lock-after')).toBeNull();
      expect(screen.queryByTestId('app-lock-change-pin')).toBeNull();
    });
  });

  describe('Notification text', () => {
    const textRow = () => screen.getByTestId('app-lock-notification-text');
    const SHOW = {
      value: 'show',
      label: 'Show',
      description:
        'Notifications show who wrote, in which room, and the message.',
      testId: 'app-lock-text-show',
    };
    const LOCK_SCREEN = {
      value: 'hide-on-lock-screen',
      label: 'Hide on the lock screen',
      description:
        'The lock screen hides who wrote and what; the full text shows once your phone is unlocked. Follows your phone’s lock-screen notification setting.',
      testId: 'app-lock-text-lock-screen',
    };
    const ALWAYS = {
      value: 'always-hide',
      label: 'Always hide',
      description: 'Notifications say only “New message”, everywhere.',
      testId: 'app-lock-text-always',
    };

    it.each([
      [
        'three choices and the phone’s notes',
        true,
        [SHOW, LOCK_SCREEN, ALWAYS],
      ],
      ['only Show and Always hide on a desktop', false, [SHOW, ALWAYS]],
    ])('offers %s', async (_name, lockScreenTextOffered, choices) => {
      const { open } = await setup({
        enabled: true,
        lockScreenTextOffered,
        notificationText: 'always-hide',
        dialogResults: [null],
      });

      await click(textRow());

      expect(open).toHaveBeenCalledExactlyOnceWith(ChoiceSheetComponent, {
        inputs: {
          title: 'Notification text',
          current: 'always-hide',
          choices,
          footer: lockScreenTextOffered
            ? AppLockNotificationNotesComponent
            : null,
        },
      });
    });

    it('changes the choice behind the guard', async () => {
      const { lock } = await setup({
        enabled: true,
        recentlyVerified: false,
        dialogResults: ['always-hide'],
      });
      expect(textRow()).toHaveAccessibleName('Notification text Show');

      await click(textRow());

      expect(lock.verifyForChange).toHaveBeenCalledOnce();
      expect(lock.setNotificationText).toHaveBeenCalledExactlyOnceWith(
        'always-hide',
      );
      expect(textRow()).toHaveAccessibleName('Notification text Always hide');
      expect(alertText()).toBeUndefined();
    });

    it.each([
      ['the current choice', 'show'],
      ['a dismissed sheet', null],
      ['a choice this device does not offer', 'hide-on-lock-screen'],
    ])('runs nothing for %s', async (_name, result) => {
      const { lock } = await setup({
        enabled: true,
        recentlyVerified: false,
        lockScreenTextOffered: false,
        dialogResults: [result],
      });

      await click(textRow());

      expect(lock.verifyForChange).not.toHaveBeenCalled();
      expect(lock.setNotificationText).not.toHaveBeenCalled();
    });

    it('keeps showing the old choice when the check is cancelled', async () => {
      const { lock } = await setup({
        enabled: true,
        recentlyVerified: false,
        guard: 'cancelled',
        dialogResults: ['always-hide'],
      });

      await click(textRow());

      expect(lock.setNotificationText).not.toHaveBeenCalled();
      expect(textRow()).toHaveAccessibleName('Notification text Show');
    });

    it('keeps the old choice and says so when it cannot be saved', async () => {
      await setup({
        enabled: true,
        notificationText: 'hide-on-lock-screen',
        dialogResults: ['show'],
        failures: {
          setNotificationText: { kind: 'failed', reason: 'setting-not-saved' },
        },
      });

      await click(textRow());

      expect(alertText()).toBe(
        'Trinity Chat couldn’t save this setting, so Notification text hasn’t changed. Try again.',
      );
      expect(textRow()).toHaveAccessibleName(
        'Notification text Hide on the lock screen',
      );
    });

    it('hides the choice while App lock is off', async () => {
      await setup({ enabled: false });
      expect(screen.queryByTestId('app-lock-notification-text')).toBeNull();
    });
  });

  describe('a choice made in a sheet left open', () => {
    /** The Lock after sheet, open until the test makes a choice in it. */
    async function openSheet() {
      const group = await setup({ enabled: true, recentlyVerified: false });
      const closed = new Subject<unknown>();
      group.open.mockReturnValueOnce({ closed });
      await click(lockAfterRow());
      return {
        ...group,
        async choose(value: string) {
          closed.next(value);
          await tick();
        },
      };
    }

    it('changes nothing once App lock is off', async () => {
      const { choose, enabled, lock } = await openSheet();
      enabled.set(false);

      await choose('5m');

      expect(lock.verifyForChange).not.toHaveBeenCalled();
      expect(lock.setLockAfter).not.toHaveBeenCalled();
    });

    it('changes nothing once the group has gone', async () => {
      const { choose, lock, view } = await openSheet();
      view.fixture.destroy();

      await choose('5m');

      expect(lock.verifyForChange).not.toHaveBeenCalled();
      expect(lock.setLockAfter).not.toHaveBeenCalled();
    });

    it('changes nothing while another change runs', async () => {
      const { choose, lock } = await openSheet();
      const guard = new Subject<GuardOutcome>();
      lock.verifyForChange.mockReturnValue(guard);
      await click(lockSwitch());

      await choose('5m');
      guard.next('verified');
      await tick();

      expect(lock.verifyForChange).toHaveBeenCalledOnce();
      expect(lock.disable).toHaveBeenCalledOnce();
      expect(lock.setLockAfter).not.toHaveBeenCalled();
    });
  });

  it('keeps rows focusable while a change runs', async () => {
    const { lock, open } = await setup({
      enabled: true,
      recentlyVerified: false,
      dialogResults: ['5m'],
    });
    const guard = new Subject<GuardOutcome>();
    lock.verifyForChange.mockReturnValue(guard);
    await click(lockAfterRow());
    const rows = [
      'app-lock-after',
      'app-lock-notification-text',
      'app-lock-change-pin',
    ].map((testId) => screen.getByTestId(testId));

    for (const row of rows) {
      expect(row).toHaveAttribute('aria-disabled', 'true');
      row.focus();
      expect(row).toHaveFocus();
      await click(row);
    }
    expect(lockSwitch()).toBeDisabled();
    expect(open).toHaveBeenCalledOnce();
    expect(lock.verifyForChange).toHaveBeenCalledOnce();

    guard.next('cancelled');
    await tick();
    for (const row of rows) {
      expect(row).not.toHaveAttribute('aria-disabled');
    }
  });

  describe('Change PIN', () => {
    it('is blocked where nothing can confirm it', async () => {
      const { lock, open } = await setup({
        enabled: true,
        recentlyVerified: false,
        support: PIN_UNREADABLE,
      });
      const row = screen.getByRole('button', { name: 'Change PIN' });
      expect(row).toHaveAttribute('aria-disabled', 'true');

      await click(row);

      expect(open).not.toHaveBeenCalled();
      expect(lock.changePin).not.toHaveBeenCalled();
    });

    it('asks for the new PIN twice after a fresh check, then saves it', async () => {
      let checks = 0;
      const { lock, open } = await setup({
        enabled: true,
        // Not yet verified; the PIN check then opens the window.
        recentlyVerified: () => checks++ > 0,
        guard: 'use-pin',
        dialogResults: [VERIFIED, NEW_PIN],
      });
      await click(screen.getByRole('button', { name: 'Change PIN' }));
      expect(open).toHaveBeenNthCalledWith(
        1,
        expect.anything(),
        verifyDialog('face'),
      );
      expect(open).toHaveBeenNthCalledWith(
        2,
        expect.anything(),
        setDialog('face'),
      );
      expect(lock.changePin).toHaveBeenCalledWith(PIN);
      expect(screen.getByRole('status').textContent?.trim()).toBe(
        'Your PIN has been changed.',
      );
    });

    it('checks again when the new PIN took longer than the guard window', async () => {
      let checks = 0;
      const { lock } = await setup({
        enabled: true,
        dialogResults: [NEW_PIN],
        recentlyVerified: () => checks++ === 0,
      });
      await click(screen.getByRole('button', { name: 'Change PIN' }));
      expect(lock.verifyForChange).toHaveBeenCalledOnce();
      expect(lock.changePin).toHaveBeenCalledWith(PIN);
    });

    it('changes nothing when the new PIN is cancelled', async () => {
      const { lock } = await setup({
        enabled: true,
        dialogResults: [undefined],
      });
      await click(screen.getByRole('button', { name: 'Change PIN' }));
      expect(lock.changePin).not.toHaveBeenCalled();
      expect(screen.getByRole('status').textContent?.trim()).toBe('');
    });

    it.each<[AppLockCommandOutcome & { kind: 'failed' }, string]>([
      [
        { kind: 'failed', reason: 'pin-not-saved' },
        'Trinity Chat couldn’t save your PIN, so your PIN hasn’t changed. Try again.',
      ],
      [
        { kind: 'failed', reason: 'pin-invalid' },
        'A PIN needs 4 to 16 digits, so your PIN hasn’t changed. Try again.',
      ],
      [
        { kind: 'failed', reason: 'not-verified' },
        'Trinity Chat couldn’t confirm it’s you, so your PIN hasn’t changed. Try again.',
      ],
    ])('says why when changePin gives %o', async (failure, text) => {
      await setup({
        enabled: true,
        dialogResults: [NEW_PIN],
        failures: { changePin: failure },
      });
      await click(screen.getByRole('button', { name: 'Change PIN' }));
      expect(alertText()).toBe(text);
    });
  });

  describe('what this device offers', () => {
    it('suggests a screen lock on a device without one, without requiring it', async () => {
      await setup({
        enabled: true,
        support: {
          system: { kind: 'unavailable', reason: 'no-device-credential' },
          pin: { kind: 'available', set: true, nextAttemptAt: null },
        },
      });
      expect(
        screen.getByTestId('app-lock-screen-lock-hint').textContent,
      ).toContain('This device has no screen lock');
      expect(lockSwitch()).toBeTruthy();
    });

    it('says the cover also blocks screenshots where the host’s does (Android)', async () => {
      await setup({ enabled: true, screenPrivacy: true });
      expect(
        screen.getByTestId('app-lock-screen-privacy').textContent?.trim(),
      ).toBe(
        'While App lock is on, Trinity Chat also blocks screenshots and screen recording, and hides its preview in recent apps.',
      );
    });

    it('says the app switcher shows the start screen where that is all the host’s does (iOS), naming the running app', async () => {
      await setup({
        enabled: true,
        screenPrivacy: true,
        blocksCapture: false,
        appName: 'Trinity Chat Next',
      });
      expect(
        screen.getByTestId('app-lock-screen-privacy').textContent?.trim(),
      ).toBe(
        'While App lock is on, the app switcher shows the Trinity Chat Next start screen instead of your conversations. On iPad, the start screen may also show while you use another app beside Trinity Chat Next.',
      );
    });

    it('says nothing of a cover where the host has none (desktop)', async () => {
      await setup({ enabled: true, screenPrivacy: false });
      expect(screen.getByTestId('app-lock-after')).toBeTruthy();
      expect(screen.queryByTestId('app-lock-screen-privacy')).toBeNull();
    });

    it('says nothing of the cover while App lock is off', async () => {
      await setup({ enabled: false, screenPrivacy: true });
      expect(lockSwitch()).toBeTruthy();
      expect(screen.queryByTestId('app-lock-screen-privacy')).toBeNull();
    });

    it('explains a missing keyring instead of offering the switch', async () => {
      await setup({ support: NO_PIN_STORE, hostPresence: true });
      expect(screen.getByTestId('app-lock-group')).toBeTruthy();
      expect(screen.getByTestId('app-lock-keyring').textContent).toContain(
        'keyring',
      );
      expect(screen.queryByRole('switch')).toBeNull();
    });

    it('shows nothing where App lock does not exist (the web)', async () => {
      await setup({ support: NO_PIN_STORE, hostPresence: false });
      expect(screen.queryByTestId('app-lock-group')).toBeNull();
    });

    it('offers to clear a damaged PIN store while App lock is off, after Try again', async () => {
      const { lock } = await setup({
        support: PIN_UNREADABLE,
        appName: 'Trinity Chat Next',
      });
      const note = screen.getByTestId('app-lock-pin-unreadable');
      expect(note.textContent).toContain(
        'Trinity Chat Next can’t read the PIN stored on this device. App lock is off, so that PIN isn’t used: clearing it lets you turn App lock on with a new PIN.',
      );
      expect(note.textContent?.includes('Erase all data')).toBe(false);
      expect(screen.queryByRole('switch')).toBeNull();
      const buttons = Array.from(note.querySelectorAll('button')).map((b) =>
        b.textContent?.trim(),
      );
      expect(buttons).toEqual(['Try again', 'Clear the stored PIN']);
      await click(screen.getByRole('button', { name: 'Try again' }));
      expect(lock.refreshSupport).toHaveBeenCalledTimes(2);
      expect(lock.clearUnreadablePin).not.toHaveBeenCalled();
      expect(screen.getByRole('status').textContent?.trim()).toBe(
        'Trinity Chat Next still can’t read the stored PIN.',
      );
    });

    it('offers no clear, only Try again and the full reset, when the setting was never read', async () => {
      const { lock } = await setup({
        support: PIN_UNREADABLE,
        canClear: false,
        appName: 'Trinity Chat Next',
      });
      const note = screen.getByTestId('app-lock-pin-unreadable');
      expect(note.textContent).toContain(
        'Trinity Chat Next can’t read the PIN stored on this device, so App lock can’t be turned on. Try again. If that doesn’t help, erase all data on this device: choose Add account, then Erase all data on this device on the sign-in page.',
      );
      expect(
        screen.queryByRole('button', { name: 'Clear the stored PIN' }),
      ).toBeNull();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(lock.clearUnreadablePin).not.toHaveBeenCalled();
    });

    it('moves focus to the switch when Try again could read the PIN', async () => {
      const { lock, support } = await setup({ support: PIN_UNREADABLE });
      const retry = screen.getByRole('button', { name: 'Try again' });
      lock.refreshSupport.mockImplementation(() => {
        support.set(FACE);
        return of(FACE);
      });
      retry.focus();

      await click(retry);
      await tick();

      expect(lockSwitch()).toHaveFocus();
    });

    it('blocks both rows while it reads the PIN again, and keeps focus', async () => {
      const { lock } = await setup({ support: PIN_UNREADABLE });
      const retry = screen.getByTestId('app-lock-retry');
      const clear = screen.getByTestId('app-lock-clear-pin');
      lock.refreshSupport.mockClear().mockReturnValue(new Subject());
      retry.focus();

      await click(retry);
      await click(retry);
      await click(clear);

      expect(lock.refreshSupport).toHaveBeenCalledOnce();
      expect(lock.clearUnreadablePin).not.toHaveBeenCalled();
      for (const button of [retry, clear]) {
        expect(button).toHaveAttribute('aria-disabled', 'true');
      }
      expect(retry).toHaveFocus();
    });

    it('clears it, then offers the switch and moves focus to it', async () => {
      const { lock } = await setup({ support: PIN_UNREADABLE });
      const clear = screen.getByRole('button', {
        name: 'Clear the stored PIN',
      });
      clear.focus();
      await click(clear);
      expect(lock.clearUnreadablePin).toHaveBeenCalledOnce();
      expect(lockSwitch().checked).toBe(false);
      expect(screen.getByRole('status').textContent?.trim()).toBe(
        'The stored PIN has been cleared. You can turn on App lock with a new PIN.',
      );
      await tick();
      expect(document.activeElement).toBe(lockSwitch());
    });

    it.each<[AppLockCommandOutcome & { kind: 'failed' }, string]>([
      [
        { kind: 'failed', reason: 'pin-not-cleared' },
        'Trinity Chat couldn’t clear the stored PIN, so the stored PIN is still there. Try again.',
      ],
      [
        { kind: 'failed', reason: 'not-allowed' },
        'Trinity Chat can’t clear the stored PIN right now, so the stored PIN is still there.',
      ],
    ])(
      'keeps the note and says why when the clear gives %o',
      async (failure, text) => {
        await setup({
          support: PIN_UNREADABLE,
          failures: { clearUnreadablePin: failure },
        });
        await click(
          screen.getByRole('button', { name: 'Clear the stored PIN' }),
        );
        expect(alertText()).toBe(text);
        expect(screen.getByTestId('app-lock-pin-unreadable')).toBeTruthy();
        expect(screen.queryByRole('switch')).toBeNull();
      },
    );

    it('with the lock on and the PIN unreadable, still turns off with the system prompt', async () => {
      const { lock } = await setup({
        enabled: true,
        recentlyVerified: false,
        support: { ...PIN_UNREADABLE, system: FACE.system },
      });
      expect(
        screen.getByTestId('app-lock-pin-unreadable').textContent,
      ).toContain(
        'Use Face ID to set a new PIN, which replaces the one it can’t read, or to turn App lock off.',
      );
      await click(lockSwitch());
      expect(lock.disable).toHaveBeenCalledOnce();
    });

    it('replaces an unreadable PIN once the system prompt confirms it’s you', async () => {
      const { lock, open } = await setup({
        enabled: true,
        recentlyVerified: false,
        support: { ...PIN_UNREADABLE, system: FACE.system },
        dialogResults: [NEW_PIN],
      });
      await click(screen.getByRole('button', { name: 'Change PIN' }));
      // Only the system prompt counts here: a PIN can't be checked against a broken record.
      expect(lock.verifyWithSystemForChange).toHaveBeenCalledTimes(2);
      expect(lock.verifyForChange).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledOnce();
      expect(open).toHaveBeenCalledWith(expect.anything(), setDialog('face'));
      expect(lock.changePin).toHaveBeenCalledWith(PIN);
    });

    it('changes nothing when that system prompt is cancelled', async () => {
      const { lock, open } = await setup({
        enabled: true,
        recentlyVerified: false,
        support: { ...PIN_UNREADABLE, system: FACE.system },
        systemGuard: 'cancelled',
      });
      await click(screen.getByRole('button', { name: 'Change PIN' }));
      expect(open).not.toHaveBeenCalled();
      expect(lock.changePin).not.toHaveBeenCalled();
      expect(alertText()).toBeUndefined();
    });

    it('with the lock on and no way to check, says how to get out instead of a dead PIN dialog', async () => {
      const { lock, open } = await setup({
        enabled: true,
        recentlyVerified: false,
        guard: 'use-pin',
        support: PIN_UNREADABLE,
      });
      expect(
        screen.getByTestId('app-lock-pin-unreadable').textContent,
      ).toContain('lock Trinity Chat and choose Erase all data on this device');
      // No system prompt and no readable PIN: a new PIN can't be set, so it isn't offered.
      expect(
        screen.getByRole('button', { name: 'Change PIN' }),
      ).toHaveAttribute('aria-disabled', 'true');
      await click(lockSwitch());
      expect(open).not.toHaveBeenCalled();
      expect(lock.disable).not.toHaveBeenCalled();
      expect(alertText()).toBe(
        'Trinity Chat can’t read your PIN right now, so it can’t confirm it’s you. Try again.',
      );
      expect(lockSwitch().checked).toBe(true);
    });

    it('with the lock on, no system prompt and no PIN, names the way out', async () => {
      const { lock } = await setup({
        enabled: true,
        recentlyVerified: false,
        guard: 'use-pin',
        appName: 'Trinity Chat Next',
        support: {
          system: { kind: 'unavailable', reason: 'not-supported' },
          pin: { kind: 'available', set: false, nextAttemptAt: null },
        },
      });
      expect(screen.getByTestId('app-lock-no-pin').textContent?.trim()).toBe(
        'There’s no Trinity Chat Next PIN on this device, so Trinity Chat Next can’t confirm changes to App lock. To turn it off, erase all data on this device: choose Add account, then Erase all data on this device on the sign-in page.',
      );
      expect(
        screen.getByRole('button', { name: 'Change PIN' }),
      ).toHaveAttribute('aria-disabled', 'true');
      await click(lockSwitch('Lock Trinity Chat Next'));
      expect(lock.disable).not.toHaveBeenCalled();
      expect(alertText()).toBe(
        'There’s no Trinity Chat Next PIN on this device to confirm it’s you. To turn App lock off, choose Add account, then Erase all data on this device on the sign-in page.',
      );
    });
  });

  describe('with the App lock service itself', () => {
    /** The real service over a host that keeps only a PIN (Linux, Android with no screen lock). */
    async function setupWithService(): Promise<void> {
      const host: HostUserPresenceOperation = {
        // The host's earlier read: no PIN yet. Only the service's own commands change it.
        support: () =>
          of<HostUserPresenceSupport>({
            system: { kind: 'unavailable', reason: 'no-device-credential' },
            pin: { kind: 'available', set: false, nextAttemptAt: null },
          }),
        verify: () =>
          of<HostPresenceOutcome>({
            kind: 'unavailable',
            reason: 'no-device-credential',
          }),
        setPin: () => of<HostOperationOutcome>({ kind: 'completed' }),
        verifyPin: () => of<HostPinOutcome>({ kind: 'verified' }),
        clearPin: () => of<HostOperationOutcome>({ kind: 'completed' }),
      };
      const results: unknown[] = [NEW_PIN];
      await render(AppLockGroupComponent, {
        providers: [
          provideI18nTesting(['common', 'settings']),
          { provide: HOST_USER_PRESENCE_OPERATION, useValue: host },
          {
            provide: PREFERENCE_STORAGE_ADAPTER,
            useValue: {
              read: () => of({ kind: 'missing' }),
              write: () => of({ kind: 'completed' }),
            },
          },
          MockProvider(TrnSurfaceService, {
            open: (() => ({ closed: of(results.shift()) })) as never,
          }),
          MockProvider(TrnToastService),
          MockProvider(HostCapabilitiesService, {
            manifest: () => of(manifestWith('user-presence')),
          }),
        ],
      });
    }

    it('offers Change PIN, with no "no PIN" note, right after turning on with the PIN alone', async () => {
      await setupWithService();
      await click(lockSwitch());
      expect(lockSwitch().checked).toBe(true);
      expect(screen.queryByTestId('app-lock-no-pin')).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Change PIN' }),
      ).not.toHaveAttribute('aria-disabled');
      expect(alertText()).toBeUndefined();
    });
  });

  describe('Settings left', () => {
    it('ends the guard window when the group goes away', async () => {
      const { lock, view } = await setup({ enabled: true });
      expect(lock.endGuardWindow).not.toHaveBeenCalled();
      view.fixture.destroy();
      expect(lock.endGuardWindow).toHaveBeenCalledOnce();
    });
  });

  describe('Touch ID’s fallback, as the host reports it', () => {
    const touch = (
      fallback: 'passcode' | 'password',
    ): HostUserPresenceSupport => ({
      system: { kind: 'available', biometry: 'touch-id', fallback },
      pin: { kind: 'available', set: false, nextAttemptAt: null },
    });

    it('is the device passcode on iPhone and iPad', async () => {
      const { open } = await setup({
        support: touch('passcode'),
        dialogResults: [NEW_PIN],
      });
      await click(lockSwitch());
      expect(open).toHaveBeenCalledWith(
        expect.anything(),
        setDialog('touch_id'),
      );
    });

    it('is the device password on a Mac', async () => {
      const { open } = await setup({
        support: touch('password'),
        dialogResults: [NEW_PIN],
      });
      await click(lockSwitch());
      expect(open).toHaveBeenCalledWith(
        expect.anything(),
        setDialog('touch_id_password'),
      );
    });
  });

  describe('focus', () => {
    /** Presses Lock after, then 5 minutes, in the real sheet. */
    async function chooseFiveMinutes(): Promise<void> {
      lockAfterRow().focus();
      await click(lockAfterRow());
      await click(screen.getByTestId('app-lock-after-5m'));
    }

    it.each([
      ['app-lock-after', 'app-lock-after-1m'],
      ['app-lock-notification-text', 'app-lock-text-show'],
    ])(
      'comes back to %s when its sheet closes without a change',
      async (rowId, currentChoice) => {
        await setup({ enabled: true, realSurfaces: true });
        const row = screen.getByTestId(rowId);
        row.focus();
        await click(row);
        expect(row).not.toHaveFocus();

        await click(screen.getByTestId(currentChoice));

        expect(row).toHaveFocus();
      },
    );

    it.each<GuardOutcome>(['verified', 'cancelled'])(
      'is on the row after a choice whose check is %s',
      async (guard) => {
        const { lock } = await setup({
          enabled: true,
          realSurfaces: true,
          recentlyVerified: false,
          guard,
        });

        await chooseFiveMinutes();

        expect(lock.verifyForChange).toHaveBeenCalledOnce();
        expect(lockAfterRow()).toHaveFocus();
      },
    );

    it('is on the row, with the old value, after the PIN dialog is cancelled', async () => {
      const { lock } = await setup({
        enabled: true,
        realSurfaces: true,
        recentlyVerified: false,
        guard: 'use-pin',
      });
      await chooseFiveMinutes();
      expect(screen.getByRole('dialog')).toHaveAccessibleName(
        'Enter your Trinity Chat PIN',
      );

      TestBed.inject(TrnSurfaceService).closeTopmost();
      await tick();

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(lock.setLockAfter).not.toHaveBeenCalled();
      expect(lockAfterRow()).toHaveTextContent('1 minute');
      expect(lockAfterRow()).toHaveFocus();
    });

    it('comes back to Change PIN once its dialogs close', async () => {
      await setup({ enabled: true, dialogResults: [NEW_PIN] });
      const change = screen.getByRole('button', { name: 'Change PIN' });
      change.focus();
      await click(change);
      await tick();
      expect(document.activeElement).toBe(change);
    });

    it('comes back to the switch when turning on is cancelled', async () => {
      await setup({ dialogResults: [undefined] });
      lockSwitch().focus();
      await click(lockSwitch());
      await tick();
      expect(document.activeElement).toBe(lockSwitch());
    });

    it('leaves focus alone when it already went somewhere else', async () => {
      await setup({ enabled: true, dialogResults: [NEW_PIN] });
      const change = screen.getByRole('button', { name: 'Change PIN' });
      const elsewhere = document.createElement('button');
      document.body.append(elsewhere);
      onTestFinished(() => elsewhere.remove());
      change.focus();
      fireEvent.click(change);
      elsewhere.focus();
      await tick();
      expect(document.activeElement).toBe(elsewhere);
    });
  });

  describe('accessibility', () => {
    it('names and describes the switch in its row, with the running app’s name', async () => {
      await setup({ appName: 'Trinity Chat Next' });
      const control = lockSwitch('Lock Trinity Chat Next');
      expect(control).toHaveAccessibleDescription(
        'Unlock with Face ID, or with a Trinity Chat Next PIN you set now.',
      );
    });

    it('says in a few words what unlocks it while the lock is on', async () => {
      await setup({ enabled: true });
      expect(lockSwitch()).toHaveAccessibleDescription(
        'Unlock with Face ID or your PIN.',
      );
    });

    it('describes a PIN-only lock without a system method', async () => {
      await setup({ support: PIN_ONLY });
      expect(lockSwitch()).toHaveAccessibleDescription(
        'Unlock with a Trinity Chat PIN you set now.',
      );
    });

    it('draws no divider after a lone switch row', async () => {
      const { view } = await setup({ enabled: false });
      expect(view.container.querySelectorAll('trn-inset-divider')).toHaveLength(
        0,
      );
    });

    it('divides the switch and the options while the lock is on', async () => {
      const { view } = await setup({ enabled: true });
      expect(
        screen.getByTestId('app-lock-enabled').nextElementSibling?.localName,
      ).toBe('trn-inset-divider');
      expect(view.container.querySelectorAll('trn-inset-divider')).toHaveLength(
        3,
      );
    });

    it('names each row by its label and value', async () => {
      await setup({ enabled: true });
      for (const [testId, name] of [
        ['app-lock-after', 'Lock after 1 minute'],
        ['app-lock-notification-text', 'Notification text Show'],
        ['app-lock-change-pin', 'Change PIN'],
      ]) {
        expect(screen.getByTestId(testId)).toHaveAccessibleName(name);
      }
    });
  });
});
