import type { WorkspaceNavigationIntent } from './workspace-navigation.models';
import type { WorkspacePanel } from './workspace-surface.models';
import {
  RECENT_WORKSPACE_SCOPE,
  sameWorkspaceScope,
  type WorkspaceDestination,
  type WorkspaceOpenOptions,
  type WorkspaceView,
} from './workspace.models';

export interface ResolvedWorkspaceNavigation {
  readonly destination: WorkspaceDestination;
  readonly options: WorkspaceOpenOptions;
}

function roomScope(
  intent: Extract<WorkspaceNavigationIntent, { readonly kind: 'room' }>,
  current: WorkspaceView,
) {
  if (intent.origin === 'direct-invitation') return { kind: 'home' } as const;
  if (intent.origin === 'room-invitation') {
    return current.accountId === intent.accountId &&
      current.scope.kind !== 'space'
      ? current.scope
      : RECENT_WORKSPACE_SCOPE;
  }
  if (intent.origin === 'rail-unread') {
    // Keep the list on screen only while it shows the chat, so the row is there to select.
    // A space's list can show another Account's chat in the mixed view; as for a pick from
    // that list, Workspace keeps the space while a selected Account holds it.
    const listed = intent.listedIn?.some((scope) =>
      sameWorkspaceScope(scope, current.scope),
    );
    return listed &&
      (current.accountId === intent.accountId || current.scope.kind === 'space')
      ? current.scope
      : RECENT_WORKSPACE_SCOPE;
  }
  if (intent.scope) return intent.scope;
  // A row picked from the list on screen is in that list, so even a space stays,
  // also for another Account's row in the mixed view: that Account may keep a space any
  // selected Account holds, and Workspace repairs one none of them holds to Recent.
  // Opened from anywhere else, a space may not hold the Room, so Recent lists it instead.
  return current.scope.kind !== 'space' || intent.origin === 'room-list'
    ? current.scope
    : RECENT_WORKSPACE_SCOPE;
}

/** What browser history holds under the current entry, as far as Workspace knows. */
export interface WorkspaceHistoryContext {
  /** The current entry is a Conversation pushed straight over its list (see `overList`). */
  readonly listBelow: boolean;
  /** List and Conversation are separate pages (below `md`), not one split view. */
  readonly compact: boolean;
}

