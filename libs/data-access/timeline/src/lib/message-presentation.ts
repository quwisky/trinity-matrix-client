import {
  firstUrl,
  renderNormalizedTextBody,
  spoilerSafeShownText,
  stripReplyFallbackText,
  type MediaPayload,
  type PollView,
  UNDECRYPTABLE_BODY,
} from '@trinity/util/matrix';
import { type PresentedMediaReference } from '@trinity/data-access/media';

type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer Item)[]
    ? readonly DeepReadonly<Item>[]
    : T extends object
      ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
      : T;

/** Timeline-owned, deeply immutable poll presentation payload. */
export type MessagePollView = DeepReadonly<PollView>;

export type MessageKind =
  | 'text'
  | 'emote'
  | 'notice'
  | 'redacted'
  | 'unsupported'
  | 'poll'
  | 'location'
  | 'sticker'
  | 'event'
  | 'image'
  | 'file'
  | 'video'
  | 'audio';

export type SystemLineCategory = 'membership' | 'profile' | 'room' | 'call';

export interface MessageShield {
  /**
   * `unencrypted`: text sent in the clear into an encrypted room (rendered like `red`).
   * `unencrypted-history`: the same, but from before the room turned encryption on
   * (rendered like `grey`).
   */
  readonly level: 'grey' | 'red' | 'unencrypted' | 'unencrypted-history';
  /** The `timeline` key of the one-line reason. */
  readonly reasonKey: `timeline.shield.${string}.reason`;
  /** The `timeline` key of what the shield means for the reader. */
  readonly explanationKey: `timeline.shield.${string}.explanation`;
}

export interface ReactionView {
  readonly key: string;
  readonly count: number;
  readonly reacted: boolean;
  readonly reactors: readonly string[];
}

export interface ReactionReactor {
  readonly userId: string;
  readonly name: string;
  readonly initial: string;
  readonly avatarMxc: string | null;
}

export interface ReactionDetail {
  readonly key: string;
  readonly reacted: boolean;
  readonly reactors: readonly ReactionReactor[];
}

export interface ReplyPreview {
  readonly id: string;
  readonly senderName: string;
  readonly senderInitial: string;
  readonly senderAvatarMxc: string | null;
  readonly body: string;
  /** Set when the quoted text arrived unencrypted in an encrypted room. */
  readonly shield: MessageShield | null;
}

export interface ReceiptView {
  readonly userId: string;
  readonly name: string;
  readonly initial: string;
  readonly avatarMxc: string | null;
}

export interface LocationView {
  readonly lat: number;
  readonly lng: number;
  readonly label: string;
}

/** Why an encrypted message could not be read, in terms a person can act on. */
export type UndecryptableReason =
  | 'missing-key'
  | 'device-unverified'
  | 'withheld'
  | 'history-locked'
  | 'sent-before-sign-in'
  | 'sent-before-joining'
  | 'unverified-sender-device'
  | 'sender-identity-changed';

/**
 * An unreadable message's reason, and whether verifying or unlocking this device can fix
 * it. Which button that is depends on this device's trust status, which the Rooms feature
 * reads; Conversations knows nothing about trust.
 */
export interface UndecryptableView {
  readonly reason: UndecryptableReason;
  readonly deviceFixable: boolean;
}

/** The row text for each reason. Edit history and the room-list preview keep their own. */
const UNDECRYPTABLE_TEXT: Readonly<Record<UndecryptableReason, string>> = {
  'missing-key': UNDECRYPTABLE_BODY,
  'device-unverified':
    '⚠️ You can’t read this message because this device wasn’t verified when it was sent',
  withheld:
    '⚠️ The sender didn’t share the key for this message with this device',
  'history-locked':
    '⚠️ Unlock your encrypted messages on this device to read messages sent before you signed in',
  'sent-before-sign-in':
    '⚠️ This message was sent before you signed in on this device, and there’s no backup to restore it from',
  'sent-before-joining': '⚠️ This message was sent before you joined the room',
  'unverified-sender-device': '⚠️ Sent from an unverified device',
  'sender-identity-changed':
    '⚠️ The sender’s identity changed after you verified them',
};

