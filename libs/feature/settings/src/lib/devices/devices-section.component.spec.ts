import { Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  WorkspaceApplicationSurfaceService,
  type WorkspaceApplicationSurfaceRequest,
} from '@trinity/application/workspace';
import { TrnAlertService } from '@trinity/components/overlay';
import {
  QrSignInService,
  type ExistingDeviceState,
  type QrDeviceLinker,
} from '@trinity/data-access/auth';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  ExternalBrowserService,
  QrCodeService,
} from '@trinity/platform-native';
import { fireEvent, render, screen, waitFor } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { MockProvider } from 'ng-mocks';
import { TrustService } from '@trinity/data-access/trust';
import { Observable, Subject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import {
  TrustDevicesService,
  TrustOperationError,
  type DeviceInfo,
  type TrustBrowserConfirmation,
} from '@trinity/data-access/trust';
import { DevicesSectionComponent } from './devices-section.component';
import { LinkDeviceComponent } from './link-device/link-device.component';

const CURRENT: DeviceInfo = {
  id: 'A',
  displayName: 'Laptop',
  lastSeenTs: 200,
  lastSeenIp: '1.2.3.4',
  isCurrent: true,
  isVerified: true,
};
const OTHER: DeviceInfo = {
  id: 'B',
  displayName: 'Phone',
  lastSeenTs: 100,
  lastSeenIp: null,
  isCurrent: false,
  isVerified: false,
};

/** The section inside a detail pane shaped like the settings layout's. */
@Component({
  imports: [DevicesSectionComponent],
  template: `<section aria-label="Devices">
    <h1 tabindex="-1">Devices</h1>
    <trn-devices-section />
  </section>`,
})
class InSettingsLayoutComponent {}

describe('DevicesSectionComponent', () => {
  const rename = vi.fn(() => of(undefined));
  const del = vi.fn((): Observable<void> => of(undefined));
  const providerPage = vi.fn((): Observable<string | null> => of(null));
  const openBrowser = vi.fn(() => of(true));
  const connect = vi.fn();
  const disconnect = vi.fn();
  let devices: ReturnType<typeof signal<DeviceInfo[]>>;
  let canShareSecrets: ReturnType<typeof signal<boolean>>;
  let thisDeviceVerified: ReturnType<typeof signal<boolean | null>>;
  let trustStatus: ReturnType<typeof signal<string>>;
  let recoverWithKey: Mock;
  let refreshCanShareSecrets: Mock;
  let alertConfirm: Mock;
  let alertChoose: Mock;
  let alertPrompt: Mock;
  let open: Mock;
  let activeUserId: ReturnType<typeof signal<string | null>>;
  let flowClosed: boolean;
  let linker: QrDeviceLinker & { link: Mock };
  let linkerForActiveAccount: Mock;

  beforeEach(() => {
    activeUserId = signal<string | null>('@me:hs');
    flowClosed = false;
    linker = {
      accountId: '@me:hs',
      link: vi.fn(() => ({
        state$: new Observable<ExistingDeviceState>(() => () => {
          flowClosed = true;
        }),
        confirmCheckCode: vi.fn(),
      })),
    };
    linkerForActiveAccount = vi.fn(() => linker);
    rename.mockClear();
    del.mockClear();
    openBrowser.mockClear();
    connect.mockClear();
    disconnect.mockClear();
    devices = signal<DeviceInfo[]>([CURRENT, OTHER]);
    canShareSecrets = signal(true);
    thisDeviceVerified = signal<boolean | null>(true);
    trustStatus = signal('ready');
    recoverWithKey = vi.fn(() => of(undefined));
    refreshCanShareSecrets = vi.fn(() => {
      canShareSecrets.set(true);
      return of(true);
    });
    alertConfirm = vi.fn(() => of(true));
    alertChoose = vi.fn(() => of('confirm'));
    alertPrompt = vi.fn(() => of('Tablet'));
    open = vi.fn((request: WorkspaceApplicationSurfaceRequest) =>
      of({ kind: 'presented' as const, surface: request.surface }),
    );
  });

  function renderSection() {
    return render(DevicesSectionComponent, { providers: providers() });
  }

  function providers() {
    return [
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrustDevicesService, {
        devices,
        canShareSecrets,
        list: () => of(devices()),
        refreshCanShareSecrets,
        rename,
        delete: del,
        providerPage,
        connect,
        disconnect,
      }),
      MockProvider(TrustService, {
        thisDeviceVerified: thisDeviceVerified.asReadonly(),
        status: trustStatus.asReadonly() as TrustService['status'],
        recoverWithKey,
      }),
      MockProvider(TrnAlertService, {
        confirm$: alertConfirm,
        choose$: alertChoose,
        prompt$: alertPrompt,
      }),
      MockProvider(WorkspaceApplicationSurfaceService, { open }),
      MockProvider(QrSignInService, { linkerForActiveAccount }),
      MockProvider(MatrixClientService, {
        activeUserId: activeUserId.asReadonly(),
      }),
      MockProvider(ExternalBrowserService, { open: openBrowser }),
      MockProvider(QrCodeService, {
        cameraSupported: true,
        openCamera: vi.fn().mockRejectedValue(new Error('no camera')),
      }),
    ];
  }

  it('lists devices with badges; only non-current devices can be signed out', async () => {
    const { container } = await renderSection();

    expect(container.querySelectorAll('[data-testid=device-row]').length).toBe(
      2,
    );
    expect(
      container.querySelector('[data-testid=verify-devices]'),
    ).not.toBeNull();
    expect(container.textContent).toContain('Laptop');
    expect(container.textContent).toContain('Phone');
    expect(container.textContent).toContain('This device');
    expect(container.textContent).toContain('Not verified');
    // Current device has no remove button; the other one does.
    expect(
      container.querySelectorAll('[data-testid=remove-device]').length,
    ).toBe(1);
    expect(
      container.querySelectorAll('[data-testid=rename-device]').length,
    ).toBe(2);
  });

  it('renames a device via the alert', async () => {
    alertPrompt.mockReturnValue(of('Tablet'));
    const { fixture } = await renderSection();

    await fixture.componentInstance.rename(OTHER);

    expect(alertPrompt).toHaveBeenCalled();
    expect(rename).toHaveBeenCalledWith('@me:hs', 'B', 'Tablet');
  });

  it('does not rename when the prompt is cancelled', async () => {
    alertPrompt.mockReturnValue(of(null));
    const { fixture } = await renderSection();

    await fixture.componentInstance.rename(OTHER);

    expect(rename).not.toHaveBeenCalled();
  });

  it('signs out a device via the destructive alert', async () => {
    alertConfirm.mockReturnValue(of(true));
    const { fixture } = await renderSection();

    await fixture.componentInstance.remove(OTHER);

    expect(alertConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'danger' }),
    );
    expect(del).toHaveBeenCalledWith(
      '@me:hs',
      'B',
      expect.any(Function),
      expect.any(Function),
    );
  });

  it('asks to rename for the account the dialog was opened for, which the service refuses after a switch', async () => {
    const name = new Subject<string | null>();
    alertPrompt.mockReturnValue(name);
    const { fixture } = await renderSection();

    fixture.componentInstance.rename(OTHER);
    activeUserId.set('@other:hs');
    name.next('Tablet');

    expect(rename).toHaveBeenCalledWith('@me:hs', 'B', 'Tablet');
  });

  it('asks to sign out for the account the confirmation was opened for, which the service refuses after a switch', async () => {
    const confirmed = new Subject<boolean>();
    alertConfirm.mockReturnValue(confirmed);
    const { fixture } = await renderSection();

    fixture.componentInstance.remove(OTHER);
    activeUserId.set('@other:hs');
    confirmed.next(true);

    expect(del).toHaveBeenCalledWith(
      '@me:hs',
      'B',
      expect.any(Function),
      expect.any(Function),
    );
  });

  /** Whether the alert opened with `opts` is withdrawn by the next account switch. */
  function closesOnSwitch(
    fixture: ComponentFixture<unknown>,
    opts: { closeWhen?: Observable<unknown> },
  ): boolean {
    let closed = false;
    const sub = opts.closeWhen?.subscribe(() => (closed = true));
    fixture.detectChanges();
    expect(closed).toBe(false); // still the account it was opened for
    activeUserId.set('@other:hs');
    fixture.detectChanges();
    sub?.unsubscribe();
    return closed;
  }

  it('closes the rename prompt when another account becomes active', async () => {
    alertPrompt.mockReturnValue(new Subject<string | null>());
    const { fixture } = await renderSection();

    fixture.componentInstance.rename(OTHER);

    expect(closesOnSwitch(fixture, alertPrompt.mock.calls[0][0])).toBe(true);
  });

  it('closes an open prompt when the section itself goes away, as a switch does on a phone', async () => {
    alertPrompt.mockReturnValue(new Subject<string | null>());
    const { fixture } = await renderSection();
    fixture.componentInstance.rename(OTHER);
    let closed = false;
    const opts = alertPrompt.mock.calls[0][0] as {
      closeWhen?: Observable<unknown>;
    };
    const sub = opts.closeWhen?.subscribe(() => (closed = true));

    fixture.destroy();

    sub?.unsubscribe();
    expect(closed).toBe(true);
  });

  it('closes the sign-out confirmation when another account becomes active', async () => {
    alertConfirm.mockReturnValue(new Subject<boolean>());
    const { fixture } = await renderSection();

    fixture.componentInstance.remove(OTHER);

    expect(closesOnSwitch(fixture, alertConfirm.mock.calls[0][0])).toBe(true);
  });

  it('names the account in the sign-out password prompt and closes it when another becomes active', async () => {
    alertPrompt.mockReturnValue(new Subject<string | null>());
    del.mockImplementationOnce(((
      _account: string,
      _id: string,
      prompt: () => Promise<string | null>,
    ) => {
      void prompt();
      return new Subject<void>();
    }) as never);
    const { fixture } = await renderSection();

    fixture.componentInstance.remove(OTHER);

    const opts = alertPrompt.mock.calls[0][0];
    expect(opts.message).toBe(
      'Enter the password for @me:hs to sign out this device.',
    );
    expect(closesOnSwitch(fixture, opts)).toBe(true);
  });

  it('confirms a sign-out in the browser for an account without a password', async () => {
    const { fixture } = await renderSection();
    fixture.componentInstance.remove(OTHER);
    const [[, , , confirmInBrowser]] = del.mock.calls as unknown as [
      [unknown, unknown, unknown, TrustBrowserConfirmation],
    ];
    alertConfirm.mockClear();

    await expect(
      confirmInBrowser({ url: 'https://hs/fallback', pending: false }),
    ).resolves.toBe(true);
    expect(openBrowser).toHaveBeenCalledExactlyOnceWith('https://hs/fallback');

    await confirmInBrowser({ url: 'https://hs/fallback', pending: true });
    expect(openBrowser).toHaveBeenCalledOnce();
    expect(alertConfirm.mock.calls.map(([opts]) => opts.message)).toEqual([
      'hs needs you to confirm this in your browser. When you have finished, come back here.',
    ]);
    expect(alertChoose.mock.calls.map(([opts]) => opts.message)).toEqual([
      'When you have confirmed in your browser, select Sign out.',
      'hs hasn’t received your confirmation yet. Finish it in your browser, then try again.',
    ]);

    alertConfirm.mockReturnValue(of(false));
    await expect(
      confirmInBrowser({ url: 'https://hs/fallback', pending: false }),
    ).resolves.toBe(false);
    expect(openBrowser).toHaveBeenCalledOnce();
  });

  it('opens the confirmation page again when asked, and says when it could not', async () => {
    const { fixture } = await renderSection();
    fixture.componentInstance.remove(OTHER);
    const [[, , , confirmInBrowser]] = del.mock.calls as unknown as [
      [unknown, unknown, unknown, TrustBrowserConfirmation],
    ];
    alertChoose.mockReturnValueOnce(of('alternative'));
    openBrowser.mockReturnValueOnce(of(false));

    await expect(
      confirmInBrowser({ url: 'https://hs/fallback', pending: true }),
    ).resolves.toBe(true);

    expect(alertConfirm).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message:
          'Trinity Chat couldn’t open the page in your browser. Try again.',
        confirmText: 'Open confirmation page',
      }),
    );
    expect(openBrowser).toHaveBeenCalledTimes(2);
  });

  describe('when the identity provider manages the devices', () => {
    beforeEach(() =>
      del.mockReturnValueOnce(
        throwError(
          () =>
            new TrustOperationError(
              'delete-device',
              'provider-action-required',
              'open-provider',
              'refused',
              'trust.providerRequired',
            ),
        ),
      ),
    );

    it('offers its page for the device', async () => {
      providerPage.mockReturnValueOnce(of('https://auth.example/account'));
      const { fixture } = await renderSection();

      fixture.componentInstance.remove(OTHER);

      expect(providerPage).toHaveBeenLastCalledWith('@me:hs', 'B');
      expect(alertConfirm.mock.calls.at(-1)?.[0]).toMatchObject({
        message:
          'Your identity provider manages the devices of this account. Sign the device out there, and it disappears from this list.',
        confirmText: 'Open my identity provider',
      });
      expect(openBrowser).toHaveBeenCalledExactlyOnceWith(
        'https://auth.example/account',
      );
      expect(fixture.componentInstance.error()).toBeNull();
    });

    it('says so when it has no page', async () => {
      const { fixture } = await renderSection();

      fixture.componentInstance.remove(OTHER);

      expect(openBrowser).not.toHaveBeenCalled();
      expect(fixture.componentInstance.error()).toBe(
        'Your identity provider must complete this Trust change.',
      );
    });
  });

  it('does not sign out a device when the confirm is cancelled', async () => {
    alertConfirm.mockReturnValue(of(false));
    const { fixture } = await renderSection();

    await fixture.componentInstance.remove(OTHER);

    expect(del).not.toHaveBeenCalled();
  });

  it('opens verification with a semantic return to the Devices section', async () => {
    const { fixture } = await renderSection();

    fixture.componentInstance.verifyDevices();

    expect(open).toHaveBeenCalledWith({
      surface: { kind: 'trust', flow: 'verify' },
      context: {
        returnTo: { kind: 'settings', section: 'devices' },
      },
    });
  });

  it('keeps verification modal when Settings uses a narrow web dialog', async () => {
    const { fixture } = await renderSection();
    fixture.componentRef.setInput('inSettingsDialog', true);
    fixture.detectChanges();

    fixture.componentInstance.verifyDevices();

    expect(open).toHaveBeenCalledWith({
      surface: { kind: 'trust', flow: 'verify' },
      context: expect.objectContaining({
        returnTo: { kind: 'settings', section: 'devices' },
        placement: 'nested',
        ownerActive: expect.any(Function),
      }),
    });
  });

  it('subscribes to live device updates while mounted', async () => {
    const { fixture } = await renderSection();
    expect(connect).toHaveBeenCalled();

    fixture.destroy();
    expect(disconnect).toHaveBeenCalled();
  });

  it('hides the verify affordance when every session is verified', async () => {
    devices.set([CURRENT, { ...OTHER, isVerified: true }]);
    const { container } = await renderSection();

    expect(container.querySelector('[data-testid=verify-devices]')).toBeNull();
  });
  it('offers to link a new device only when this device is verified', async () => {
    canShareSecrets.set(false);
    thisDeviceVerified.set(false);
    const { fixture } = await renderSection();
    expect(
      screen.queryByRole('button', { name: 'Link a new device' }),
    ).toBeNull();

    thisDeviceVerified.set(true);
    fixture.detectChanges();

    expect(
      screen.getByRole('button', { name: 'Link a new device' }),
    ).toBeTruthy();
  });

  describe('when this device lacks a key a new device needs (emoji-verified)', () => {
    beforeEach(() => canShareSecrets.set(false));

    it('asks for the recovery key once, then opens the scanner', async () => {
      const { fixture } = await renderSection();
      fireEvent.click(
        screen.getByRole('button', { name: 'Link a new device' }),
      );
      fixture.detectChanges();
      expect(
        fixture.debugElement.query(By.directive(LinkDeviceComponent)),
      ).toBeNull();

      const input = screen.getByLabelText('Recovery key');
      fireEvent.input(input, { target: { value: ' EsTx 1234 ' } });
      fixture.detectChanges();
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      fixture.detectChanges();

      expect(recoverWithKey).toHaveBeenCalledWith('EsTx 1234');
      expect(refreshCanShareSecrets).toHaveBeenCalledOnce();
      await waitFor(() =>
        expect(
          fixture.debugElement.query(By.directive(LinkDeviceComponent)),
        ).not.toBeNull(),
      );
      expect(linkerForActiveAccount).toHaveBeenCalledOnce();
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
      const { fixture } = await renderSection();
      fireEvent.click(
        screen.getByRole('button', { name: 'Link a new device' }),
      );
      fixture.detectChanges();
      fireEvent.input(screen.getByLabelText('Recovery key'), {
        target: { value: 'EsTx 1234' },
      });
      fixture.detectChanges();
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      fixture.detectChanges();

      expect(refreshCanShareSecrets).toHaveBeenCalledOnce();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('says so when the recovery key still leaves a key missing', async () => {
      refreshCanShareSecrets.mockReturnValue(of(false));
      const { fixture } = await renderSection();
      fireEvent.click(
        screen.getByRole('button', { name: 'Link a new device' }),
      );
      fixture.detectChanges();
      fireEvent.input(screen.getByLabelText('Recovery key'), {
        target: { value: 'EsTx 1234' },
      });
      fixture.detectChanges();
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      fixture.detectChanges();

      expect(
        await screen.findByText(/still doesn’t have all the keys/),
      ).toBeTruthy();
      expect(linkerForActiveAccount).not.toHaveBeenCalled();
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
      const { fixture } = await renderSection();
      fireEvent.click(
        screen.getByRole('button', { name: 'Link a new device' }),
      );
      fixture.detectChanges();
      fireEvent.input(screen.getByLabelText('Recovery key'), {
        target: { value: 'EsTx 1234' },
      });
      fixture.detectChanges();
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      fixture.detectChanges();

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(
        'Link the new device from the device where you set up encryption',
      );
      expect(alert.textContent).not.toContain('reset your identity');
      // Security settings offers only the same key entry or a reset in this state.
      expect(alert.textContent).not.toContain('Security settings');
      expect(linkerForActiveAccount).not.toHaveBeenCalled();
    });

    it('closes the recovery-key step when the account switches', async () => {
      const { fixture } = await renderSection();
      fireEvent.click(
        screen.getByRole('button', { name: 'Link a new device' }),
      );
      fixture.detectChanges();
      expect(screen.getByLabelText('Recovery key')).toBeTruthy();

      activeUserId.set('@other:hs');
      fixture.detectChanges();

      expect(screen.queryByLabelText('Recovery key')).toBeNull();
      expect(recoverWithKey).not.toHaveBeenCalled();
    });

    it('still asks for the recovery key while the trust status is unknown', async () => {
      trustStatus.set('unknown');
      await renderSection();
      fireEvent.click(
        screen.getByRole('button', { name: 'Link a new device' }),
      );

      expect(await screen.findByLabelText('Recovery key')).toBeTruthy();
    });

    it('explains where to link from when the account has no recovery key', async () => {
      trustStatus.set('needs-setup');
      const { fixture } = await renderSection();
      fireEvent.click(
        screen.getByRole('button', { name: 'Link a new device' }),
      );
      fixture.detectChanges();

      expect(
        screen.getByRole('heading', {
          name: 'Link the new device from another device',
        }),
      ).toBeTruthy();
      expect(screen.queryByLabelText('Recovery key')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      fixture.detectChanges();
      expect(
        screen.getByRole('button', { name: 'Link a new device' }),
      ).toBeTruthy();
    });
  });

  /** Opens the link panel and starts a flow in it; returns the flow's teardown flag. */
  async function startLink(fixture: ComponentFixture<unknown>) {
    fireEvent.click(screen.getByRole('button', { name: 'Link a new device' }));
    fixture.detectChanges();
    const panel = fixture.debugElement.query(By.directive(LinkDeviceComponent))
      .componentInstance as LinkDeviceComponent;
    panel.scan(new Uint8ClampedArray([1]));
    fixture.detectChanges();
    return panel;
  }

  it('links as the account that was active when "Link a new device" was clicked', async () => {
    const { fixture } = await renderSection();

    const panel = await startLink(fixture);

    expect(linkerForActiveAccount).toHaveBeenCalledOnce();
    expect(panel.linker()).toBe(linker);
    expect(linker.link).toHaveBeenCalledOnce();
  });

  it('closes the panel, cancelling its flow, when the account switches', async () => {
    const { fixture } = await renderSection();
    await startLink(fixture);
    expect(flowClosed).toBe(false);

    activeUserId.set('@other:hs');
    fixture.detectChanges();

    expect(
      fixture.debugElement.query(By.directive(LinkDeviceComponent)),
    ).toBeNull();
    expect(flowClosed).toBe(true);
  });

  it('closes the panel when this device can no longer share its keys, focusing the section heading', async () => {
    const { fixture } = await render(InSettingsLayoutComponent, {
      providers: providers(),
    });
    await startLink(fixture);

    // Unverified too, so no "Link a new device" button is left to take focus.
    canShareSecrets.set(false);
    thisDeviceVerified.set(false);
    fixture.detectChanges();

    expect(
      fixture.debugElement.query(By.directive(LinkDeviceComponent)),
    ).toBeNull();
    expect(flowClosed).toBe(true);
    await waitFor(() =>
      expect(document.activeElement?.textContent?.trim()).toBe('Devices'),
    );
  });

  it('opens the link flow, then returns focus to its button on close', async () => {
    const { fixture } = await renderSection();

    fireEvent.click(screen.getByRole('button', { name: 'Link a new device' }));
    fixture.detectChanges();
    const link = fixture.debugElement.query(By.directive(LinkDeviceComponent));
    expect(link).not.toBeNull();

    (link.componentInstance as LinkDeviceComponent).closed.emit();
    fixture.detectChanges();

    expect(
      fixture.debugElement.query(By.directive(LinkDeviceComponent)),
    ).toBeNull();
    await waitFor(() =>
      expect(document.activeElement?.textContent?.trim()).toBe(
        'Link a new device',
      ),
    );
  });
});
