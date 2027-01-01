import { Component, getDebugNode, signal, type Provider } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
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
import type { LinkDeviceComponent } from './link-device/link-device.component';
import { LinkDeviceSheetComponent } from './link-device-sheet/link-device-sheet.component';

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
  let keysChecked: Subject<boolean>;
  let alertConfirm: Mock;
  let alertChoose: Mock;
  let alertPrompt: Mock;
  let open: Mock;
  let openSheet: Mock;
  let sheet: { closed: Subject<string | null>; close: Mock };
  let activeUserId: ReturnType<typeof signal<string | null>>;
  let flowClosed: boolean;
  let linkStates: Subject<ExistingDeviceState>;
  let linker: QrDeviceLinker;
  /** What was scrolled into view, and where focus was by then. */
  let scrolled: { text: string; focused: Element | null }[];

  beforeEach(() => {
    scrolled = [];
    // jsdom has none.
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push({
        text: this.textContent.trim(),
        focused: document.activeElement,
      });
    };
    activeUserId = signal<string | null>('@me:hs');
    flowClosed = false;
    linkStates = new Subject();
    linker = {
      accountId: '@me:hs',
      link: vi.fn(() => ({
        state$: new Observable<ExistingDeviceState>((subscriber) => {
          linkStates.subscribe(subscriber);
          return () => (flowClosed = true);
        }),
        confirmCheckCode: vi.fn(),
      })),
    };
    rename.mockClear();
    del.mockClear();
    openBrowser.mockClear();
    connect.mockClear();
    disconnect.mockClear();
    devices = signal<DeviceInfo[]>([CURRENT, OTHER]);
    canShareSecrets = signal(true);
    thisDeviceVerified = signal<boolean | null>(true);
    trustStatus = signal('ready');
    keysChecked = new Subject();
    openSheet = vi.fn(() => {
      const closed = new Subject<string | null>();
      sheet = {
        closed,
        close: vi.fn((result: string | null) => {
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
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  function renderSection() {
    return render(DevicesSectionComponent, { providers: providers() });
  }

  /** Pass `[]` to open real sheets instead of recording them. */
  function providers(
    surfaces: Provider[] = [
      MockProvider(TrnSurfaceService, {
        open: openSheet as TrnSurfaceService['open'],
      }),
    ],
  ) {
    return [
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrustDevicesService, {
        devices,
        canShareSecrets,
        list: () => of(devices()),
        refreshCanShareSecrets: () => keysChecked,
        rename,
        delete: del,
        providerPage,
        connect,
        disconnect,
      }),
      MockProvider(TrustService, {
        thisDeviceVerified: thisDeviceVerified.asReadonly(),
        status: trustStatus.asReadonly() as TrustService['status'],
        recoverWithKey: () => of(undefined),
      }),
      MockProvider(TrnAlertService, {
        confirm$: alertConfirm,
        choose$: alertChoose,
        prompt$: alertPrompt,
      }),
      ...surfaces,
      MockProvider(WorkspaceApplicationSurfaceService, { open }),
      MockProvider(QrSignInService, { linkerForActiveAccount: () => linker }),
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
      autoFocus: 'dialog',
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

  it.each([
    ['under Link a new device', true],
    ['in its place when this device can’t link', false],
  ])('shows a failure above the devices to check, %s', async (_what, links) => {
    canShareSecrets.set(links);
    thisDeviceVerified.set(links);
    rename.mockReturnValueOnce(throwError(() => new Error('refused')));
    const { fixture } = await renderSection();

    choose('rename');
    fixture.detectChanges();

    const alert = screen.getByRole('alert');
    const above = screen.getByTestId(links ? 'link-device' : 'devices-this');
    expect(screen.queryAllByTestId('link-device')).toHaveLength(links ? 1 : 0);
    expect(above).toAppearBefore(alert);
    expect(alert).toAppearBefore(screen.getByTestId('devices-check'));
  });

  it('scrolls to each failure, after focus is back on the row', async () => {
    rename.mockImplementation(() => throwError(() => new Error('refused')));
    const { fixture } = await renderSection();
    expect(scrolled).toEqual([]);

    for (const times of [1, 2]) {
      (document.activeElement as HTMLElement).blur();
      choose('rename');
      await fixture.whenStable();

      const text = screen.getByRole('alert').textContent.trim();
      expect(scrolled).toEqual(Array(times).fill({ text, focused: row('B') }));
    }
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

  describe('linking a new device', () => {
    const link = () =>
      screen.getByRole('button', { name: 'Link a new device' });

    it('opens the sheet from Link a new device', async () => {
      await renderSection();

      fireEvent.click(link());

      expect(openSheet).toHaveBeenCalledExactlyOnceWith(
        LinkDeviceSheetComponent,
        { autoFocus: 'dialog', dismissGuard: expect.any(Function) },
      );
      const { dismissGuard } = openSheet.mock.calls[0][1];
      expect(dismissGuard({ canDismiss: () => false })).toBe(false);
      expect(dismissGuard({ canDismiss: () => true })).toBe(true);
      expect(dismissGuard(null)).toBe(true);
    });

    it('shows the sheet’s error until the next try', async () => {
      const { fixture } = await renderSection();
      fireEvent.click(link());

      sheet.close('A key is missing.');
      fixture.detectChanges();
      expect(screen.getByRole('alert')).toHaveTextContent('A key is missing.');

      fireEvent.click(link());
      fixture.detectChanges();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('closes the sheet when the page goes away', async () => {
      const { fixture } = await renderSection();
      fireEvent.click(link());

      fixture.destroy();

      expect(sheet.close).toHaveBeenCalledExactlyOnceWith(null);
    });

    describe('in a real dialog', () => {
      async function openLink() {
        const view = await render(InSettingsLayoutComponent, {
          providers: providers([]),
        });
        fireEvent.click(link());
        await view.fixture.whenStable();
        return view;
      }

      async function startLink(fixture: ComponentFixture<unknown>) {
        const step = getDebugNode(document.querySelector('trn-link-device'))
          ?.componentInstance as LinkDeviceComponent;
        step.scan(new Uint8ClampedArray([1]));
        linkStates.next({ kind: 'confirm-check-code', code: '42' });
        await fixture.whenStable();
      }

      const dialog = () => screen.queryByRole('dialog');
      const pressEscape = () =>
        fireEvent.keyDown(document.activeElement ?? document.body, {
          key: 'Escape',
          keyCode: 27,
        });
      const dismissals: [string, () => void][] = [
        ['Escape', pressEscape],
        [
          'a press beside it',
          () =>
            fireEvent.click(document.querySelector('.cdk-overlay-backdrop')!),
        ],
        ['Back', () => TestBed.inject(TrnSurfaceService).closeTopmost()],
      ];

      afterEach(() => TestBed.inject(TrnSurfaceService).closeAll());

      it('starts on the step’s heading, not on its Cancel button', async () => {
        const focused: (string | undefined)[] = [];
        const record = (event: FocusEvent) =>
          focused.push((event.target as HTMLElement).tagName);
        document.addEventListener('focusin', record);

        await openLink();

        document.removeEventListener('focusin', record);
        expect(
          screen.getByRole('heading', {
            name: 'Scan the code on your new device',
          }),
        ).toHaveFocus();
        expect(focused).not.toContain('BUTTON');
        expect(dialog()).toHaveAccessibleName('Link a new device');
      });

      it.each(dismissals)(
        'closes on %s before a code is read, back to its row',
        async (_what, dismiss) => {
          const { fixture } = await openLink();

          dismiss();
          await fixture.whenStable();

          expect(dialog()).toBeNull();
          expect(link()).toHaveFocus();
        },
      );

      it.each(dismissals)(
        'stays open on %s once a link is under way',
        async (_what, dismiss) => {
          const { fixture } = await openLink();
          await startLink(fixture);

          dismiss();
          await fixture.whenStable();

          expect(dialog()).not.toBeNull();
          expect(flowClosed).toBe(false);
          fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
          await fixture.whenStable();
          expect(dialog()).toBeNull();
          expect(flowClosed).toBe(true);
          expect(link()).toHaveFocus();
        },
      );

      describe('with the recovery key first', () => {
        beforeEach(() => canShareSecrets.set(false));

        const stepHeading = (name: string) =>
          screen.getByRole('heading', { level: 3, name });

        async function enterRecoveryKey(fixture: ComponentFixture<unknown>) {
          fireEvent.input(screen.getByLabelText('Recovery key'), {
            target: { value: 'EsTx 1234' },
          });
          await fixture.whenStable();
          fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
          await fixture.whenStable();
        }

        it('moves focus to the heading of each step', async () => {
          const { fixture } = await openLink();
          expect(
            stepHeading('Enter your recovery key to link a device'),
          ).toHaveFocus();

          await enterRecoveryKey(fixture);
          expect(stepHeading('Fetching your keys…')).toHaveFocus();

          canShareSecrets.set(true);
          keysChecked.next(true);
          await fixture.whenStable();
          expect(stepHeading('Scan the code on your new device')).toHaveFocus();
        });

        it.each(dismissals)(
          'stays open on %s while the keys are checked',
          async (_what, dismiss) => {
            const { fixture } = await openLink();
            await enterRecoveryKey(fixture);

            dismiss();
            await fixture.whenStable();

            expect(stepHeading('Fetching your keys…')).toBeInTheDocument();
          },
        );

        it('scrolls to the reason when a key is still missing, back on its row', async () => {
          const { fixture } = await openLink();
          await enterRecoveryKey(fixture);

          keysChecked.next(false);
          await fixture.whenStable();

          expect(dialog()).toBeNull();
          const text = screen.getByRole('alert').textContent.trim();
          expect(scrolled).toEqual([{ text, focused: link() }]);
        });

        it.each([true, false])(
          'closes on Cancel while the keys are checked, and ignores a late %s',
          async (canShare) => {
            const { fixture } = await openLink();
            await enterRecoveryKey(fixture);

            fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
            await fixture.whenStable();
            expect(dialog()).toBeNull();
            expect(link()).toHaveFocus();

            canShareSecrets.set(canShare);
            keysChecked.next(canShare);
            await fixture.whenStable();
            expect(dialog()).toBeNull();
            expect(screen.queryByRole('alert')).toBeNull();
          },
        );
      });

      it('cancels the link when the page goes away', async () => {
        const { fixture } = await openLink();
        await startLink(fixture);

        fixture.destroy();

        expect(dialog()).toBeNull();
        expect(flowClosed).toBe(true);
      });

      it('cancels the link when the account switches', async () => {
        const { fixture } = await openLink();
        await startLink(fixture);

        activeUserId.set('@other:hs');
        await fixture.whenStable();

        expect(dialog()).toBeNull();
        expect(flowClosed).toBe(true);
      });

      it('moves to the page heading when this device can’t link any more', async () => {
        const { fixture } = await openLink();
        await startLink(fixture);

        canShareSecrets.set(false);
        thisDeviceVerified.set(false);
        await fixture.whenStable();

        expect(dialog()).toBeNull();
        expect(flowClosed).toBe(true);
        await waitFor(() =>
          expect(screen.getByRole('heading', { level: 1 })).toHaveFocus(),
        );
      });
    });
  });
});