/** The reasons this device can fix by verifying or unlocking itself. */
const DEVICE_FIXABLE: Readonly<Record<UndecryptableReason, boolean>> = {
  'missing-key': false,
  'device-unverified': true,
  withheld: false,
  'history-locked': true,
  'sent-before-sign-in': false,
  'sent-before-joining': false,
  'unverified-sender-device': false,
  'sender-identity-changed': false,
};

/**
 * Immutable render model exposed by the Conversations capability.
 *
 * SDK objects end at the normalizer. This model contains only bounded plain data and
 * sanitized HTML, so feature code cannot accidentally re-read federated input or bypass
 * Message Presentation's URL and HTML policy.
 */
export interface MessageView {
  readonly id: string;
  /** Stays the same when a sent message's id changes from the local echo to the server's. */
  readonly key: string;
  readonly senderId: string;
  readonly senderName: string;
  readonly senderInitial: string;
  readonly senderAvatarMxc: string | null;
  readonly body: string;
  readonly html: string | null;
  readonly timestamp: number;
  readonly isOwn: boolean;
  readonly decryptionFailed: boolean;
  readonly edited: boolean;
  readonly reactions: readonly ReactionView[];
  readonly replyTo: ReplyPreview | null;
  readonly status: 'sending' | 'waiting' | 'failed' | null;
  readonly kind: MessageKind;
  readonly media: PresentedMediaReference | null;
  readonly caption: string | null;
  readonly captionHtml: string | null;
  readonly readReceipts: readonly ReceiptView[];
  readonly poll: MessagePollView | null;
  readonly location?: LocationView | null;
  readonly shield?: MessageShield | null;
  readonly previewUrl?: string | null;
  readonly previewEncrypted?: boolean;
  /** The room a link preview must be confirmed unencrypted in before it is fetched. */
  readonly previewRoomId?: string;
  readonly summary?: string | null;
  readonly systemCategory?: SystemLineCategory | null;
  /** Why it could not be decrypted, and whether this device can fix it; null otherwise. */
  readonly undecryptable?: UndecryptableView | null;
}

/** Whether the presented message can be edited as text. */
export function isEditableMessage(message: MessageView): boolean {
  return (
    message.isOwn &&
    !message.status &&
    !message.decryptionFailed &&
    (message.kind === 'text' ||
      message.kind === 'emote' ||
      message.kind === 'notice')
  );
}

/** Whether the presented body is meaningful input for the quote composer. */
export function isQuotableMessage(message: MessageView): boolean {
  return (
    !message.decryptionFailed &&
    (message.kind === 'text' ||
      message.kind === 'emote' ||
      message.kind === 'notice') &&
    message.body.trim() !== ''
  );
}

const FORWARDABLE_KINDS: ReadonlySet<MessageKind> = new Set([
  'text',
  'emote',
  'notice',
  'image',
  'file',
  'video',
  'audio',
  'sticker',
  'location',
]);

/**
 * Whether a forward can carry this message: the kinds whose content forwarding rebuilds from
 * its type's fields. Polls, undecryptable and unsupported messages cannot be.
 */
export function isForwardableMessage(message: MessageView): boolean {
  return !message.decryptionFailed && FORWARDABLE_KINDS.has(message.kind);
}

/** The kind of media a message can be saved as, or null when there is nothing to save
 * (no payload, or still unsent). */
export function savableMediaKind(
  message: MessageView,
): 'image' | 'video' | null {
  return !message.status &&
    message.media &&
    (message.kind === 'image' || message.kind === 'video')
    ? message.kind
    : null;
}

