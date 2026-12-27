import { signal } from '@angular/core';
import { type MatrixClient, type MatrixEvent, type Room } from 'matrix-js-sdk';
import {
  EventShieldColour,
  EventShieldReason,
  type CryptoApi,
  type EventEncryptionInfo,
} from 'matrix-js-sdk/lib/crypto-api';
import {
  displayContent,
  hasSpoiler,
  lostVerificationToOwnReset,
  shieldSubject,
  unencryptedMarkFor,
  type UnencryptedMark,
} from '@trinity/util/matrix';
import { type MessageShield } from './message-presentation';

/**
 * Per-message authenticity shields, shared by {@link TimelineService} and
 * {@link ThreadsService} so both the main timeline and the thread panel resolve and
 * render shields identically. Keeps the crypto-api mapping in one place.
 */

/** Shown on a message that was sent without end-to-end encryption into an encrypted room. */
export const UNENCRYPTED_SHIELD: MessageShield = Object.freeze({
  level: 'unencrypted',
  reasonKey: 'timeline.shield.unencrypted.reason',
  explanationKey: 'timeline.shield.unencrypted.explanation',
});

/**
 * The quieter form of {@link UNENCRYPTED_SHIELD} for a message dated before the room
 * turned encryption on: it is just as unencrypted, but its date explains why.
 */
export const UNENCRYPTED_HISTORY_SHIELD: MessageShield = Object.freeze({
  level: 'unencrypted-history',
  reasonKey: 'timeline.shield.unencrypted.reason',
  explanationKey: 'timeline.shield.unencryptedHistory.explanation',
});

/** Stable fingerprint of a shield for cache revs + change detection ('' = none). */
export function shieldKey(shield: MessageShield | null): string {
  return shield ? `${shield.level}:${shield.reasonKey}` : '';
}

/** Map the SDK's encryption info to a {@link MessageShield}, or null for no shield. */
export function toShield(
  info: EventEncryptionInfo | null,
): MessageShield | null {
  if (!info || info.shieldColour === EventShieldColour.NONE) {
    return null;
  }
  return {
    level: info.shieldColour === EventShieldColour.RED ? 'red' : 'grey',
    ...shieldCopy(info.shieldReason),
  };
}

/**
 * The `timeline` keys of a shield reason code's one-line reason and of what it means for
 * the reader. A shield says the message could not be *attributed*, never that it was read
 * by anyone, so the messages say what the doubt is and who can clear it.
 *
 * Covers every reason matrix-js-sdk still emits. `MISMATCHED_SENDER_KEY` and `SENT_IN_CLEAR`
 * are deliberately absent: both are deprecated and never raised by matrix-sdk-crypto, so a
 * case for either would be unreachable and would put a deprecated constant in our source.
 * The default below still covers them if that changes.
 */
export function shieldCopy(
  reason: EventShieldReason | null,
): Pick<MessageShield, 'reasonKey' | 'explanationKey'> {
  switch (reason) {
    case EventShieldReason.UNVERIFIED_IDENTITY:
      return {
        reasonKey: 'timeline.shield.unverifiedIdentity.reason',
        explanationKey: 'timeline.shield.unverifiedIdentity.explanation',
      };
    case EventShieldReason.UNSIGNED_DEVICE:
      return {
        reasonKey: 'timeline.shield.unsignedDevice.reason',
        explanationKey: 'timeline.shield.unsignedDevice.explanation',
      };
    case EventShieldReason.UNKNOWN_DEVICE:
      return {
        reasonKey: 'timeline.shield.unknownDevice.reason',
        explanationKey: 'timeline.shield.unknownDevice.explanation',
      };
    case EventShieldReason.AUTHENTICITY_NOT_GUARANTEED:
      return {
        reasonKey: 'timeline.shield.authenticityNotGuaranteed.reason',
        explanationKey: 'timeline.shield.authenticityNotGuaranteed.explanation',
      };
    case EventShieldReason.VERIFICATION_VIOLATION:
      return {
        reasonKey: 'timeline.shield.verificationViolation.reason',
        explanationKey: 'timeline.shield.verificationViolation.explanation',
      };
    case EventShieldReason.MISMATCHED_SENDER:
      return {
        reasonKey: 'timeline.shield.mismatchedSender.reason',
        explanationKey: 'timeline.shield.mismatchedSender.explanation',
      };
    default:
      return {
        reasonKey: 'timeline.shield.unknown.reason',
        explanationKey: 'timeline.shield.unknown.explanation',
      };
  }
}

