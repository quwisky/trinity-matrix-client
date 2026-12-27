import {
  Direction,
  EventType,
  MatrixEvent,
  type IContent,
  type Room,
} from 'matrix-js-sdk';
import { validReplacement } from './replacement';

/** The crypto-store half of the SDK's own "encrypt this send?" test. */
interface RoomEncryptionProbe {
  isEncryptionEnabledInRoom(roomId: string): Promise<boolean>;
}

/**
 * The SDK's crypto backend (`RustCrypto`) takes `m.room.encryption` through this method, which
 * only its sync loop calls and the exported `CryptoApi` type leaves out.
 */
interface RoomEncryptionSink extends RoomEncryptionProbe {
  onCryptoEvent(room: Room, event: MatrixEvent): Promise<void>;
}

/**
 * Configure `crypto` for a room's `m.room.encryption` `content` as sync would, so this device
 * encrypts there even when sync never delivers the event (Tuwunel's `state_after` race), then
 * read the crypto store back. Resolves whether the room is now recorded as encrypted; rejects
 * when the backend lacks the method or refuses the content.
 */
export async function applyRoomEncryption(
  crypto: unknown,
  room: Room,
  content: IContent,
): Promise<boolean> {
  const sink = crypto as Partial<RoomEncryptionSink> | null | undefined;
  if (
    typeof sink?.onCryptoEvent !== 'function' ||
    typeof sink.isEncryptionEnabledInRoom !== 'function'
  ) {
    throw new Error('The crypto backend cannot apply room encryption.');
  }
  await sink.onCryptoEvent(
    room,
    new MatrixEvent({
      type: EventType.RoomEncryption,
      state_key: '',
      room_id: room.roomId,
      content,
    }),
  );
  return sink.isEncryptionEnabledInRoom(room.roomId);
}

/**
 * Whether a room counts as encrypted, by the rule matrix-js-sdk uses when it sends: the
 * room's `m.room.encryption` state says so, or the crypto store has it recorded as
 * encrypted. This covers a room whose state lacks the encryption event (a homeserver that
 * leaves it out after a cache clear, say), so its encryption marks and previews match the
 * client's own encrypted sends.
 *
 * The store's answer is async: {@link refresh} fetches it once per room and caches it for
 * {@link isEncrypted}. Callers re-project when `refresh` resolves true.
 */
export class RoomEncryptionFlags {
  private readonly stored = new Map<string, boolean>();
  private readonly pending = new Set<string>();

  isEncrypted(room: Pick<Room, 'roomId' | 'hasEncryptionStateEvent'>): boolean {
    return (
      room.hasEncryptionStateEvent() || this.stored.get(room.roomId) === true
    );
  }

  /** Whether the crypto store has answered for this room (see {@link refresh}). */
  answered(roomId: string): boolean {
    return this.stored.has(roomId);
  }

  /**
   * Ask the crypto store about a room, once. Resolves true when that answer is "encrypted",
   * so only the call that fetched it reports it. A missing store or a failed read caches
   * nothing, and a later call asks again.
   */
  async refresh(
    crypto: RoomEncryptionProbe | null | undefined,
    roomId: string,
  ): Promise<boolean> {
    if (!crypto || this.stored.has(roomId) || this.pending.has(roomId)) {
      return false;
    }
    this.pending.add(roomId);
    try {
      const encrypted = await crypto.isEncryptionEnabledInRoom(roomId);
      this.stored.set(roomId, encrypted);
      return encrypted;
    } catch {
      return false;
    } finally {
      this.pending.delete(roomId);
    }
  }

  /**
   * {@link refresh} every room so a caller re-projects once for the batch. Resolves with how
   * many rooms answered when every probe has settled or `capMs` has passed, whichever comes
   * first, so a hung probe cannot hold back the others. A probe that answers after the cap
   * calls `onLate`. A failing read leaves its room unanswered and blocks nothing.
   */
  async refreshAll(
    crypto: RoomEncryptionProbe | null | undefined,
    roomIds: Iterable<string>,
    onLate?: () => void,
    capMs = 1500,
  ): Promise<number> {
    const ids = [...roomIds];
    let capped = false;
    const settled = Promise.all(
      ids.map((id) =>
        this.refresh(crypto, id).then(() => {
          if (capped && this.stored.has(id)) onLate?.();
        }),
      ),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        capped = true;
        resolve();
      }, capMs);
    });
    await Promise.race([settled, cap]);
    clearTimeout(timer);
    return ids.filter((id) => this.stored.has(id)).length;
  }
}

/**
 * The event whose encryption vouches for the text `event` shows: its valid latest edit when
 * it has one, else itself. An edit supplies that text, and the SDK applies it without
 * checking that it was encrypted.
 */