interface NormalizedCommon {
  readonly id: string;
  readonly key: string;
  readonly senderId: string;
  readonly senderName: string;
  readonly senderInitial: string;
  readonly senderAvatarMxc: string | null;
  readonly timestamp: number;
  readonly isOwn: boolean;
  readonly edited: boolean;
  readonly reactions: readonly ReactionView[];
  readonly replyTo: ReplyPreview | null;
  readonly status: 'sending' | 'waiting' | 'failed' | null;
  readonly readReceipts: readonly ReceiptView[];
  readonly shield: MessageShield | null;
}

export interface NormalizedTextEvent extends NormalizedCommon {
  readonly type: 'text';
  readonly messageKind: 'text' | 'emote' | 'notice';
  readonly body: string;
  readonly formattedBody: string | null;
  readonly replyFallback: boolean;
  /** The viewer's ID when the event's `m.mentions` names them. */
  readonly addressedViewerId: string | null;
  /** Display names of the users the formatted body links to, for its mention pills. */
  readonly mentionNames: Readonly<Record<string, string>>;
  readonly roomEncrypted: boolean;
  readonly roomId: string;
}

export type NormalizedSystemChange =
  | {
      readonly kind: 'membership';
      readonly membership: string | null;
      readonly previousMembership: string | null;
      readonly actorName: string;
      readonly actorIsTarget: boolean;
      readonly targetId: string;
      readonly targetName: string;
      readonly previousDisplayName: string | null;
      readonly displayName: string | null;
      readonly avatarChanged: boolean;
      readonly reason: string | null;
    }
  | {
      readonly kind: 'room-name';
      readonly actorName: string;
      readonly previousName: string | null;
      readonly name: string | null;
    }
  | {
      readonly kind: 'room-topic';
      readonly actorName: string;
      readonly previousTopic: string | null;
      readonly topic: string | null;
    }
  | {
      readonly kind: 'room-avatar';
      readonly actorName: string;
      readonly previousUrl: string | null;
      readonly url: string | null;
    }
  | {
      readonly kind: 'canonical-alias';
      readonly actorName: string;
      readonly previousAlias: string | null;
      readonly alias: string | null;
    }
  | {
      readonly kind: 'join-rules';
      readonly actorName: string;
      readonly previousRule: string | null;
      readonly rule: string | null;
    }
  | {
      readonly kind: 'history-visibility';
      readonly actorName: string;
      readonly previousVisibility: string | null;
      readonly visibility: string | null;
    }
  | {
      readonly kind: 'guest-access';
      readonly actorName: string;
      readonly previousAccess: string | null;
      readonly access: string | null;
    }
  | {
      readonly kind: 'server-acl';
      readonly actorName: string;
      /** The event carries the same allow, deny and allow_ip_literals as the one before it. */
      readonly repeatsPrevious: boolean;
    }
  | { readonly kind: 'encryption'; readonly actorName: string }
  | { readonly kind: 'create'; readonly actorName: string }
  | {
      readonly kind: 'call-started';
      readonly actorName: string;
      readonly video: boolean | null;
    }
  | {
      readonly kind: 'call-ended';
      readonly actorName: string;
      readonly outcome: 'missed' | 'declined' | 'ended';
    };

export interface NormalizedSystemEvent extends NormalizedCommon {
  readonly type: 'system';
  readonly change: NormalizedSystemChange;
}

export interface NormalizedMediaEvent extends NormalizedCommon {
  readonly type: 'media';
  readonly messageKind: 'image' | 'file' | 'video' | 'audio' | 'sticker';
  readonly media: MediaPayload;
  readonly body: string;
  readonly caption: string | null;
  readonly formattedCaption: string | null;
  readonly replyFallback: boolean;
  /** The viewer's ID when the event's `m.mentions` names them. */
  readonly addressedViewerId: string | null;
  /** Display names of the users the formatted body links to, for its mention pills. */
  readonly mentionNames: Readonly<Record<string, string>>;
}

export interface NormalizedLocationEvent extends NormalizedCommon {
  readonly type: 'location';
  readonly body: string;
  readonly location: LocationView;
}

export interface NormalizedPollEvent extends NormalizedCommon {
  readonly type: 'poll';
  readonly poll: MessagePollView;
}

