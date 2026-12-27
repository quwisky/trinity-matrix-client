import {
  DestroyRef,
  ErrorHandler,
  Injectable,
  Injector,
  computed,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { MediaPipeline } from '@trinity/data-access/media';
import {
  InvitesService,
  RoomLibraryService,
  RoomReadinessService,
  SpacesService,
} from '@trinity/data-access/room-library';
import {
  type WorkspaceEventTarget,
  WorkspaceNavigationIntent,
  WorkspaceNavigationOutcome,
  type WorkspaceView,
} from './workspace-navigation.models';
import {
  CONVERSATION_ATTENTION,
  ConversationRuntime,
} from '@trinity/data-access/timeline';
import {
  BELOW_MD_QUERY,
  mediaQuerySignal,
  signalChanges,
} from '@trinity/util/ui';
import {
  EMPTY,
  Observable,
  Subject,
  type Subscription,
  catchError,
  concatMap,
  defer,
  filter,
  finalize,
  last,
  map,
  of,
  pairwise,
  startWith,
  switchMap,
  take,
  takeUntil,
} from 'rxjs';
import { WorkspaceBackService } from './workspace-back.service';
import { WorkspaceVisitHistoryService } from './workspace-visit-history.service';
import {
  RECENT_WORKSPACE_SCOPE,
  sameWorkspaceDestination,
  sameOpenRoom,
  sameWorkspacePlace,
  type WorkspaceDestination,
  type WorkspaceOpenOptions,
  type WorkspaceOpenOutcome,
  workspaceViewOf,
} from './workspace.models';
import { WorkspaceTransitionWorkflow } from './workspace-transition.workflow';
import {
  WorkspaceLocationAdapter,
  type WorkspaceLocation,
} from './workspace-location.adapter';
import { WorkspaceAvailability } from './workspace-availability';
import {
  resolveWorkspaceNavigation,
  resolveWorkspacePanel,
} from './workspace-navigation.resolver';
import { WorkspaceSpaceRepair } from './workspace-space-repair';
import type { WorkspacePanel } from './workspace-surface.models';

/**
 * The application workflow that owns the semantic Workspace destination.
 *
 * The Router is an inbound/outbound projection rather than a second store: URL restoration
 * enters through {@link navigate}, while every successful command publishes one immutable view
 * only after Account readiness and the canonical navigation have both settled.
 */
@Injectable({ providedIn: 'root' })
export class WorkspaceNavigationService {
  private readonly accounts = inject(AccountRuntimeService);
  private readonly back = inject(WorkspaceBackService);
  private readonly workflow = inject(WorkspaceTransitionWorkflow);
  private readonly location = inject(WorkspaceLocationAdapter);
  private readonly conversations = inject(ConversationRuntime);
  private readonly media = inject(MediaPipeline);
  private readonly rooms = inject(RoomLibraryService);
  private readonly availability = inject(WorkspaceAvailability);
  private readonly spaceRepair = inject(WorkspaceSpaceRepair);
  private readonly roomReadiness = inject(RoomReadinessService);
  private readonly invites = inject(InvitesService);
  private readonly spaces = inject(SpacesService);
  private readonly mru = inject(WorkspaceVisitHistoryService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly errors = inject(ErrorHandler);
  private readonly injector = inject(Injector);
  /** Whether anyone can see the app (false behind App lock); absent, someone always can. */
  private readonly attention = inject(CONVERSATION_ATTENTION, {
    optional: true,
  });
  private readonly compact = mediaQuerySignal(BELOW_MD_QUERY, this.destroyRef);
  private readonly workspaceView = signal<WorkspaceView>(this.seedView());
  private readonly eventTargetState = signal<WorkspaceEventTarget | null>(null);
  /**
   * The open space ({@link SpacesService.openSpace}) for the committed view, a lifetime it
   * owns: replaced when another view is projected, ended outside Workspace and on teardown.
   */
  private openSpaceLifetime: Subscription | null = null;
  /** A marked-unread clear waiting for someone to look (see {@link clearMarkedUnread}). */
  private markedUnreadWait: Subscription | null = null;
  private projectionsActive = false;
  private hasProjected = false;
  private lastCommitInApp = false;
  /** {@link stepBackPanel} popped history: the restoration it lands is the app's own. */
  private steppingBack = false;
  /** The latest panel open or close not yet applied; a newer one replaces it. */
  private panelRequest: PanelRequest | null = null;
  private panelRunning = false;

  private readonly addressSwitchFailures = new Subject<void>();

  /**
   * A switch the address itself asked for (browser Back, a link) failed. Nobody called
   * {@link navigate} for it, so its outcome is reported here.
   */
  readonly addressSwitchFailed = this.addressSwitchFailures.asObservable();
  readonly view = this.workspaceView.asReadonly();
  readonly eventTarget = this.eventTargetState.asReadonly();
  /**
   * The Conversation in view was pushed straight over its list, so Back is a plain history
   * step: the browser and WebKit's edge swipe may take it without Workspace.
   */
  readonly conversationOverList = computed(
    () => this.view().pane === 'conversation' && this.location.listBelow(),
  );

  /** Workspace is moving browser history itself; a popstate now is its own projection. */
  get projectingLocation(): boolean {
    return this.workflow.projectingLocation;
  }

  /**
   * The current view came from something done inside the app. A history traversal did not: a
   * WebKit or phone browser edge swipe has already painted its own peek when its popstate
   * restores the view here.
   */
  get committedInApp(): boolean {
    return this.lastCommitInApp;
  }
  readonly activeAccountId = computed(() => this.view().accountId);
  readonly activeSpaceId = computed(() => {
    const scope = this.view().scope;
    return scope.kind === 'space' ? scope.spaceId : null;
  });
  /** False as soon as the Inbox is switched off, before any repair commits. */
  readonly inboxView = computed(
    () => this.view().scope.kind === 'inbox' && this.availability.inboxShown(),
  );
  readonly recentView = computed(() => this.view().scope.kind === 'recent');
  readonly roomsView = computed(() => this.view().scope.kind === 'rooms');
  readonly activeRoomId = computed(() => this.view().roomId);
  readonly pane = computed(() => this.view().pane);
  /** The open Room panel, as the URL names it. */
  readonly panel = computed(() => this.view().panel);
  /** The open panel is a history entry pushed over its Room, so Back is a plain history step. */
  readonly panelOverRoom = computed(
    () => this.view().panel !== null && this.location.panelBelow(),
  );
  /** History says the open panel was opened over the roster, which closing it returns to. */
  readonly membersBelow = computed(() => this.location.membersBelow());
  readonly placement = computed(() =>
    this.compact() ? this.view().pane : 'split',
  );

  /**
   * Emits when an application surface such as Settings opens over the rooms after subscribing.
   * One already open doesn't count, nor does one that is a page of its own, as at a start there.
   */
  readonly applicationSurfaceOpened: Observable<unknown> = defer(() => {
    const open = () => this.back.activeSurface()?.layer === 'application';
    return signalChanges(open, this.injector).pipe(
      startWith(untracked(open)),
      pairwise(),
      filter(
        ([before, now]) =>
          !before &&
          now &&
          this.location.current(this.accounts.activeAccountId()).kind ===
            'workspace',
      ),
    );
  });

  constructor() {
    this.location
      .changes(() => this.accounts.activeAccountId())
      .pipe(
        // Workspace's own navigation, like any later one, ends the wait for an earlier URL.
        // A URL reached during a transition is followed once that settles.
        switchMap((location) =>
          this.workflow.projectingLocation
            ? EMPTY
            : this.whenFalse(this.workflow.busy).pipe(
                switchMap(() => this.whenAccountRestored(location)),
                // A bare address names whichever Account is active by now.
                map(() =>
                  this.location.current(this.accounts.activeAccountId()),
                ),
              ),
        ),
        concatMap((location) => {
          if (location.kind === 'outside') {
            this.steppingBack = false;
            this.releaseProjections();
            return of(null);
          }
          const parsed = location.parsed;
          const { destination } = parsed;
          if (!destination) {
            this.steppingBack = false;
            this.eventTargetState.set(null);
            return of(null);
          }
          // The step's restoration reads the flag as it commits; any landing ends the step.
          return this.navigate({
            kind: 'restoration',
            accountId: destination.accountId,
            scope: destination.scope,
            roomId: destination.roomId,
            pane: destination.pane,
            panel: destination.panel,
            ...(parsed.eventId ? { eventId: parsed.eventId } : {}),
            canonical: parsed.canonical,
          }).pipe(
            finalize(() => (this.steppingBack = false)),
            // Only once the attempt has completed can a repair start.
            last(),
            switchMap((outcome) =>
              this.settleRestoration(outcome, destination),
            ),
            // One failed step must not stop Workspace from following later ones.
            catchError((error: unknown) => {
              this.errors.handleError(error);
              return EMPTY;
            }),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
    this.repairUnavailableSpace();
  }

  /** Bring the address and the view together after the address could not be followed. */
  private settleRestoration(
    outcome: WorkspaceNavigationOutcome,
    destination: WorkspaceDestination,
  ): Observable<unknown> {
    const view = this.view();
    const { accountId } = view;
    const switchFailed =
      outcome.kind !== 'ready' &&
      outcome.reason === 'account-transition-failed' &&
      destination.accountId !== accountId;
    if (!accountId) {
      // A start whose address names an Account it cannot open: open the active one.
      if (!switchFailed || !this.accounts.activeAccountId()) return EMPTY;
      this.addressSwitchFailures.next();
      return this.repairToRecent(view);
    }
    // A URL can still name an Account removed since, whose view would then stay.
    if (this.spaceRepair.accountReplaced(accountId)) {
      return this.repairToRecent(view);
    }
    if (!switchFailed) return EMPTY;
    this.addressSwitchFailures.next();
    // The Router announces a landing before it stops counting as navigating.
    return this.whenFalse(this.location.navigating).pipe(
      switchMap(() =>
        this.workflow.addressNames(destination)
          ? this.transition(
              { ...view, accountId },
              { source: 'repair', history: 'replace' },
            )
          : EMPTY,
      ),
    );
  }

  /**
   * Emits once the Account a URL names no longer restores after a start: a switch to it is
   * refused until then. One that failed to restore has settled too. Never, once a dialog opens
   * over the rooms meanwhile: the account must not change under it.
   */
  private whenAccountRestored(
    location: WorkspaceLocation,
  ): Observable<unknown> {
    const accountId =
      location.kind === 'workspace' && location.parsed.destination?.accountId;
    if (!accountId) return of(null);
    const restoring = () => this.accounts.restoringAccountIds().has(accountId);
    return untracked(restoring)
      ? this.whenFalse(restoring).pipe(takeUntil(this.applicationSurfaceOpened))
      : of(null);
  }

  /** Emits once, at once if `read` is already false. */
  private whenFalse(read: () => boolean): Observable<unknown> {
    return defer(() =>
      untracked(read)
        ? signalChanges(read, this.injector).pipe(
            filter((value) => !value),
            take(1),
          )
        : of(null),
    );
  }

  /**
   * Return the selected Space to Recent once it is unavailable ({@link WorkspaceSpaceRepair}),
   * keeping the open Room, which Recent lists and the transition judges on its own; once its
   * Account is gone, open the active one's Recent instead. Outside
   * Workspace nothing is repaired here; the return restores through the same repair.
   */
  private repairUnavailableSpace(): void {
    this.spaceRepair
      .run(this.view, (view) =>
        this.projectionsActive && this.view() === view
          ? this.repairToRecent(view)
          : EMPTY,
      )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  private repairToRecent(view: WorkspaceView): Observable<unknown> {
    const accountId = this.accounts.activeAccountId();
    if (!accountId) return EMPTY;
    const kept =
      view.accountId === accountId
        ? { roomId: view.roomId, pane: view.pane, panel: view.panel }
        : { roomId: null, pane: 'list' as const, panel: null };
    return this.transition(
      { accountId, scope: RECENT_WORKSPACE_SCOPE, ...kept },
      { source: 'repair', history: 'replace' },
    );
  }

  private publishEventTarget(eventId: string | null): void {
    this.eventTargetState.set(eventId ? { eventId } : null);
  }

  private transition(
    destination: WorkspaceDestination,
    options: WorkspaceOpenOptions,
  ): Observable<WorkspaceOpenOutcome> {
    return defer(() => {
      const attemptOptions = this.projectionsActive
        ? options
        : { ...options, force: true };
      return this.workflow.run(destination, attemptOptions, this.view(), {
        release: () => this.releaseProjections(),
        restore: (view) => {
          // The person went to another page meanwhile; their return projects the view.
          if (
            this.location.current(this.accounts.activeAccountId()).kind ===
            'outside'
          ) {
            return;
          }
          this.projectionsActive = true;
          this.hasProjected = true;
          this.project(view);
        },
        commit: (view, committedOptions) => {
          // A panel opening or closing keeps the Room's focus and media.
          const changed = !sameWorkspacePlace(this.view(), view);
          const roomStays = sameOpenRoom(this.view(), view);
          const needsProjection = changed || !this.projectionsActive;
          this.lastCommitInApp =
            (committedOptions.source !== 'restore' &&
              committedOptions.source !== 'repair') ||
            (this.steppingBack && committedOptions.source === 'restore');
          this.steppingBack = false;
          this.workspaceView.set(view);
          if (Object.hasOwn(committedOptions, 'eventId')) {
            this.publishEventTarget(
              view.roomId && committedOptions.eventId
                ? committedOptions.eventId
                : null,
            );
          }
          this.projectionsActive = true;
          if (needsProjection) {
            const initial = !this.hasProjected;
            this.hasProjected = true;
            if (!initial && !roomStays) this.media.releaseAll();
            this.project(view, initial);
          }
          if (
            committedOptions.source === 'user' &&
            !committedOptions.withinRoom &&
            view.accountId &&
            view.roomId
          ) {
            this.mru.record({ accountId: view.accountId, roomId: view.roomId });
          }
        },
      });
    });
  }

  /**
   * Resolve product navigation intent inside Workspace.
   *
   * Keeping resolution inside `defer` means current scope and pane are read only when the
   * command is subscribed. Destinations, history, and transition sources stay private.
   */
  navigate(
    intent: WorkspaceNavigationIntent,
  ): Observable<WorkspaceNavigationOutcome> {
    return defer(() => {
      if (intent.kind === 'person') return this.navigatePerson(intent);
      if (intent.kind === 'invitation') return this.navigateInvitation(intent);
      if (intent.kind === 'history') return this.navigateHistory(intent);
      // A tap can arrive as the URL of the same notification is still being opened.
      if (intent.kind === 'notification' && this.workflow.busy()) {
        return this.whenFalse(this.workflow.busy).pipe(
          switchMap(() => this.navigate(intent)),
        );
      }
      const resolved = resolveWorkspaceNavigation(intent, this.view(), {
        listBelow: this.location.listBelow(),
        compact: this.compact(),
      });
      if (!resolved) {
        return of({
          kind: 'unavailable',
          reason: 'navigation-rejected',
        } as const);
      }
      const unchanged =
        this.projectionsActive &&
        sameWorkspaceDestination(this.view(), resolved.destination);
      const eventId =
        intent.kind === 'notification' || intent.kind === 'restoration'
          ? normalizeEventId(intent.eventId)
          : null;
      const currentEventId = this.eventTarget()?.eventId ?? null;
      const options =
        eventId === currentEventId
          ? resolved.options
          : { ...resolved.options, eventId };
      return this.transition(resolved.destination, options).pipe(
        map((outcome): WorkspaceNavigationOutcome => {
          switch (outcome.kind) {
            case 'ready': {
              if (!Object.hasOwn(options, 'eventId')) {
                this.publishEventTarget(
                  outcome.view.roomId === resolved.destination.roomId
                    ? eventId
                    : null,
                );
              }
              return {
                kind: 'ready',
                change:
                  unchanged && !outcome.repaired ? 'unchanged' : 'committed',
              };
            }
            case 'failed':
              return { kind: 'unavailable', reason: outcome.failure };
            case 'transition-in-progress':
              return {
                kind: 'unavailable',
                reason: 'transition-in-progress',
              };
          }
        }),
      );
    });
  }

  /** Open a panel in the open Room, replacing any other; without a Room open, nothing happens. */
  openPanel(panel: WorkspacePanel): void {
    this.changePanel(panel);
  }

  /** Close the open Room panel. */
  closePanel(): void {
    this.changePanel(null);
  }

  /**
   * Step back exactly one history entry from a panel pushed over its Room, as system Back
   * does: to the panel below it, or to the Room. The marks keep that step inside the Room in
   * every in-app flow; after a stale mark it lands where system Back would. With no entry
   * below (a reload or a link), close the panel. A second Back before the step lands is
   * dropped, so it cannot pop again.
   */
  stepBackPanel(): void {
    if (this.steppingBack) return;
    if (!this.panelOverRoom()) {
      this.closePanel();
      return;
    }
    this.steppingBack = true;
    void this.location.back().then((landed) => {
      if (!landed) this.steppingBack = false;
    });
  }

  /**
   * Panel taps are applied one at a time and the last one wins: a close tapped while an open
   * is still being written, or while another transition holds Workspace, runs once that
   * settles instead of being dropped. A request for a Room no longer open is dropped.
   */
  private changePanel(panel: WorkspacePanel | null): void {
    const { accountId, roomId } = this.view();
    this.panelRequest = { panel, accountId, roomId };
    if (!this.panelRunning) this.runPanelRequest();
  }

  private runPanelRequest(): void {
    const request = this.panelRequest;
    this.panelRequest = null;
    this.panelRunning = request !== null;
    if (!request) return;
    const next = (): void => this.runPanelRequest();
    this.applyPanel(request)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ complete: next, error: next });
  }

  /**
   * Resolve a panel request only once no transition holds Workspace, so it reads the view an
   * open just committed or a restoration just landed, and skip it if a newer tap replaced it
   * meanwhile. `busy` clears when its attempt settles; Router promises settle, and a pop is
   * bounded by the location adapter's settle timeout.
   */
  private applyPanel(request: PanelRequest): Observable<unknown> {
    return this.whenFalse(this.workflow.busy).pipe(
      switchMap(() => {
        const view = this.view();
        if (
          this.panelRequest ||
          view.accountId !== request.accountId ||
          view.roomId !== request.roomId
        ) {
          return EMPTY;
        }
        const resolved = resolveWorkspacePanel(request.panel, view, {
          panelBelow: this.location.panelBelow(),
          membersBelow: this.location.membersBelow(),
        });
        if (!resolved) return EMPTY;
        return this.transition(resolved.destination, resolved.options).pipe(
          switchMap((outcome) =>
            // Retry behind the transition that holds Workspace; with none holding it, the
            // outcome came from a cancelled attempt, and retrying at once would never end.
            outcome.kind === 'transition-in-progress' && this.workflow.busy()
              ? this.applyPanel(request)
              : EMPTY,
          ),
        );
      }),
    );
  }

  private navigateHistory(
    intent: Extract<WorkspaceNavigationIntent, { readonly kind: 'history' }>,
  ): Observable<WorkspaceNavigationOutcome> {
    const accountId = this.activeAccountId();
    const roomId = this.activeRoomId();
    const current = accountId && roomId ? { accountId, roomId } : null;
    const known = [
      ...(current ? [current] : []),
      ...intent.availableRooms,
    ].filter(
      (room, index, rooms) =>
        rooms.findIndex(
          (candidate) =>
            candidate.accountId === room.accountId &&
            candidate.roomId === room.roomId,
        ) === index,
    );
    const target =
      intent.action === 'hop'
        ? this.mru.hop(intent.direction, current, known)
        : this.mru.nth(intent.position, current, known);
    if (!target || sameRoomIdentity(target, current)) {
      return of({ kind: 'ready', change: 'unchanged' });
    }
    return this.navigate({
      kind: 'room',
      ...target,
      origin: intent.action === 'hop' ? 'room-hop' : 'shortcut',
    });
  }

  private navigatePerson(
    intent: Extract<WorkspaceNavigationIntent, { readonly kind: 'person' }>,
  ): Observable<WorkspaceNavigationOutcome> {
    // The DM is created as the client's active Account, which changes a moment before the
    // shown one, so both must already be the chosen Account to skip the switch.
    const runsAs = () => this.accounts.activeAccountId() === intent.accountId;
    const prepare =
      this.activeAccountId() === intent.accountId && runsAs()
        ? of({ kind: 'ready', change: 'unchanged' } as const)
        : this.navigate({
            kind: 'account',
            accountId: intent.accountId,
            origin: 'search-preparation',
          });
    return prepare.pipe(
      // The next semantic command starts only after the Account transition has released
      // its join/conflict lock, not merely after its terminal value was published.
      last(),
      switchMap((outcome) =>
        outcome.kind === 'unavailable'
          ? of(outcome)
          : !runsAs()
            ? of({
                kind: 'unavailable',
                reason: 'account-transition-failed',
              } as const)
            : this.rooms.createDirectMessage(intent.userId).pipe(
                switchMap((roomId) =>
                  this.roomReadiness.waitForRoom(intent.accountId, roomId).pipe(
                    switchMap(() =>
                      this.navigate({
                        kind: 'room',
                        accountId: intent.accountId,
                        roomId,
                        scope: { kind: 'home' },
                        origin: 'global-search',
                      }),
                    ),
                  ),
                ),
              ),
      ),
    );
  }

  private navigateInvitation(
    intent: Extract<WorkspaceNavigationIntent, { readonly kind: 'invitation' }>,
  ): Observable<WorkspaceNavigationOutcome> {
    return this.invites.acceptInvite(intent.roomId, intent.accountId).pipe(
      switchMap(() =>
        this.roomReadiness.waitForRoom(intent.accountId, intent.roomId),
      ),
      switchMap(() =>
        intent.target === 'space'
          ? this.navigate({
              kind: 'space',
              accountId: intent.accountId,
              spaceId: intent.roomId,
            })
          : this.navigate({
              kind: 'room',
              accountId: intent.accountId,
              roomId: intent.roomId,
              scope:
                intent.target === 'direct'
                  ? { kind: 'home' }
                  : RECENT_WORKSPACE_SCOPE,
              origin: 'global-search',
            }),
      ),
    );
  }

  private releaseProjections(): void {
    if (!this.projectionsActive) return;
    this.projectionsActive = false;
    this.markedUnreadWait?.unsubscribe();
    this.openSpaceLifetime?.unsubscribe();
    this.openSpaceLifetime = null;
    this.conversations.blur();
    this.media.releaseAll();
    this.eventTargetState.set(null);
  }

  private project(view: WorkspaceView, initial = false): void {
    this.markedUnreadWait?.unsubscribe();
    this.openSpaceLifetime?.unsubscribe();
    this.openSpaceLifetime = this.spaces
      .openSpace(view.scope.kind === 'space' ? view.scope.spaceId : null)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ error: () => undefined });
    if (!view.accountId || !view.roomId) {
      if (!initial) this.conversations.blur();
      return;
    }
    this.conversations.focus({
      accountId: view.accountId,
      roomId: view.roomId,
    });
    this.clearMarkedUnread(view.roomId);
  }

  /**
   * Opening a room clears its manual "marked unread" flag, once someone can see it: a room
   * restored behind App lock (a locked cold start or Reload) keeps the flag until unlock,
   * and one left before unlock keeps it.
   */
  private clearMarkedUnread(roomId: string): void {
    const clear = (): void => {
      this.rooms
        .clearMarkedUnread(roomId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          // Best-effort: opening a room must not toast if this cleanup fails (the flag stays
          // visible and the next open retries), but the workflow still owns the subscription
          // and its cancellation.
          error: () => undefined,
        });
    };
    const attention = this.attention;
    if (!attention || untracked(attention.attentive)) {
      clear();
      return;
    }
    this.markedUnreadWait = signalChanges(attention.attentive, this.injector)
      .pipe(filter(Boolean), take(1), takeUntilDestroyed(this.destroyRef))
      .subscribe(clear);
  }

  private seedView(): WorkspaceView {
    const activeAccountId = this.accounts.activeAccountId();
    const location = this.location.current(activeAccountId);
    const destination =
      location.kind === 'workspace' ? location.parsed.destination : null;
    if (
      destination &&
      destination.accountId === activeAccountId &&
      this.seedDestinationExists(destination)
    ) {
      return workspaceViewOf(destination);
    }
    return Object.freeze({
      accountId: activeAccountId,
      scope: RECENT_WORKSPACE_SCOPE,
      roomId: null,
      pane: 'list',
      panel: null,
    });
  }

  private seedDestinationExists(destination: WorkspaceDestination): boolean {
    if (
      destination.scope.kind === 'space' &&
      this.availability.space(
        destination.accountId,
        destination.scope.spaceId,
      ) === 'unavailable'
    ) {
      return false;
    }
    if (destination.scope.kind === 'inbox' && !this.availability.inboxShown()) {
      return false;
    }
    return (
      !destination.roomId ||
      this.availability.roomKept(destination.accountId, destination.roomId)
    );
  }
}

interface PanelRequest {
  readonly panel: WorkspacePanel | null;
  readonly accountId: string | null;
  readonly roomId: string | null;
}

function normalizeEventId(eventId: string | undefined): string | null {
  return eventId?.startsWith('$') && eventId.length > 1 ? eventId : null;
}

function sameRoomIdentity(
  left: { readonly accountId: string; readonly roomId: string },
  right: { readonly accountId: string; readonly roomId: string } | null,
): boolean {
  return (
    right !== null &&
    left.accountId === right.accountId &&
    left.roomId === right.roomId
  );
}
