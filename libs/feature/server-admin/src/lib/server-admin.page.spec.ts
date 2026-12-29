import { Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import { TrnSurfaceService } from '@trinity/components/overlay';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  ServerAdminAccessService,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { FeatureFlagsService } from '@trinity/platform-native';
import {
  provideI18nTesting,
  sourceMessage,
} from '@trinity/runtime/i18n-testing';
import { screen, within } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { EMPTY, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerAdminNavigation } from './server-admin-navigation';
import { ServerAdminPage } from './server-admin.page';
import { serverAdminRoutes } from './server-admin.routes';

@Component({ template: '' })
class BlankComponent {}

/** Settings, open over the area. */
@Component({ template: '<button data-testid="in-dialog">Try again</button>' })
class DialogComponent {}

const ALICE = '@alice:one.example';
const BOB = '@bob:two.example';

const originalWidth = window.innerWidth;

async function openArea(
  options: {
    readonly answers?: Readonly<Record<string, ServerAdminAccess>>;
    readonly accountIds?: readonly string[];
    readonly wide?: boolean;
    readonly path?: string;
  } = {},
) {
  window.innerWidth = (options.wide ?? true) ? 1280 : 390;
  const accountIds = signal(options.accountIds ?? [ALICE]);
  const answers = signal(options.answers ?? { [ALICE]: 'admin' as const });
  const serverAdmin = signal(true);
  const loadAll = vi.fn(() => of(undefined));
  const openSurface = vi.fn(() => EMPTY);
  TestBed.configureTestingModule({
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      provideRouter([
        { path: 'rooms', component: BlankComponent },
        {
          path: 'admin',
          // An item page beside the real ones: every section gets its own later.
          children: serverAdminRoutes.map((route) => ({
            ...route,
            children: [
              ...(route.children ?? []),
              { path: 'reports/:id', component: BlankComponent },
            ],
          })),
        },
      ]),
      MockProvider(MatrixClientService, {
        accountIds,
        activeUserId: signal(ALICE),
        restarting: signal<ReadonlySet<string>>(new Set()),
      }),
      MockProvider(AccountRuntimeService, {
        restoringAccountIds: signal<ReadonlySet<string>>(new Set()),
      }),
      MockProvider(AccountIdentitiesService, {
        identityOf: (userId: string) => ({
          userId,
          displayName: userId,
          avatarMxc: null,
        }),
      }),
      MockProvider(ServerAdminAccessService, {
        access: computed<ReadonlyMap<string, ServerAdminAccess>>(
          () => new Map(Object.entries(answers())),
        ),
        loadAll,
      }),
      MockProvider(FeatureFlagsService, { serverAdmin }),
      MockProvider(WorkspaceApplicationSurfaceService, { open: openSurface }),
    ],
  });
  const harness = await RouterTestingHarness.create('/rooms');
  // Focus moves only inside the document.
  document.body.append(harness.fixture.nativeElement as HTMLElement);
  const router = TestBed.inject(Router);
  router.setUpLocationChangeListener();
  const account = encodeURIComponent(ALICE);
  await router.navigateByUrl(`${options.path ?? '/admin'}?account=${account}`);
  await harness.fixture.whenStable();
  return {
    router,
    accountIds,
    answers,
    serverAdmin,
    loadAll,
    openSurface,
    nav: harness.routeDebugElement!.injector.get(ServerAdminNavigation),
    page: harness.routeDebugElement!.componentInstance as ServerAdminPage,
    outlet: () =>
      harness.routeNativeElement?.querySelector('router-outlet') ?? null,
    settle: async () => {
      // The router starts a history step in a task of its own.
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    },
  };
}

const heading = () => screen.getByRole('heading', { level: 1 });

