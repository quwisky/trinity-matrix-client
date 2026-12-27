// Shared TestBed scaffolding for the WorkspaceNavigationService specs.
//
// workspace-navigation.service.spec.ts, workspace-navigation.inbox.spec.ts and
// workspace-navigation.panels.spec.ts drive the same service over the same fake Router,
// Accounts and room libraries, so they share one copy of the doubles here.
import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { convertToParamMap, type ParamMap } from '@angular/router';
import {
  AccountRuntimeService,
  type AccountSwitchCoordination,
  type AccountSwitchOutcome,
} from '@trinity/data-access/accounts';
import { MediaPipeline } from '@trinity/data-access/media';
import { MentionInboxPreferences } from '@trinity/data-access/notifications';
import {
  InvitesService,
  RoomLibraryService,
  RoomReadinessService,
  SelectedRoomLibraryService,
  SpacesService,
} from '@trinity/data-access/room-library';
import {
  CONVERSATION_ATTENTION,
  ConversationRuntime,
} from '@trinity/data-access/timeline';
import {
  BehaviorSubject,
  Observable,
  combineLatest,
  defer,
  finalize,
  firstValueFrom,
  from,
  map,
  of,
  switchMap,
  tap,
} from 'rxjs';
import { vi } from 'vitest';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { WorkspaceNavigationService } from './workspace-navigation.service';
import { WorkspaceBackService } from './workspace-back.service';
import { WorkspaceTransitionWorkflow } from './workspace-transition.workflow';
import { WorkspaceLocationAdapter } from './workspace-location.adapter';
import { parseWorkspaceUrl, workspaceUrlOf } from './workspace-url';

export const ALICE = '@alice:example.org';
export const BOB = '@bob:example.org';
export const ROOM = '!room:example.org';

export interface HarnessOptions {
  /** Null before the start has restored any Account. */
  readonly accountId?: string | null;
  readonly routeAccountId?: string;
  readonly routeRoomId?: string;
  readonly routeView?: string;
  readonly routeSpaceId?: string;
  readonly routeEventId?: string;
  /** The `panel` query value, such as a reload on an open roster. */
  readonly routePanel?: string;
  readonly rooms?: Readonly<Record<string, readonly string[]>>;
  readonly compact?: boolean;
  /** The mixed view: its selected Accounts, and the Spaces any of them has joined. */
  readonly mixed?: {
    readonly accountIds: readonly string[];
    readonly spaceIds: readonly string[];
  };
  /** Conversations' attention port (App lock); absent means only the Workspace decides. */
  readonly attentive?: WritableSignal<boolean>;
  /** Accounts whose client has synced with its homeserver; every live one unless named. */
  readonly synced?: readonly string[];
  /** Inactive Accounts still restoring after the start: a switch to one is refused. */
  readonly restoring?: readonly string[];
  /** Whether Settings is open as a dialog over the rooms. */
  readonly settingsOpen?: WritableSignal<boolean>;
  /** Whether the device shows the Inbox; on unless named. */
  readonly inboxShown?: boolean;
}