export { shieldSubject };

/** Resolved shields, each kept against the exact event object it was computed for. */
export type ShieldStore = Pick<
  WeakMap<MatrixEvent, MessageShield | null>,
  'get' | 'has' | 'set'
>;

/**
 * The resolved shields of every event this client has checked. Keyed by object, not id: an
 * id is whatever the server put on the event, so another event reusing it must never borrow
 * its result. The timeline and threads force a fresh check when they open, so a trust change
 * made while they were closed is picked up.
 */
export const resolvedShields: ShieldStore = new WeakMap();

/**
 * The event whose text, edited mark and shield a row shows: its {@link shieldSubject}, except
 * that an encrypted edit waits until its own shield has resolved. Until then the row shows
 * the message as it was, so an edit's text never appears before its own check.
 */
export function shownSubject(
  event: MatrixEvent,
  shields: ShieldStore = resolvedShields,
): MatrixEvent {
  const subject = shieldSubject(event);
  return subject === event || !subject.isEncrypted() || shields.has(subject)
    ? subject
    : event;
}

/**
 * The encrypted events whose shields a row needs: its {@link shieldSubject}, and its own
 * event too when that is an edit, since the row shows the message's shield while the edit's
 * own check is pending.
 */
export function shieldsToCheck(event: MatrixEvent): MatrixEvent[] {
  const subject = shieldSubject(event);
  return (subject === event ? [event] : [event, subject]).filter((e) =>
    e.isEncrypted(),
  );
}

/** Whether a row shows `event`'s edit yet (see {@link shownSubject}). */
export function showsEdit(event: MatrixEvent): boolean {
  return shownSubject(event) !== event;
}

/** The content a row shows for `event`: its edit's once {@link showsEdit}, else its own. */
export function shownContent(event: MatrixEvent): Record<string, unknown> {
  return showsEdit(event) ? displayContent(event) : event.getOriginalContent();
}

/**
 * The content an edit of `target` is built on, which says whether the new text goes out
 * hidden: its latest edit's when that has a spoiler, even one a row does not show yet, else
 * its own when that has one, else what its row shows.
 *
 * Throws when `target` or its latest edit cannot be read: missing, or not decrypted. Built
 * without it, the edit of a spoiler would go out unhidden.
 */
export function editedContent(
  target: MatrixEvent | undefined,
): Record<string, unknown> {
  const unreadable = (event: MatrixEvent) =>
    event.isEncrypted() &&
    (event.isDecryptionFailure() || !event.getClearContent());
  const latest = target?.replacingEvent();
  if (!target || unreadable(target) || (latest && unreadable(latest))) {
    throw new Error('The edited message cannot be read.');
  }
  return (
    [displayContent(target), target.getOriginalContent()].find(hasSpoiler) ??
    shownContent(target)
  );
}

/** The resolved shield of the event a row shows, or null while it is pending. */
export function shownShield(shown: MatrixEvent): MessageShield | null {
  return resolvedShields.get(shown) ?? null;
}

/**
 * The shield for a not-encrypted mark: {@link UNENCRYPTED_SHIELD}, or the quieter
 * {@link UNENCRYPTED_HISTORY_SHIELD} for a message dated before the room turned encryption on.
 */
export function unencryptedShield(
  mark: UnencryptedMark | null,
): MessageShield | null {
  if (mark === null) return null;
  return mark === 'unencrypted-history'
    ? UNENCRYPTED_HISTORY_SHIELD
    : UNENCRYPTED_SHIELD;
}

/** {@link unencryptedMarkFor} as the timeline's shields; see {@link unencryptedShield}. */
export function unencryptedShieldFor(
  room: Room,
  roomEncrypted: boolean,
): (event: MatrixEvent, subject?: MatrixEvent) => MessageShield | null {
  const markFor = unencryptedMarkFor(room, roomEncrypted);
  return (event, subject) => unencryptedShield(markFor(event, subject));
}