/** Resolve one Room-shell intent into the package-private transition protocol. */
export function resolveWorkspaceNavigation(
  intent: WorkspaceNavigationIntent,
  current: WorkspaceView,
  history: WorkspaceHistoryContext = { listBelow: false, compact: false },
): ResolvedWorkspaceNavigation | null {
  switch (intent.kind) {
    case 'account':
      return {
        destination: {
          accountId: intent.accountId,
          scope: { kind: 'home' },
          roomId: null,
          pane: 'list',
          panel: null,
        },
        options:
          intent.origin === 'search-preparation'
            ? { source: 'repair', history: 'replace' }
            : { source: 'user', history: 'push' },
      };
    case 'scope':
      return {
        destination: {
          accountId: intent.accountId,
          scope: intent.scope,
          roomId:
            current.accountId === intent.accountId ? current.roomId : null,
          pane: current.accountId === intent.accountId ? current.pane : 'list',
          panel: current.accountId === intent.accountId ? current.panel : null,
        },
        // The inbox is a view over the list, not a place to return to.
        options: {
          source: 'user',
          history: intent.scope.kind === 'inbox' ? 'replace' : 'push',
        },
      };
    case 'room':
      return {
        destination: {
          accountId: intent.accountId,
          scope: roomScope(intent, current),
          roomId: intent.roomId,
          pane: 'conversation',
          // Choosing the open Room again keeps its panel, so it stays a no-op. The wide
          // layout's roster is a column the person keeps open, so it follows them to the
          // Account's next Room; on a phone it is a page over the Room, and the Room opened
          // is what they asked to see. So is the message a Room is opened at.
          panel:
            !(history.compact && intent.eventId) &&
            current.accountId === intent.accountId &&
            (current.roomId === intent.roomId ||
              (!history.compact && current.panel?.kind === 'members'))
              ? current.panel
              : null,
        },
        options: {
          source: intent.origin === 'room-hop' ? 'hop' : 'user',
          history: 'push',
          // Opened from this account's compact list page: Back can pop back to it.
          // Split view has no list page to return to; there Back leaves the Room.
          ...(history.compact &&
          current.pane === 'list' &&
          current.accountId === intent.accountId
            ? { overList: true }
            : {}),
        },
      };
    case 'conversation':
      return resolveWorkspaceNavigation(
        {
          kind: 'room',
          accountId: intent.accountId,
          roomId: intent.roomId,
          origin: 'global-search',
        },
        current,
        history,
      );
    case 'space':
      return resolveWorkspaceNavigation(
        {
          kind: 'scope',
          accountId: intent.accountId,
          scope: { kind: 'space', spaceId: intent.spaceId },
        },
        current,
      );
    case 'notification': {
      const accountId = intent.accountId ?? current.accountId;
      if (!accountId) return null;
      const onPhone = !!intent.roomId && history.compact;
      return {
        destination: {
          accountId,
          scope: RECENT_WORKSPACE_SCOPE,
          roomId: intent.roomId ?? null,
          pane: intent.roomId ? 'conversation' : 'list',
          panel: null,
        },
        // On a phone a chat opened from a notification sits on the list, as one tapped
        // there does, so Back pops to it and the iOS history swipe stays on. Over this
        // account's chat already on the list (no panel open) it takes that chat's place;
        // over any other entry, that entry becomes the list.
        options: {
          source: 'user',
          history:
            onPhone &&
            current.pane === 'conversation' &&
            current.panel === null &&
            current.accountId === accountId &&
            history.listBelow
              ? 'replace'
              : 'push',
          ...(onPhone ? { overList: true } : {}),
        },
      };
    }
    case 'restoration':
      return {
        destination: {
          accountId: intent.accountId,
          scope: intent.scope,
          roomId: intent.roomId,
          pane: intent.pane,
          panel: intent.panel ?? null,
        },
        options: {
          source: intent.canonical ? 'restore' : 'repair',
          history: 'replace',
        },
      };
    case 'person':
    case 'invitation':
    case 'history':
      return null;
    case 'list': {
      if (!current.accountId) return null;
      const roomRemoved = intent.origin === 'room-removed';
      return {
        destination: {
          accountId: current.accountId,
          scope: current.scope,
          roomId: roomRemoved ? null : current.roomId,
          pane: 'list',
          panel: null,
        },
        options: {
          source: roomRemoved
            ? 'repair'
            : intent.origin === 'workspace-back'
              ? 'back'
              : 'user',
          // Pop a Conversation opened over its list, so the entry below is the list Back
          // returns to and WebKit's swipe agrees. Otherwise replace it: a pushed list entry
          // would leave the Conversation one swipe back.
          history:
            !roomRemoved && history.listBelow && current.pane === 'conversation'
              ? 'back'
              : 'replace',
        },
      };
    }
  }
}

/**
 * Open, switch or close (`null`) the open Room's one panel. Opening pushes, switching
 * replaces, except a panel opened over the roster or a thread opened from the threads list,
 * which push so Back returns to them. Closing pops a panel entry that sits on its Room, and
 * asking for the roster that lies below pops back to it; otherwise the entry is replaced.
 */
export function resolveWorkspacePanel(
  panel: WorkspacePanel | null,
  current: WorkspaceView,
  history: { readonly panelBelow: boolean; readonly membersBelow: boolean },
): ResolvedWorkspaceNavigation | null {
  if (!current.accountId || !current.roomId) return null;
  if (panel === null && current.panel === null) return null;
  const opensOver =
    panel !== null &&
    (current.panel === null ||
      (current.panel.kind === 'members' && panel.kind !== 'members') ||
      (current.panel.kind === 'threads' && panel.kind === 'thread'));
  const backToMembers =
    panel?.kind === 'members' &&
    current.panel?.kind !== 'members' &&
    history.membersBelow;
  return {
    destination: {
      accountId: current.accountId,
      scope: current.scope,
      roomId: current.roomId,
      pane: 'conversation',
      panel,
    },
    options: {
      source: 'user',
      history: opensOver
        ? 'push'
        : (panel === null && history.panelBelow) || backToMembers
          ? 'back'
          : 'replace',
      withinRoom: true,
    },
  };
}
