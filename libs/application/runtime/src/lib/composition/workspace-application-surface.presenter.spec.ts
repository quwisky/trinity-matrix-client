import { Location } from '@angular/common';
import { Component, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DefaultUrlSerializer, NavigationStart, Router } from '@angular/router';
import {
  ENCRYPTION_DIALOG_COMPONENTS,
  SETTINGS_DIALOG_COMPONENT,
  type EncryptionDialogLoaders,
} from '../application-dialog-loaders';
import {
  WorkspaceBackService,
  type WorkspaceApplicationSurfaceRequest,
} from '@trinity/application/workspace';
import {
  TrnDialogRef,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { MANAGE_IDENTITY } from '@trinity/data-access/trust';
import {
  firstValueFrom,
  of,
  Subject,
  throwError,
  type Observable,
  type Subscription,
} from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceApplicationSurfacePresenterAdapter } from './workspace-application-surface.presenter';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';

const platform = vi.hoisted(() => ({ native: false, mobile: false }));
vi.mock('@trinity/platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trinity/platform-native')>()),
  isInstalledNativePlatform: () => platform.native,
  isMobileOs: () => platform.mobile,
}));

@Component({ template: '' })
class StubSettingsComponent {}
@Component({ template: '' })
class StubUnlockComponent {}
@Component({ template: '' })
class StubVerifyComponent {}

