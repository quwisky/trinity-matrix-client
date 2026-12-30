import { Location } from '@angular/common';
import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  linkedSignal,
  untracked,
  type WritableSignal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import {
  SERVER_ADMIN_HISTORY,
  WorkspaceApplicationSurfaceService,
  WorkspaceBackService,
  serverAdminHistoryOf,
  type ServerAdminHistory,
} from '@trinity/application/workspace';
import type { TrnIconName } from '@trinity/components/foundations';
import type {
  AvatarShape,
  TrnBadgeVariant,
} from '@trinity/components/generic-content';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { FeatureFlagsService } from '@trinity/platform-native';
import {
  BACKGROUND_NAVIGATION_INFO,
  textScaledViewportSignal,
} from '@trinity/util/ui';
import { filter, map, of, pairwise, startWith } from 'rxjs';

export type ServerAdminSection = 'reports' | 'users' | 'rooms' | 'codes';

const FIRST_SECTION: ServerAdminSection = 'reports';

/**
 * Route data of a page that belongs to an item: how many segments of its path name that item,
 * one step up. The step up from any other page leads to its section's list.
 */
export const PARENT_SEGMENTS = 'parentSegments';

/** What an address inside the area names. */
interface Place {
  /** The segments after `/admin`: none, a section, or a section, its item and a page of that. */
  readonly path: readonly string[];
  readonly accountId: string | null;
}

/** A history entry of the area, as it was reached. */
interface Arrival {
  readonly place: Place;
  readonly history: ServerAdminHistory;
}

/** Who or what an open item is, shown beside its name. */
export interface ItemIdentity {
  readonly id: string;
  /** Shown in place of the ID. */
  readonly detail?: string;
  readonly avatarMxc: string | null;
  /** A person's unless it says otherwise. */
  readonly shape?: AvatarShape;
  readonly badges?: readonly {
    readonly text: string;
    readonly variant?: TrnBadgeVariant;
  }[];
}

/** The button beside a section's heading. */
export interface HeadingAction {
  readonly text: string;
  readonly icon: TrnIconName;
  readonly testId: string;
  /** Whether it has to wait for something that is still running. */
  readonly busy?: boolean;
  readonly run: () => void;
}

/**
 * Where the area is, and every step inside and out of it. The address holds all of it, and each
 * history entry records how many entries of the area lie beneath it.
 *
 * Provided by ServerAdminPage, so every child page shares it.
 */
@Injectable()
export class ServerAdminNavigation {
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly surfaces = inject(WorkspaceApplicationSurfaceService);
  private readonly matrix = inject(MatrixClientService);
  private readonly accounts = inject(AccountRuntimeService);
  private readonly flags = inject(FeatureFlagsService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly arrivals$ = this.router.events.pipe(
    filter((event) => event instanceof NavigationEnd),
    map(() => this.addressedPlace()),
  );
  private readonly place = toSignal(this.arrivals$, {
    initialValue: this.addressedPlace(),
  });

  /** Whether the directory and a section fit side by side, as in Settings. */
  readonly wide = textScaledViewportSignal(48, this.destroyRef);

  /** The acting account; null while the address names none that is signed in. */
  readonly accountId = computed(() => {
    const { accountId } = this.place();
    return accountId !== null && this.matrix.accountIds().includes(accountId)
      ? accountId
      : null;
  });
  /** The route table admits only known sections. */
  readonly section = computed(
    () => (this.place().path[0] ?? null) as ServerAdminSection | null,
  );
  readonly itemOpen = computed(() => this.place().path.length > 1);
  /** The segments after `/admin`, joined: '' for the directory. */
  readonly path = computed(() => this.place().path.join('/'));
  private readonly entry = toSignal(
    this.arrivals$.pipe(map(() => this.history())),
    { initialValue: this.history() },
  );
  /** The page one step up from an open item when no entry of the area lies beneath it. */
  private readonly parentPath = toSignal(
    this.arrivals$.pipe(map(({ path }) => this.parentOf(path))),
    { initialValue: this.parentOf(this.place().path) },
  );
  /** Whether one step up from the open item leads to its section's list, not to another item. */
  readonly upLeadsToList = computed(() => {
    const { depth, beneath } = this.entry();
    const above = depth === 0 ? this.parentPath().join('/') : beneath;
    return above === this.section();
  });
  /**
   * The path of the item or page just left for the one it lies above, in the address or in
   * history. Its row takes focus. Else null.
   */
  readonly returnedFrom = toSignal(
    this.arrivals$.pipe(
      startWith(this.place()),
      map((place): Arrival => ({ place, history: this.history() })),
      pairwise(),
      map(([left, arrived]) =>
        isReturn(left, arrived) ? left.place.path.join('/') : null,
      ),
    ),
    { initialValue: null },
  );

  /** The open item's name: the page's h1. Null shows the section's name. */
  readonly itemTitle: WritableSignal<string | null> = linkedSignal({
    source: this.path,
    computation: () => null,
  });

  /** Set with `itemTitle`; null shows the name alone. */
  readonly itemIdentity: WritableSignal<ItemIdentity | null> = linkedSignal({
    source: this.path,
    computation: () => null,
  });

  /** The open section's one button, beside its heading; null for none. */
  readonly headingAction: WritableSignal<HeadingAction | null> = linkedSignal({
    source: this.path,
    computation: () => null,
  });

  /** Where the address should point instead; null while it is right or can't be judged yet. */
  private readonly correction = computed<Place | null>(() => {
    const { path, accountId: named } = this.place();
    const accountId = this.accountId() ?? this.substituteAccount();
    if (accountId === null) return null;
    // An item was reached as the account named with it, so another one gets only its list.
    const kept =
      named === null || named === accountId ? path : path.slice(0, 1);
    const corrected = kept.length === 0 && this.wide() ? [FIRST_SECTION] : kept;
    return named === accountId && corrected.length === path.length
      ? null
      : { path: corrected, accountId };
  });

  constructor() {
    effect(() => {
      const correction = this.correction();
      if (correction) {
        untracked(() => this.replace(correction, BACKGROUND_NAVIGATION_INFO));
      }
    });
    effect(() => {
      // Settings, where it is turned off, is open over the area and keeps focus.
      if (!this.flags.serverAdmin()) {
        untracked(() => this.leaveForRooms(BACKGROUND_NAVIGATION_INFO));
      }
    });
    this.destroyRef.onDestroy(
      inject(WorkspaceBackService).register({
        surface: () => ({
          layer: 'application',
          surface: { kind: 'server-admin', section: this.section() },
        }),
        dismiss: () => {
          this.up();
          return of('dismissed' as const);
        },
      }),
    );
  }

  openSection(section: ServerAdminSection): void {
    const place = { path: [section], accountId: this.accountId() };
    if (this.wide()) this.replace(place);
    else this.push(place);
  }

  /** `segments` are the item's address after its section, with IDs already encoded. */
  openItem(section: ServerAdminSection, ...segments: readonly string[]): void {
    this.push({ path: [section, ...segments], accountId: this.accountId() });
  }

  /**
   * Act as another account; an open item closes, as it was the previous account's. Workspace
   * steps back to the first entry of this area and puts the new one in its place.
   */
  changeAccount(accountId: string): void {
    if (accountId === this.accountId()) return;
    const section = this.section();
    // On a phone, Back from the section then leads to the directory. That holds for an item
    // opened from a linked list too, although no directory lay beneath that list.
    const overDirectory =
      !this.wide() && this.history().depth > 0 && section !== null;
    this.surfaces
      .open({
        surface: {
          kind: 'server-admin',
          section: overDirectory ? null : section,
          accountId,
        },
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ kind }) => {
        if (kind === 'presented' && overDirectory) {
          this.push({ path: [section], accountId });
        }
      });
  }

