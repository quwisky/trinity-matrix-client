import { Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  WorkspaceApplicationSurfaceService,
  type WorkspaceApplicationSurfaceRequest,
} from '@trinity/application/workspace';
import {
  TrnAlertService,
  TrnSurfaceService,
} from '@trinity/components/overlay';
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
import { fireEvent, render, screen, waitFor, within } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { MockProvider } from 'ng-mocks';
import { TrustService } from '@trinity/data-access/trust';
import { Observable, Subject, defer, of, throwError } from 'rxjs';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest';
import {
  TrustDevicesService,
  TrustOperationError,
  type DeviceInfo,
} from '@trinity/data-access/trust';
import {
  DeviceSheetComponent,
  type DeviceSheetAction,
} from './device-sheet/device-sheet.component';
import { DevicesSectionComponent } from './devices-section.component';
import { LinkDeviceComponent } from './link-device/link-device.component';

const NOW = Date.UTC(2027, 0, 1, 12);
const HOUR = 3_600_000;

const CURRENT: DeviceInfo = {
  id: 'A',
  displayName: 'Laptop',
  lastSeenTs: NOW,
  lastSeenIp: '1.2.3.4',
  isCurrent: true,
  isVerified: true,
};
const OTHER: DeviceInfo = {
  id: 'B',
  displayName: 'Phone',
  lastSeenTs: NOW - 2 * HOUR,
  lastSeenIp: null,
  isCurrent: false,
  isVerified: false,
};
const VERIFIED: DeviceInfo = {
  id: 'C',
  displayName: 'Tablet',
  lastSeenTs: null,
  lastSeenIp: null,
  isCurrent: false,
  isVerified: true,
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
  let openSheet: Mock;
  let sheet: { closed: Subject<DeviceSheetAction | null>; close: Mock };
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
    openSheet = vi.fn(() => {
      const closed = new Subject<DeviceSheetAction | null>();
      sheet = {
        closed,
        close: vi.fn((result: DeviceSheetAction | null) => {
          closed.next(result);
          closed.complete();
        }),
      };
      return sheet;
    });
    alertConfirm = vi.fn(() => of(true));
    alertChoose = vi.fn(() => of('confirm'));
    alertPrompt = vi.fn(() => of('Tablet'));
    open = vi.fn((request: WorkspaceApplicationSurfaceRequest) =>
      of({ kind: 'presented' as const, surface: request.surface }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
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
      MockProvider(TrnSurfaceService, {
        open: openSheet as TrnSurfaceService['open'],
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

  function row(deviceId: string): HTMLElement {
    const match = screen
      .getAllByTestId('device-row')
      .find((candidate) => candidate.dataset['deviceId'] === deviceId);
    if (!match) throw new Error(`No row for ${deviceId}`);
    return match;
  }

  /** Presses a device's row and closes its sheet with `action`. */
  function choose(action: DeviceSheetAction, deviceId = OTHER.id): void {
    fireEvent.click(row(deviceId));
    sheet.close(action);
  }

  function rowIdsIn(group: string): (string | undefined)[] {
    return within(screen.getByTestId(group))
      .getAllByTestId('device-row')
      .map((candidate) => candidate.dataset['deviceId']);
  }

  it('groups this device, devices to check and the others', async () => {
    devices.set([CURRENT, OTHER, VERIFIED]);
    await renderSection();

    expect(rowIdsIn('devices-this')).toEqual(['A']);
    expect(rowIdsIn('devices-check')).toEqual(['B']);
    expect(rowIdsIn('devices-others')).toEqual(['C']);
    expect(row('A')).toHaveTextContent(/^Laptop\s*Verified$/);
    expect(within(row('B')).getByText('Not verified')).toHaveClass(
      'text-[var(--trinity-warning)]',
    );
    expect(row('C')).not.toHaveTextContent(/verified/i);
    expect(
      screen.getByText(
        'Is it yours? Verify it. If you don’t know it, sign it out.',
      ),
    ).toBeInTheDocument();
  });

  it('leaves out empty groups', async () => {
    devices.set([CURRENT]);
    await renderSection();

    expect(screen.getByTestId('devices-this')).toBeInTheDocument();
    expect(screen.queryByTestId('devices-check')).toBeNull();
    expect(screen.queryByTestId('devices-others')).toBeNull();
  });

  it('says that this device is not verified, and that it comes first', async () => {
    devices.set([{ ...CURRENT, isVerified: false }, OTHER]);
    await renderSection();

    expect(within(row('A')).getByText('Not verified')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Verify this device first. Then you can verify the others.',
      ),
    ).toBeInTheDocument();
  });

  it('shows when a device was last used, or its ID', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    devices.set([CURRENT, OTHER, VERIFIED]);
    await renderSection();

    expect(within(row('B')).getByText('Used 2 hr. ago')).toBeInTheDocument();
    expect(row('B')).toHaveTextContent(
      /^Phone\s*Used 2 hr\. ago\s*Not verified$/,
    );
    expect(row('C')).toHaveTextContent(/^Tablet\s*C$/);
  });

  it('cleans the names and IDs the server chose', async () => {
    devices.set([
      { ...OTHER, displayName: 'Ph\u202eone' },
      { ...VERIFIED, id: 'C\u202eD', displayName: '\u200b' },
    ]);
    await renderSection();

    expect(within(row('B')).getByText('Phone')).toBeInTheDocument();
    expect(within(row('C\u202eD')).getAllByText('CD')).toHaveLength(2);

    choose('sign-out');

    expect(openSheet).toHaveBeenCalledWith(
      DeviceSheetComponent,
      expect.objectContaining({ ariaLabel: 'Phone' }),
    );
    expect(alertConfirm.mock.calls[0][0].message).toBe(
      '“Phone” will be signed out and lose access to your account.',
    );
  });

  it('opens the sheet of the pressed device', async () => {
    await renderSection();

    fireEvent.click(row('B'));

    expect(openSheet).toHaveBeenCalledExactlyOnceWith(DeviceSheetComponent, {
      ariaLabel: 'Phone',
      inputs: { deviceId: 'B' },
    });
  });

  it('closes the sheet when another account becomes active, and runs nothing', async () => {
    const { fixture } = await renderSection();
    fireEvent.click(row('B'));

    activeUserId.set('@other:hs');
    fixture.detectChanges();

    expect(sheet.close).toHaveBeenCalledExactlyOnceWith(null);
    expectNothingRan();
  });

  it.each(['rename', 'sign-out', 'verify', 'set-up-recovery'] as const)(
    'drops %s when the account switched before the sheet could close',
    async (action) => {
      await renderSection();
      fireEvent.click(row('B'));

      activeUserId.set('@other:hs');
      sheet.close(action);

      expectNothingRan();
    },
  );

  it('closes the sheet when the page goes away', async () => {
    const { fixture } = await renderSection();
    fireEvent.click(row('B'));
    const { closed, close } = sheet;

    fixture.destroy();
    closed.next('rename');

    expect(close).toHaveBeenCalledExactlyOnceWith(null);
    expectNothingRan();
  });

  function expectNothingRan(): void {
    expect(alertPrompt).not.toHaveBeenCalled();
    expect(alertConfirm).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  }

  it('keeps rows from being pressed while a change runs', async () => {
    const renamed = new Subject<undefined>();
    rename.mockReturnValueOnce(renamed);
    const { fixture } = await renderSection();

    choose('rename');
    fixture.detectChanges();
    openSheet.mockClear();

    expect(row('B')).toHaveAttribute('aria-disabled', 'true');
    row('B').focus();
    expect(row('B')).toHaveFocus();
    fireEvent.click(row('B'));
    expect(openSheet).not.toHaveBeenCalled();

    renamed.complete();
    fixture.detectChanges();
    expect(row('B')).not.toHaveAttribute('aria-disabled');
  });

  describe('focus', () => {
    function renderInLayout() {
      return render(InSettingsLayoutComponent, { providers: providers() });
    }

    const heading = () => screen.getByRole('heading', { level: 1 });

    it('moves to the page heading after a sign-out', async () => {
      del.mockImplementationOnce(() =>
        defer(() => {
          devices.set([CURRENT]);
          return of(undefined);
        }),
      );
      await renderInLayout();

      choose('sign-out');

      await waitFor(() => expect(heading()).toHaveFocus());
    });

    it.each<[string, DeviceSheetAction, () => void]>([
      [
        'a cancelled rename',
        'rename',
        () => alertPrompt.mockReturnValue(of(null)),
      ],
      ['a finished rename', 'rename', () => undefined],
      [
        'a cancelled sign-out question',
        'sign-out',
        () => alertConfirm.mockReturnValue(of(false)),
      ],
    ])('is back on the row after %s', async (_what, action, answer) => {
      answer();
      await renderInLayout();
      expect(document.body).toHaveFocus();

      choose(action);

      await waitFor(() => expect(row('B')).toHaveFocus());
    });

    it('moves to the device’s new row after it was verified', async () => {
      const { fixture } = await renderInLayout();
      choose('verify');
      devices.set([CURRENT, { ...OTHER, isVerified: true }]);
      fixture.detectChanges();

      open.mock.calls[0][0].context.restoreFocus();

      await waitFor(() => expect(row('B')).toHaveFocus());
      expect(rowIdsIn('devices-others')).toEqual(['B']);
    });

    it('follows a focused row whose device moves to another group', async () => {
      await renderInLayout();
      row('B').focus();

      devices.set([CURRENT, { ...OTHER, isVerified: true }]);

      await waitFor(() => expect(rowIdsIn('devices-others')).toEqual(['B']));
      await waitFor(() => expect(row('B')).toHaveFocus());
    });

    it('moves to the page heading when the device left while its sheet was open', async () => {
      const { fixture } = await renderInLayout();
      fireEvent.click(row('B'));
      devices.set([CURRENT]);
      fixture.detectChanges();

      sheet.close(null);

      await waitFor(() => expect(heading()).toHaveFocus());
    });

    it('stays where it is when it is somewhere else', async () => {
      const { fixture } = await renderInLayout();
      choose('verify');
      await fixture.whenStable();
      const link = screen.getByTestId('link-device');
      link.focus();

      open.mock.calls[0][0].context.restoreFocus();
      await fixture.whenStable();

      expect(link).toHaveFocus();
    });

    it('does nothing once the page is gone', async () => {
      const { fixture } = await renderInLayout();
      choose('verify');
      const { restoreFocus } = open.mock.calls[0][0].context;

      fixture.destroy();

      expect(restoreFocus).not.toThrow();
    });
  });

  it('renames a device via the alert', async () => {
    alertPrompt.mockReturnValue(of('Tablet'));
    await renderSection();

    choose('rename');

    expect(alertPrompt).toHaveBeenCalled();
    expect(rename).toHaveBeenCalledWith('@me:hs', 'B', 'Tablet');
  });

  it('offers the name as the server has it for editing', async () => {
    devices.set([{ ...OTHER, displayName: 'Ph\u202eone' }]);
    await renderSection();

    choose('rename');

    expect(alertPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ value: 'Ph\u202eone' }),
    );
  });

  it('does not rename when the prompt is cancelled', async () => {
    alertPrompt.mockReturnValue(of(null));
    await renderSection();

    choose('rename');

    expect(rename).not.toHaveBeenCalled();
  });

  it('signs out a device via the destructive alert', async () => {
    alertConfirm.mockReturnValue(of(true));
    await renderSection();

    choose('sign-out');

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
    await renderSection();

    choose('rename');
    activeUserId.set('@other:hs');
    name.next('Tablet');

    expect(rename).toHaveBeenCalledWith('@me:hs', 'B', 'Tablet');
  });

  it('asks to sign out for the account the confirmation was opened for, which the service refuses after a switch', async () => {
    const confirmed = new Subject<boolean>();
    alertConfirm.mockReturnValue(confirmed);
    await renderSection();

    choose('sign-out');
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

    choose('rename');

    expect(closesOnSwitch(fixture, alertPrompt.mock.calls[0][0])).toBe(true);
  });

  it('closes an open prompt when the section itself goes away, as a switch does on a phone', async () => {
    alertPrompt.mockReturnValue(new Subject<string | null>());
    const { fixture } = await renderSection();
    choose('rename');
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

    choose('sign-out');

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

    choose('sign-out');

    const opts = alertPrompt.mock.calls[0][0];
    expect(opts.message).toBe(
      'Enter the password for @me:hs to sign out this device.',
    );
    expect(closesOnSwitch(fixture, opts)).toBe(true);
  });

  it('withdraws a password prompt that the server asks for after the page is gone', async () => {
    let askPassword: (() => Promise<string | null>) | undefined;
    del.mockImplementationOnce(((
      _account: string,
      _id: string,
      prompt: () => Promise<string | null>,
    ) => {
      askPassword = prompt;
      return new Subject<void>();
    }) as never);
    const { fixture } = await renderSection();
    choose('sign-out');

    fixture.destroy();
    void askPassword?.();

    const { closeWhen } = alertPrompt.mock.calls[0][0] as {
      closeWhen: Observable<unknown>;
    };
    const withdrawn = vi.fn();
    closeWhen.subscribe(withdrawn);
    expect(withdrawn).toHaveBeenCalledOnce();
  });

  it('shows why a sign-out was refused', async () => {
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
    );
    const { fixture } = await renderSection();

    choose('sign-out');
    fixture.detectChanges();

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Your identity provider must complete this Trust change.',
    );
  });

  it('does not sign out a device when the confirm is cancelled', async () => {
    alertConfirm.mockReturnValue(of(false));
    await renderSection();

    choose('sign-out');

    expect(del).not.toHaveBeenCalled();
  });

  it.each([
    ['verify', 'another device', OTHER, 'verify', { deviceId: 'B' }],
    ['verify', 'this device', { ...CURRENT, isVerified: false }, 'verify', {}],
    [
      'set-up-recovery',
      'this device',
      { ...CURRENT, isVerified: false },
      'setup',
      {},
    ],
  ] as const)(
    'runs %s on %s and returns to Devices',
    async (action, _which, device, flow, chosen) => {
      devices.set([device]);
      await renderSection();

      choose(action, device.id);

      expect(open).toHaveBeenCalledExactlyOnceWith({
        surface: { kind: 'trust', flow },
        context: {
          returnTo: { kind: 'settings', section: 'devices' },
          accountId: '@me:hs',
          ownerActive: expect.any(Function),
          restoreFocus: expect.any(Function),
          ...chosen,
        },
      });
    },
  );

  it.each(['verify', 'set-up-recovery'] as const)(
    'keeps %s over a Settings dialog',
    async (action) => {
      const { fixture } = await renderSection();
      fixture.componentRef.setInput('inSettingsDialog', true);
      fixture.detectChanges();

      choose(action);

      expect(open.mock.calls[0][0].context).toMatchObject({
        returnTo: { kind: 'settings', section: 'devices' },
        placement: 'nested',
      });
    },
  );

  it('withdraws a verification still loading when the account switches or the page goes', async () => {
    const { fixture } = await renderSection();
    choose('verify');
    const { ownerActive } = open.mock.calls[0][0].context;
    expect(ownerActive()).toBe(true);

    activeUserId.set('@other:hs');
    expect(ownerActive()).toBe(false);

    activeUserId.set('@me:hs');
    fixture.destroy();
    expect(ownerActive()).toBe(false);
  });

  it('subscribes to live device updates while mounted', async () => {
    const { fixture } = await renderSection();
    expect(connect).toHaveBeenCalled();

    fixture.destroy();
    expect(disconnect).toHaveBeenCalled();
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