export function shieldSubject(event: MatrixEvent): MatrixEvent {
  return validReplacement(event) ?? event;
}

/**
 * Whether the text `event` shows (that of `subject`) arrived unencrypted. In an encrypted
 * room that text may come from any server taking part in the room, not from the member it
 * names. Local echoes and redactions never count. A state event does: a server can send a
 * message's type and text as one, and a caller that expects state has to leave it out itself.
 */
export function arrivedInClear(
  event: MatrixEvent,
  subject: MatrixEvent = shieldSubject(event),
): boolean {
  const settled = (e: MatrixEvent): boolean => !e.status && !e.isRedacted();
  return settled(event) && settled(subject) && !subject.isEncrypted();
}

/** How text that arrived unencrypted in an encrypted room is marked; see {@link unencryptedMarkFor}. */
export type UnencryptedMark = 'unencrypted' | 'unencrypted-history';

/**
 * The loaded messages that came before the room turned encryption on, and when it did. Null
 * unless the first `m.room.encryption` event is loaded: a later one, as a new setting sends,
 * says nothing about the messages before it.
 */
function historyBeforeEncryption(
  room: Room,
): { ids: ReadonlySet<string>; until: number } | null {
  let timeline = room.getLiveTimeline();
  for (
    let older = timeline.getNeighbouringTimeline(Direction.Backward);
    older;
    older = older.getNeighbouringTimeline(Direction.Backward)
  ) {
    timeline = older;
  }
  const ids = new Set<string>();
  for (
    let next: typeof timeline | null = timeline;
    next;
    next = next.getNeighbouringTimeline(Direction.Forward)
  ) {
    for (const event of next.getEvents()) {
      if (
        event.getType() === EventType.RoomEncryption &&
        event.getStateKey() === ''
      ) {
        const { prev_content, replaces_state } = event.getUnsigned();
        return prev_content || replaces_state
          ? null
          : { ids, until: event.getTs() };
      }
      const id = event.getId();
      if (id) ids.add(id);
    }
  }
  return null;
}

/**
 * A lookup that marks each message whose text arrived in the clear in an encrypted room,
 * and returns null for everything else (encrypted messages keep their crypto-derived
 * shield). Local echoes and redactions are never marked; state events are, like any other
 * (see {@link arrivedInClear}). Needs no crypto call, so it is synchronous; build it once per projection pass.
 *
 * Every such message is marked. Its place only picks the tone: one loaded ahead of the event
 * that turned encryption on, and dated before it, gets the quieter `'unencrypted-history'`.
 * Everything else gets `'unencrypted'`. The date alone is not enough, since the sending server
 * writes it. So a message shown without its place gets `'unencrypted'` too: a thread reply, and
 * whatever the timeline has not loaded among pins, search results, a searched history, a
 * message opened in its context and an export.
 *
 * The lookup judges the text of the event's latest edit unless given the `subject` whose
 * text is shown, such as one version in an edit history.
 */
export function unencryptedMarkFor(
  room: Room,
  roomEncrypted: boolean,
): (event: MatrixEvent, subject?: MatrixEvent) => UnencryptedMark | null {
  if (!roomEncrypted) {
    return () => null;
  }
  let history: ReturnType<typeof historyBeforeEncryption> | undefined;
  return (event, subject = shieldSubject(event)) => {
    if (!arrivedInClear(event, subject)) {
      return null;
    }
    // Read only when a clear message is met: most encrypted rooms show none.
    if (history === undefined) history = historyBeforeEncryption(room);
    const ts = subject.getTs();
    // Only a real, earlier date earns the quieter mark; a missing or zero date stays red.
    return history?.ids.has(subject.getId() ?? '') &&
      ts > 0 &&
      ts < history.until
      ? 'unencrypted-history'
      : 'unencrypted';
  };
}

/**
 * Whether a room counts as encrypted before its content leaves the device (an upload, a link
 * preview, a server search): `flags` say so, or else the crypto store does when asked now.
 * Fails closed: with no crypto store, or one that fails to answer, the room counts as
 * encrypted, since sending in the clear is the step that cannot be undone.
 */
export async function isRoomEncrypted(
  room: Pick<Room, 'roomId' | 'hasEncryptionStateEvent'>,
  crypto: RoomEncryptionProbe | null | undefined,
  flags = new RoomEncryptionFlags(),
): Promise<boolean> {
  if (flags.isEncrypted(room) || !crypto) return true;
  try {
    return await crypto.isEncryptionEnabledInRoom(room.roomId);
  } catch {
    return true;
  }
}
