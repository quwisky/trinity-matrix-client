import {
  Injectable,
  Injector,
  computed,
  effect,
  inject,
  untracked,
} from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { TrnToastService } from '@trinity/components/overlay';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { AppLockService } from '@trinity/data-access/app-lock';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  NativePushLifetime,
  NotificationService,
  PushHandoffService,
  WebPushService,
  invitationEventId,
  type NativePushActivation,
  type NativePushLifetimeEvent,
  type NotificationDestination,
  type NotificationIncident,
  type NotificationRuntimeEvent,
  type NotificationTextMode,
} from '@trinity/data-access/notifications';
import { UnreadAggregatorService } from '@trinity/data-access/room-library';
import { ConversationRuntime } from '@trinity/data-access/timeline';
import { HostLifecycleService } from '@trinity/runtime/host';
import {
  WorkspaceNavigationService,
  type WorkspaceNavigationIntent,
  type WorkspaceView,
} from '@trinity/application/workspace';
import { signalChanges } from '@trinity/util/ui';
import {
  EMPTY,
  Observable,
  Subject,
  Subscription,
  catchError,
  concatMap,
  defer,
  exhaustMap,
  filter,
  ignoreElements,
  map,
  merge,
  mergeMap,
  of,
  switchMap,
  take,
  takeUntil,
  timeout,
  timer,
} from 'rxjs';
import { CapabilityHealthService } from '../capability-health.service';
import { appLockCovers } from './app-lock.providers';

/** How much each Notification text hides; a rise clears delivered notifications. */
const TEXT_PRIVACY: Readonly<Record<NotificationTextMode, number>> = {
  show: 0,
  'hide-on-lock-screen': 1,
  'always-hide': 2,
};

/** How long a tap waits for a first sync, which never comes while offline. */
const FIRST_SYNC_WAIT_MS = 10_000;

/** Owns notification delivery/activation health and contextual navigation incidents. */
@Injectable({ providedIn: 'root' })
export class NotificationSessionService {
  private readonly transloco = inject(TranslocoService);
  private readonly matrix = inject(MatrixClientService);
  private readonly accounts = inject(AccountRuntimeService);
  private readonly notifications = inject(NotificationService);
  private readonly push = inject(NativePushLifetime);
  private readonly handoff = inject(PushHandoffService);
  private readonly webPush = inject(WebPushService);
  private readonly unread = inject(UnreadAggregatorService);
  private readonly conversations = inject(ConversationRuntime);
  private readonly lifecycle = inject(HostLifecycleService);
  private readonly navigation = inject(WorkspaceNavigationService);
  private readonly router = inject(Router);
  private readonly health = inject(CapabilityHealthService);
  private readonly toast = inject(TrnToastService);
  private readonly appLock = inject(AppLockService);
  private readonly injector = inject(Injector);
  private readonly navigationContext = Symbol();
  private readonly taps = new Subject<WorkspaceNavigationIntent>();
  /** The view the latest tap opened. */
  private tappedView: WorkspaceView | null = null;

  run(): Observable<never> {
    return merge(
      // First, so a tap the runtimes below emit as they start still reaches it.
      this.openTaps(),
      this.notifications
        .run()
        .pipe(concatMap((event) => this.handleNotification(event))),
      this.push.run().pipe(concatMap((event) => this.handlePush(event))),
      this.handoff.run(),
      this.webPush.run(),
      this.refreshTokensOnBackground(),
      this.adoptTokensOnResume(),
      this.clearOpenedRooms(),
      this.clearResumedRoom(),
      this.mirrorNotificationText(),
      this.mirrorUnread(),
    );
  }

