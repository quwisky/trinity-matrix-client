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

/** The area to open. */
interface Area {
  readonly section: string | null;
  readonly accountId?: string;
}

/** The browser history entries of the server administration area. */
@Injectable({ providedIn: 'root' })
export class ServerAdminHistoryAdapter {
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  /** The step back that is awaited, and the area picked last meanwhile. */
  private pending: {
    area: Area;
    /** The area that opened, if one did. */
    readonly opened: Promise<Area | null>;
  } | null = null;

  /**
   * Opens the area of another account in place of the first entry of the one shown. Its later
   * entries stay within reach of Forward, and of Back when the step back never comes. Resolves
   * with whether it opened, which it does not when another is asked for during the step.
   */
  async replaceArea(
    section: string | null,
    accountId?: string,
  ): Promise<boolean> {
    const area: Area = { section, accountId };
    if (this.pending) {
      this.pending.area = area;
      return (await this.pending.opened) === area;
    }
    const state = this.location.getState();
    const { depth, cold } = serverAdminHistoryOf(state);
    const above = depth + this.sheetSections(state);
    if (above === 0) return this.open(area, { depth: 0, cold });

    this.pending = { area, opened: this.openAfterStep(above, cold) };
    return (await this.pending.opened) === area;
  }

  /** Steps back over `above` entries, then opens the area picked last. */
  private openAfterStep(above: number, cold: boolean): Promise<Area | null> {
    // Opens as the step back starts: the router then drops that step before the previous
    // account's page shows, or a guard takes it for Back.
    const opened = firstValueFrom(
      race(
        this.nextNavigation(),
        timer(STEP_START_MS).pipe(map(() => 'none' as const)),
      ).pipe(
        take(1),
        switchMap(async (navigation) => {
          const area = this.pending?.area;
          this.pending = null;
          if (!area || navigation === 'other') return null;
          // Without a step, some entries of the previous account may remain and Back can show them.
          // How many is unknown, so Close must not count on them.
          const record = { depth: 0, cold: navigation === 'none' || cold };
          return (await this.open(area, record)) ? area : null;
        }),
      ),
    );
    this.location.historyGo(-above);
    return opened;
  }

  private open(
    { section, accountId }: Area,
    record: ServerAdminHistory,
  ): Promise<boolean> {
    return this.router.navigate(
      [section === null ? '/admin' : `/admin/${section}`],
      {
        queryParams: { account: accountId },
        replaceUrl: true,
        state: { [SERVER_ADMIN_HISTORY]: record },
      },
    );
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