  /**
   * From a page of an item to the item, from there to its list, from a list on a phone to the
   * directory, else out of the area.
   */
  up(): void {
    const { path, accountId } = this.place();
    if (path.length === 0 || (path.length === 1 && this.wide())) {
      this.close();
    } else if (this.history().depth > 0) {
      this.location.back();
    } else {
      this.replace({
        path: path.length > 1 ? this.parentPath() : [],
        accountId,
      });
    }
  }

  close(): void {
    const { depth, cold } = this.history();
    if (cold) this.leaveForRooms();
    else this.location.historyGo(-(depth + 1));
  }

  private leaveForRooms(info?: unknown): void {
    void this.router.navigateByUrl('/rooms', { replaceUrl: true, info });
  }

  /** The named account's stand-in: none while that account is still starting. */
  private substituteAccount(): string | null {
    const { accountId: named } = this.place();
    if (
      named !== null &&
      (this.accounts.restoringAccountIds().has(named) ||
        this.matrix.restarting().has(named))
    ) {
      return null;
    }
    const active = this.matrix.activeUserId();
    return active !== null && this.matrix.accountIds().includes(active)
      ? active
      : null;
  }

  private push(place: Place): void {
    const { depth, cold } = this.history();
    this.navigate(place, { depth: depth + 1, cold, beneath: this.path() });
  }

  private replace(place: Place, info?: unknown): void {
    this.navigate(place, this.history(), { replaceUrl: true, info });
  }

  private navigate(
    { path, accountId }: Place,
    history: ServerAdminHistory,
    extras: { readonly replaceUrl?: boolean; readonly info?: unknown } = {},
  ): void {
    void this.router.navigate(['/admin', ...path], {
      ...extras,
      queryParams: { account: accountId },
      state: { [SERVER_ADMIN_HISTORY]: history },
    });
  }

  /** The current entry's record. */
  private history(): ServerAdminHistory {
    return serverAdminHistoryOf(this.location.getState());
  }

  private parentOf(path: readonly string[]): readonly string[] {
    let route = this.router.routerState.snapshot.root;
    while (route.firstChild) route = route.firstChild;
    return path.slice(
      0,
      (route.data[PARENT_SEGMENTS] as number | undefined) ?? 1,
    );
  }

  private addressedPlace(): Place {
    const address = this.router.parseUrl(this.router.url);
    const segments = address.root.children['primary']?.segments ?? [];
    return {
      path: segments.slice(1).map((segment) => segment.path),
      accountId: address.queryParamMap.get('account'),
    };
  }
}

/** Whether this leads one step up, so not to the list of another account. */
function isReturn(left: Arrival, arrived: Arrival): boolean {
  if (left.place.accountId !== arrived.place.accountId) return false;
  const path = arrived.place.path.join('/');
  const isOpenedFromHere =
    left.history.depth === arrived.history.depth + 1 &&
    left.history.beneath === path;
  return isOpenedFromHere || left.place.path.join('/').startsWith(`${path}/`);
}