  /**
   * Give the push renderers each account's unread count: on each change, once an account has
   * caught up after a start or a resume, and as the app leaves, since a push that came while it
   * was in front left the homeserver's count. Counts older than that are never written: a push may
   * have brought a newer one. An account that must sign in again counts for nothing, as in the
   * app's own badge.
   */
  private mirrorUnread(): Observable<never> {
    const counts = computed(
      () =>
        new Map([
          ...this.matrix.softLoggedOut().map((id) => [id, 0] as const),
          ...[...this.unread.unreadByAccount()].filter(([id]) =>
            this.matrix.roomsCurrent(id),
          ),
        ]),
    );
    return merge(
      signalChanges(counts, this.injector),
      this.lifecycle.events.pipe(
        filter((event) => event.kind === 'background'),
      ),
    ).pipe(
      concatMap(() => this.handoff.writeUnread(untracked(counts))),
      ignoreElements(),
    );
  }

  /**
   * Mirror App lock's effective Notification text for the push renderers once it has loaded,
   * then on each change. A more private mode also clears delivered notifications (even if the
   * write failed), so no earlier text stays on screen; a refused write is retried. Best effort.
   */
  private mirrorNotificationText(): Observable<never> {
    return new Observable<never>(() => {
      let seen: NotificationTextMode | null = null;
      /** The last mode the store accepted (or is writing); null after a refusal. */
      let written: NotificationTextMode | null = null;
      const writes = new Subscription();
      // The store lost the mirror (emptied, then refused): the next report writes it again.
      writes.add(
        this.handoff.notificationTextLost.subscribe(() => (written = null)),
      );
      const watch = effect(
        () => {
          if (this.appLock.status() === 'unknown') return;
          const mode = this.appLock.effectiveNotificationText();
          untracked(() => {
            const morePrivate =
              seen !== null && TEXT_PRIVACY[mode] > TEXT_PRIVACY[seen];
            seen = mode;
            if (mode === written && !morePrivate) return;
            written = mode;
            writes.add(
              this.handoff
                .writeNotificationText(mode)
                .pipe(
                  catchError(() => {
                    // Not de-duplicated away: the next report writes it again.
                    if (written === mode) written = null;
                    return of(void 0);
                  }),
                  switchMap(() =>
                    morePrivate ? this.handoff.clearDelivered() : EMPTY,
                  ),
                  catchError(() => EMPTY),
                )
                .subscribe(),
            );
          });
        },
        { injector: this.injector },
      );
      return () => {
        watch.destroy();
        writes.unsubscribe();
      };
    });
  }

  /**
   * On each move to the background, refresh OAuth access tokens so the closed-app
   * renderers' copy lives a full lifetime. A refresh still running when the app leaves
   * again is not doubled; the handoff bounds each run, so a hung one never holds off the
   * next. A failure never ends the session.
   */
  private refreshTokensOnBackground(): Observable<never> {
    return this.lifecycle.events.pipe(
      filter((event) => event.kind === 'background'),
      exhaustMap(() =>
        this.handoff.refreshBeforeBackground().pipe(catchError(() => EMPTY)),
      ),
      ignoreElements(),
    );
  }

  /** On each return to the foreground, as {@link refreshTokensOnBackground} is on leaving it. */
  private adoptTokensOnResume(): Observable<never> {
    return this.lifecycle.events.pipe(
      filter((event) => event.kind === 'active'),
      exhaustMap(() =>
        this.handoff.adoptOnResume().pipe(catchError(() => EMPTY)),
      ),
      ignoreElements(),
    );
  }

  /** Clear a room's delivered notifications when it is focused, or still focused at unlock. */
  private clearOpenedRooms(): Observable<never> {
    return new Observable<never>(() => {
      let opened: string | null = null;
      const clearing = new Subscription();
      const focus = effect(
        () => {
          // Behind App lock nothing counts as opened: a room selected while locked, or
          // the one left open, clears once the person unlocks and can see it.
          const key = appLockCovers(this.appLock.status())
            ? null
            : (this.conversations.focused()?.key ?? null);
          untracked(() => {
            const id = key ? `${key.accountId}\u0000${key.roomId}` : null;
            if (id === opened) return;
            opened = id;
            if (key) {
              clearing.add(
                this.handoff.clearRoom(key.accountId, key.roomId).subscribe(),
              );
            }
          });
        },
        { injector: this.injector },
      );
      return () => {
        focus.destroy();
        clearing.unsubscribe();
      };
    });
  }