describe('ServerAdminPage', () => {
  afterEach(() => {
    window.innerWidth = originalWidth;
  });

  it('shows the directory and the open section to an admin', async () => {
    const area = await openArea();

    expect(area.loadAll).toHaveBeenCalledOnce();
    expect(area.outlet()).not.toBeNull();
    expect(screen.getByTestId('server-admin-tab-reports')).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(heading()).toHaveTextContent('Reports');
    expect(screen.queryByTestId('server-admin-message')).toBeNull();
  });

  it('checks an account that signs in while the area is open', async () => {
    const area = await openArea();

    area.accountIds.set([ALICE, BOB]);
    await area.settle();

    expect(area.loadAll).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['not-admin', 'notAdmin'],
    ['separate-sign-in', 'separateSignIn'],
    ['unavailable', 'unavailable'],
    ['unreachable', 'unreachable'],
  ] as const)(
    'says what %s means, as Settings does, with a way back there',
    async (answer, settingsKey) => {
      const area = await openArea({ answers: { [ALICE]: answer } });

      expect(screen.getByTestId('server-admin-message')).toHaveTextContent(
        sourceMessage('settings', `server.admin.${settingsKey}`)!,
      );
      expect(area.outlet()).toBeNull();
      expect(screen.queryByTestId('server-admin-tab-reports')).toBeNull();

      screen.getByRole('button', { name: 'Back to server settings' }).click();
      expect(area.openSurface).toHaveBeenCalledExactlyOnceWith({
        surface: { kind: 'settings', section: 'server' },
      });
    },
  );

  it('shows the message on a phone too, in place of the directory', async () => {
    await openArea({ answers: { [ALICE]: 'not-admin' }, wide: false });

    expect(screen.getByTestId('server-admin-message')).toBeVisible();
    expect(screen.getByTestId('server-admin-detail')).not.toHaveClass(
      'settings-pane--hidden',
    );
  });

  it('only says that it is checking until the answer is there', async () => {
    const area = await openArea({ answers: {} });

    expect(screen.getByTestId('server-admin-message')).toHaveTextContent(
      'Checking…',
    );
    expect(area.outlet()).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Back to server settings' }),
    ).toBeNull();
  });

  it('takes the pages away once the account is no longer an admin', async () => {
    const area = await openArea();

    area.answers.set({ [ALICE]: 'not-admin' });
    await area.settle();

    expect(area.outlet()).toBeNull();
    expect(screen.getByTestId('server-admin-message')).toHaveTextContent(
      'Not an admin on this server',
    );
    expect(heading()).toHaveFocus();
  });

  it('leaves for the rooms when server administration is turned off', async () => {
    const area = await openArea();

    area.serverAdmin.set(false);
    await area.settle();

    expect(area.router.url).toBe('/rooms');
  });

  describe('the account', () => {
    it('is plain text while there is no other to change to', async () => {
      await openArea({
        accountIds: [ALICE, BOB],
        answers: { [ALICE]: 'admin', [BOB]: 'not-admin' },
      });

      expect(screen.getByTestId('server-admin-account')).toHaveTextContent(
        /one\.example\s*@alice:one\.example/,
      );
      expect(screen.queryByTestId('server-admin-account-picker')).toBeNull();
    });

    it('is picked among the accounts that are admins', async () => {
      const area = await openArea({
        accountIds: [ALICE, BOB, '@carol:three.example'],
        answers: {
          [ALICE]: 'admin',
          [BOB]: 'admin',
          '@carol:three.example': 'not-admin',
        },
      });

      screen
        .getByRole('button', { name: /Change account.*one\.example/ })
        .click();
      await area.settle();
      const choices = within(screen.getByRole('menu')).getAllByRole(
        'menuitemradio',
      );
      expect(choices.map((choice) => choice.textContent)).toEqual([
        expect.stringContaining(ALICE),
        expect.stringContaining(BOB),
      ]);
      expect(choices[0]).toHaveAttribute('aria-checked', 'true');

      choices[1].click();
      await area.settle();

      expect(area.nav.accountId()).toBe(BOB);
    });

    it('can still be changed to an admin when this one is not', async () => {
      await openArea({
        accountIds: [ALICE, BOB],
        answers: { [ALICE]: 'not-admin', [BOB]: 'admin' },
      });

      expect(
        screen.getByTestId('server-admin-account-picker'),
      ).toHaveTextContent(ALICE);
    });

    it('is named above a section on a phone', async () => {
      await openArea({ wide: false, path: '/admin/reports' });

      expect(screen.getByTestId('server-admin-context')).toHaveTextContent(
        'one.example · @alice',
      );
    });
  });

  describe('the heading', () => {
    it('names the open item, and takes focus when it changes', async () => {
      const area = await openArea();
      expect(heading()).toHaveFocus();
      heading().blur();

      area.nav.itemTitle.set('Crypto Deals');
      await area.settle();

      expect(heading()).toHaveTextContent('Crypto Deals');
      expect(heading()).toHaveFocus();
    });

    it('waits for an open dialog to close before it takes focus', async () => {
      const area = await openArea({ answers: { [ALICE]: 'unreachable' } });
      screen.getByTestId('server-admin-back-to-settings').focus();
      const dialog = TestBed.inject(TrnSurfaceService).open(DialogComponent);
      await area.settle();
      screen.getByTestId('in-dialog').focus();

      area.answers.set({ [ALICE]: 'admin' });
      await area.settle();
      expect(area.outlet()).not.toBeNull();
      expect(screen.getByTestId('in-dialog')).toHaveFocus();

      // The button that opened the dialog is gone, so focus can't return to it.
      dialog.close();
      await area.settle();
      expect(heading()).toHaveTextContent('Reports');
      expect(heading()).toHaveFocus();
    });

    it('leaves focus to the opener of a dialog that changed nothing', async () => {
      const area = await openArea({ answers: { [ALICE]: 'unreachable' } });
      const opener = screen.getByTestId('server-admin-back-to-settings');
      opener.focus();
      const dialog = TestBed.inject(TrnSurfaceService).open(DialogComponent);
      await area.settle();

      dialog.close();
      await area.settle();

      expect(opener).toHaveFocus();
    });
  });

  it('leads back from an open item to its section beside the directory', async () => {
    const area = await openArea({ path: '/admin/reports/1' });

    screen.getByRole('button', { name: 'Back to Reports' }).click();
    await area.settle();

    expect(area.nav.itemOpen()).toBe(false);
    expect(screen.queryByTestId('server-admin-back')).toBeNull();
  });

  it('opens a section from the directory on a phone and steps back to it', async () => {
    const area = await openArea({ wide: false });
    expect(heading()).toHaveTextContent('Server admin');

    screen.getByTestId('server-admin-tab-reports').click();
    await area.settle();
    expect(area.nav.section()).toBe('reports');
    expect(heading()).toHaveTextContent('Reports');

    screen.getByTestId('server-admin-mobile-back').click();
    await area.settle();
    expect(area.nav.section()).toBeNull();
  });
});
