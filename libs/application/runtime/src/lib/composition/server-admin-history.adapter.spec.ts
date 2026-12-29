import { Location } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  NavigationEnd,
  Router,
  provideRouter,
  withRouterConfig,
} from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  SERVER_ADMIN_HISTORY,
  SETTINGS_SHEET_HISTORY,
} from '@trinity/application/workspace';
import { describe, expect, it } from 'vitest';
import { ServerAdminHistoryAdapter } from './server-admin-history.adapter';

@Component({ template: '' })
class BlankComponent {}

const ALICE = '@alice:one.example';
const BOB = '@bob:two.example';

/** Alice's area, opened from the rooms at its first path, then followed along the others. */
async function openArea(paths: readonly string[], allowed = true) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter(
        [
          { path: 'rooms', component: BlankComponent },
          {
            path: 'admin',
            canActivateChild: [
              // Refuses every step back, as the app's guard does under an open dialog.
              () =>
                TestBed.inject(Router).currentNavigation()?.trigger !==
                'popstate',
              (_route: unknown, { url }: { url: string }) =>
                allowed || !url.includes(BOB),
            ],
            children: [{ path: '**', component: BlankComponent }],
          },
        ],
        withRouterConfig({ canceledNavigationResolution: 'computed' }),
      ),
    ],
  });
  const harness = await RouterTestingHarness.create('/rooms');
  const router = TestBed.inject(Router);
  router.setUpLocationChangeListener();
  const location = TestBed.inject(Location);
  for (const [depth, path] of paths.entries()) {
    await router.navigate([path], {
      queryParams: { account: ALICE },
      state: { [SERVER_ADMIN_HISTORY]: { depth, cold: false } },
    });
  }
  const shown: string[] = [];
  router.events.subscribe((event) => {
    if (event instanceof NavigationEnd) shown.push(event.url);
  });
  return {
    history: TestBed.inject(ServerAdminHistoryAdapter),
    record: () =>
      (location.getState() as Record<string, unknown>)[SERVER_ADMIN_HISTORY],
    router,
    location,
    shown,
    settle: async () => {
      // The router starts a history step in a task of its own.
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    },
    /** A section of the Settings sheet: the same address, marked, as the sheet adds it. */
    openSheetSection: (depth: number) =>
      location.go(location.path(), '', {
        ...(location.getState() as object),
        [SETTINGS_SHEET_HISTORY]: { depth },
      }),
  };
}

describe('ServerAdminHistoryAdapter', () => {
  it('keeps a link a link', async () => {
    const area = await openArea([]);
    await area.router.navigateByUrl(`/admin/users?account=${ALICE}`);

    await area.history.replaceArea(null, BOB);

    expect(area.router.url).toBe(`/admin?account=${BOB}`);
    expect(area.record()).toEqual({ depth: 0, cold: true });
  });

  it.each([
    ['its first entry', ['/admin/users'], 0],
    ['an item', ['/admin/users', '/admin/users/x'], 0],
    ['the same address again', ['/admin/users/x', '/r', '/admin/users/x'], 0],
    ['the Settings sheet', ['/admin/users'], 1],
    ['the Settings sheet over an item', ['/admin/users', '/admin/users/x'], 2],
  ])(
    'puts another area in place of all of this one, from %s',
    async (_from, paths, sheetSections) => {
      const area = await openArea(
        paths.map((path) => (path === '/r' ? '/admin/rooms/r' : path)),
      );
      for (let depth = 1; depth <= sheetSections; depth++) {
        area.openSheetSection(depth);
      }

      await expect(area.history.replaceArea('users', BOB)).resolves.toBe(true);

      expect(area.shown).toEqual([`/admin/users?account=${BOB}`]);
      expect(area.record()).toEqual({ depth: 0, cold: false });
      expect(area.location.getState()).not.toHaveProperty(
        SETTINGS_SHEET_HISTORY,
      );

      area.location.back();
      await area.settle();
      expect(area.router.url).toBe('/rooms');
    },
  );

  it('stays where it was when the other area may not open', async () => {
    const area = await openArea(['/admin/users', '/admin/users/x'], false);

    await expect(area.history.replaceArea(null, BOB)).resolves.toBe(false);
    await area.settle();

    expect(area.location.path()).toBe(`/admin/users/x?account=${ALICE}`);
    expect(area.router.url).toBe(`/admin/users/x?account=${ALICE}`);
    expect(area.record()).toMatchObject({ depth: 1 });
  });
});