export interface NormalizedUnsupportedEvent extends NormalizedCommon {
  readonly type: 'unsupported';
  readonly fallback:
    'unsupported-message' | 'undecryptable-message' | 'redacted-message';
  readonly decryptionFailed: boolean;
  /** Safe plaintext retained for unsupported message types; empty for other fallbacks. */
  readonly body: string;
  readonly replyFallback: boolean;
  /** For `undecryptable-message`: why, as far as the SDK said; absent means unknown. */
  readonly undecryptableReason?: UndecryptableReason | null;
}

export type NormalizedTimelineEvent =
  | NormalizedTextEvent
  | NormalizedSystemEvent
  | NormalizedMediaEvent
  | NormalizedLocationEvent
  | NormalizedPollEvent
  | NormalizedUnsupportedEvent;

interface SystemLine {
  readonly text: string;
  readonly category: SystemLineCategory;
}

const HISTORY_VISIBILITY: ReadonlyMap<string, string> = new Map([
  ['world_readable', 'anyone, even without joining'],
  ['shared', 'members, including history from before they joined'],
  ['invited', 'members, from the point they were invited'],
  ['joined', 'members, from the point they joined'],
]);

function systemLine(change: NormalizedSystemChange): SystemLine | null {
  switch (change.kind) {
    case 'membership':
      return membershipLine(change);
    case 'room-name': {
      if (change.name === change.previousName) return null;
      const text = change.name
        ? `${change.actorName} ${change.previousName ? 'changed' : 'set'} the room name to "${change.name}"`
        : `${change.actorName} removed the room name`;
      return { text, category: 'room' };
    }
    case 'room-topic': {
      if (change.topic === change.previousTopic) return null;
      const text = change.topic
        ? `${change.actorName} ${change.previousTopic ? 'changed' : 'set'} the room topic`
        : `${change.actorName} removed the room topic`;
      return { text, category: 'room' };
    }
    case 'room-avatar':
      if (change.url === change.previousUrl) return null;
      return {
        text: change.url
          ? `${change.actorName} changed the room avatar`
          : `${change.actorName} removed the room avatar`,
        category: 'room',
      };
    case 'canonical-alias':
      if (change.alias === change.previousAlias) return null;
      return {
        text: change.alias
          ? `${change.actorName} set the main address to ${change.alias}`
          : `${change.actorName} removed the main address`,
        category: 'room',
      };
    case 'join-rules': {
      if (change.rule === change.previousRule) return null;
      const suffix =
        change.rule === 'public'
          ? 'made the room public (anyone can join)'
          : change.rule === 'invite'
            ? 'made the room invite-only'
            : change.rule === 'knock'
              ? 'allowed people to request to join'
              : 'changed who can join the room';
      return { text: `${change.actorName} ${suffix}`, category: 'room' };
    }
    case 'history-visibility': {
      if (change.visibility === change.previousVisibility) return null;
      const audience = change.visibility
        ? HISTORY_VISIBILITY.get(change.visibility)
        : undefined;
      return {
        text: audience
          ? `${change.actorName} made future room history visible to ${audience}`
          : `${change.actorName} changed who can read history`,
        category: 'room',
      };
    }
    case 'guest-access': {
      if (change.access === change.previousAccess) return null;
      const suffix =
        change.access === 'can_join'
          ? 'allowed guests to join'
          : change.access === 'forbidden'
            ? 'stopped guests from joining'
            : 'changed guest access';
      return { text: `${change.actorName} ${suffix}`, category: 'room' };
    }
    case 'server-acl':
      if (change.repeatsPrevious) return null;
      return {
        text: `${change.actorName} changed which servers can take part in this room`,
        category: 'room',
      };
    case 'encryption':
      return {
        text: `${change.actorName} turned on end-to-end encryption`,
        category: 'room',
      };
    case 'create':
      return {
        text: `${change.actorName} created the room`,
        category: 'room',
      };
    case 'call-started':
      return {
        text: `${change.actorName} started ${change.video === null ? 'a' : change.video ? 'a video' : 'a voice'} call`,
        category: 'call',
      };
    case 'call-ended':
      return {
        text: {
          missed: 'Missed call',
          declined: 'Call declined',
          ended: 'Call ended',
        }[change.outcome],
        category: 'call',
      };
  }
}

