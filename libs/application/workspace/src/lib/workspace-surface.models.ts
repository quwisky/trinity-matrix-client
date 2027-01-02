/** Semantic application surfaces coordinated above product capabilities. */
export type WorkspaceApplicationSurface =
  | {
      readonly kind: 'settings';
      readonly section: string | null;
      /** A part of the section to open at; presentation only, not part of the identity. */
      readonly part?: string | null;
    }
  | {
      readonly kind: 'trust';
      readonly flow: 'setup' | 'unlock' | 'verify';
    }
  | {
      /** System status, open at a section; the app root presents it, never the router. */
      readonly kind: 'system-status';
      readonly section: string;
    }
  | {
      /** The phone account sheet on its Accounts in view page; the user panel presents it. */
      readonly kind: 'account-menu';
    }
  | {
      readonly kind: 'server-admin';
      readonly section: string | null;
      /** The acting account; presentation only, not part of the identity. */
      readonly accountId?: string;
    };

/** The history.state key every entry of the server administration area keeps. */
export const SERVER_ADMIN_HISTORY = 'trnServerAdmin';

/** Where one entry of the server administration area stands in browser history. */
export interface ServerAdminHistory {
  /** Area entries beneath this one. */
  readonly depth: number;
  /** Reached by link, so nothing of ours lies beneath. */
  readonly cold: boolean;
  /** The area path of the entry beneath, without `/admin`; absent when that is not known. */
  readonly beneath?: string;
}

/** What an entry's history.state says of the area; one without a record was opened by a link. */
export function serverAdminHistoryOf(state: unknown): ServerAdminHistory {
  const record = (
    state as { readonly [SERVER_ADMIN_HISTORY]?: ServerAdminHistory } | null
  )?.[SERVER_ADMIN_HISTORY];
  return record ?? { depth: 0, cold: true };
}

/**
 * The history.state key of an entry that a compact Settings sheet added for a section. Its value
 * has a `depth`: how many such entries lie from there down to the page beneath the sheet.
 */
export const SETTINGS_SHEET_HISTORY = 'trinitySettingsSection';

/** Compare semantic application identities without leaking presentation details. */
export function sameWorkspaceApplicationSurface(
  left: WorkspaceApplicationSurface,
  right: WorkspaceApplicationSurface,
): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'trust' && right.kind === 'trust') {
    return left.flow === right.flow;
  }
  if (left.kind === 'settings' && right.kind === 'settings') {
    return left.section === right.section;
  }
  if (left.kind === 'system-status' && right.kind === 'system-status') {
    return left.section === right.section;
  }
  if (left.kind === 'server-admin' && right.kind === 'server-admin') {
    return left.section === right.section;
  }
  return left.kind === 'account-menu';
}

/** Presentation-neutral context carried with an application-surface intent. */
export interface WorkspaceApplicationSurfaceContext {
  /** Semantic return destination for a routed trust flow. */
  readonly returnTo?: WorkspaceApplicationSurface;
  /** Optional Room whose image packs Settings should edit. */
  readonly sourceRoomId?: string;
  /** A nested application surface must remain modal over its semantic owner. */
  readonly placement?: 'auto' | 'nested';
  /** The lazy presenter drops a result whose requesting owner no longer exists. */
  readonly ownerActive?: () => boolean;
  /** Logical focus owner restored after a modal presentation ends or fails. */
  readonly restoreFocus?: () => void;
  /** Enter unlock with the destructive recovery reset already offered. */
  readonly offerReset?: boolean;
  /**
   * The Account on screen where the user asked for a trust flow. The flow is presented
   * later (a lazy dialog, a route) and refuses once another Account is on screen.
   */
  readonly accountId?: string;
  /** The device to verify, chosen where the flow was asked for. */
  readonly deviceId?: string;
}

/** One request to present a typed application surface. */
export interface WorkspaceApplicationSurfaceRequest {
  readonly surface: WorkspaceApplicationSurface;
  readonly context?: WorkspaceApplicationSurfaceContext;
}

export type WorkspaceApplicationSurfaceOutcome =
  | {
      readonly kind: 'presented';
      readonly surface: WorkspaceApplicationSurface;
    }
  | {
      readonly kind: 'unavailable';
      readonly surface: WorkspaceApplicationSurface;
    };

/** Semantic surfaces nested inside one exact Room destination. */
export type WorkspaceRoomSurface =
  | {
      readonly kind: 'settings';
      readonly accountId: string;
      readonly roomId: string;
    }
  | { readonly kind: 'members' }
  | { readonly kind: 'threads' }
  | {
      readonly kind: 'thread';
      readonly rootEventId: string;
      /** A message to scroll to; presentation only, not part of the identity. */
      readonly revealEventId?: string;
    }
  | { readonly kind: 'pinned' }
  | { readonly kind: 'media' }
  | { readonly kind: 'search' };

/** The compact master-detail Conversation, below Room surfaces in the Back order. */
export interface WorkspaceConversationSurface {
  readonly kind: 'conversation';
  readonly accountId: string;
  readonly roomId: string;
}

/** One semantic surface and its fixed position in the Workspace Back policy. */
export type WorkspaceSurface =
  | {
      readonly layer: 'application';
      readonly surface: WorkspaceApplicationSurface;
    }
  | {
      readonly layer: 'room';
      readonly surface: WorkspaceRoomSurface;
    }
  | {
      readonly layer: 'conversation';
      readonly surface: WorkspaceConversationSurface;
    };

/** A surface either closed or deliberately retained the Back press. */
export type WorkspaceDismissResult = 'dismissed' | 'blocked';

/** Typed result of offering one Back intent to Workspace. */
export type WorkspaceBackOutcome =
  | {
      readonly kind: WorkspaceDismissResult;
      readonly surface: WorkspaceSurface;
    }
  | { readonly kind: 'unhandled' };

/** A panel open beside or over one Room, described by the Workspace destination. */
export type WorkspacePanel =
  | { readonly kind: 'members' | 'threads' | 'pinned' | 'media' | 'search' }
  | { readonly kind: 'thread'; readonly root: string };

export function sameWorkspacePanel(
  left: WorkspacePanel | null,
  right: WorkspacePanel | null,
): boolean {
  if (left === null || right === null) return left === right;
  if (left.kind !== right.kind) return false;
  return (
    left.kind !== 'thread' ||
    (right.kind === 'thread' && left.root === right.root)
  );
}

/** Whether a Room surface is the panel a Workspace destination names. */
export function isWorkspacePanelSurface(
  surface: WorkspaceRoomSurface,
  panel: WorkspacePanel | null,
): boolean {
  if (panel === null || surface.kind !== panel.kind) return false;
  return (
    surface.kind !== 'thread' ||
    (panel.kind === 'thread' && surface.rootEventId === panel.root)
  );
}
