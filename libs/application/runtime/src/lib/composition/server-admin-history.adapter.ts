import { Location } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { NavigationSkipped, NavigationStart, Router } from '@angular/router';
import {
  SERVER_ADMIN_HISTORY,
  SETTINGS_SHEET_HISTORY,
  serverAdminHistoryOf,
  type ServerAdminHistory,
} from '@trinity/application/workspace';
import {
  filter,
  firstValueFrom,
  map,
  race,
  switchMap,
  take,
  timer,
} from 'rxjs';

/** How long the step back may take to start before the other area opens where it is. */
const STEP_START_MS = 3_000;

/** The browser history entries of the server administration area. */
@Injectable({ providedIn: 'root' })
export class ServerAdminHistoryAdapter {
  private readonly router = inject(Router);
  private readonly location = inject(Location);

  /**
   * Opens the area of another account in place of the one shown, so that Back finds nothing of
   * this one. Resolves with whether it opened.
   */
  replaceArea(section: string | null, accountId?: string): Promise<boolean> {
    const state = this.location.getState();
    const { depth, cold } = serverAdminHistoryOf(state);
    const above = depth + this.sheetSections(state);
    const open = (record: ServerAdminHistory) =>
      this.router.navigate(
        [section === null ? '/admin' : `/admin/${section}`],
        {
          queryParams: { account: accountId },
          replaceUrl: true,
          state: { [SERVER_ADMIN_HISTORY]: record },
        },
      );
    if (above === 0) return open({ depth: 0, cold });

    // Opens as the step back starts: the router then drops that step before the previous
    // account's page shows, or a guard takes it for Back.
    const opened = firstValueFrom(
      race(
        this.nextNavigation(),
        timer(STEP_START_MS).pipe(map(() => 'none' as const)),
      ).pipe(
        take(1),
        switchMap(async (navigation) => {
          if (navigation === 'other') return false;
          // Without a step, some entries of the previous account may remain and Back can show them.
          // How many is unknown, so Close must not count on them.
          return open({ depth: 0, cold: navigation === 'none' || cold });
        }),
      ),
    );
    this.location.historyGo(-above);
    return opened;
  }

  /** How many entries a compact Settings sheet added over the area's. */
  private sheetSections(state: unknown): number {
    const mark = (
      state as {
        readonly [SETTINGS_SHEET_HISTORY]?: { readonly depth: number };
      } | null
    )?.[SETTINGS_SHEET_HISTORY];
    return mark?.depth ?? 0;
  }

  /** Whether the next navigation is the step back, or another that was asked for meanwhile. */
  private nextNavigation() {
    return this.router.events.pipe(
      filter(
        (event) =>
          event instanceof NavigationStart ||
          // The entry stepped to has the address already shown.
          event instanceof NavigationSkipped,
      ),
      map((event) =>
        event instanceof NavigationStart &&
        event.navigationTrigger !== 'popstate'
          ? ('other' as const)
          : ('step' as const),
      ),
    );
  }
}