export function harness(options: HarnessOptions = {}) {
  const activeAccountId = signal<string | null>(
    options.accountId === undefined ? ALICE : options.accountId,
  );
  const paramMap = new BehaviorSubject<ParamMap>(
    convertToParamMap(
      options.routeRoomId
        ? { roomId: encodeRoomSegment(options.routeRoomId) }
        : {},
    ),
  );
  const queryParamMap = new BehaviorSubject<ParamMap>(
    convertToParamMap({
      ...(options.routeAccountId ? { account: options.routeAccountId } : {}),
      ...(options.routeView ? { view: options.routeView } : {}),
      ...(options.routeSpaceId
        ? { space: encodeRoomSegment(options.routeSpaceId) }
        : {}),
      ...(options.routeEventId ? { event: options.routeEventId } : {}),
      ...(options.routePanel ? { panel: options.routePanel } : {}),
    }),
  );
  const locationMode = new BehaviorSubject<'workspace' | 'outside'>(
    'workspace',
  );
  // What each live client holds, Rooms and Spaces alike; a test changes it as a sync would.
  const held = signal<Readonly<Record<string, readonly string[]>>>(
    options.rooms ?? {
      [ALICE]: [ROOM],
      [BOB]: [ROOM],
    },
  );
  const clients = new Map(
    Object.keys(held()).map((accountId) => [
      accountId,
      {
        getRoom: (roomId: string) =>
          held()[accountId]?.includes(roomId) ? { roomId } : null,
      },
    ]),
  );
  const synced = signal<ReadonlySet<string>>(
    new Set(options.synced ?? clients.keys()),
  );
  const restoring = signal<ReadonlySet<string>>(new Set(options.restoring));
  const mixed = signal(options.mixed ?? null);
  const inboxShown = signal(options.inboxShown ?? true);
  const leaving = signal<ReadonlySet<string>>(new Set());
  const navigate = vi.fn(
    (
      commands: readonly string[],
      extras?: { queryParams?: object; replaceUrl?: boolean },
    ) => {
      const segment = commands[1];
      paramMap.next(convertToParamMap(segment ? { roomId: segment } : {}));
      queryParamMap.next(convertToParamMap(extras?.queryParams ?? {}));
      return Promise.resolve(true);
    },
  );
  const switchActiveAccount = vi.fn<
    (
      accountId: string,
      coordination: AccountSwitchCoordination,
    ) => Observable<AccountSwitchOutcome>
  >((accountId: string, coordination: AccountSwitchCoordination) => {
    if (restoring().has(accountId)) {
      return of({
        kind: 'transition-in-progress' as const,
        accountId,
        operation: 'restoring-accounts' as const,
      });
    }
    return coordination.prepare().pipe(
      tap(() => coordination.onCommitStarted?.()),
      tap(() => activeAccountId.set(accountId)),
      switchMap(() =>
        clients.has(accountId)
          ? of({
              kind: 'ready' as const,
              accountId,
            })
          : of({
              kind: 'failed' as const,
              accountId,
              failure: 'account-unavailable' as const,
            }),
      ),
    );
  });
  const conversations = {
    focus: vi.fn(),
    blur: vi.fn(),
  };
  const media = { releaseAll: vi.fn() };
  const rooms = {
    clearMarkedUnread: vi.fn(() => of(void 0)),
    createDirectMessage: vi.fn(() => of('!dm:example.org')),
    selectionAvailability: (accountId: string, roomId: string) => {
      const client = clients.get(accountId);
      if (!client || !roomId.startsWith('!')) return 'unavailable' as const;
      return client.getRoom(roomId)
        ? ('available' as const)
        : ('unconfirmed' as const);
    },
  };
  // SelectedRoomLibraryService's rule: held by the Account, or listed in its mixed view; else
  // unconfirmed until the Account has synced (the others count as having loaded their cache).
  const selectedRooms = {
    spaceAvailability: (accountId: string, spaceId: string) => {
      if (!clients.has(accountId) || !spaceId.startsWith('!')) {
        return 'unavailable' as const;
      }
      const view = mixed();
      const shown =
        view && view.accountIds.includes(accountId)
          ? view.accountIds
          : [accountId];
      if (
        rooms.selectionAvailability(accountId, spaceId) === 'available' ||
        (shown.length > 1 && !!view?.spaceIds.includes(spaceId))
      ) {
        return 'available' as const;
      }
      return synced().has(accountId)
        ? ('unavailable' as const)
        : ('unconfirmed' as const);
    },
  };
  const spaces = {
    openSpace: vi.fn((_spaceId: string | null): Observable<void> => of(void 0)),
    isLeaving: (accountId: string, spaceId: string) =>
      leaving().has(`${accountId} ${spaceId}`),
  };
  const waitForRoom = vi.fn(() => of(void 0));
  const acceptInvite = vi.fn(() => of(void 0));
  let locationWrites = 0;
  const currentLocation = () =>
    locationMode.value === 'outside'
      ? ({ kind: 'outside' } as const)
      : ({
          kind: 'workspace' as const,
          parsed: parseWorkspaceUrl(
            paramMap.value,
            queryParamMap.value,
            activeAccountId(),
          ),
        } as const);
  const listBelow = signal(false);
  const panelBelow = signal(false);
  const membersBelow = signal(false);
  // A Router navigation Workspace did not start, such as one to Settings, still resolving.
  const routerNavigating = signal(false);
  const projections: {
    readonly history: 'push' | 'replace' | 'back';
    readonly overList?: boolean;
    readonly background?: boolean;
    readonly withinRoom?: boolean;
  }[] = [];
  const popHistory = vi.fn();
  const back = vi.fn(() => Promise.resolve(true));
  const location = {
    back,
    listBelow: listBelow.asReadonly(),
    panelBelow: panelBelow.asReadonly(),
    membersBelow: membersBelow.asReadonly(),
    navigating: routerNavigating.asReadonly(),
    get projecting() {
      return locationWrites > 0;
    },
    current: currentLocation,
    changes: () =>
      combineLatest([paramMap, queryParamMap, locationMode]).pipe(
        map(currentLocation),
      ),
    project: (
      destination: Parameters<typeof workspaceUrlOf>[0],
      projectionOptions: {
        readonly history: 'push' | 'replace' | 'back';
        readonly overList?: boolean;
        readonly eventId?: string | null;
        readonly background?: boolean;
        readonly withinRoom?: boolean;
      },
    ) =>
      defer(() => {
        projections.push({
          history: projectionOptions.history,
          overList: projectionOptions.overList,
          ...(projectionOptions.background ? { background: true } : {}),
          ...(projectionOptions.withinRoom ? { withinRoom: true } : {}),
        });
        if (projectionOptions.history === 'back') {
          popHistory();
          return of(true);
        }
        locationWrites += 1;
        const projection = workspaceUrlOf(
          destination,
          projectionOptions.eventId,
        );
        return from(
          navigate([...projection.commands], {
            queryParams: { ...projection.queryParams },
            replaceUrl: projectionOptions.history === 'replace',
          }),
        ).pipe(finalize(() => (locationWrites -= 1)));
      }),
  };

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({
      matches: options.compact ?? false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });

  TestBed.configureTestingModule({
    providers: [
      WorkspaceNavigationService,
      WorkspaceTransitionWorkflow,
      {
        provide: WorkspaceLocationAdapter,
        useValue: location,
      },
      {
        provide: AccountRuntimeService,
        useValue: {
          activeAccountId: activeAccountId.asReadonly(),
          restoringAccountIds: restoring.asReadonly(),
          switchActiveAccount,
        },
      },
      { provide: ConversationRuntime, useValue: conversations },
      { provide: MediaPipeline, useValue: media },
      { provide: RoomLibraryService, useValue: rooms },
      { provide: SelectedRoomLibraryService, useValue: selectedRooms },
      {
        provide: RoomReadinessService,
        useValue: { waitForRoom },
      },
      { provide: InvitesService, useValue: { acceptInvite } },
      { provide: SpacesService, useValue: spaces },
      {
        provide: MentionInboxPreferences,
        useValue: { showInbox: inboxShown.asReadonly() },
      },
      ...(options.attentive
        ? [
            {
              provide: CONVERSATION_ATTENTION,
              useValue: { attentive: options.attentive.asReadonly() },
            },
          ]
        : []),
    ],
  });
  TestBed.inject(WorkspaceBackService).register({
    surface: () =>
      options.settingsOpen?.()
        ? { layer: 'application', surface: { kind: 'settings', section: null } }
        : null,
    dismiss: () => of('dismissed'),
  });
  const service = TestBed.inject(WorkspaceNavigationService);
  TestBed.tick();
  return {
    service,
    listBelow,
    panelBelow,
    membersBelow,
    projections,
    popHistory,
    back,
    activeAccountId,
    paramMap,
    queryParamMap,
    locationMode,
    navigate,
    switchActiveAccount,
    conversations,
    media,
    rooms,
    spaces,
    waitForRoom,
    acceptInvite,
    held,
    synced,
    restoring,
    mixed,
    leaving,
    routerNavigating,
    inboxShown,
  };
}

/** Let effects, Router promises and Workspace commits settle. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Run one navigation intent to its outcome. */
export function go(
  h: ReturnType<typeof harness>,
  intent: Parameters<WorkspaceNavigationService['navigate']>[0],
) {
  return firstValueFrom(h.service.navigate(intent));
}