function membershipLine(
  change: Extract<NormalizedSystemChange, { kind: 'membership' }>,
): SystemLine | null {
  const because = change.reason ? `: ${change.reason}` : '';
  switch (change.membership) {
    case 'join':
      if (change.previousMembership !== 'join') {
        return {
          text: `${change.targetName} joined the room`,
          category: 'membership',
        };
      }
      if (change.previousDisplayName !== change.displayName) {
        return {
          text: change.displayName
            ? `${change.previousDisplayName || change.targetId} changed their display name to "${change.displayName}"`
            : `${change.previousDisplayName || change.targetId} removed their display name`,
          category: 'profile',
        };
      }
      return change.avatarChanged
        ? {
            text: `${change.targetName} changed their profile picture`,
            category: 'profile',
          }
        : null;
    case 'invite':
      return {
        text: `${change.actorName} invited ${change.targetName}`,
        category: 'membership',
      };
    case 'knock':
      return {
        text: `${change.targetName} requested to join`,
        category: 'membership',
      };
    case 'ban':
      return {
        text: `${change.actorName} banned ${change.targetName}${because}`,
        category: 'membership',
      };
    case 'leave': {
      let text: string;
      if (change.previousMembership === 'ban') {
        text = `${change.actorName} unbanned ${change.targetName}`;
      } else if (change.actorIsTarget) {
        text =
          change.previousMembership === 'invite'
            ? `${change.targetName} rejected the invitation`
            : change.previousMembership === 'knock'
              ? `${change.targetName} cancelled their request to join`
              : `${change.targetName} left the room`;
      } else {
        text =
          change.previousMembership === 'invite'
            ? `${change.actorName} withdrew ${change.targetName}'s invitation`
            : `${change.actorName} removed ${change.targetName}${because}`;
      }
      return { text, category: 'membership' };
    }
    default:
      return null;
  }
}

function immutableCommon(event: NormalizedCommon) {
  const reactions = Object.freeze(
    event.reactions.map((reaction) =>
      Object.freeze({
        ...reaction,
        reactors: Object.freeze([...reaction.reactors]),
      }),
    ),
  );
  const readReceipts = Object.freeze(
    event.readReceipts.map((receipt) => Object.freeze({ ...receipt })),
  );
  return {
    id: event.id,
    key: event.key,
    senderId: event.senderId,
    senderName: event.senderName,
    senderInitial: event.senderInitial,
    senderAvatarMxc: event.senderAvatarMxc,
    timestamp: event.timestamp,
    isOwn: event.isOwn,
    edited: event.edited,
    reactions,
    replyTo: event.replyTo ? Object.freeze({ ...event.replyTo }) : null,
    status: event.status,
    readReceipts,
    shield: event.shield ? Object.freeze({ ...event.shield }) : null,
  } as const;
}

function neutral(common: ReturnType<typeof immutableCommon>) {
  return {
    ...common,
    media: null,
    caption: null,
    captionHtml: null,
    poll: null,
    location: null,
  } as const;
}

function immutableSystemCommon(event: NormalizedSystemEvent) {
  return {
    id: event.id,
    key: event.key,
    senderId: event.senderId,
    senderName: event.senderName,
    senderInitial: event.senderInitial,
    senderAvatarMxc: null,
    timestamp: event.timestamp,
    isOwn: event.isOwn,
    edited: false,
    reactions: Object.freeze([]),
    replyTo: null,
    status: null,
    readReceipts: Object.freeze([]),
    shield: null,
  } as const;
}

