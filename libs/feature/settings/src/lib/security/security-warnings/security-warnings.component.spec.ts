import { signal } from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  SecureStorageService,
  StoragePersistenceService,
} from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { describe, expect, it } from 'vitest';
import type { KeyBackupHelp } from '../security-status';
import { SecurityWarningsComponent } from './security-warnings.component';

async function setup(
  over: {
    spaceLow?: boolean;
    storesUnprotectedSecrets?: () => Promise<boolean>;
    cryptoStoreEncrypted?: boolean | null;
    persistenceOffered?: boolean;
    backupActive?: boolean | null;
    backupHelp?: KeyBackupHelp | null;
  } = {},
) {
  const view = await render(SecurityWarningsComponent, {
    inputs: {
      backupActive: over.backupActive ?? null,
      backupHelp: over.backupHelp ?? null,
    },
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(StoragePersistenceService, {
        offered: () => over.persistenceOffered ?? true,
        spaceLow: () => Promise.resolve(over.spaceLow ?? false),
      }),
      MockProvider(SecureStorageService, {
        storesUnprotectedSecrets:
          over.storesUnprotectedSecrets ?? (() => Promise.resolve(false)),
      }),
      MockProvider(MatrixClientService, {
        cryptoStoreEncrypted: signal(
          over.cryptoStoreEncrypted ?? null,
        ).asReadonly(),
      }),
    ],
  });
  await view.fixture.whenStable();
  view.fixture.detectChanges();
  return view;
}

const shown = () =>
  screen.queryAllByTestId(/^security-/).map((card) => card.dataset['testid']);

describe('SecurityWarningsComponent', () => {
  it('shows every warning that applies, the most urgent first', async () => {
    await setup({
      spaceLow: true,
      storesUnprotectedSecrets: () => Promise.resolve(true),
      cryptoStoreEncrypted: false,
      persistenceOffered: false,
    });

    expect(shown()).toEqual([
      'security-low-space',
      'security-no-keyring',
      'security-stored-keys',
      'security-local-data',
    ]);
    expect(
      screen
        .getAllByRole('heading', { level: 2 })
        .map((title) => title.textContent?.trim()),
    ).toEqual([
      'Space on this device',
      'No keyring on this device',
      'Keys on this device',
      'Local data on this device',
    ]);
    expect(screen.getByTestId('security-low-space').textContent).toContain(
      'Free up space on this device',
    );
    expect(screen.getByTestId('security-no-keyring').textContent).toContain(
      'stored unprotected on disk',
    );
  });

  it.each([true, null])(
    'shows nothing while none applies (store encrypted: %s)',
    async (cryptoStoreEncrypted) => {
      const { container } = await setup({ cryptoStoreEncrypted });

      expect(shown()).toEqual([]);
      expect(container.textContent?.trim()).toBe('');
    },
  );

  it('shows no keyring warning when the host cannot say how it stores secrets', async () => {
    await setup({
      storesUnprotectedSecrets: () => Promise.reject(new Error('no bridge')),
    });

    expect(shown()).toEqual([]);
  });

  it('asks to check the backup before signing out to encrypt the stored keys', async () => {
    await setup({ cryptoStoreEncrypted: false, backupActive: true });

    const text = screen.getByTestId('security-stored-keys').textContent;
    expect(text).toContain(
      'Sign out and back in on this device to encrypt your stored keys',
    );
    // Signing out deletes this device's keys.
    expect(text).toContain('recovery key');
    expect(text).not.toContain('Save keys to a file');
  });

  it('asks to save the keys to a file before signing out while backup is off', async () => {
    await setup({
      cryptoStoreEncrypted: false,
      backupActive: false,
      backupHelp: 'saveKeys',
    });

    const text =
      screen.getByTestId('security-stored-keys').textContent?.toLowerCase() ??
      '';
    const save = text.indexOf('save keys to a file below');
    expect(save).toBeGreaterThan(-1);
    expect(text.indexOf('sign out and back in on this device')).toBeGreaterThan(
      save,
    );
  });

  it('does not warn about local data while key backup is on', async () => {
    await setup({ persistenceOffered: false, backupActive: true });

    expect(shown()).toEqual([]);
  });

  it('gives no advice about local data while the backup status is unknown', async () => {
    await setup({ persistenceOffered: false, backupActive: null });

    const text = screen.getByTestId('security-local-data').textContent;
    expect(text).toContain('iOS can clear Trinity Chat’s local data');
    expect(text).not.toContain('recovery');
    expect(text).not.toContain('{help}');
  });
});