/**
 * The mark each message's own row shows, for every other view that shows its text: not
 * encrypted, or of doubtful authenticity. `shown` is the event the text comes from. Read it
 * after {@link checkShields}, or again when {@link shieldChanges} moves.
 */
export function rowShieldFor(
  room: Room,
  roomEncrypted: boolean,
): (event: MatrixEvent, shown?: MatrixEvent) => MessageShield | null {
  const unencrypted = unencryptedShieldFor(room, roomEncrypted);
  return (event, shown = shownSubject(event)) =>
    unencrypted(event, shown) ?? shownShield(shown);
}

/** The loaded messages that replies among `events` quote. */
export function quotedBy(
  room: Room,
  events: readonly MatrixEvent[],
): MatrixEvent[] {
  return events.flatMap((event) => {
    const id = event.replyEventId;
    return (id && room.findEventById(id)) || [];
  });
}

/**
 * Asks the crypto engine about the text of `events` that nothing has checked yet, for a view
 * that shows them outside the timeline. Never replaces an answer: trust changes are the
 * timeline's to re-check.
 */
export async function checkShields(
  client: Pick<MatrixClient, 'getCrypto'>,
  events: readonly MatrixEvent[],
): Promise<void> {
  const crypto = client.getCrypto?.();
  if (!crypto) return;
  await resolveShieldsInto(
    crypto,
    events.flatMap(shieldsToCheck),
    resolvedShields,
    {
      force: false,
      isStale: () => false,
      canWrite: (event) => !resolvedShields.has(event),
    },
  );
}

const shieldChangeCount = signal(0);

/** Moves whenever a resolved shield changed, so a view outside the timeline re-reads its marks. */
export const shieldChanges = shieldChangeCount.asReadonly();

/** How many `getEncryptionInfoForEvent` probes run at once. */
export const SHIELD_PROBES_IN_FLIGHT = 8;

/** Says why a verified person's messages are marked when only the Account's own reset did it. */
const OWN_RESET_COPY = {
  reasonKey: 'timeline.shield.ownIdentityReset.reason',
  explanationKey: 'timeline.shield.ownIdentityReset.explanation',
} as const;

/** A failed read keeps the stricter wording. */
const endedByOwnReset = (
  crypto: ShieldCrypto,
  event: MatrixEvent,
): Promise<boolean> => {
  const sender = event.getSender() ?? '';
  return crypto
    .getUserVerificationStatus(sender)
    .then((person) => lostVerificationToOwnReset(crypto, sender, person))
    .catch(() => false);
};

/** The slice of the crypto API the shield resolver needs. */
export interface ShieldCrypto extends Pick<
  CryptoApi,
  'getUserVerificationStatus' | 'getUserCrossSigningKeys'
> {
  getEncryptionInfoForEvent(
    event: MatrixEvent,
  ): Promise<EventEncryptionInfo | null>;
}

/**
 * Resolve authenticity shields for `events` (already filtered to encrypted, displayable
 * events) into `shields`, returning true when any entry changed, also when another check
 * running beside this one stored the answer first. A benign
 * refresh skips an already-resolved, decrypted event — only a new event, a still-
 * undecryptable one (whose info arrives on decrypt), or `force` (a trust change)
 * re-probes the async crypto API. `isStale` is checked after each await so a caller
 * that navigated away mid-resolve bails without touching state.
 */
