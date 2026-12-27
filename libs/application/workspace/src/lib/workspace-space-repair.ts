import {
  Injectable,
  Injector,
  type Signal,
  computed,
  inject,
} from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { SpacesService } from '@trinity/data-access/room-library';
import {
  EMPTY,
  type Observable,
  catchError,
  concatMap,
  defer,
  distinctUntilChanged,
  filter,
  ignoreElements,
} from 'rxjs';
import type { WorkspaceView } from './workspace-navigation.models';
import { WorkspaceAvailability } from './workspace-availability';
import { WorkspaceLocationAdapter } from './workspace-location.adapter';
import { WorkspaceTransitionWorkflow } from './workspace-transition.workflow';

/**
 * Package-internal: which committed views need their Account, their Space, or the Inbox once
 * switched off, repaired to Recent.
 *
 * A view qualifies once its Account is no longer the active one without a switch, as after its
 * removal, or once its Space is unavailable: the Account has synced without it, or it
 * disappeared (removed, left elsewhere, or its holder unticked in the mixed view).
 * Nothing qualifies while a transition owns the view, while any Router navigation is in
 * flight, while this app's own leave of the Space is in flight (that flow navigates itself),
 * while the view's Account restarts, or while no Account is active.
 */
@Injectable({ providedIn: 'root' })
export class WorkspaceSpaceRepair {
  private readonly accounts = inject(AccountRuntimeService);
  private readonly workflow = inject(WorkspaceTransitionWorkflow);
  private readonly location = inject(WorkspaceLocationAdapter);
  private readonly availability = inject(WorkspaceAvailability);
  private readonly spaces = inject(SpacesService);
  private readonly injector = inject(Injector);

  /**
   * Each committed view whose Account or Space has become unavailable, once per view: a view whose
   * repair was rejected is not offered again, even if its Space comes back and goes again
   * before another view commits. The caller still checks the view is current before acting.
   */
  unavailableViews(view: Signal<WorkspaceView>): Observable<WorkspaceView> {
    const unavailable = computed(() => {
      const current = view();
      const scope = current.scope;
      if (!current.accountId) return null;
      // A transition owns the view; a Router navigation in flight may be the person
      // leaving for another page, which a repair would cancel. Check again once it settles.
      if (this.workflow.busy() || this.location.navigating()) return null;
      if (this.accountReplaced(current.accountId)) return current;
      if (current.accountId !== this.accounts.activeAccountId()) return null;
      if (scope.kind === 'inbox') {
        return this.availability.inboxShown() ? null : current;
      }
      if (scope.kind !== 'space') return null;
      if (this.spaces.isLeaving(current.accountId, scope.spaceId)) {
        return null;
      }
      return this.availability.space(current.accountId, scope.spaceId) ===
        'unavailable'
        ? current
        : null;
    });
    return toObservable(unavailable, { injector: this.injector }).pipe(
      filter((current): current is WorkspaceView => current !== null),
      distinctUntilChanged(),
    );
  }

  /**
   * Whether another Account is active now. One that restarts may come back, so it is not
   * replaced until its restart ends.
   */
  accountReplaced(accountId: string): boolean {
    const active = this.accounts.activeAccountId();
    return (
      active !== null &&
      active !== accountId &&
      !this.accounts.restoringAccountIds().has(accountId)
    );
  }

  /**
   * Repair each such view with `repair`, one at a time. A failed repair leaves the view as
   * it is, and the watch outlives it.
   */
  run(
    view: Signal<WorkspaceView>,
    repair: (view: WorkspaceView) => Observable<unknown>,
  ): Observable<never> {
    return this.unavailableViews(view).pipe(
      concatMap((current) =>
        defer(() => repair(current)).pipe(catchError(() => EMPTY)),
      ),
      ignoreElements(),
    );
  }
}
