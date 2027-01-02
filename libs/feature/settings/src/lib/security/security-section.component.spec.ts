import { Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  WorkspaceApplicationSurfaceService,
  type WorkspaceApplicationSurfaceRequest,
} from '@trinity/application/workspace';
import { TrnAlertService, TrnToastService } from '@trinity/components/overlay';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  TrustService,
  type TrustHealth,
  type TrustStatus,
} from '@trinity/data-access/trust';
import {
  SecureStorageService,
  StoragePersistenceService,
} from '@trinity/platform-native';
import {
  HOST_USER_PRESENCE_OPERATION,
  HostFileExportService,
  HostSystemUiService,
} from '@trinity/runtime/host';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen, within } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { MessageKeys } from './message-keys';
import { SecuritySectionComponent } from './security-section.component';

interface Trust {
  readonly status?: Exclude<TrustStatus, 'unknown'>;
  readonly verified?: boolean;
  readonly backup?: boolean;
  readonly identityElsewhere?: boolean;
  readonly availability?: TrustHealth['availability'];
}

const ELSEWHERE: Trust = {
  status: 'needs-setup',
  verified: true,
  identityElsewhere: true,
};

function healthOf(trust: Trust): TrustHealth {
  const snapshot = {
    status: trust.status ?? 'ready',
    keyBackupActive: trust.backup ?? false,
    thisDeviceVerified: trust.verified ?? false,
    identityElsewhere: trust.identityElsewhere ?? false,
    canSignUsers: false,
    recoveryHoldsKeys: false,
  };
  switch (trust.availability) {
    case 'unavailable':
      return { availability: 'unavailable', current: null, stale: null };
    case 'stale':
      return { availability: 'stale', current: null, stale: snapshot };
    default:
      return { availability: 'coherent', current: snapshot, stale: null };
  }
}

/** The page inside a detail pane shaped like the settings layout's. */
@Component({
  imports: [SecuritySectionComponent],
  template: `<section aria-label="Security">
      <h1 tabindex="-1">Security</h1>
      <trn-security-settings [inSettingsDialog]="inSettingsDialog()" />
    </section>
    <button type="button">Elsewhere</button>`,
})
class InSettingsLayoutComponent {
  readonly inSettingsDialog = signal(false);
}

async function setup(
  trust: Trust = {},
  over: {
    persistenceOffered?: boolean;
    spaceLow?: boolean;
    /** The host can keep a PIN, so App lock is offered. */
    appLock?: boolean;
  } = {},
) {
  const health = signal(healthOf(trust));
  const current = computed(() => health().current);
  const open = vi.fn((request: WorkspaceApplicationSurfaceRequest) =>
    of({ kind: 'presented' as const, surface: request.surface }),
  );
  const { fixture, container } = await render(InSettingsLayoutComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrustService, {
        health: health.asReadonly(),
        status: computed<TrustStatus>(() => current()?.status ?? 'unknown'),
        keyBackupActive: computed(() => current()?.keyBackupActive ?? null),
        thisDeviceVerified: computed(
          () => current()?.thisDeviceVerified ?? null,
        ),
        recoverySetupElsewhere: computed(() => {
          const now = current();
          return (
            now?.status === 'needs-setup' &&
            now.thisDeviceVerified &&
            now.identityElsewhere
          );
        }),
        activeAccountId: signal<string | null>('@me:hs').asReadonly(),
      }),
      MockProvider(WorkspaceApplicationSurfaceService, { open }),
      MockProvider(TrnAlertService),
      MockProvider(TrnToastService),
      MockProvider(HostFileExportService),
      MockProvider(SecureStorageService, {
        storesUnprotectedSecrets: () => Promise.resolve(false),
      }),
      MockProvider(StoragePersistenceService, {
        offered: () => over.persistenceOffered ?? true,
        spaceLow: () => Promise.resolve(over.spaceLow ?? false),
      }),
      MockProvider(MatrixClientService, {
        activeUserId: signal<string | null>('@me:hs').asReadonly(),
        cryptoStoreEncrypted: signal(true).asReadonly(),
      }),
      ...(over.appLock
        ? [
            {
              provide: HOST_USER_PRESENCE_OPERATION,
              useValue: {
                support: () =>
                  of({
                    system: { kind: 'unavailable', reason: 'not-supported' },
                    pin: { kind: 'available', set: false, nextAttemptAt: null },
                  }),
              },
            },
          ]
        : []),
    ],
  });
  const page = fixture.debugElement.query(
    By.directive(SecuritySectionComponent),
  );
  return {
    fixture,
    container,
    open,
    keys: page.injector.get(MessageKeys),
    page: page.componentInstance as SecuritySectionComponent,
    async change(next: Trust) {
      health.set(healthOf(next));
      await fixture.whenStable();
    },
  };
}

