import { Location } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { NavigationSkipped, NavigationStart, Router } from '@angular/router';
import { filter, firstValueFrom, switchMap, take } from 'rxjs';
import {
  SERVER_ADMIN_HISTORY,
  SETTINGS_SHEET_HISTORY,
  type ServerAdminHistory,
} from '@trinity/application/workspace';

/** The browser history entries of the server administration area. */
@Injectable({ providedIn: 'root' })
export class ServerAdminHistoryAdapter {
  private readonly router = inject(Router);
  private readonly location = inject(Location);

  /**
   * Opens the area of another account in place of the one shown, so that Back finds nothing of
   * this one. Resolves with whether the router let it open.
   */
  replaceArea(section: string | null, accountId?: string): Promise<boolean> {
    const state = this.location.getState() as {
      readonly [SERVER_ADMIN_HISTORY]?: ServerAdminHistory;
      readonly [SETTINGS_SHEET_HISTORY]?: { readonly depth: number };
    } | null;
    // An entry without a record was opened by a link.
    const { depth, cold } = state?.[SERVER_ADMIN_HISTORY] ?? {
      depth: 0,
      cold: true,
    };
    const above = depth + (state?.[SETTINGS_SHEET_HISTORY]?.depth ?? 0);
    const open = () =>
      this.router.navigate(
        [section === null ? '/admin' : `/admin/${section}`],
        {
          queryParams: { account: accountId },
          replaceUrl: true,
          state: {
            [SERVER_ADMIN_HISTORY]: {
              depth: 0,
              cold,
            } satisfies ServerAdminHistory,
          },
        },
      );
    if (above === 0) return open();

    // Opens as the step back starts: the router then drops that step before the previous
    // account's page shows, or a guard takes it for Back.
    const opened = firstValueFrom(
      this.router.events.pipe(
        filter(
          (event) =>
            (event instanceof NavigationStart &&
              event.navigationTrigger === 'popstate') ||
            // The first entry has the address already shown.
            event instanceof NavigationSkipped,
        ),
        take(1),
        switchMap(open),
      ),
    );
    this.location.historyGo(-above);
    return opened;
  }
}
