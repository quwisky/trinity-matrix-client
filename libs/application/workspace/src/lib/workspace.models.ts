import type {
  WorkspaceNavigationScope,
  WorkspaceView,
} from './workspace-navigation.models';
import {
  sameWorkspacePanel,
  type WorkspacePanel,
} from './workspace-surface.models';

export type {
  WorkspaceEventTarget,
  WorkspacePlacement,
  WorkspaceView,
} from './workspace-navigation.models';

export type WorkspaceScope = WorkspaceNavigationScope;

export interface WorkspaceDestination {
  readonly accountId: string;
  readonly scope: WorkspaceScope;
  readonly roomId: string | null;
  readonly pane: 'list' | 'conversation';
  /** The open Room panel; always null on a list destination. */
  readonly panel: WorkspacePanel | null;
}

export type WorkspaceNavigationSource =
  'user' | 'hop' | 'back' | 'restore' | 'repair';

export interface WorkspaceOpenOptions {
  readonly source: WorkspaceNavigationSource;
  /**
   * `back` pops the current history entry instead of writing one: Back from a compact
   * Conversation whose entry sits directly on the list it was opened from.
   */
  readonly history: 'push' | 'replace' | 'back';
  /**
   * A Conversation pushed straight over the list. The list entry below is rewritten to the
   * list view Back returns to, and the new entry is marked so Back can pop it.
   */
  readonly overList?: boolean;
  /** Present when a semantic command also owns the canonical event-anchor projection. */
  readonly eventId?: string | null;
  /** Re-attach projections when the semantic state survived outside the Workspace route. */
  readonly force?: boolean;
  /**
   * A panel change inside the open Room: its entry keeps the Room's list mark, and a pushed
   * one is marked as sitting on that Room so closing it can pop.
   */
  readonly withinRoom?: boolean;
}

export type WorkspaceOpenFailure =
  'account-transition-failed' | 'navigation-rejected';

export type WorkspaceOpenOutcome =
  | {
      readonly kind: 'ready';
      readonly view: WorkspaceView;
      readonly repaired: boolean;
    }
  | {
      readonly kind: 'failed';
      readonly destination: WorkspaceDestination;
      readonly failure: WorkspaceOpenFailure;
    }
  | {
      readonly kind: 'transition-in-progress';
      readonly destination: WorkspaceDestination;
    };

export const RECENT_WORKSPACE_SCOPE: WorkspaceScope = Object.freeze({
  kind: 'recent',
});

export function workspaceViewOf(
  destination: WorkspaceDestination,
): WorkspaceView {
  return Object.freeze({
    ...destination,
    scope: Object.freeze({ ...destination.scope }),
  });
}

export function sameWorkspaceDestination(
  left: WorkspaceView,
  right: WorkspaceView,
): boolean {
  return (
    sameWorkspacePlace(left, right) &&
    sameWorkspacePanel(left.panel, right.panel)
  );
}

/** The same Account, scope, Room and pane, whatever panel is open. */
export function sameWorkspacePlace(
  left: WorkspaceView,
  right: WorkspaceView,
): boolean {
  return (
    left.accountId === right.accountId &&
    left.roomId === right.roomId &&
    left.pane === right.pane &&
    sameWorkspaceScope(left.scope, right.scope)
  );
}

/** A Room is open and stays the open one, whatever scope, pane or panel surrounds it. */
export function sameOpenRoom(
  left: WorkspaceView,
  right: WorkspaceView,
): boolean {
  return (
    left.roomId !== null &&
    left.roomId === right.roomId &&
    left.accountId === right.accountId
  );
}

export function sameWorkspaceScope(
  left: WorkspaceScope,
  right: WorkspaceScope,
): boolean {
  return (
    left.kind === right.kind &&
    (left.kind !== 'space' ||
      (right.kind === 'space' && left.spaceId === right.spaceId))
  );
}