const press = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const textOf = (testId: string) => screen.getByTestId(testId).textContent ?? '';
const setUpRecovery = () => screen.queryAllByText(/set up recovery/i);

describe('SecuritySectionComponent', () => {
  it('goes from the state and its warnings to the rows, and ends in the red one', async () => {
    const { container } = await setup(
      { status: 'ready', verified: true, backup: true },
      { spaceLow: true, appLock: true },
    );
    await screen.findByTestId('security-low-space');
    const blocks = [
      'security-encryption',
      'security-low-space',
      'security-session',
      'app-lock-group',
      'security-key-export',
      'security-reset-recovery',
    ];

    expect(
      [...container.querySelectorAll<HTMLElement>('[data-testid]')]
        .map((element) => element.dataset['testid'] ?? '')
        .filter((testId) => blocks.includes(testId)),
    ).toEqual(blocks);
    expect(
      within(screen.getByTestId('security-session')).getByRole('heading').id,
    ).toBe('part-this-session');
  });

  it.each([
    [{ status: 'needs-setup' }, 'security-setup', 'setup'],
    [{ status: 'needs-recovery' }, 'security-unlock', 'unlock'],
    [{ status: 'needs-verification' }, 'security-verify-device', 'verify'],
    [{ status: 'needs-recovery' }, 'security-verify', 'verify'],
  ] as const)(
    'opens the flow of the button in %o: %s',
    async (trust, button, flow) => {
      const { open } = await setup(trust);

      press(button);

      expect(open).toHaveBeenCalledExactlyOnceWith({
        surface: { kind: 'trust', flow },
        context: {
          returnTo: { kind: 'settings', section: 'security' },
          accountId: '@me:hs',
          restoreFocus: expect.any(Function),
        },
      });
    },
  );

  it('saves the keys from the card when they have no backup', async () => {
    const { keys, open } = await setup({ status: 'ready', verified: true });
    const save = vi.spyOn(keys, 'save').mockImplementation(() => undefined);

    press('security-save-keys');

    expect(save).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps a nested flow over the settings dialog for as long as the page is open', async () => {
    const { fixture, open } = await setup({ status: 'needs-verification' });
    fixture.componentInstance.inSettingsDialog.set(true);
    await fixture.whenStable();

    press('security-verify-device');

    expect(open).toHaveBeenCalledWith({
      surface: { kind: 'trust', flow: 'verify' },
      context: {
        returnTo: { kind: 'settings', section: 'security' },
        accountId: '@me:hs',
        restoreFocus: expect.any(Function),
        placement: 'nested',
        ownerActive: expect.any(Function),
      },
    });
    const { ownerActive } = open.mock.calls[0][0].context ?? {};
    expect(ownerActive?.()).toBe(true);
    fixture.destroy();
    expect(ownerActive?.()).toBe(false);
  });

  it.each([
    [
      { status: 'ready' },
      'security-reset-recovery',
      'I’ve lost my recovery key',
    ],
    [
      { status: 'needs-recovery' },
      'security-reset-recovery',
      'I’ve lost my recovery key',
    ],
    [{ status: 'needs-setup' }, 'security-reset-identity', 'Reset my identity'],
    [ELSEWHERE, 'security-reset-identity', 'Reset my identity'],
    [
      { status: 'needs-verification' },
      'security-reset-identity',
      'Reset my identity',
    ],
  ] as const)(
    'ends the page in %o with one red row that arrives with the reset offered',
    async (trust, row, label) => {
      const { container, open } = await setup(trust);
      const button = screen.getByTestId(row);
      expect(button.textContent?.trim()).toBe(label);
      expect([...container.querySelectorAll('.text-danger')]).toEqual([button]);
      expect(
        [...container.querySelectorAll('trn-security-settings button')].at(-1),
      ).toBe(button);

      fireEvent.click(button);

      expect(open).toHaveBeenCalledExactlyOnceWith({
        surface: { kind: 'trust', flow: 'unlock' },
        context: {
          returnTo: { kind: 'settings', section: 'security' },
          accountId: '@me:hs',
          restoreFocus: expect.any(Function),
          offerReset: true,
        },
      });
    },
  );

  it.each(['unavailable', 'stale'] as const)(
    'claims nothing and offers no trust action while the state is unknown (%s)',
    async (availability) => {
      await setup({ status: 'needs-recovery', availability });

      expect(textOf('security-encryption-unavailable')).toContain(
        availability === 'stale'
          ? 'The last known status may be outdated.'
          : 'The status of your encryption isn’t available.',
      );
      expect(textOf('security-session-unavailable')).toContain('Not available');
      expect(textOf('security-backup')).toContain('Not available');
      // No red row either.
      expect(
        screen
          .getAllByRole('button')
          .map((button) => button.dataset['testid'])
          .filter(Boolean),
      ).toEqual(['security-export-keys', 'security-import-keys']);
    },
  );

  it('offers verification only as an alternative to the recovery key', async () => {
    const { change } = await setup({ status: 'needs-recovery' });
    const row = screen.getByTestId('security-verify');
    expect(row).toHaveAccessibleName('Verify with another device');
    expect(row).toHaveAccessibleDescription('Instead of the recovery key');
    // Named by what it shows: a label of its own would leave the visible hint out.
    expect(row).not.toHaveAttribute('aria-labelledby');
    expect(
      within(row).getByText('Instead of the recovery key'),
    ).toHaveAttribute('aria-hidden', 'true');

    await change({ status: 'needs-setup' });

    expect(screen.queryByTestId('security-verify')).toBeNull();
    expect(textOf('security-session')).toContain('Not verified');
    expect(
      within(screen.getByTestId('security-session')).queryAllByRole('button'),
    ).toEqual([]);
  });

  it('leaves verifying to the card when that is the next step', async () => {
    await setup({ status: 'needs-verification' });

    expect(textOf('security-needs-verification')).toContain(
      'Verify this one with it',
    );
    expect(
      screen.getAllByRole('button', { name: 'Verify with another device' }),
    ).toHaveLength(1);
    expect(textOf('security-session')).toContain('Not verified');
  });

  it('says when this device is verified, with nothing to press', async () => {
    await setup({ status: 'ready', verified: true, backup: true });

    expect(textOf('security-session-verified')).toContain('Verified');
    expect(screen.queryByTestId('security-verify')).toBeNull();
    expect(screen.queryByTestId('security-setup')).toBeNull();
    expect(screen.queryByTestId('security-unlock')).toBeNull();
  });

  it('says that key backup is on, with nothing left to do', async () => {
    await setup({ status: 'ready', verified: true, backup: true });

    expect(textOf('security-backup')).toMatch(/Key backup\s+On/);
    expect(screen.queryByTestId('security-backup-help')).toBeNull();
  });

  it.each([
    [
      { status: 'needs-setup' },
      'Set up recovery to back up your message keys.',
    ],
    [
      ELSEWHERE,
      'Set up recovery on the device where you first set up encryption.',
    ],
    [
      { status: 'needs-verification' },
      'Set up recovery on the device where you first set up encryption.',
    ],
    [{ status: 'needs-recovery' }, 'Enter your recovery key first.'],
    [
      { status: 'ready' },
      'Your message keys aren’t saved on the server. Save them to a file to keep a copy.',
    ],
  ] as const)(
    'says what helps while key backup is off in %o, in the iOS warning too',
    async (trust, help) => {
      await setup(trust, { persistenceOffered: false });

      expect(textOf('security-backup')).toMatch(/Key backup\s+Off/);
      expect(textOf('security-backup-help').trim()).toBe(help);
      expect(
        textOf('security-local-data')
          .trim()
          .endsWith(
            `Your encrypted messages would then be unreadable on this device. ${help}`,
          ),
      ).toBe(true);
    },
  );

  it('says "Enter your recovery key first" while backup is off on a new device', async () => {
    await setup({ status: 'needs-recovery' });

    expect(textOf('security-backup-help')).toContain(
      'Enter your recovery key first.',
    );
    expect(setUpRecovery()).toEqual([]);
  });

  it.each([ELSEWHERE, { status: 'needs-verification' }] as const)(
    'never offers to set up recovery when another device holds the identity (%o)',
    async (trust) => {
      await setup(trust);

      expect(screen.queryByTestId('security-setup')).toBeNull();
      expect(
        screen.queryByRole('button', { name: /set up recovery/i }),
      ).toBeNull();
    },
  );

  it('points a verified device without the keys to the other device', async () => {
    await setup(ELSEWHERE);

    expect(textOf('security-setup-elsewhere')).toContain(
      'Do that on the device where you first set up encryption.',
    );
  });

  it('gives the iOS note as plain text once backup is on, and as a warning otherwise', async () => {
    const { change } = await setup(
      { status: 'ready', verified: true, backup: true },
      { persistenceOffered: false },
    );
    const note = 'Your recovery key restores your encrypted messages.';
    expect(textOf('security-session')).toContain(note);
    expect(screen.queryByTestId('security-local-data')).toBeNull();

    await change({ status: 'ready', verified: true });

    expect(textOf('security-session')).not.toContain(note);
    expect(screen.getByTestId('security-local-data')).toBeTruthy();
  });

  it('says nothing about local data where storage can be kept', async () => {
    const { container } = await setup({ status: 'ready', backup: true });

    expect(container.textContent).not.toContain('local data');
  });

  it('saves the message keys from their row', async () => {
    const { keys } = await setup();
    const save = vi.spyOn(keys, 'save').mockImplementation(() => undefined);

    press('security-export-keys');

    expect(save).toHaveBeenCalledOnce();
  });

  it('blocks both key rows while a key file is in use, and keeps their focus', async () => {
    const { fixture, keys } = await setup();
    const exported = new Subject<string>();
    vi.spyOn(TestBed.inject(TrnAlertService), 'prompt$').mockReturnValue(
      of('pw') as never,
    );
    TestBed.inject(TrustService).exportRoomKeys = () => exported;
    const row = screen.getByTestId('security-export-keys');
    row.focus();

    fireEvent.click(row);
    await fixture.whenStable();

    expect(row).toHaveFocus();
    expect(row.getAttribute('aria-disabled')).toBe('true');
    const choosingFile = vi.spyOn(keys, 'choosingFile');
    press('security-import-keys');
    expect(choosingFile).not.toHaveBeenCalled();
  });

  it('hands a picked file over to be loaded and empties the input', async () => {
    const { keys, page } = await setup();
    const load = vi.spyOn(keys, 'load').mockImplementation(() => undefined);
    const choosingFile = vi.spyOn(keys, 'choosingFile');
    const file = new File(['ARMORED'], 'keys.txt');
    const input = { files: [file], value: 'C:\\keys.txt' };

    // The account is remembered when the chooser opens, not when the file arrives.
    press('security-import-keys');
    expect(choosingFile).toHaveBeenCalledOnce();
    page.onKeyFile({ target: { files: [], value: '' } } as unknown as Event);
    page.onKeyFile({ target: input } as unknown as Event);

    expect(load).toHaveBeenCalledExactlyOnceWith(file);
    expect(input.value).toBe('');
  });

  it('counts the key file chooser as Trinity’s own system UI while it is open', async () => {
    const { container } = await setup();
    const ui = TestBed.inject(HostSystemUiService);
    const input = container.querySelector(
      'input[type=file]',
    ) as HTMLInputElement;

    input.click();
    expect(ui.active()).toBe(true);
    input.dispatchEvent(new Event('cancel'));
    expect(ui.active()).toBe(false);
  });

  it('announces a change of state once', async () => {
    const { change } = await setup({ status: 'needs-recovery' });

    await change({ availability: 'unavailable' });

    const announced = screen
      .getAllByRole('status')
      .map((region) => region.textContent?.trim())
      .filter(Boolean);
    expect(announced).toEqual([
      'Can’t check right now. The status of your encryption isn’t available.',
    ]);
  });

  describe('when the state changes while a control has focus', () => {
    it.each(['security-unlock', 'security-verify', 'security-reset-recovery'])(
      'moves focus to the page heading when %s goes away',
      async (testId) => {
        const { change } = await setup({ status: 'needs-recovery' });
        screen.getByTestId(testId).focus();

        await change({ availability: 'unavailable' });

        expect(screen.queryByTestId(testId)).toBeNull();
        expect(
          screen.getByRole('heading', { level: 1, name: 'Security' }),
        ).toHaveFocus();
      },
    );

    it('leaves focus on a control that stays', async () => {
      const { change } = await setup({ status: 'needs-recovery' });
      const row = screen.getByTestId('security-export-keys');
      row.focus();

      await change({ availability: 'unavailable' });

      expect(row).toHaveFocus();
    });

    it('leaves focus that was outside the page', async () => {
      const { change } = await setup({ status: 'needs-recovery' });
      const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
      elsewhere.focus();

      await change({ availability: 'unavailable' });

      expect(elsewhere).toHaveFocus();
    });

    describe('behind a trust dialog', () => {
      const closeDialog = (open: Awaited<ReturnType<typeof setup>>['open']) =>
        open.mock.calls[0][0].context?.restoreFocus?.();

      it('moves focus to the page heading when the button that opened it is gone', async () => {
        const { change, open } = await setup({ status: 'needs-recovery' });
        press('security-unlock');
        // The dialog holds focus while the recovery key turns the state to ready.
        await change({ status: 'ready', verified: true, backup: true });
        expect(screen.queryByTestId('security-unlock')).toBeNull();

        closeDialog(open);

        expect(
          screen.getByRole('heading', { level: 1, name: 'Security' }),
        ).toHaveFocus();
      });

      it('leaves focus on the button the dialog gave it back to', async () => {
        const { open } = await setup({ status: 'needs-recovery' });
        press('security-unlock');
        const opener = screen.getByTestId('security-unlock');
        opener.focus();

        closeDialog(open);

        expect(opener).toHaveFocus();
      });
    });

    it('does not take focus when nothing had it', async () => {
      const { change } = await setup({ status: 'needs-recovery' });

      await change({ availability: 'unavailable' });

      expect(document.body).toHaveFocus();
    });
  });
});
