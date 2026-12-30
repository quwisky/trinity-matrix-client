import { Injectable } from '@angular/core';
import type {
  AdminDevice,
  AdminRoom,
  AdminUser,
} from '@trinity/data-access/server-admin';
import { Subject } from 'rxjs';

/** What the server accepted about a user or a room. */
export interface AcceptedChange {
  readonly user?: Partial<AdminUser>;
  /** Which of the user's devices it signed out. */
  readonly isSignedOut?: (device: AdminDevice) => boolean;
  readonly room?: Partial<AdminRoom>;
}

/**
 * Changes answered once their page was left, for the page that shows the same user or room by
 * then. A subject rather than state, so it can outlive every page.
 */
@Injectable({ providedIn: 'root' })
export class LeftChanges {
  readonly made$ = new Subject<{
    /** The account that made it, whose server alone it is about. */
    readonly accountId: string;
    /** The user's or the room's. */
    readonly id: string;
    /** Null when only the server can tell what came of it. */
    readonly change: AcceptedChange | null;
  }>();
}
