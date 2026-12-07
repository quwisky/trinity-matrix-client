import { inject, signal } from '@angular/core';
import type { MatrixClient, Room } from 'matrix-js-sdk';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { TYPING_REFRESH_MS, TYPING_TIMEOUT_MS } from '@trinity/util/matrix';

/**
 * Which composer a typing report came from. `m.typing` is one flag per room, so the stop
 * is sent only when every surface has gone quiet.
 */
export type TypingOwner = 'room' | 'thread';

/** The open room and its client, as the timeline's `openContext()` gives them. */
interface TypingContext {
  readonly client: MatrixClient;
  readonly room: Room;
}

/** What {@link TimelineTyping} reads from the timeline that owns it. */
export interface TimelineTypingHost {
  /** The open room and its client while the Conversation is shown, else null. */
  readonly openContext: () => TypingContext | null;
  /** The client the room was opened on. */
  readonly client: () => MatrixClient | null;
  /** The open room, shown or not. */
  readonly room: () => Room | null;
}

/**
 * Typing in one open timeline: the local user's `m.typing` flag across its composers, and
 * the names of the others typing. The room-list counterpart is `RoomTyping`.
 */
export class TimelineTyping {
  private readonly matrix = inject(MatrixClientService);

  // Display names of the *other* members typing in the open room, from `m.typing`
  // (RoomMemberEvent.Typing); drives the "X is typing" row.
  private readonly _typingNames = signal<string[]>([]);
  readonly typingNames = this._typingNames.asReadonly();

  // Time (ms) of the last `sendTyping(true)`, so the flag is refreshed at most every
  // {@link TYPING_REFRESH_MS} rather than per keystroke; 0 means not marked as typing.
  private typingSentAt = 0;

  /**
   * Which composers currently hold text. `m.typing` is one flag per room, fed by both the
   * timeline composer and the thread panel's; with a single flag, sending in the thread
   * cleared typing while the main composer still held a draft. The stop goes out when the
   * LAST owner goes quiet.
   */
  private readonly typingOwners = new Set<TypingOwner>();

  constructor(private readonly host: TimelineTypingHost) {}

  /** Empty the typing names when the room closes. */
  clearNames(): void {
    this._typingNames.set([]);
  }

  /**
   * Broadcast whether the local user is typing in the open room; fire-and-forget. Starts
   * are throttled to one `sendTyping(true)` per {@link TYPING_REFRESH_MS}; the server keeps
   * the flag alive for {@link TYPING_TIMEOUT_MS}, so it never lapses mid-compose. A no-op
   * when no room is open.
   */
  setTyping(typing: boolean, owner: TypingOwner = 'room'): void {
    const ctx = this.host.openContext();
    if (!ctx) {
      return;
    }
    if (typing) {
      this.typingOwners.add(owner);
    } else {
      this.typingOwners.delete(owner);
      if (this.typingOwners.size) {
        // Another composer still holds a draft: sending the stop would mark us not typing
        // while its text sits there, and nothing re-announces until the next keystroke
        // (unbounded, not TYPING_TIMEOUT_MS).
        return;
      }
    }

    const now = Date.now();
    if (typing) {
      if (this.typingSentAt && now - this.typingSentAt < TYPING_REFRESH_MS) {
        return; // already marked typing and refreshed recently — nothing to do
      }
      this.typingSentAt = now;
      void ctx.client.sendTyping(ctx.room.roomId, true, TYPING_TIMEOUT_MS);
    } else {
      if (!this.typingSentAt) {
        return; // we weren't marked as typing — nothing to clear
      }
      this.typingSentAt = 0;
      void ctx.client.sendTyping(ctx.room.roomId, false, 0);
    }
  }

  /**
   * The typing-stop {@link TimelineService.close} sends, bound to
   * {@link TimelineTypingHost.client} rather than the active one. Local ownership is always cleared; the network stop is conditional because
   * the final account may already be signed out by the time the deferred close runs.
   */
  stopTypingOnConnectedClient(): void {
    const client = this.host.client();
    const room = this.host.room();
    const hadSentTyping = this.typingSentAt !== 0;
    this.typingSentAt = 0;
    this.typingOwners.clear();
    // `isInitialized` is not redundant: the host's client is cleared only by close(), so
    // after a sign-out it still holds a stopped, logged-out client and we would PUT typing
    // on a revoked token. An account SWITCH leaves it true, so the account pinning holds.
    if (!client || !room || !hadSentTyping || !this.matrix.isInitialized) {
      return;
    }
    // Caught, unlike the composer's `setTyping`: this runs during teardown, where the room
    // may be one the account has left and no surface remains to report on.
    void client.sendTyping(room.roomId, false, 0).catch(() => undefined);
  }

  /** Re-read the open room's typing set into `typingNames`, excluding the local user. */
  refreshTyping(): void {
    const ctx = this.host.openContext();
    if (!ctx) {
      this.publishTypingNames([]);
      return;
    }
    this.setTypingNames(
      ctx,
      ctx.room
        .getMembers()
        .filter((member) => member.typing)
        .map((member) => member.userId),
    );
  }

  /** Names of the typing users who are loaded members, excluding the local user. */
  setTypingNames(ctx: TypingContext, userIds: readonly string[]): void {
    const selfId = ctx.client.getUserId();
    const names: string[] = [];
    for (const id of userIds) {
      const name = id === selfId ? undefined : ctx.room.getMember(id)?.name;
      if (name !== undefined) {
        names.push(name);
      }
    }
    this.publishTypingNames(names);
  }

  /** Publish only a changed list, so an unchanged typing event wakes no consumer. */
  private publishTypingNames(names: string[]): void {
    const current = this._typingNames();
    if (
      names.length !== current.length ||
      names.some((name, i) => name !== current[i])
    ) {
      this._typingNames.set(names);
    }
  }
}