  /**
   * When the app returns to the foreground, clear the delivered notifications of the room
   * still open: while it was hidden, pushes for that room were shown natively (Android
   * hands the background to push). Best effort, like {@link clearOpenedRooms}.
   *
   * A return to the lock screen keeps them; clearOpenedRooms clears them after unlock. The
   * away timer may lock on this very event, and whether its listener runs before or after
   * this one depends on subscription order (each subscriber has its own host listener). So
   * while App lock is unlocked the decision waits until that event's dispatch is over
   * (a macrotask: a microtask could still run between two DOM listeners).
   */
  private clearResumedRoom(): Observable<never> {
    return this.lifecycle.events.pipe(
      filter((event) => event.kind === 'active'),
      mergeMap(() => {
        const status = untracked(this.appLock.status);
        if (status === 'off') return this.clearFocusedRoom();
        if (status !== 'unlocked') return EMPTY;
        return timer(0).pipe(
          switchMap(() =>
            appLockCovers(untracked(this.appLock.status))
              ? EMPTY
              : this.clearFocusedRoom(),
          ),
        );
      }),
      ignoreElements(),
      catchError(() => EMPTY),
    );
  }

  private clearFocusedRoom(): Observable<void> {
    const key = untracked(() => this.conversations.focused()?.key);
    return key ? this.handoff.clearRoom(key.accountId, key.roomId) : EMPTY;
  }

  private handlePush(event: NativePushLifetimeEvent): Observable<never> {
    if (event.kind === 'prepared') return EMPTY;
    if (event.kind === 'activated') return this.openPush(event.destination);
    this.health.report(event.fact, () =>
      this.push.recover(event.fact.context, event.fact.generation),
    );
    return EMPTY;
  }

  private handleNotification(
    event: NotificationRuntimeEvent,
  ): Observable<never> {
    if (event.kind === 'activated') return this.open(event.destination);
    if (event.kind === 'health') {
      this.health.report(event.fact, () =>
        this.notifications.recoverPresentation(
          event.fact.context,
          event.fact.generation,
        ),
      );
      return EMPTY;
    }
    this.reportIncident(event.incident);
    return EMPTY;
  }

  private open(destination: NotificationDestination): Observable<never> {
    const { eventId, ...room } = destination;
    return this.openIntent({
      kind: 'notification',
      ...(eventId === invitationEventId(room.roomId) ? room : destination),
    });
  }

  private openPush(activation: NativePushActivation): Observable<never> {
    return this.openIntent({ kind: 'notification', ...activation });
  }

  /**
   * A tap brings the app forward at once, to the lock screen if App lock covers it; the
   * destination opens once the person unlocks. It never holds up the events behind it.
   */
  private openIntent(intent: WorkspaceNavigationIntent): Observable<never> {
    return defer(() => {
      try {
        window.focus();
      } catch {
        // Browser focus may be denied; Workspace navigation is still valid.
      }
      this.taps.next(intent);
      return EMPTY;
    });
  }

  /**
   * Opens tapped destinations in order. While App lock covers the app, or the account of the
   * tap still starts, only the latest tap waits; it opens as soon as it can, unless the person
   * has opened something else by then.
   */
  private openTaps(): Observable<never> {
    return this.taps.pipe(
      switchMap((intent) =>
        this.appLock.whenUnlocked().pipe(
          switchMap(() =>
            this.whenRestored(intent).pipe(
              switchMap(() => this.whenRoomKnown(intent)),
              takeUntil(this.openedElsewhere()),
            ),
          ),
          map(() => this.invitationOr(intent)),
        ),
      ),
      concatMap((intent) =>
        this.namesAccount(intent)
          ? this.navigation.navigate(intent).pipe(
              switchMap((outcome) => {
                this.tappedView = untracked(this.navigation.view);
                return outcome.kind === 'ready'
                  ? EMPTY
                  : this.navigationIncident('notification-navigation-rejected');
              }),
              catchError(() =>
                this.navigationIncident('notification-navigation-failed'),
              ),
            )
          : this.navigationIncident('notification-navigation-rejected'),
      ),
    );
  }