/** Present one already-normalized event; null means a supported no-op system change. */
export function presentNormalizedTimelineEvent(
  event: NormalizedTimelineEvent,
  presentMedia?: (media: MediaPayload) => PresentedMediaReference,
): MessageView | null {
  if (event.type === 'text') {
    const common = immutableCommon(event);
    const rendered = renderNormalizedTextBody(
      event.body,
      event.formattedBody,
      event.replyFallback,
      event.addressedViewerId,
      event.mentionNames,
    );
    return Object.freeze({
      ...neutral(common),
      body: rendered.text,
      html: rendered.textHtml,
      decryptionFailed: false,
      kind: event.messageKind,
      previewUrl:
        event.messageKind === 'text'
          ? firstUrl(
              // A blank label: a spoiler's reason may hold an address too.
              spoilerSafeShownText(
                rendered.text,
                event.formattedBody,
                () => ' ',
              ),
            )
          : null,
      previewEncrypted: event.roomEncrypted,
      previewRoomId: event.roomId,
      summary: null,
      systemCategory: null,
    });
  }

  if (event.type === 'system') {
    const line = systemLine(event.change);
    if (!line) return null;
    return Object.freeze({
      ...neutral(immutableSystemCommon(event)),
      body: line.text,
      html: null,
      decryptionFailed: false,
      kind: 'event',
      previewUrl: null,
      previewEncrypted: true,
      summary: line.text,
      systemCategory: line.category,
    });
  }

  if (event.type === 'media') {
    if (!presentMedia) {
      throw new Error('Media presentation requires the Media Pipeline');
    }
    const renderedCaption = event.caption
      ? renderNormalizedTextBody(
          event.caption,
          event.formattedCaption,
          event.replyFallback,
          event.addressedViewerId,
          event.mentionNames,
        )
      : null;
    return Object.freeze({
      ...immutableCommon(event),
      body: event.body,
      html: null,
      decryptionFailed: false,
      kind: event.messageKind,
      media: presentMedia(event.media),
      caption: renderedCaption?.text ?? null,
      captionHtml: renderedCaption?.html ?? null,
      poll: null,
      location: null,
      previewUrl: null,
      previewEncrypted: true,
      summary: null,
      systemCategory: null,
    });
  }

  if (event.type === 'location') {
    return Object.freeze({
      ...neutral(immutableCommon(event)),
      body: event.body,
      html: null,
      decryptionFailed: false,
      kind: 'location',
      location: Object.freeze({ ...event.location }),
      previewUrl: null,
      previewEncrypted: true,
      summary: null,
      systemCategory: null,
    });
  }

  if (event.type === 'poll') {
    return Object.freeze({
      ...immutableCommon(event),
      body: event.poll.question,
      html: null,
      decryptionFailed: false,
      kind: 'poll',
      media: null,
      caption: null,
      captionHtml: null,
      poll: Object.freeze({
        ...event.poll,
        options: Object.freeze(
          event.poll.options.map((option) => Object.freeze({ ...option })),
        ),
      }),
      location: null,
      previewUrl: null,
      previewEncrypted: true,
      summary: null,
      systemCategory: null,
    });
  }

  const redacted = event.fallback === 'redacted-message';
  const reason =
    event.fallback === 'undecryptable-message'
      ? (event.undecryptableReason ?? 'missing-key')
      : null;
  const body = reason
    ? UNDECRYPTABLE_TEXT[reason]
    : redacted
      ? '(message deleted)'
      : (event.replyFallback
          ? stripReplyFallbackText(event.body)
          : event.body) || '[unsupported message]';
  return Object.freeze({
    ...neutral(immutableCommon(event)),
    body,
    html: null,
    decryptionFailed: event.decryptionFailed,
    kind: redacted ? 'redacted' : 'unsupported',
    previewUrl: null,
    previewEncrypted: true,
    summary: null,
    systemCategory: null,
    undecryptable: reason
      ? Object.freeze({ reason, deviceFixable: DEVICE_FIXABLE[reason] })
      : null,
  });
}
