import { signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TrnDialogRef } from '@trinity/components/overlay';
import {
  QrSignInService,
  type ExistingDeviceState,
  type QrDeviceLinker,
} from '@trinity/data-access/auth';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  TrustDevicesService,
  TrustOperationError,
  TrustService,
} from '@trinity/data-access/trust';
import { QrCodeService } from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { LinkDeviceComponent } from '../link-device/link-device.component';
import { LinkDeviceSheetComponent } from './link-device-sheet.component';

const ME = '@me:hs';

describe('LinkDeviceSheetComponent', () => {
  let activeUserId: ReturnType<typeof signal<string | null>>;
  let canShareSecrets: ReturnType<typeof signal<boolean>>;
  let trustStatus: ReturnType<typeof signal<string>>;
  let recoverWithKey: Mock;
  let refreshCanShareSecrets: Mock;
  let linkStates: Subject<ExistingDeviceState>;
  let flowClosed: boolean;
  let linker: QrDeviceLinker & { link: Mock };
  let linkerForActiveAccount: Mock;
  let openCamera: Mock;
  let closeCamera: Mock;
  let close: Mock;

  beforeEach(() => {
    activeUserId = signal<string | null>(ME);
    canShareSecrets = signal(true);
    trustStatus = signal('ready');
    recoverWithKey = vi.fn(() => of(undefined));
    refreshCanShareSecrets = vi.fn(() => {
      canShareSecrets.set(true);
      return of(true);
    });
    linkStates = new Subject();
    flowClosed = false;
    linker = {
      accountId: ME,
      link: vi.fn(() => ({
        state$: new Observable<ExistingDeviceState>((subscriber) => {
          linkStates.subscribe(subscriber);
          return () => (flowClosed = true);
        }),
        confirmCheckCode: vi.fn(),
      })),
    };
    linkerForActiveAccount = vi.fn(() => linker);
    openCamera = vi.fn().mockRejectedValue(new Error('no camera'));
    closeCamera = vi.fn();
    close = vi.fn();
  });

  async function setup() {
    const view = await render(LinkDeviceSheetComponent, {
      providers: [
        provideI18nTesting(['common', 'settings']),
        MockProvider(TrnDialogRef, {
          close,
          titleId: 'title',
          presentation: 'sheet',
          detents: [],
        }),
        MockProvider(TrustDevicesService, {
          canShareSecrets,
          refreshCanShareSecrets,
        }),
        MockProvider(TrustService, {
          status: trustStatus.asReadonly() as TrustService['status'],
          recoverWithKey,
        }),
        MockProvider(QrSignInService, { linkerForActiveAccount }),
        MockProvider(MatrixClientService, {
          activeUserId: activeUserId.asReadonly(),
        }),
        MockProvider(QrCodeService, {
          cameraSupported: true,
          openCamera,
          closeCamera,
        }),
      ],
    });
    const { fixture } = view;
    const linkStep = () =>
      fixture.debugElement.query(By.directive(LinkDeviceComponent))
        ?.componentInstance as LinkDeviceComponent | undefined;
    return {
      ...view,
      sheet: fixture.componentInstance,
      linkStep,
      /** Scans a code, then brings its link to `state`. */
      linkTo: (state?: ExistingDeviceState) => {
        linkStep()!.scan(new Uint8ClampedArray([1]));
        if (state) linkStates.next(state);
        fixture.detectChanges();
      },
      enterRecoveryKey: (key = 'EsTx 1234') => {
        fireEvent.input(screen.getByLabelText('Recovery key'), {
          target: { value: key },
        });
        fixture.detectChanges();
        fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
        fixture.detectChanges();
      },
    };
  }

  const handle = () => screen.queryByTestId('sheet-handle');

  it('opens the scanner at once when this device has all keys', async () => {
    const { linkStep } = await setup();

    expect(
      screen.getByRole('heading', { level: 2, name: 'Link a new device' }),
    ).toBeInTheDocument();
    expect(linkStep()).toBeDefined();
    expect(screen.queryByLabelText('Recovery key')).toBeNull();
  });

  it('links as the account that was active when it opened', async () => {
    const { linkStep, linkTo } = await setup();

    linkTo();

    expect(linkerForActiveAccount).toHaveBeenCalledOnce();
    expect(linkStep()!.linker()).toBe(linker);
    expect(linker.link).toHaveBeenCalledOnce();
  });

  it('closes when the account switches', async () => {
    const { fixture, linkTo } = await setup();
    linkTo();

    activeUserId.set('@other:hs');
    fixture.detectChanges();

    expect(close).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('closes when this device can no longer share its keys', async () => {
    const { fixture, linkTo } = await setup();
    linkTo();

    canShareSecrets.set(false);
    fixture.detectChanges();

    expect(close).toHaveBeenCalledExactlyOnceWith(null);
  });

  it.each<[string, ExistingDeviceState | null, string]>([
    ['scanning', null, 'Cancel scan'],
    ['connecting', { kind: 'connecting' }, 'Cancel'],
    ['the number', { kind: 'confirm-check-code', code: '42' }, 'Cancel'],
    [
      'approval',
      { kind: 'approve-in-browser', verificationUri: 'https://hs/approve' },
      'Cancel',
    ],
    ['sharing the keys', { kind: 'sharing-secrets' }, 'Cancel'],
    ['success', { kind: 'done' }, 'Close'],
    ['failure', { kind: 'failed', reason: 'expired' }, 'Close'],
  ])('has one button to close it in %s', async (_step, state, name) => {
    const { linkTo } = await setup();
    if (state) linkTo(state);

    const buttons = screen.getAllByRole('button', { name: /cancel|close/i });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName(name);
    fireEvent.click(buttons[0]!);

    expect(close).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('cancels the link when the sheet closes', async () => {
    const { fixture, linkTo } = await setup();
    linkTo({ kind: 'confirm-check-code', code: '42' });
    expect(flowClosed).toBe(false);

    fixture.destroy();

    expect(flowClosed).toBe(true);
  });

  it('turns the camera off when the sheet closes', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const stream = { getTracks: () => [] } as unknown as MediaStream;
    openCamera.mockResolvedValue(stream);
    const { fixture } = await setup();
    await fixture.whenStable();
    expect(closeCamera).not.toHaveBeenCalledWith(stream);

    fixture.destroy();

    expect(closeCamera).toHaveBeenCalledWith(stream);
  });

  describe('dismissing it', () => {
    it('is possible while scanning', async () => {
      const { sheet } = await setup();

      expect(sheet.canDismiss()).toBe(true);
      expect(handle()).not.toBeNull();
    });

    it.each<ExistingDeviceState>([
      { kind: 'connecting' },
      { kind: 'confirm-check-code', code: '42' },
      { kind: 'approve-in-browser', verificationUri: 'https://hs/approve' },
      { kind: 'sharing-secrets' },
    ])('is not possible in $kind', async (state) => {
      const { sheet, linkTo } = await setup();

      linkTo(state);

      expect(sheet.canDismiss()).toBe(false);
      expect(handle()).toBeNull();
    });

    it.each<ExistingDeviceState>([
      { kind: 'done' },
      { kind: 'failed', reason: 'expired' },
    ])('is possible again in $kind', async (state) => {
      const { sheet, linkTo } = await setup();
      linkTo({ kind: 'connecting' });

      linkStates.next(state);

      expect(sheet.canDismiss()).toBe(true);
    });

    it('is not possible while the recovery key is checked', async () => {
      canShareSecrets.set(false);
      recoverWithKey.mockReturnValue(new Subject());
      const { sheet, enterRecoveryKey } = await setup();
      expect(sheet.canDismiss()).toBe(true);

      enterRecoveryKey();

      expect(sheet.canDismiss()).toBe(false);
      expect(handle()).toBeNull();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    });

    it('is not possible between the recovery key and the scanner', async () => {
      canShareSecrets.set(false);
      const refreshed = new Subject<boolean>();
      refreshCanShareSecrets.mockReturnValue(refreshed);
      const { fixture, sheet, enterRecoveryKey, linkStep } = await setup();

      enterRecoveryKey();

      expect(screen.getByText('Fetching your keys…')).toBeInTheDocument();
      expect(sheet.canDismiss()).toBe(false);

      canShareSecrets.set(true);
      refreshed.next(true);
      fixture.detectChanges();
      expect(linkStep()).toBeDefined();
      expect(sheet.canDismiss()).toBe(true);
    });
  });

  describe('when this device lacks a key a new device needs (emoji-verified)', () => {
    beforeEach(() => canShareSecrets.set(false));

    it('starts with the recovery key, then opens the scanner', async () => {
      const { linkStep, enterRecoveryKey } = await setup();
      expect(linkStep()).toBeUndefined();

      enterRecoveryKey(' EsTx 1234 ');

      expect(recoverWithKey).toHaveBeenCalledWith('EsTx 1234');
      expect(refreshCanShareSecrets).toHaveBeenCalledOnce();
      expect(linkStep()).toBeDefined();
      expect(linkerForActiveAccount).toHaveBeenCalledOnce();
      expect(close).not.toHaveBeenCalled();
    });

    it('links although the recovery key does not open the key backup', async () => {
      recoverWithKey.mockReturnValue(
        throwError(
          () =>
            new TrustOperationError(
              'recover',
              'stale-state',
              'verify-another-device',
              'Older messages stay locked here.',
              'trust.backupKeyUnusable',
              true,
            ),
        ),
      );
      const { linkStep, enterRecoveryKey } = await setup();

      enterRecoveryKey();

      expect(refreshCanShareSecrets).toHaveBeenCalledOnce();
      expect(linkStep()).toBeDefined();
    });

    it('closes with the reason when the recovery key still leaves a key missing', async () => {
      refreshCanShareSecrets.mockReturnValue(of(false));
      const { enterRecoveryKey } = await setup();

      enterRecoveryKey();

      expect(close).toHaveBeenCalledExactlyOnceWith(
        'This device still doesn’t have all the keys a new device needs. Link the new device from the device where you set up encryption.',
      );
      expect(linkerForActiveAccount).not.toHaveBeenCalled();
    });

    it('closes with the error when the keys can’t be checked', async () => {
      refreshCanShareSecrets.mockReturnValue(
        throwError(() => new Error('No active client')),
      );
      const { enterRecoveryKey } = await setup();

      enterRecoveryKey();

      expect(close).toHaveBeenCalledExactlyOnceWith(expect.any(String));
    });

    it('points to another device, not to verifying this one, when recovery holds no keys', async () => {
      recoverWithKey.mockReturnValue(
        throwError(
          () =>
            new TrustOperationError(
              'recover',
              'recovery-not-configured',
              'verify-another-device',
              'Verify this device with another device instead, or reset your identity if you can’t.',
            ),
        ),
      );
      const { enterRecoveryKey } = await setup();

      enterRecoveryKey();

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(
        'Link the new device from the device where you set up encryption',
      );
      expect(alert).not.toHaveTextContent('reset your identity');
      // Security settings offers only the same key entry or a reset in this state.
      expect(alert).not.toHaveTextContent('Security settings');
      expect(linkerForActiveAccount).not.toHaveBeenCalled();
    });

    it('closes the recovery-key step when the account switches', async () => {
      const { fixture } = await setup();

      activeUserId.set('@other:hs');
      fixture.detectChanges();

      expect(close).toHaveBeenCalledExactlyOnceWith(null);
      expect(recoverWithKey).not.toHaveBeenCalled();
    });

    it('opens no scanner for an account that became active during the check', async () => {
      const refreshed = new Subject<boolean>();
      refreshCanShareSecrets.mockReturnValue(refreshed);
      const { enterRecoveryKey } = await setup();
      enterRecoveryKey();

      activeUserId.set('@other:hs');
      canShareSecrets.set(true);
      refreshed.next(true);

      expect(close).toHaveBeenCalledExactlyOnceWith(null);
      expect(linkerForActiveAccount).not.toHaveBeenCalled();
    });

    it('still asks for the recovery key while the trust status is unknown', async () => {
      trustStatus.set('unknown');
      await setup();

      expect(screen.getByLabelText('Recovery key')).toBeInTheDocument();
    });

    it('explains where to link from when the account has no recovery key', async () => {
      trustStatus.set('needs-setup');
      await setup();

      expect(
        screen.getByRole('heading', {
          name: 'Link the new device from another device',
        }),
      ).toBeInTheDocument();
      expect(screen.queryByLabelText('Recovery key')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(close).toHaveBeenCalledExactlyOnceWith(null);
    });
  });
});
