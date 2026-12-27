import { Injectable, inject, untracked } from '@angular/core';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { RoomMembersService } from '@trinity/data-access/room-administration';
import { RoomLibraryService } from '@trinity/data-access/room-library';
import { TrustUsersService, type UserTrust } from '@trinity/data-access/trust';

/**
 * A room member whose identity changed, or whose verification the Account's own reset ended,
 * and who still needs a response.
 */
export interface IdentityChange {
  /** The Account whose view this is; the change is answered only as it. */
  readonly accountId: string;
  readonly userId: string;
  readonly name: string;
  readonly initial: string;
  readonly avatarMxc: string | null;
  readonly trust: Exclude<UserTrust, 'verified' | 'unverified'>;
}

/**
 * Who in an encrypted room changed identity: joined and invited members (those its messages are
 * encrypted to), never yourself. Trust is the active Account's view, so another Account's room
 * lists nobody. A synchronous read for `computed()`; it follows members and trust live.
 */
@Injectable({ providedIn: 'root' })
export class RoomIdentityChangesService {
  private readonly workspace = inject(WorkspaceNavigationService);
  private readonly rooms = inject(RoomLibraryService);
  private readonly members = inject(RoomMembersService);
  private readonly trustUsers = inject(TrustUsersService);

  /**
   * Whether the Account's own identity was replaced since this device verified it, which stops
   * messages in every encrypted room until this device is verified again.
   */
  ownChanged(
    key: { readonly accountId: string; readonly roomId: string } | null,
  ): boolean {
    if (!key || key.accountId !== this.workspace.activeAccountId())
      return false;
    if (!this.rooms.rooms().find((r) => r.id === key.roomId)?.encrypted) {
      return false;
    }
    return (
      untracked(() => this.trustUsers.userTrust(key.accountId))() ===
      'verified-identity-changed'
    );
  }

  changes(
    key: { readonly accountId: string; readonly roomId: string } | null,
  ): readonly IdentityChange[] {
    if (!key || key.accountId !== this.workspace.activeAccountId()) return [];
    const room = this.rooms.rooms().find((r) => r.id === key.roomId);
    if (!room?.encrypted) return [];
    // shortcut: reads every member's trust once on open (cached and event-driven after), as
    // Element does; batch or cap it if very large rooms open slowly.
    // shortcut: counts invited members where the room's history starts at joining, so the notice
    // can come before they join; read the room's history visibility if that confuses people.
    const people = [
      ...this.members.membersFor(key.roomId)(),
      ...this.members.invitedFor(key.roomId)(),
    ];
    return people.flatMap((member) => {
      if (member.userId === key.accountId) return [];
      // untracked: the service may settle its signal synchronously, which a computed forbids.
      const trust = untracked(() => this.trustUsers.userTrust(member.userId))();
      return trust === 'identity-changed' ||
        trust === 'verified-identity-changed' ||
        trust === 'needs-reverification'
        ? [
            {
              accountId: key.accountId,
              userId: member.userId,
              name: member.roomDisplayName,
              initial: member.roomInitial,
              avatarMxc: member.roomAvatarMxc,
              trust,
            },
          ]
        : [];
    });
  }
}