describe('Workspace application-surface composition adapter', () => {
  const events = new Subject<NavigationStart>();
  const navigate = vi.fn().mockResolvedValue(true);
  const dialogOpen = vi.fn();
  const close = vi.fn();
  let lifetime: Subscription;
  let routerUrl: string;
  let settingsLoad: () => Observable<Type<unknown>>;
  let verifyLoad: () => Observable<Type<unknown>>;

  beforeEach(() => {
    routerUrl = '/rooms';
    platform.native = false;
    platform.mobile = false;
    settingsLoad = () => of(StubSettingsComponent as Type<unknown>);
    verifyLoad = () => of(StubVerifyComponent as Type<unknown>);
    vi.clearAllMocks();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );
    dialogOpen.mockReturnValue(
      new TrnDialogRef({ closed: new Subject(), close }),
    );
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        WorkspaceApplicationSurfacePresenterAdapter,
        {
          provide: Router,
          useFactory: () => ({
            navigate,
            events,
            get url() {
              return routerUrl;
            },
            parseUrl: (url: string) => new DefaultUrlSerializer().parse(url),
          }),
        },
        {
          provide: TrnSurfaceService,
          useValue: { open: dialogOpen, isTopmost: vi.fn(() => true) },
        },
        { provide: TrnToastService, useValue: { show: vi.fn() } },
        {
          provide: ENCRYPTION_DIALOG_COMPONENTS,
          useValue: {
            unlock: () => of(StubUnlockComponent as Type<unknown>),
            verify: () => verifyLoad(),
          } satisfies EncryptionDialogLoaders,
        },
        {
          provide: SETTINGS_DIALOG_COMPONENT,
          useValue: () => settingsLoad(),
        },
      ],
    });
    lifetime = TestBed.inject(WorkspaceApplicationSurfacePresenterAdapter)
      .run()
      .subscribe();
  });

  afterEach(() => {
    lifetime.unsubscribe();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function presenter() {
    return TestBed.inject(WorkspaceApplicationSurfacePresenterAdapter);
  }

  it('leaves System status to the application root', async () => {
    await expect(
      firstValueFrom(
        presenter().present({
          surface: { kind: 'system-status', section: 'overview' },
        }),
      ),
    ).resolves.toEqual({
      kind: 'unavailable',
      surface: { kind: 'system-status', section: 'overview' },
    });
    expect(dialogOpen).not.toHaveBeenCalled();
  });

  it('keeps routed presentation cold and maps semantic return destinations at the adapter', async () => {
    const request = {
      surface: { kind: 'trust', flow: 'setup' },
      context: { returnTo: { kind: 'settings', section: 'security' } },
    } as const satisfies WorkspaceApplicationSurfaceRequest;
    const command = presenter().present(request);

    expect(navigate).not.toHaveBeenCalled();
    await firstValueFrom(command);

    expect(navigate).toHaveBeenCalledWith(['/encryption/setup'], {
      queryParams: { returnTo: '/settings/security' },
    });
  });

  it('maps a routed recovery reset intent to the canonical query parameter', async () => {
    await firstValueFrom(
      presenter().present({
        surface: { kind: 'trust', flow: 'unlock' },
        context: { offerReset: true },
      }),
    );

    expect(navigate).toHaveBeenCalledWith(['/encryption/unlock'], {
      queryParams: { reset: '1' },
    });
  });

  it('carries the account that asked to a routed trust flow', async () => {
    await firstValueFrom(
      presenter().present({
        surface: { kind: 'trust', flow: 'unlock' },
        context: { offerReset: true, accountId: '@a:hs' },
      }),
    );

    expect(navigate).toHaveBeenCalledWith(['/encryption/unlock'], {
      queryParams: { reset: '1', account: '@a:hs' },
    });
  });

  it('names the chosen device in the verify route', async () => {
    await firstValueFrom(
      presenter().present({
        surface: { kind: 'trust', flow: 'verify' },
        context: { deviceId: 'DEV2' },
      }),
    );

    expect(navigate).toHaveBeenCalledWith(['/encryption/verify'], {
      queryParams: { device: 'DEV2' },
    });
  });

  it('does not pass a device to the unlock flow', async () => {
    const request = {
      surface: { kind: 'trust', flow: 'unlock' },
      context: { deviceId: 'DEV2' },
    } as const;
    dialogOpen.mockReturnValue({ closed: new Subject<void>(), close });

    await firstValueFrom(presenter().present(request));
    await firstValueFrom(
      presenter().present({
        ...request,
        context: { ...request.context, placement: 'nested' },
      }),
    );

    expect(navigate).toHaveBeenCalledWith(['/encryption/unlock'], {});
    expect(dialogOpen).toHaveBeenCalledWith(
      StubUnlockComponent,
      expect.objectContaining({ inputs: { asModal: true } }),
    );
  });

  it.each([
    [null, '/admin'],
    ['reports', '/admin/reports'],
  ])(
    'opens server administration section %s at %s as the first entry of the area',
    async (section, path) => {
      const surface = {
        kind: 'server-admin',
        section,
        accountId: '@a:hs',
      } as const;

      await expect(
        firstValueFrom(presenter().present({ surface })),
      ).resolves.toEqual({ kind: 'presented', surface });

      expect(navigate).toHaveBeenCalledWith([path], {
        queryParams: { account: '@a:hs' },
        state: { trnServerAdmin: { depth: 0, cold: false } },
      });
    },
  );

  it('closes the Settings dialog once server administration is reached', async () => {
    await firstValueFrom(
      presenter().present({ surface: { kind: 'settings', section: 'admin' } }),
    );
    let reach!: (accepted: boolean) => void;
    navigate.mockReturnValueOnce(
      new Promise<boolean>((resolve) => (reach = resolve)),
    );

    const outcome = firstValueFrom(
      presenter().present({ surface: { kind: 'server-admin', section: null } }),
    );
    expect(navigate).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    reach(true);

    await expect(outcome).resolves.toMatchObject({ kind: 'presented' });
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([
    ['@a:hs', 0],
    ['@b:hs', 1],
  ])(
    'over the server administration of @a:hs, opening it as %s navigates %i times',
    async (accountId, navigations) => {
      routerUrl = `/admin/reports?account=${encodeURIComponent('@a:hs')}`;
      await firstValueFrom(
        presenter().present({
          surface: { kind: 'settings', section: 'server' },
        }),
      );

      await expect(
        firstValueFrom(
          presenter().present({
            surface: { kind: 'server-admin', section: null, accountId },
          }),
        ),
      ).resolves.toMatchObject({ kind: 'presented' });

      expect(navigate).toHaveBeenCalledTimes(navigations);
      expect(close).toHaveBeenCalledOnce();
    },
  );

  it.each([true, false])(
    'puts the area of another account in place of the one shown, reached by link: %s',
    async (cold) => {
      const location = TestBed.inject(Location);
      routerUrl = `/admin/reports?account=${encodeURIComponent('@a:hs')}`;
      vi.spyOn(location, 'getState').mockReturnValue({
        trnServerAdmin: { depth: 2, cold },
      });
      const historyGo = vi
        .spyOn(location, 'historyGo')
        .mockImplementation(() => undefined);
      await firstValueFrom(
        presenter().present({
          surface: { kind: 'settings', section: 'server' },
        }),
      );

      // The step back can take away the Settings section that asked.
      presenter()
        .present({
          surface: { kind: 'server-admin', section: null, accountId: '@b:hs' },
        })
        .subscribe()
        .unsubscribe();
      expect(historyGo).toHaveBeenCalledExactlyOnceWith(-2);
      expect(navigate).not.toHaveBeenCalled();
      events.next(new NavigationStart(9, '/admin/reports', 'popstate'));

      expect(navigate).toHaveBeenCalledExactlyOnceWith(['/admin'], {
        queryParams: { account: '@b:hs' },
        replaceUrl: true,
        state: { trnServerAdmin: { depth: 0, cold } },
      });
      await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    },
  );

  it('does not open server administration over a trust dialog', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true })),
    );
    await firstValueFrom(
      presenter().present({ surface: { kind: 'trust', flow: 'verify' } }),
    );
    expect(dialogOpen).toHaveBeenCalledOnce();

    await expect(
      firstValueFrom(
        presenter().present({
          surface: { kind: 'server-admin', section: null },
        }),
      ),
    ).resolves.toMatchObject({ kind: 'unavailable' });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('passes the requested Settings part through as the dialog initial part', async () => {
    await firstValueFrom(
      presenter().present({
        surface: { kind: 'settings', section: 'appearance', part: 'timeline' },
      }),
    );

    expect(dialogOpen).toHaveBeenCalledWith(
      StubSettingsComponent,
      expect.objectContaining({
        inputs: { initialSection: 'appearance', initialPart: 'timeline' },
      }),
    );
  });

  it('registers a modal Settings identity with Workspace Back', async () => {
    const request = {
      surface: { kind: 'settings', section: 'stickers' },
      context: { sourceRoomId: '!room:example.org' },
    } as const satisfies WorkspaceApplicationSurfaceRequest;

    await firstValueFrom(presenter().present(request));

    expect(dialogOpen).toHaveBeenCalledWith(StubSettingsComponent, {
      inputs: {
        initialSection: 'stickers',
        initialSource: '!room:example.org',
      },
      ariaLabel: 'Settings',
      autoFocus: '[data-settings-autofocus]',
      detents: ['medium', 'large'],
    });
    await expect(
      firstValueFrom(TestBed.inject(WorkspaceBackService).back()),
    ).resolves.toMatchObject({
      kind: 'dismissed',
      surface: { layer: 'application', surface: request.surface },
    });
    expect(close).toHaveBeenCalled();
  });

  it('leaves the sheet-or-dialog choice to the surface service', async () => {
    platform.mobile = true;

    await firstValueFrom(
      presenter().present({
        surface: { kind: 'settings', section: 'security' },
      }),
    );

    const options = dialogOpen.mock.calls[0]?.[1];
    expect(options).not.toHaveProperty('placement');
    expect(options).not.toHaveProperty('kind');
    expect(options.inputs).toEqual({ initialSection: 'security' });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('opens a nested trust flow over modal Settings and makes it the active surface', async () => {
    const settingsClosed = new Subject<void>();
    const trustClosed = new Subject<void>();
    const settingsClose = vi.fn(() => {
      settingsClosed.next();
      settingsClosed.complete();
    });
    const trustClose = vi.fn(() => {
      trustClosed.next();
      trustClosed.complete();
    });
    const settingsRef = new TrnDialogRef({
      closed: settingsClosed,
      close: settingsClose,
    });
    const trustRef = new TrnDialogRef({
      closed: trustClosed,
      close: trustClose,
    });
    dialogOpen.mockReturnValueOnce(settingsRef).mockReturnValueOnce(trustRef);
    await firstValueFrom(
      presenter().present({
        surface: { kind: 'settings', section: 'security' },
      }),
    );
    await firstValueFrom(
      presenter().present({
        surface: { kind: 'trust', flow: 'verify' },
        context: { placement: 'nested' },
      }),
    );

    expect(dialogOpen).toHaveBeenNthCalledWith(2, StubVerifyComponent, {
      inputs: { asModal: true },
      disableClose: true,
    });
    await expect(
      firstValueFrom(TestBed.inject(WorkspaceBackService).back()),
    ).resolves.toMatchObject({
      kind: 'blocked',
      surface: {
        layer: 'application',
        surface: { kind: 'trust', flow: 'verify' },
      },
    });
    trustRef.close();
    await expect(
      firstValueFrom(TestBed.inject(WorkspaceBackService).back()),
    ).resolves.toMatchObject({
      kind: 'dismissed',
      surface: {
        layer: 'application',
        surface: { kind: 'settings', section: 'security' },
      },
    });
    expect(settingsClose).toHaveBeenCalledOnce();
  });

  // The verify dialog cannot reach Settings itself (the trust capability does not
  // depend on Workspace), so it closes asking to manage the identity and the opener shows
  // Security settings. It offers that only where the opener can actually show it.
  describe('a trust dialog asking to manage the identity', () => {
    function closable() {
      const closed = new Subject<unknown>();
      const ref = new TrnDialogRef({
        closed,
        close: (result?: unknown) => {
          closed.next(result);
          closed.complete();
        },
      });
      return { ref, close: (result?: unknown) => ref.close(result) };
    }

    function verifyInputs(call: number) {
      return dialogOpen.mock.calls[call]?.[1]?.inputs;
    }

    beforeEach(() => {
      vi.stubGlobal(
        'matchMedia',
        vi.fn(() => ({ matches: true })),
      );
    });

    it('builds the unlock dialog for the account that asked', async () => {
      await firstValueFrom(
        presenter().present({
          surface: { kind: 'trust', flow: 'unlock' },
          context: { offerReset: true, accountId: '@a:hs' },
        }),
      );

      expect(verifyInputs(0)).toEqual({
        asModal: true,
        offerReset: true,
        requestedAccountId: '@a:hs',
      });
    });

    it('passes the chosen device to the verify dialog', async () => {
      dialogOpen.mockReturnValue(closable().ref);

      await firstValueFrom(
        presenter().present({
          surface: { kind: 'trust', flow: 'verify' },
          context: { placement: 'nested', deviceId: 'DEV2' },
        }),
      );

      expect(verifyInputs(0)).toEqual(
        expect.objectContaining({ deviceId: 'DEV2' }),
      );
    });

    it('opens Security settings from the top level and restores focus after it', async () => {
      const trust = closable();
      const settings = closable();
      dialogOpen
        .mockReturnValueOnce(trust.ref)
        .mockReturnValueOnce(settings.ref);
      const restoreFocus = vi.fn();
      await firstValueFrom(
        presenter().present({
          surface: { kind: 'trust', flow: 'verify' },
          context: { restoreFocus },
        }),
      );
      expect(verifyInputs(0)).toEqual({
        asModal: true,
        canOpenSecuritySettings: true,
      });

      trust.close(MANAGE_IDENTITY);
      await Promise.resolve();

      expect(dialogOpen).toHaveBeenNthCalledWith(
        2,
        StubSettingsComponent,
        expect.objectContaining({ inputs: { initialSection: 'security' } }),
      );
      expect(restoreFocus).not.toHaveBeenCalled();
      await expect(
        firstValueFrom(TestBed.inject(WorkspaceBackService).back()),
      ).resolves.toMatchObject({
        kind: 'dismissed',
        surface: {
          layer: 'application',
          surface: { kind: 'settings', section: 'security' },
        },
      });
      await Promise.resolve();
      expect(restoreFocus).toHaveBeenCalledOnce();
    });

    it('offers it over Settings › Security and returns there on close', async () => {
      const settings = closable();
      const trust = closable();
      dialogOpen
        .mockReturnValueOnce(settings.ref)
        .mockReturnValueOnce(trust.ref);
      const restoreFocus = vi.fn();
      await firstValueFrom(
        presenter().present({
          surface: { kind: 'settings', section: 'security' },
        }),
      );
      await firstValueFrom(
        presenter().present({
          surface: { kind: 'trust', flow: 'verify' },
          context: {
            placement: 'nested',
            returnTo: { kind: 'settings', section: 'security' },
            restoreFocus,
          },
        }),
      );
      expect(verifyInputs(1)).toEqual({
        asModal: true,
        canOpenSecuritySettings: true,
      });

      trust.close(MANAGE_IDENTITY);
      await Promise.resolve();

      expect(dialogOpen).toHaveBeenCalledTimes(2);
      expect(restoreFocus).toHaveBeenCalledOnce();
    });

    it('does not offer it over Settings › Devices', async () => {
      await firstValueFrom(
        presenter().present({
          surface: { kind: 'settings', section: 'devices' },
        }),
      );
      await firstValueFrom(
        presenter().present({
          surface: { kind: 'trust', flow: 'verify' },
          context: {
            placement: 'nested',
            returnTo: { kind: 'settings', section: 'devices' },
          },
        }),
      );

      expect(verifyInputs(1)).toEqual({ asModal: true });
    });

    // The routed Settings page at desktop width: a follow-up dialog would open Settings
    // over Settings, so it is treated like the nested case.
    it('does not offer it over a routed Settings section other than Security', async () => {
      await firstValueFrom(
        presenter().present({
          surface: { kind: 'trust', flow: 'verify' },
          context: { returnTo: { kind: 'settings', section: 'devices' } },
        }),
      );

      expect(verifyInputs(0)).toEqual({ asModal: true });
    });

    it('returns to a routed Security page instead of opening Settings over it', async () => {
      const trust = closable();
      dialogOpen.mockReturnValueOnce(trust.ref);
      const restoreFocus = vi.fn();
      await firstValueFrom(
        presenter().present({
          surface: { kind: 'trust', flow: 'verify' },
          context: {
            returnTo: { kind: 'settings', section: 'security' },
            restoreFocus,
          },
        }),
      );
      expect(verifyInputs(0)).toEqual({
        asModal: true,
        canOpenSecuritySettings: true,
      });

      trust.close(MANAGE_IDENTITY);
      await Promise.resolve();

      expect(dialogOpen).toHaveBeenCalledOnce();
      expect(restoreFocus).toHaveBeenCalledOnce();
    });

    it('never passes the offer to another trust flow', async () => {
      await firstValueFrom(
        presenter().present({ surface: { kind: 'trust', flow: 'unlock' } }),
      );

      expect(verifyInputs(0)).toEqual({ asModal: true });
    });

    it('ignores any other close result', async () => {
      const trust = closable();
      dialogOpen.mockReturnValueOnce(trust.ref);
      await firstValueFrom(
        presenter().present({ surface: { kind: 'trust', flow: 'verify' } }),
      );

      trust.close({ kind: 'settings', section: 'security' });
      await Promise.resolve();

      expect(dialogOpen).toHaveBeenCalledOnce();
      expect(navigate).not.toHaveBeenCalled();
    });
  });

  it('keeps a flow-critical trust dialog blocked while local overlays can sit above it', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true })),
    );

    await firstValueFrom(
      presenter().present({ surface: { kind: 'trust', flow: 'verify' } }),
    );

    expect(dialogOpen).toHaveBeenCalledWith(StubVerifyComponent, {
      inputs: { asModal: true, canOpenSecuritySettings: true },
      disableClose: true,
    });
    await expect(
      firstValueFrom(TestBed.inject(WorkspaceBackService).back()),
    ).resolves.toMatchObject({ kind: 'blocked' });
    expect(close).not.toHaveBeenCalled();
  });

  it('says while a trust dialog is open, so a late redirect can wait for it', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true })),
    );
    const closed = new Subject<unknown>();
    dialogOpen.mockReturnValue(new TrnDialogRef({ closed, close }));
    expect(presenter().trustDialogOpen()).toBe(false);

    await firstValueFrom(
      presenter().present({ surface: { kind: 'trust', flow: 'unlock' } }),
    );
    expect(presenter().trustDialogOpen()).toBe(true);

    closed.next(undefined);
    closed.complete();
    expect(presenter().trustDialogOpen()).toBe(false);
  });

  it('does not count Settings as a trust dialog', async () => {
    await firstValueFrom(
      presenter().present({ surface: { kind: 'settings', section: null } }),
    );

    expect(dialogOpen).toHaveBeenCalled();
    expect(presenter().trustDialogOpen()).toBe(false);
  });

  describe('a second request while the dialog loads', () => {
    const verify = (
      accountId: string,
      deviceId: string,
    ): WorkspaceApplicationSurfaceRequest => ({
      surface: { kind: 'trust', flow: 'verify' },
      context: { placement: 'nested', accountId, deviceId },
    });
    let load: Subject<Type<unknown>>;

    beforeEach(() => {
      load = new Subject();
      verifyLoad = () => load;
    });

    function presentBoth(second: WorkspaceApplicationSurfaceRequest) {
      const outcomes = [verify('@a:hs', 'DEV1'), second].map((request) =>
        firstValueFrom(presenter().present(request)),
      );
      load.next(StubVerifyComponent);
      load.complete();
      return Promise.all(outcomes);
    }

    it.each([
      ['another device', verify('@a:hs', 'DEV2')],
      ['the same device ID of another account', verify('@b:hs', 'DEV1')],
    ])('opens only the last one for %s', async (_what, second) => {
      await expect(presentBoth(second)).resolves.toMatchObject([
        { kind: 'unavailable' },
        { kind: 'presented' },
      ]);

      expect(dialogOpen).toHaveBeenCalledExactlyOnceWith(
        StubVerifyComponent,
        expect.objectContaining({
          inputs: { asModal: true, deviceId: second.context?.deviceId },
        }),
      );
    });

    it('shares one dialog for the same target', async () => {
      await expect(presentBoth(verify('@a:hs', 'DEV1'))).resolves.toMatchObject(
        [{ kind: 'presented' }, { kind: 'presented' }],
      );

      expect(dialogOpen).toHaveBeenCalledOnce();
    });
  });

  it('drops a dialog whose lazy load finishes after a navigation started', async () => {
    const load = new Subject<Type<unknown>>();
    settingsLoad = () => load;
    const outcome = firstValueFrom(
      presenter().present({ surface: { kind: 'settings', section: null } }),
    );

    events.next(new NavigationStart(1, '/elsewhere'));
    load.next(StubSettingsComponent);
    load.complete();

    await expect(outcome).resolves.toEqual({
      kind: 'unavailable',
      surface: { kind: 'settings', section: null },
    });
    expect(dialogOpen).not.toHaveBeenCalled();
    await expect(
      firstValueFrom(TestBed.inject(WorkspaceBackService).back()),
    ).resolves.toMatchObject({ kind: 'unhandled' });
  });

  it('does not report a lazy-load failure that arrives after a navigation started', async () => {
    const toast = TestBed.inject(TrnToastService);
    const restoreFocus = vi.fn();
    const request = {
      surface: { kind: 'settings', section: null },
      context: { restoreFocus },
    } as const satisfies WorkspaceApplicationSurfaceRequest;
    settingsLoad = () => throwError(() => new Error('chunk failed'));
    await firstValueFrom(presenter().present(request));
    await Promise.resolve();
    expect(toast.show).toHaveBeenCalledOnce();
    expect(restoreFocus).toHaveBeenCalledOnce();

    const load = new Subject<Type<unknown>>();
    settingsLoad = () => load;
    const outcome = firstValueFrom(presenter().present(request));
    events.next(new NavigationStart(1, '/elsewhere'));
    load.error(new Error('chunk failed'));

    await expect(outcome).resolves.toEqual({
      kind: 'unavailable',
      surface: request.surface,
    });
    await Promise.resolve();
    expect(toast.show).toHaveBeenCalledOnce();
    expect(restoreFocus).toHaveBeenCalledOnce();
  });

  it.each([
    { outcome: 'closes Settings once setup has opened', accepted: true },
    { outcome: 'keeps Settings open when setup did not open', accepted: false },
  ])('$outcome', async ({ accepted }) => {
    let settle!: (accepted: boolean) => void;
    navigate.mockReturnValueOnce(
      new Promise<boolean>((resolve) => (settle = resolve)),
    );
    await firstValueFrom(
      presenter().present({ surface: { kind: 'settings', section: null } }),
    );

    const opened = firstValueFrom(
      presenter().present({
        surface: { kind: 'trust', flow: 'setup' },
        context: {
          placement: 'nested',
          returnTo: { kind: 'settings', section: 'security' },
        },
      }),
    );
    expect(close).not.toHaveBeenCalled();
    settle(accepted);

    expect((await opened).kind).toBe(accepted ? 'presented' : 'unavailable');
    expect(close).toHaveBeenCalledTimes(accepted ? 1 : 0);
  });

  it('does not restore the owner when a dialog closes after a navigation started', async () => {
    const restoreFocus = vi.fn();
    const request = {
      surface: { kind: 'settings', section: null },
      context: { restoreFocus },
    } as const satisfies WorkspaceApplicationSurfaceRequest;
    const closeDialog = () => {
      const closed = new Subject<void>();
      dialogOpen.mockReturnValueOnce(
        new TrnDialogRef({
          closed,
          close: () => {
            closed.next();
            closed.complete();
          },
        }),
      );
      return () => closed.next();
    };

    const closeFirst = closeDialog();
    await firstValueFrom(presenter().present(request));
    closeFirst();
    await Promise.resolve();
    expect(restoreFocus).toHaveBeenCalledOnce();

    const closeSecond = closeDialog();
    await firstValueFrom(presenter().present(request));
    events.next(new NavigationStart(2, '/elsewhere'));
    closeSecond();
    await Promise.resolve();
    expect(restoreFocus).toHaveBeenCalledOnce();
  });
});
