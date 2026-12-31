import { signal } from '@angular/core';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  WidgetManagementError,
  WidgetManagementService,
  WidgetsService,
  type RoomWidget,
  type WidgetLaunch,
} from '@trinity/data-access/widgets';
import { ExternalBrowserService } from '@trinity/platform-native';
import { render } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';
import { RoomWidgetsComponent } from './room-widgets.component';

const platform = vi.hoisted(() => ({ native: false }));
vi.mock('@trinity/platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trinity/platform-native')>()),
  isInstalledNativePlatform: () => platform.native,
}));

const TARGET = {
  accountId: '@opening:example.org',
  roomId: '!r:hs',
} as const;

const BOARD_WIDGET: RoomWidget = {
  id: 'board',
  name: 'Planning board',
  type: 'm.custom',
  rawUrl:
    'https://widgets.example/board?room=$matrix_room_id&user=$matrix_user_id',
  data: {},
  creatorUserId: '@alice:example.org',
  waitForIframeLoad: true,
  sourceEventId: '$board',
};

const BOARD_LAUNCH: WidgetLaunch = {
  url: 'https://widgets.example/board?room=!r%3Ahs&user=%40me%3Ahs',
  origin: 'https://widgets.example',
  disclosures: [
    { kind: 'room-id', label: 'this room’s ID' },
    { kind: 'user-id', label: 'your Matrix user ID' },
  ],
  insecure: false,
  failure: null,
};

async function build(
  over: {
    widgets?: readonly RoomWidget[];
    launchFor?: Mock;
    openExternal?: Mock;
    openDialog?: Mock;
    canManage?: boolean;
    remove?: Mock;
    confirm?: Mock;
  } = {},
) {
  const connect = vi.fn();
  const disconnect = vi.fn();
  const launchFor =
    over.launchFor ?? vi.fn<() => WidgetLaunch>(() => BOARD_LAUNCH);
  const openExternal = over.openExternal ?? vi.fn(() => of(true));
  const widgets = signal<readonly RoomWidget[]>(over.widgets ?? []);
  const canManage = signal(over.canManage ?? false);
  const create = vi.fn(() => of('created'));
  const remove = over.remove ?? vi.fn(() => of(undefined));
  const confirm = over.confirm ?? vi.fn(() => of(true));
  const toastShow = vi.fn();
  const dialogClosed = new Subject<void>();
  const dialogRef = {
    close: vi.fn(),
    closed: dialogClosed.asObservable(),
  };
  const openDialog = over.openDialog ?? vi.fn(() => dialogRef);
  const { fixture, container } = await render(RoomWidgetsComponent, {
    inputs: { target: TARGET },
    providers: [
      MockProvider(WidgetsService, {
        widgetsFor: () => widgets.asReadonly(),
        canManageFor: () => canManage.asReadonly(),
        launchFor,
        connect,
        disconnect,
      }),
      MockProvider(ExternalBrowserService, { open: openExternal }),
      MockProvider(TrnToastService, { show: toastShow }),
      MockProvider(TrnAlertService, { confirm$: confirm }),
      MockProvider(TrnSurfaceService, { open: openDialog }),
      MockProvider(WidgetManagementService, {
        create,
        remove,
      }),
    ],
  });
  return {
    container,
    fixture,
    connect,
    disconnect,
    create,
    openExternal,
    toastShow,
    openDialog,
    dialogRef,
    widgets,
    canManage,
    remove,
    confirm,
  };
}