  /**
   * Emits once the person opens another view, a dialog over it, or a page outside the rooms. What the start opens
   * by itself (a restored view, the first navigation) and what an earlier tap opened don't count.
   */
  private openedElsewhere(): Observable<unknown> {
    return defer(() => {
      const current = untracked(this.navigation.view);
      return merge(
        this.navigation.applicationSurfaceOpened,
        signalChanges(this.navigation.view, this.injector).pipe(
          filter(
            (view) =>
              view !== current &&
              view !== this.tappedView &&
              this.navigation.committedInApp,
          ),
        ),
        this.router.events.pipe(
          filter(
            (event) =>
              event instanceof NavigationEnd &&
              event.id > 1 &&
              !event.urlAfterRedirects.startsWith('/rooms'),
          ),
        ),
      );
    });
  }

  /**
   * Whether it is certain which account the room opens in: a live one, or the only one when the
   * push names none. A room must never open as another account.
   */
  private namesAccount(intent: WorkspaceNavigationIntent): boolean {
    if (intent.kind !== 'notification' || !intent.roomId) return true;
    return intent.accountId
      ? this.matrix.clientFor(intent.accountId) !== null
      : this.matrix.accountIds().length +
          this.accounts.restoringAccountIds().size <=
          1;
  }

  /**
   * Emits once the account of `intent` no longer restores after a start: a switch to it is
   * refused until then. One that failed to restore reports that it couldn't be opened.
   */
  private whenRestored(intent: WorkspaceNavigationIntent): Observable<unknown> {
    if (intent.kind !== 'notification' || !intent.accountId) return of(null);
    const { accountId } = intent;
    return this.when(() => !this.accounts.restoringAccountIds().has(accountId));
  }

  /**
   * After a start the cache may not hold a room the account was invited to since, so wait for the
   * first sync to tell an invitation from a room that opens.
   */
  private whenRoomKnown(
    intent: WorkspaceNavigationIntent,
  ): Observable<unknown> {
    if (intent.kind !== 'notification' || !intent.accountId || !intent.roomId)
      return of(null);
    const { accountId, roomId } = intent;
    const client = this.matrix.clientFor(accountId);
    if (!client || client.getRoom(roomId)) return of(null);
    return this.when(() => this.matrix.serverSynced(accountId)).pipe(
      timeout({ first: FIRST_SYNC_WAIT_MS, with: () => of(null) }),
    );
  }

  /** Emits once, at once if `condition` already holds, else when its signals make it hold. */
  private when(condition: () => boolean): Observable<unknown> {
    return untracked(condition)
      ? of(null)
      : signalChanges(condition, this.injector).pipe(filter(Boolean), take(1));
  }

  /** A room this account is only invited to can't be opened; its invitation is in the room list. */
  private invitationOr(
    intent: WorkspaceNavigationIntent,
  ): WorkspaceNavigationIntent {
    if (intent.kind !== 'notification' || !intent.accountId) return intent;
    const { accountId, roomId } = intent;
    const room = this.matrix.clientFor(accountId)?.getRoom(roomId);
    return room?.getMyMembership() === 'invite'
      ? { kind: 'account', accountId }
      : intent;
  }

  private navigationIncident(
    code: Extract<
      NotificationIncident['code'],
      'notification-navigation-rejected' | 'notification-navigation-failed'
    >,
  ): Observable<never> {
    this.reportIncident({
      context: this.navigationContext,
      capability: 'notifications',
      operation: 'navigation',
      code,
    });
    return EMPTY;
  }

  private reportIncident(incident: NotificationIncident): void {
    this.health.incident(incident);
    this.toast.show(
      this.transloco.translate(
        incident.operation === 'presentation-command'
          ? 'notice.notificationShowFailed'
          : 'notice.notificationOpenFailed',
      ),
      { duration: 4000, variant: 'danger' },
    );
  }
}
