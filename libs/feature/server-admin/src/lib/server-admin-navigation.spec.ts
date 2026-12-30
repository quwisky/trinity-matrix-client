import { Location } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, RouterOutlet, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  SERVER_ADMIN_HISTORY,
  WorkspaceApplicationSurfaceService,
  WorkspaceBackService,
  type ServerAdminHistory,
  type WorkspaceApplicationSurfaceRequest,
} from '@trinity/application/workspace';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { FeatureFlagsService } from '@trinity/platform-native';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { isBackgroundNavigation } from '@trinity/util/ui';
import { MockProvider } from 'ng-mocks';
import { EMPTY, firstValueFrom, from, map } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PARENT_SEGMENTS,
  ServerAdminNavigation,
} from './server-admin-navigation';

@Component({ template: '' })
class BlankComponent {}

@Component({
  template: '<router-outlet />',
  imports: [RouterOutlet],
  providers: [ServerAdminNavigation],
})
class AreaComponent {
  readonly nav = inject(ServerAdminNavigation);
}

const ALICE = '@a:hs';
const BOB = '@b:hs';
const USER = encodeRoomSegment('@crypto.deals:hs');
const ROOM = encodeRoomSegment('!a:hs');
const FROM_ALICE = `account=${ALICE}`;
const FROM_BOB = `account=${BOB}`;

const originalWidth = window.innerWidth;

async function openAt(
  url: string,
  options: {
    readonly wide?: boolean;
    /** The mark Settings leaves on the entry; none for a link. */
    readonly history?: ServerAdminHistory;
    readonly accountIds?: readonly string[];
    readonly restoring?: readonly string[];
  } = {},
) {
  window.innerWidth = (options.wide ?? true) ? 1280 : 390;
  const accountIds = signal(options.accountIds ?? [ALICE, BOB]);
  const activeUserId = signal<string | null>(ALICE);
  const serverAdmin = signal(true);
  const restoring = signal<ReadonlySet<string>>(new Set(options.restoring));
  // The area in place of the one shown, as Workspace opens it.
  const openSurface = vi.fn(
    ({ surface }: WorkspaceApplicationSurfaceRequest) => {
      if (surface.kind !== 'server-admin') return EMPTY;
      return from(
        TestBed.inject(Router).navigate(
          ['/admin', ...(surface.section ? [surface.section] : [])],
          {
            queryParams: { account: surface.accountId },
            replaceUrl: true,
            state: { [SERVER_ADMIN_HISTORY]: { depth: 0, cold: false } },
          },
        ),
      ).pipe(map(() => ({ kind: 'presented', surface }) as const));
    },
  );
  TestBed.configureTestingModule({
    providers: [
      MockProvider(WorkspaceApplicationSurfaceService, { open: openSurface }),
      provideRouter([
        { path: 'rooms', component: BlankComponent },
        {
          path: 'admin',
          component: AreaComponent,
          children: ['reports', 'users', 'rooms'].flatMap((section) => [
            { path: section, component: BlankComponent },
            { path: `${section}/:id`, component: BlankComponent },
            {
              path: `${section}/:id/members`,
              component: BlankComponent,
              data: { [PARENT_SEGMENTS]: 2 },
            },
          ]),
        },
      ]),
      MockProvider(MatrixClientService, {
        accountIds,
        activeUserId,
        restarting: signal<ReadonlySet<string>>(new Set()),
      }),
      MockProvider(AccountRuntimeService, { restoringAccountIds: restoring }),
      MockProvider(FeatureFlagsService, { serverAdmin }),
    ],
  });
  const harness = await RouterTestingHarness.create('/rooms');
  const router = TestBed.inject(Router);
  router.setUpLocationChangeListener();
  const location = TestBed.inject(Location);
  await router.navigateByUrl(url, {
    state: options.history && { [SERVER_ADMIN_HISTORY]: options.history },
  });
  await harness.fixture.whenStable();

  const area = harness.routeDebugElement?.componentInstance as AreaComponent;
  return {
    nav: area.nav,
    openSurface,
    router,
    location,
    accountIds,
    activeUserId,
    restoring,
    serverAdmin,
    /** Whether the last navigation leaves focus where it is. */
    inBackground: () =>
      isBackgroundNavigation(router.lastSuccessfulNavigation()?.extras.info),
    settle: async () => {
      // The router starts a history step in a task of its own.
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    },
    history: () =>
      (location.getState() as Record<string, unknown>)[SERVER_ADMIN_HISTORY],
    hostBack: () => firstValueFrom(TestBed.inject(WorkspaceBackService).back()),
  };
}