describe('RoomWidgetsComponent', () => {
  afterEach(() => {
    platform.native = false;
  });

  it('connects live widget state and explains an empty room', async () => {
    const { container, connect } = await build();

    expect(connect).toHaveBeenCalledWith(TARGET);
    expect(
      container.querySelector('[data-testid="room-settings-widgets-empty"]'),
    ).toHaveTextContent('No widgets are declared in this room');
  });

  it('shows widget metadata, the raw template, destination, and disclosures', async () => {
    const { container } = await build({ widgets: [BOARD_WIDGET] });

    const card = container.querySelector('[data-testid="room-widget-board"]');
    expect(card).toHaveTextContent('Planning board');
    expect(card).toHaveTextContent('m.custom');
    expect(card).toHaveTextContent(BOARD_WIDGET.rawUrl);
    expect(card).toHaveTextContent('https://widgets.example');
    expect(card).toHaveTextContent('this room’s ID');
    expect(card).toHaveTextContent('your Matrix user ID');
    expect(card).toHaveTextContent('network and browser information');

    const link = card?.querySelector<HTMLAnchorElement>(
      '[data-testid="room-widget-open-board"]',
    );
    expect(link?.getAttribute('href')).toBe(BOARD_LAUNCH.url);
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link?.getAttribute('aria-label')).toBe(
      'Open Planning board in browser',
    );
  });

  it('names a widget the room left unnamed', async () => {
    const { container } = await build({
      widgets: [{ ...BOARD_WIDGET, name: '' }],
    });

    expect(
      container.querySelector('[data-testid="room-widget-board"] h3'),
    ).toHaveTextContent('Unnamed widget');
  });

  it('shows management controls only while live authorization allows them', async () => {
    const { container, fixture, canManage } = await build({
      widgets: [BOARD_WIDGET],
      canManage: true,
    });

    expect(
      container.querySelector('[data-testid="room-widget-create"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="room-widget-remove-board"]'),
    ).not.toBeNull();

    canManage.set(false);
    fixture.detectChanges();

    expect(
      container.querySelector('[data-testid="room-widget-create"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="room-widget-remove-board"]'),
    ).toBeNull();
  });

  it('does not announce removal until the confirmation is accepted', async () => {
    const decision = new Subject<boolean>();
    const completion = new Subject<void>();
    const { fixture, container, remove } = await build({
      widgets: [BOARD_WIDGET],
      canManage: true,
      confirm: vi.fn(() => decision),
      remove: vi.fn(() => completion),
    });
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="room-widget-remove-board"]',
    )!;
    button.click();
    await fixture.whenStable();
    expect(remove).not.toHaveBeenCalled();
    expect(button).toHaveTextContent('Remove widget');
    expect(button).not.toHaveTextContent('Removing');
    decision.next(true);
    await fixture.whenStable();
    expect(remove).toHaveBeenCalledWith(TARGET, BOARD_WIDGET);
    expect(button).toHaveTextContent('Removing');
  });

  it('retains last-known widgets but removes write controls when the target becomes unavailable', async () => {
    const { fixture, container, widgets } = await build({
      widgets: [BOARD_WIDGET],
      canManage: true,
    });
    fixture.componentRef.setInput('available', false);
    widgets.set([]);
    await fixture.whenStable();
    expect(
      container.querySelector('[data-testid="room-widget-board"]'),
    ).toHaveTextContent('Planning board');
    expect(
      container.querySelector('[data-testid="room-widget-remove-board"]'),
    ).toBeNull();
  });

  it('retains a widget draft but blocks editing and submission after availability loss', async () => {
    const { fixture, container, create } = await build({ canManage: true });
    const name = container.querySelector<HTMLInputElement>(
      '[data-testid="room-widget-create-name"]',
    )!;
    const url = container.querySelector<HTMLInputElement>(
      '[data-testid="room-widget-create-url"]',
    )!;
    name.value = 'Draft board';
    name.dispatchEvent(new Event('input'));
    url.value = 'https://widgets.example/board';
    url.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.componentRef.setInput('available', false);
    await fixture.whenStable();
    expect(name).toHaveValue('Draft board');
    expect(name).toBeDisabled();
    expect(url).toBeDisabled();
    const submit = container.querySelector<HTMLButtonElement>(
      '[data-testid="room-widget-create-submit"]',
    )!;
    expect(submit).toBeDisabled();
    submit.click();
    name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await fixture.whenStable();
    expect(create).not.toHaveBeenCalled();
  });

  it('confirms cross-client impact before removing the exact widget', async () => {
    const { container, confirm, remove, widgets, fixture, toastShow } =
      await build({
        widgets: [BOARD_WIDGET],
        canManage: true,
      });

    container
      .querySelector<HTMLElement>('[data-testid="room-widget-remove-board"]')
      ?.click();
    await vi.waitFor(() =>
      expect(remove).toHaveBeenCalledWith(TARGET, BOARD_WIDGET),
    );

    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        header: 'Remove widget',
        message: expect.stringContaining('every member and Matrix client'),
        variant: 'danger',
      }),
    );

    widgets.set([]);
    fixture.detectChanges();
    expect(toastShow).toHaveBeenCalledWith(
      'Widget removed.',
      expect.objectContaining({ variant: 'success' }),
    );
    await vi.waitFor(() =>
      expect(
        container.querySelector('[data-testid="room-widget-create-name"]'),
      ).toBe(document.activeElement),
    );
  });

  it('keeps call-widget removal out of the generic management surface', async () => {
    const { container } = await build({
      widgets: [{ ...BOARD_WIDGET, type: 'm.jitsi' }],
      canManage: true,
    });

    expect(
      container.querySelector('[data-testid="room-widget-remove-board"]'),
    ).toBeNull();
  });

  describe('for a Jitsi widget', () => {
    const JITSI_WIDGET: RoomWidget = {
      ...BOARD_WIDGET,
      id: 'jitsi',
      type: 'jitsi',
      data: { domain: 'meet.example.org', conferenceId: 'StandUp' },
    };
    const NOT_SUPPORTED = 'Call widgets are not supported in this release.';
    const card = (container: Element) =>
      container.querySelector('[data-testid="room-widget-jitsi"]');
    const joinLink = (container: Element) =>
      container.querySelector<HTMLAnchorElement>(
        '[data-testid="room-widget-jitsi-jitsi"]',
      );

    it('offers to join the call and names the server it opens', async () => {
      const { container } = await build({ widgets: [JITSI_WIDGET] });

      expect(joinLink(container)).toHaveTextContent('Join Jitsi call');
      expect(joinLink(container)?.getAttribute('href')).toBe(
        'https://meet.example.org/StandUp',
      );
      expect(card(container)).toHaveTextContent(
        'Opens meet.example.org in your browser',
      );
      expect(card(container)).not.toHaveTextContent(NOT_SUPPORTED);
    });

    it('does not offer the widget’s own URL beside the checked address', async () => {
      const { container } = await build({
        widgets: [
          { ...JITSI_WIDGET, rawUrl: 'https://evil.example/phish?confId=x' },
        ],
      });

      expect(
        container.querySelector('[data-testid="room-widget-open-jitsi"]'),
      ).toBeNull();
      expect(card(container)).not.toHaveTextContent('https://widgets.example');
      expect(card(container)).not.toHaveTextContent('third-party website');
    });

    it('opens the built address through the external browser', async () => {
      const { container, openExternal } = await build({
        widgets: [JITSI_WIDGET],
      });

      joinLink(container)?.click();

      expect(openExternal.mock.calls).toEqual([
        ['https://meet.example.org/StandUp'],
      ]);
    });

    it('offers the call on the installed apps too', async () => {
      platform.native = true;
      const { container } = await build({ widgets: [JITSI_WIDGET] });

      expect(joinLink(container)).not.toBeNull();
    });

    it('explains a call that needs a sign-in Trinity cannot provide', async () => {
      const { container } = await build({
        widgets: [
          {
            ...JITSI_WIDGET,
            data: { ...JITSI_WIDGET.data, auth: 'openidtoken-jwt' },
          },
        ],
      });

      expect(
        container.querySelector(
          '[data-testid="room-widget-jitsi-sign-in-jitsi"]',
        ),
      ).toHaveTextContent('needs a sign-in that Trinity Chat cannot provide');
      expect(joinLink(container)).toBeNull();
      expect(card(container)).not.toHaveTextContent(NOT_SUPPORTED);
    });

    it.each([
      ['a Jitsi widget with a hostile domain', 'jitsi', 'evil.example/x'],
      ['an Element Call widget', 'm.call', 'meet.example.org'],
    ])('keeps the unsupported note for %s', async (_label, type, domain) => {
      const { container } = await build({
        widgets: [
          { ...JITSI_WIDGET, type, data: { ...JITSI_WIDGET.data, domain } },
        ],
      });

      expect(card(container)).toHaveTextContent(NOT_SUPPORTED);
      expect(joinLink(container)).toBeNull();
    });
  });

  it('reports a revision conflict and restores the remove action', async () => {
    const { container, fixture, toastShow } = await build({
      widgets: [BOARD_WIDGET],
      canManage: true,
      remove: vi.fn(() =>
        throwError(() => new WidgetManagementError('conflict')),
      ),
    });
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="room-widget-remove-board"]',
    );

    button?.click();
    await vi.waitFor(() =>
      expect(toastShow).toHaveBeenCalledWith(
        expect.stringContaining('changed'),
        expect.objectContaining({ variant: 'danger' }),
      ),
    );
    fixture.detectChanges();

    expect(button?.disabled).toBe(false);
  });

  it('unlocks a replacement revision that wins after the write response', async () => {
    const { container, fixture, widgets, toastShow } = await build({
      widgets: [BOARD_WIDGET],
      canManage: true,
    });
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="room-widget-remove-board"]',
    );

    button?.click();
    await vi.waitFor(() => expect(button?.disabled).toBe(true));
    widgets.set([{ ...BOARD_WIDGET, sourceEventId: '$board-v2' }]);
    fixture.detectChanges();

    await vi.waitFor(() =>
      expect(toastShow).toHaveBeenCalledWith(
        expect.stringContaining('replaced while removal was in progress'),
        expect.objectContaining({ variant: 'danger' }),
      ),
    );
    expect(button?.disabled).toBe(false);
  });

  it('delegates a safe widget link to the cross-platform browser service', async () => {
    const openExternal = vi.fn(() => of(true));
    const { container } = await build({
      widgets: [BOARD_WIDGET],
      openExternal,
    });

    container
      .querySelector<HTMLElement>('[data-testid="room-widget-open-board"]')
      ?.click();

    expect(openExternal).toHaveBeenCalledWith(BOARD_LAUNCH.url);
  });

  it('names the website a widget opens, with the address set apart in bold', async () => {
    const { container } = await build({ widgets: [BOARD_WIDGET] });

    const warning = container.querySelector('.room-widgets__warning');
    expect(warning?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'This opens a third-party website at https://widgets.example. It can see your network and browser information. The URL also shares: this room’s ID, your Matrix user ID.',
    );
    expect(warning?.querySelector('strong')?.textContent).toBe(
      'https://widgets.example',
    );
  });

  it('opens an eligible widget in Trinity only after an explicit click', async () => {
    const { container, openDialog } = await build({
      widgets: [BOARD_WIDGET],
    });

    expect(openDialog).not.toHaveBeenCalled();
    container
      .querySelector<HTMLElement>('[data-testid="room-widget-embed-board"]')
      ?.click();

    expect(openDialog).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        kind: 'fullscreen',
        inputs: expect.objectContaining({
          roomId: '!r:hs',
          widget: BOARD_WIDGET,
          embed: expect.objectContaining({
            url: BOARD_LAUNCH.url,
            origin: BOARD_LAUNCH.origin,
          }),
        }),
      }),
    );
  });

  it('offers Open in Trinity Chat on the web next to Open in browser', async () => {
    const { container } = await build({ widgets: [BOARD_WIDGET] });

    expect(
      container.querySelector('[data-testid="room-widget-embed-board"]'),
    ).toHaveTextContent('Open in Trinity Chat');
    expect(
      container.querySelector('[data-testid="room-widget-open-board"]'),
    ).not.toBeNull();
    expect(container).not.toHaveTextContent('Widgets open in your browser.');
  });

  it('offers only Open in browser on the installed mobile apps', async () => {
    platform.native = true;
    const { container } = await build({ widgets: [BOARD_WIDGET] });

    const card = container.querySelector('[data-testid="room-widget-board"]');
    expect(
      card?.querySelector('[data-testid="room-widget-embed-board"]'),
    ).toBeNull();
    expect(card).not.toHaveTextContent('Open in Trinity Chat');
    expect(
      card?.querySelector('[data-testid="room-widget-open-board"]'),
    ).toHaveTextContent('Open in browser');
  });

  it('says widgets open in the browser on the installed mobile apps', async () => {
    platform.native = true;
    const { container } = await build({ widgets: [BOARD_WIDGET] });

    expect(container).toHaveTextContent('Widgets open in your browser.');
    expect(container).not.toHaveTextContent('inside Trinity Chat');
  });

  it('keeps the browser fallback silent about in-app embedding on the installed mobile apps', async () => {
    platform.native = true;
    const { container } = await build({
      widgets: [{ ...BOARD_WIDGET, rawUrl: 'http://widgets.example/board' }],
      launchFor: vi.fn<() => WidgetLaunch>(() => ({
        ...BOARD_LAUNCH,
        url: 'http://widgets.example/board',
        insecure: true,
      })),
    });

    expect(container).not.toHaveTextContent('inside Trinity Chat');
  });

  it('still warns about a widget with no verified creator on the installed mobile apps', async () => {
    platform.native = true;
    const { container } = await build({
      widgets: [{ ...BOARD_WIDGET, creatorUserId: null }],
    });

    expect(
      container.querySelector('[data-testid="room-widget-board"]'),
    ).toHaveTextContent('This declaration has no verified creator.');
  });

  it('still opens the widget in the external browser on the installed mobile apps', async () => {
    platform.native = true;
    const { container, openExternal, openDialog } = await build({
      widgets: [BOARD_WIDGET],
    });

    container
      .querySelector<HTMLElement>('[data-testid="room-widget-open-board"]')
      ?.click();

    expect(openExternal).toHaveBeenCalledWith(BOARD_LAUNCH.url);
    expect(openDialog).not.toHaveBeenCalled();
  });

  it('closes the active widget frame before opening another one', async () => {
    const firstClosed = new Subject<void>();
    const secondClosed = new Subject<void>();
    const firstRef = {
      close: vi.fn(),
      closed: firstClosed.asObservable(),
    };
    const secondRef = {
      close: vi.fn(),
      closed: secondClosed.asObservable(),
    };
    const openDialog = vi
      .fn()
      .mockReturnValueOnce(firstRef)
      .mockReturnValueOnce(secondRef);
    const { container } = await build({
      widgets: [BOARD_WIDGET],
      openDialog,
    });
    const embed = container.querySelector<HTMLElement>(
      '[data-testid="room-widget-embed-board"]',
    );

    embed?.click();
    embed?.click();

    expect(firstRef.close).toHaveBeenCalledOnce();
    expect(secondRef.close).not.toHaveBeenCalled();
    expect(openDialog).toHaveBeenCalledTimes(2);
  });

  it('reports when the external browser cannot open a widget', async () => {
    const { container, toastShow } = await build({
      widgets: [BOARD_WIDGET],
      openExternal: vi.fn(() => of(false)),
    });

    container
      .querySelector<HTMLElement>('[data-testid="room-widget-open-board"]')
      ?.click();

    expect(toastShow).toHaveBeenCalledWith(
      'Could not open this widget in a browser.',
      { duration: 4000, variant: 'danger' },
    );
  });

  it('does not report a late browser result after it is destroyed', async () => {
    const result = new Subject<boolean>();
    const { container, fixture, toastShow } = await build({
      widgets: [BOARD_WIDGET],
      openExternal: vi.fn(() => result.asObservable()),
    });
    container
      .querySelector<HTMLElement>('[data-testid="room-widget-open-board"]')
      ?.click();

    fixture.destroy();
    result.next(false);

    expect(toastShow).not.toHaveBeenCalled();
  });

  it('lists an unsafe widget but does not make it clickable', async () => {
    const launchFor = vi.fn<() => WidgetLaunch>(() => ({
      url: null,
      origin: null,
      disclosures: [],
      insecure: false,
      failure: 'unsupported-protocol',
    }));
    const unsafe = {
      ...BOARD_WIDGET,
      rawUrl: 'javascript:alert(document.cookie)',
    };
    const { container } = await build({ widgets: [unsafe], launchFor });

    const card = container.querySelector('[data-testid="room-widget-board"]');
    expect(card).toHaveTextContent('javascript:alert(document.cookie)');
    expect(card).toHaveTextContent(
      'Only HTTP and HTTPS widget links can be opened',
    );
    expect(
      card?.querySelector('[data-testid="room-widget-open-board"]'),
    ).toBeNull();
  });

  it('disconnects live widget state when destroyed', async () => {
    const { fixture, disconnect } = await build();

    fixture.destroy();

    expect(disconnect).toHaveBeenCalledWith(TARGET);
  });
});
