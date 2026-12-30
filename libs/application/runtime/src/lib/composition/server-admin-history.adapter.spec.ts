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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerAdminHistoryAdapter } from './server-admin-history.adapter';

@Component({ template: '' })
class BlankComponent {}

const ALICE = '@alice:one.example';
const BOB = '@bob:two.example';
const CAROL = '@carol:three.example';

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
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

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

  it('opens only the account picked last during the step back, one step back in all', async () => {
    const area = await openArea(['/admin/users', '/admin/users/x']);
    // A browser takes the step in a task of its own, unlike the test's Location.
    const stepNow = area.location.historyGo.bind(area.location);
    const historyGo = vi
      .spyOn(area.location, 'historyGo')
      .mockImplementation((steps) => void setTimeout(() => stepNow(steps)));

    const replaced = [
      area.history.replaceArea('users', BOB),
      area.history.replaceArea(null, CAROL),
    ];

    await expect(Promise.all(replaced)).resolves.toEqual([false, true]);
    await area.settle();
    expect(area.shown).toEqual([`/admin?account=${CAROL}`]);
    expect(historyGo).toHaveBeenCalledExactlyOnceWith(-1);

    area.location.back();
    await area.settle();
    expect(area.router.url).toBe('/rooms');
  });

  describe('when the step back never comes', () => {
    async function openWithoutStep() {
      const area = await openArea(['/admin/users', '/admin/users/x']);
      vi.spyOn(area.location, 'historyGo').mockImplementation(() => undefined);
      vi.useFakeTimers();
      const replaced = area.history.replaceArea('users', BOB);
      return { ...area, replaced };
    }

    it('opens the other area where it is, which Close leaves for the rooms', async () => {
      const area = await openWithoutStep();

      await vi.advanceTimersByTimeAsync(3_000);

      await expect(area.replaced).resolves.toBe(true);
      expect(area.router.url).toBe(`/admin/users?account=${BOB}`);
      expect(area.record()).toEqual({ depth: 0, cold: true });
    });

    it('opens the account picked last meanwhile', async () => {
      const area = await openWithoutStep();
      await vi.advanceTimersByTimeAsync(2_000);
      const pickedLast = area.history.replaceArea('users', CAROL);

      await vi.advanceTimersByTimeAsync(1_000);

      await expect(area.replaced).resolves.toBe(false);
      await expect(pickedLast).resolves.toBe(true);
      expect(area.shown).toEqual([`/admin/users?account=${CAROL}`]);
      expect(area.location.historyGo).toHaveBeenCalledOnce();
    });

    it('gives up once another page was opened, and leaves later steps alone', async () => {
      const area = await openWithoutStep();

      await area.router.navigateByUrl('/rooms');
      await expect(area.replaced).resolves.toBe(false);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(area.router.url).toBe('/rooms');

      const opened = vi.spyOn(area.router, 'navigate');
      area.location.back();
      await vi.advanceTimersByTimeAsync(0);
      expect(opened).not.toHaveBeenCalled();
    });
  });

  it('stays where it was when the other area may not open', async () => {
    const area = await openArea(['/admin/users', '/admin/users/x'], false);

    await expect(area.history.replaceArea(null, BOB)).resolves.toBe(false);
    await area.settle();

    expect(area.location.path()).toBe(`/admin/users/x?account=${ALICE}`);
    expect(area.router.url).toBe(`/admin/users/x?account=${ALICE}`);
    expect(area.record()).toMatchObject({ depth: 1 });
  });
});