export async function resolveShieldsInto(
  crypto: ShieldCrypto,
  events: readonly MatrixEvent[],
  shields: ShieldStore,
  opts: {
    force: boolean;
    isStale: () => boolean;
    /** Whether a result for `event` may still be stored; a refused one is dropped. */
    canWrite?: (event: MatrixEvent) => boolean;
  },
): Promise<boolean> {
  let changed = false;
  let wrote = false;
  let stopped = false;
  /** Null while the event has no answer; '' for a trusted one. */
  const stored = (event: MatrixEvent): string | null =>
    shields.has(event) ? shieldKey(shields.get(event) ?? null) : null;
  const todo = events.filter(
    (event) => opts.force || !shields.has(event) || event.isDecryptionFailure(),
  );
  let next = 0;
  const worker = async (): Promise<void> => {
    while (!stopped && next < todo.length) {
      const event = todo[next++];
      const before = stored(event);
      try {
        // Read before asking: the key may arrive while the answer is on its way.
        const decrypted =
          event.getClearContent() !== null && !event.isDecryptionFailure();
        let shield: MessageShield | null = null;
        try {
          const info = await crypto.getEncryptionInfoForEvent(event);
          shield = toShield(info);
          if (
            shield &&
            info?.shieldReason === EventShieldReason.VERIFICATION_VIOLATION &&
            (await endedByOwnReset(crypto, event))
          ) {
            shield = { ...shield, ...OWN_RESET_COPY };
          }
        } catch {
          // Fail CLOSED. `events` is already filtered to encrypted events, and null renders as NO
          // shield, visually identical to a fully authenticated message. A transient crypto/store
          // error must not silently upgrade an unverified message's appearance; show the cautious
          // indicator instead. (Still caught, so a probe failure can never break the timeline.)
          shield = { level: 'grey', ...shieldCopy(null) };
        }
        if (stopped || opts.isStale()) {
          stopped = true; // switched rooms/threads, or a newer pass took over
          return;
        }
        if (opts.canWrite && !opts.canWrite(event)) {
          changed ||= stored(event) !== before;
          continue;
        }
        // A trusted (null) result is kept only for an event that was decrypted when asked about,
        // so a pending edit can be told from a checked one (see shownSubject). For any other it
        // means "not known": it stays out and is asked again after decryption.
        const record =
          (shield !== null || decrypted) && stored(event) !== shieldKey(shield);
        if (record) {
          shields.set(event, shield);
          wrote = true;
        }
        changed ||= stored(event) !== before;
      } catch {
        // One event's bookkeeping failed: drop its result and keep the pass going.
      }
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(SHIELD_PROBES_IN_FLIGHT, todo.length) },
      worker,
    ),
  );
  if (wrote) shieldChangeCount.update((count) => count + 1);
  return changed;
}

/**
 * The trust-change bookkeeping behind a coalesced shield re-check: which senders wait, which
 * pass is running, and a token so an older pass cannot overwrite a newer one.
 */
export class TrustRechecks {
  private pending: Set<string> | 'all' | null = null;
  private active: Set<string> | 'all' | null = null;
  /** The last pass that checked each event. */
  private readonly checkedIn = new WeakMap<MatrixEvent, number>();
  private current = 0;

  /** The latest pass number; note it when an ordinary check starts (see {@link mayWrite}). */
  get pass(): number {
    return this.current;
  }

  get waiting(): boolean {
    return this.pending !== null;
  }

  /**
   * Record a trust change. Without user ids, or when they include `selfId` (everyone's
   * verified status rests on our own cross-signing trust), every sender is re-checked.
   */
  note(userIds: readonly string[] | undefined, selfId: string | null): void {
    if (
      !userIds?.length ||
      this.pending === 'all' ||
      (selfId !== null && userIds.includes(selfId))
    ) {
      this.pending = 'all';
      return;
    }
    this.pending ??= new Set();
    userIds.forEach((id) => (this.pending as Set<string>).add(id));
  }

  /** Start a pass over everything noted so far, taking over a pass still running. */
  take(): { senders: Set<string> | 'all'; pass: number } | null {
    if (!this.pending) return null;
    let senders = this.pending;
    this.pending = null;
    if (senders !== 'all' && this.active) {
      senders =
        this.active === 'all' ? 'all' : new Set([...senders, ...this.active]);
    }
    this.active = senders;
    return { senders, pass: ++this.current };
  }

  /** A running pass that is a room's first check covers everyone, and so must its successor. */
  widen(pass: number): void {
    if (pass === this.current) this.active = 'all';
  }

  isCurrent(pass: number): boolean {
    return pass === this.current;
  }

  settle(pass: number): void {
    if (pass === this.current) this.active = null;
  }

  /**
   * Whether a result for `event` may be stored: always from a trust pass (`pass` > 0), which
   * records it; from an ordinary check begun at pass `began`, only if no later pass checked it.
   */
  mayWrite(event: MatrixEvent, pass: number, began: number): boolean {
    if (pass > 0) {
      this.checkedIn.set(event, pass);
      return true;
    }
    return (this.checkedIn.get(event) ?? 0) <= began;
  }

  /** Drop everything and invalidate any running pass (the room closed). */
  reset(): void {
    this.pending = null;
    this.active = null;
    this.current++;
  }
}