describe('ServerAdminNavigation', () => {
  afterEach(() => {
    window.innerWidth = originalWidth;
    vi.restoreAllMocks();
  });

  describe('with room for both panes', () => {
    it('replaces the bare area with its first section', async () => {
      const area = await openAt(`/admin?${FROM_ALICE}`, {
        history: { depth: 0, cold: false },
      });

      expect(area.router.url).toBe(`/admin/reports?${FROM_ALICE}`);
      expect(area.nav.section()).toBe('reports');
      expect(area.history()).toEqual({ depth: 0, cold: false });

      area.location.back();
      await area.settle();
      expect(area.router.url).toBe('/rooms');
    });

    it('replaces the entry when another section opens', async () => {
      const area = await openAt(`/admin/reports?${FROM_ALICE}`);

      area.nav.openSection('users');
      await area.settle();

      expect(area.router.url).toBe(`/admin/users?${FROM_ALICE}`);
      expect(area.history()).toEqual({ depth: 0, cold: true });
    });

    it('adds an entry for an item, one deeper', async () => {
      const area = await openAt(`/admin/users?${FROM_ALICE}`, {
        history: { depth: 0, cold: false },
      });

      area.nav.openItem('users', USER);
      await area.settle();

      expect(area.router.url).toBe(`/admin/users/${USER}?${FROM_ALICE}`);
      expect(area.nav.itemOpen()).toBe(true);
      expect(area.history()).toEqual({
        depth: 1,
        cold: false,
        beneath: 'users',
      });

      area.location.back();
      await area.settle();
      expect(area.nav.itemOpen()).toBe(false);
      expect(area.history()).toEqual({ depth: 0, cold: false });
    });
  });

  describe('on a phone', () => {
    it('stays on the directory, and adds an entry for a section', async () => {
      const area = await openAt(`/admin?${FROM_ALICE}`, { wide: false });
      expect(area.router.url).toBe(`/admin?${FROM_ALICE}`);
      expect(area.nav.section()).toBeNull();

      area.nav.openSection('reports');
      await area.settle();

      expect(area.nav.section()).toBe('reports');
      expect(area.history()).toEqual({ depth: 1, cold: true, beneath: '' });
    });
  });

  describe('one step up', () => {
    it('goes back in history to the entry beneath', async () => {
      const area = await openAt(`/admin/reports?${FROM_ALICE}`);
      area.nav.openItem('users', USER);
      await area.settle();
      const back = vi.spyOn(area.location, 'back');

      area.nav.up();
      await area.settle();

      expect(back).toHaveBeenCalledOnce();
      expect(area.router.url).toBe(`/admin/reports?${FROM_ALICE}`);
    });

    it('replaces a linked item with its list, then on a phone with the directory', async () => {
      const area = await openAt(`/admin/users/${USER}?${FROM_ALICE}`, {
        wide: false,
      });
      const back = vi.spyOn(area.location, 'back');

      area.nav.up();
      await area.settle();
      expect(area.router.url).toBe(`/admin/users?${FROM_ALICE}`);

      area.nav.up();
      await area.settle();
      expect(area.router.url).toBe(`/admin?${FROM_ALICE}`);
      expect(back).not.toHaveBeenCalled();
    });
  });

  describe('one step up from a page of an item', () => {
    it('goes to the item, then the list, after a link', async () => {
      const area = await openAt(`/admin/rooms/${ROOM}/members?${FROM_ALICE}`);
      expect(area.nav.upLeadsToList()).toBe(false);

      area.nav.up();
      await area.settle();
      expect(area.router.url).toBe(`/admin/rooms/${ROOM}?${FROM_ALICE}`);
      expect(area.nav.returnedFrom()).toBe(`rooms/${ROOM}/members`);
      expect(area.nav.upLeadsToList()).toBe(true);

      area.nav.up();
      await area.settle();
      expect(area.router.url).toBe(`/admin/rooms?${FROM_ALICE}`);
      expect(area.nav.returnedFrom()).toBe(`rooms/${ROOM}`);
    });

    it('goes to the item, then the list, along its history', async () => {
      const area = await openAt(`/admin/rooms?${FROM_ALICE}`);
      area.nav.openItem('rooms', ROOM);
      await area.settle();
      area.nav.openItem('rooms', ROOM, 'members');
      await area.settle();
      expect(area.nav.upLeadsToList()).toBe(false);

      area.nav.up();
      await area.settle();
      expect(area.nav.path()).toBe(`rooms/${ROOM}`);
      expect(area.nav.upLeadsToList()).toBe(true);

      area.nav.up();
      await area.settle();
      expect(area.nav.path()).toBe('rooms');
    });
  });

  describe('what one step up leads to', () => {
    it('is the list for an item opened from it, and for a linked one', async () => {
      const area = await openAt(`/admin/users/${USER}?${FROM_ALICE}`);
      expect(area.nav.upLeadsToList()).toBe(true);

      area.nav.up();
      await area.settle();
      area.nav.openItem('users', USER);
      await area.settle();

      expect(area.nav.upLeadsToList()).toBe(true);
    });

    it('is not the list for an item opened from another item', async () => {
      const area = await openAt(`/admin/reports/12?${FROM_ALICE}`);

      area.nav.openItem('users', USER);
      await area.settle();
      expect(area.nav.section()).toBe('users');
      expect(area.nav.upLeadsToList()).toBe(false);

      area.nav.up();
      await area.settle();
      expect(area.router.url).toBe(`/admin/reports/12?${FROM_ALICE}`);
      expect(area.nav.upLeadsToList()).toBe(true);
    });

    it('is not known for an entry that does not say', async () => {
      const area = await openAt(`/admin/users/${USER}?${FROM_ALICE}`, {
        history: { depth: 1, cold: false },
      });

      expect(area.nav.upLeadsToList()).toBe(false);
    });
  });

  describe('what was just left', () => {
    it('is an item opened from the page of another, on return there', async () => {
      const members = `/admin/rooms/${ROOM}/members?${FROM_ALICE}`;
      const area = await openAt(members);
      area.nav.openItem('users', USER);
      await area.settle();
      expect(area.nav.returnedFrom()).toBeNull();

      area.nav.up();
      await area.settle();

      expect(area.router.url).toBe(members);
      expect(area.nav.returnedFrom()).toBe(`users/${USER}`);
    });

    it('is nothing on the way forward again', async () => {
      const area = await openAt(`/admin/users?${FROM_ALICE}`);
      area.nav.openItem('users', USER);
      await area.settle();
      area.nav.up();
      await area.settle();
      expect(area.nav.returnedFrom()).toBe(`users/${USER}`);

      area.location.forward();
      await area.settle();

      expect(area.nav.path()).toBe(`users/${USER}`);
      expect(area.nav.returnedFrom()).toBeNull();
    });

    it("is not another account's item", async () => {
      const area = await openAt(`/admin/users/${USER}?${FROM_BOB}`);

      area.accountIds.set([ALICE]);
      await area.settle();

      expect(area.router.url).toBe(`/admin/users?${FROM_ALICE}`);
      expect(area.nav.returnedFrom()).toBeNull();
    });
  });

  describe('closing', () => {
    it('steps over every entry of the area to what lies beneath', async () => {
      const area = await openAt(`/admin/users/${USER}?${FROM_ALICE}`, {
        history: { depth: 2, cold: false },
      });
      const historyGo = vi.spyOn(area.location, 'historyGo');

      area.nav.close();

      expect(historyGo).toHaveBeenCalledExactlyOnceWith(-3);
    });

    it('opens the rooms after a link', async () => {
      const area = await openAt(`/admin/reports?${FROM_ALICE}`);

      area.nav.close();
      await area.settle();

      expect(area.router.url).toBe('/rooms');
    });
  });

  describe('Back from the host', () => {
    it.each([
      ['an item', `/admin/users/${USER}`, true, `/admin/users?${FROM_ALICE}`],
      ['a section on a phone', '/admin/users', false, `/admin?${FROM_ALICE}`],
      ['a section beside the directory', '/admin/users', true, '/rooms'],
      ['the directory on a phone', '/admin', false, '/rooms'],
    ])('leaves %s one step up', async (_place, path, wide, expected) => {
      const area = await openAt(`${path}?${FROM_ALICE}`, { wide });

      await expect(area.hostBack()).resolves.toMatchObject({
        kind: 'dismissed',
      });
      await area.settle();

      expect(area.router.url).toBe(expected);
    });

    it('offers nothing once the area is left', async () => {
      const area = await openAt(`/admin/reports?${FROM_ALICE}`);
      area.nav.close();
      await area.settle();

      await expect(area.hostBack()).resolves.toEqual({ kind: 'unhandled' });
    });
  });

  describe('the acting account', () => {
    it('is written into an address without one, and outlives an account switch', async () => {
      const area = await openAt(`/admin/users/${USER}`);
      expect(area.router.url).toBe(`/admin/users/${USER}?${FROM_ALICE}`);

      area.activeUserId.set(BOB);
      await area.settle();

      expect(area.nav.accountId()).toBe(ALICE);
      expect(area.router.url).toBe(`/admin/users/${USER}?${FROM_ALICE}`);
    });

    it('opens the area anew at the section of an open item when it changes', async () => {
      const area = await openAt(`/admin/users?${FROM_ALICE}`);
      area.nav.openItem('users', USER);
      await area.settle();

      area.nav.changeAccount(BOB);
      await area.settle();

      expect(area.openSurface).toHaveBeenCalledExactlyOnceWith({
        surface: { kind: 'server-admin', section: 'users', accountId: BOB },
      });
      expect(area.router.url).toBe(`/admin/users?${FROM_BOB}`);
    });

    it('puts the directory beneath the section when it changes on a phone', async () => {
      const area = await openAt(`/admin?${FROM_ALICE}`, {
        wide: false,
        history: { depth: 0, cold: false },
      });
      area.nav.openSection('users');
      await area.settle();

      area.nav.changeAccount(BOB);
      await area.settle();

      expect(area.router.url).toBe(`/admin/users?${FROM_BOB}`);
      expect(area.history()).toEqual({ depth: 1, cold: false, beneath: '' });
      area.location.back();
      await area.settle();
      expect(area.router.url).toBe(`/admin?${FROM_BOB}`);
    });

    it('adds no directory beneath a linked section on a phone', async () => {
      const area = await openAt(`/admin/users?${FROM_ALICE}`, { wide: false });

      area.nav.changeAccount(BOB);
      await area.settle();

      expect(area.router.url).toBe(`/admin/users?${FROM_BOB}`);
      expect(area.history()).toMatchObject({ depth: 0 });
    });

    it('keeps an open item when the same account is picked again', async () => {
      const area = await openAt(`/admin/users/${USER}?${FROM_ALICE}`);

      area.nav.changeAccount(ALICE);
      await area.settle();

      expect(area.nav.itemOpen()).toBe(true);
    });

    it('never passes an open item to another account when it signs out', async () => {
      const area = await openAt(`/admin/users/${USER}?${FROM_BOB}`);
      expect(area.nav.accountId()).toBe(BOB);

      area.accountIds.set([ALICE]);
      expect(area.nav.accountId()).toBeNull();
      await area.settle();

      expect(area.router.url).toBe(`/admin/users?${FROM_ALICE}`);
      expect(area.nav.itemOpen()).toBe(false);
    });

    it('opens only the list for a link naming an account not signed in', async () => {
      const area = await openAt(`/admin/users/${USER}?${FROM_BOB}`, {
        accountIds: [ALICE],
      });

      expect(area.router.url).toBe(`/admin/users?${FROM_ALICE}`);
      expect(area.nav.itemOpen()).toBe(false);
    });

    it('waits for a linked account that is still being restored', async () => {
      const area = await openAt(`/admin/users/${USER}?${FROM_BOB}`, {
        accountIds: [ALICE],
        restoring: [BOB],
      });
      expect(area.nav.accountId()).toBeNull();
      expect(area.router.url).toBe(`/admin/users/${USER}?${FROM_BOB}`);

      area.accountIds.set([ALICE, BOB]);
      area.restoring.set(new Set());
      await area.settle();

      expect(area.nav.accountId()).toBe(BOB);
      expect(area.nav.itemOpen()).toBe(true);
    });
  });

  // Settings, where it is turned off, is open over the area and keeps focus.
  it('leaves for the rooms in the background when it is turned off', async () => {
    const area = await openAt(`/admin/reports?${FROM_ALICE}`);

    area.serverAdmin.set(false);
    await area.settle();

    expect(area.router.url).toBe('/rooms');
    expect(area.inBackground()).toBe(true);
  });

  it('moves focus along when a linked area is closed', async () => {
    const area = await openAt(`/admin/reports?${FROM_ALICE}`);

    area.nav.close();
    await area.settle();

    expect(area.router.url).toBe('/rooms');
    expect(area.inBackground()).toBe(false);
  });

  it('forgets the name of an item once it is left', async () => {
    const area = await openAt(`/admin/users/${USER}?${FROM_ALICE}`);
    area.nav.itemTitle.set('Crypto Deals');

    area.nav.up();
    await area.settle();

    expect(area.nav.itemTitle()).toBeNull();
  });
});
