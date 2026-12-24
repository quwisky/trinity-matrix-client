import {
  EventType,
  MsgType,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import {
  buildPollView,
  displayContent,
  initialOf,
  isDisplayableMessage,
  isPollStart,
  mapStatus,
  mentionNamesIn,
  normalizeMediaPayload,
  parseGeoUri,
  reactionsFor,
  readReceiptsFor,
  replyPreview,
  RING_EVENT_TYPES,
  ringVideo,
  type SpoilerLabel,
  validReplacement,
} from '@trinity/util/matrix';
import type {
  MessageShield,
  NormalizedMediaEvent,
  NormalizedSystemChange,
  NormalizedTimelineEvent,
  ReactionView,
  ReceiptView,
  ReplyPreview,
  UndecryptableReason,
} from './message-presentation';
import {
  shownContent,
  shownSubject,
  showsEdit,
  unencryptedShield,
} from './shields';
import { undecryptableReasonOf } from './undecryptable-reason';

const SYSTEM_EVENT_TYPES = new Set<string>([
  EventType.RoomMember,
  EventType.RoomName,
  EventType.RoomTopic,
  EventType.RoomAvatar,
  EventType.RoomCanonicalAlias,
  EventType.RoomJoinRules,
  EventType.RoomHistoryVisibility,
  EventType.RoomGuestAccess,
  EventType.RoomServerAcl,
  EventType.RoomEncryption,
  EventType.RoomCreate,
]);

const SERVER_ACL_KEYS = ['allow', 'deny', 'allow_ip_literals'] as const;

const LEGACY_CALL_TYPES = ['m.call.invite', 'm.call.hangup', 'm.call.reject'];

/** Whether a raw event is a supported, non-redacted Matrix system event. */
export function isPresentableSystemEvent(event: MatrixEvent): boolean {
  return read(
    () =>
      !event.isRedacted() &&
      (event.isState()
        ? SYSTEM_EVENT_TYPES.has(event.getType())
        : RING_EVENT_TYPES.includes(event.getType()) ||
          LEGACY_CALL_TYPES.includes(event.getType())),
    false,
  );
}

/**
 * True for a threaded reply that lives only in its thread: it carries a thread root id but
 * is not itself the root. (A plain `m.in_reply_to` reply has no `threadRootId` and stays in
 * the timeline.)
 */
export function isThreadReply(event: MatrixEvent): boolean {
  return event.threadRootId !== undefined && !event.isThreadRoot;
}

/**
 * Whether a room timeline shows the event as a row: a message or a system line. Edits are
 * aggregated onto their target and threaded replies belong to their thread.
 */
export function isRoomTimelineRow(event: MatrixEvent): boolean {
  return (
    !isThreadReply(event) &&
    (isDisplayableMessage(event) || isPresentableSystemEvent(event))
  );
}

function read<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}

function string(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function mentionedViewerId(
  content: Readonly<Record<string, unknown>>,
  viewerId: string,
): string | null {
  if (viewerId === '') return null;
  const mentions = record(content['m.mentions']);
  const userIds = mentions['user_ids'];
  return Array.isArray(userIds) && userIds.includes(viewerId) ? viewerId : null;
}

function mentionNames(
  room: Room,
  formattedBody: string | null,
): Readonly<Record<string, string>> {
  return Object.freeze(
    mentionNamesIn(formattedBody, (userId) =>
      string(read<unknown>(() => room.getMember(userId)?.name, null)),
    ),
  );
}

function validMxc(value: string | null): value is string {
  return value !== null && /^mxc:\/\/[^/\s]+\/[^\s]+$/.test(value);
}

function normalizeMedia(
  common: ReturnType<typeof normalizeCommon>,
  content: Readonly<Record<string, unknown>>,
  msgtype: string,
  event: MatrixEvent,
  room: Room,
  viewerId: string,
): NormalizedMediaEvent | null {
  const source = normalizeMediaPayload(
    content as Record<string, unknown>,
    msgtype,
  );
  if (!source) return null;
  const body = typeof content['body'] === 'string' ? content['body'] : '';
  const captioned =
    typeof content['filename'] === 'string' &&
    body !== '' &&
    body !== source.filename;
  const formattedCaption =
    captioned &&
    content['format'] === 'org.matrix.custom.html' &&
    typeof content['formatted_body'] === 'string'
      ? content['formatted_body']
      : null;
  return Object.freeze({
    ...common,
    type: 'media',
    messageKind: source.kind,
    media: Object.freeze(source),
    body: source.filename,
    caption: captioned ? body : null,
    formattedCaption,
    replyFallback: read(() => Boolean(event.replyEventId), false),
    addressedViewerId: mentionedViewerId(content, viewerId),
    mentionNames: mentionNames(room, formattedCaption),
  });
}

function normalizeSticker(
  common: ReturnType<typeof normalizeCommon>,
  content: Readonly<Record<string, unknown>>,
): NormalizedMediaEvent | null {
  const rawInfo = record(content['info']);
  const source = normalizeMediaPayload(
    {
      ...content,
      info: {
        ...rawInfo,
        mimetype: string(rawInfo['mimetype']) ?? 'image/png',
      },
    },
    MsgType.Image,
  );
  if (!source || !validMxc(source.mxc)) return null;
  const body = string(content['body']) ?? source.filename;
  return Object.freeze({
    ...common,
    type: 'media',
    messageKind: 'sticker',
    media: Object.freeze(source),
    body,
    caption: null,
    formattedCaption: null,
    replyFallback: false,
    addressedViewerId: null,
    mentionNames: Object.freeze({}),
  });
}

function normalizeReactions(
  client: MatrixClient,
  room: Room,
  event: MatrixEvent,
): readonly ReactionView[] {
  return Object.freeze(
    read(
      () =>
        reactionsFor(client, room, event).map((reaction) =>
          Object.freeze({
            key: reaction.key,
            count: reaction.count,
            reacted: reaction.reacted,
            reactors: Object.freeze([...reaction.reactors]),
          }),
        ),
      [],
    ),
  );
}

function normalizeReceipts(
  client: MatrixClient,
  room: Room,
  event: MatrixEvent,
): readonly ReceiptView[] {
  return Object.freeze(
    read(
      () =>
        readReceiptsFor(client, room, event).map((receipt) =>
          Object.freeze({ ...receipt }),
        ),
      [],
    ),
  );
}

function normalizeReply(
  room: Room,
  event: MatrixEvent,
  roomEncrypted: boolean,
  spoiler?: SpoilerLabel,
): ReplyPreview | null {
  // The event's own relation: an edit cannot change it, and in an encrypted room it sits
  // outside the ciphertext.
  const relation = record(read(() => event.getRelation(), null));
  // Thread fallbacks support clients without threads; they are not explicit replies.
  if (
    relation['rel_type'] === 'm.thread' &&
    relation['is_falling_back'] === true
  ) {
    return null;
  }
  const eventId = read(() => event.replyEventId, undefined);
  if (!eventId) return null;
  const preview = read(
    () =>
      replyPreview(
        room,
        eventId,
        roomEncrypted,
        shownContent,
        shownSubject,
        spoiler,
      ),
    null,
  );
  if (!preview) return null;
  const { mark, ...quote } = preview;
  return Object.freeze({ ...quote, shield: unencryptedShield(mark) });
}

/** How a row is projected: its shield, and whether its valid edit is shown yet. */
interface Projection {
  readonly shield: MessageShield | null;
  readonly roomEncrypted: boolean;
  readonly applyEdit: boolean;
  /** Words a spoiler in the message a reply quotes. */
  readonly spoiler?: SpoilerLabel;
}

function normalizeCommon(
  client: MatrixClient,
  room: Room,
  event: MatrixEvent,
  { shield, roomEncrypted, applyEdit, spoiler }: Projection,
) {
  const senderId = string(read<unknown>(() => event.getSender(), null)) ?? '';
  const member = read(() => room.getMember(senderId), null);
  const memberName = read<unknown>(() => member?.name, null);
  const senderName =
    (typeof memberName === 'string' && memberName !== ''
      ? memberName
      : senderId) || 'Unknown';
  const avatar = read<unknown>(() => member?.getMxcAvatarUrl() ?? null, null);
  const avatarMxc = typeof avatar === 'string' ? avatar : null;
  const id = string(read<unknown>(() => event.getId(), null)) ?? '';
  // The txnId is the one identity shared by a local echo and its remote echo.
  const txnId = read<unknown>(
    () => event.getTxnId() ?? event.getUnsigned().transaction_id,
    null,
  );
  return {
    id,
    key: typeof txnId === 'string' && txnId !== '' ? `~txn:${txnId}` : id,
    senderId,
    senderName,
    senderInitial: initialOf(senderName),
    senderAvatarMxc: avatarMxc,
    timestamp: finiteNumber(read<unknown>(() => event.getTs(), 0)),
    isOwn: read(() => senderId === client.getUserId(), false),
    edited: read(
      () => applyEdit && validReplacement(event) !== undefined,
      false,
    ),
    reactions: normalizeReactions(client, room, event),
    replyTo: normalizeReply(room, event, roomEncrypted, spoiler),
    status: read(() => mapStatus(event), null),
    readReceipts: normalizeReceipts(client, room, event),
    shield: shield ? Object.freeze({ ...shield }) : null,
  } as const;
}

function unsupported(
  client: MatrixClient,
  room: Room,
  event: MatrixEvent,
  projection: Projection,
  fallback:
    'unsupported-message' | 'undecryptable-message' | 'redacted-message',
  decryptionFailed: boolean,
  body = '',
  undecryptableReason: UndecryptableReason | null = null,
): NormalizedTimelineEvent {
  return Object.freeze({
    ...normalizeCommon(client, room, event, projection),
    type: 'unsupported',
    fallback,
    decryptionFailed,
    body,
    replyFallback: read(() => Boolean(event.replyEventId), false),
    undecryptableReason,
  });
}

function actorName(event: MatrixEvent, room: Room): string {
  const sender = string(read<unknown>(() => event.getSender(), null)) ?? '';
  const memberName = string(
    read<unknown>(() => room.getMember(sender)?.name, null),
  );
  return (memberName ?? sender) || 'Someone';
}

function nameFor(
  room: Room,
  userId: string,
  displayName: string | null,
): string {
  const memberName = string(
    read<unknown>(() => room.getMember(userId)?.name, null),
  );
  return (displayName ?? memberName ?? userId) || 'Someone';
}

function normalizeSystemChange(
  event: MatrixEvent,
  room: Room,
  type: string,
  content: Readonly<Record<string, unknown>>,
  previous: Readonly<Record<string, unknown>>,
): NormalizedSystemChange | null {
  const actor = actorName(event, room);
  switch (type) {
    case EventType.RoomMember: {
      const targetId =
        string(read<unknown>(() => event.getStateKey(), null)) ?? '';
      const displayName = string(content['displayname']);
      return {
        kind: 'membership',
        membership: string(content['membership']),
        previousMembership: string(previous['membership']),
        actorName: actor,
        actorIsTarget: read(() => event.getSender() === targetId, false),
        targetId,
        targetName: nameFor(room, targetId, displayName),
        previousDisplayName: string(previous['displayname']),
        displayName,
        avatarChanged: previous['avatar_url'] !== content['avatar_url'],
        reason: string(content['reason']),
      };
    }
    case EventType.RoomName:
      return {
        kind: 'room-name',
        actorName: actor,
        previousName: string(previous['name']),
        name: string(content['name']),
      };
    case EventType.RoomTopic:
      return {
        kind: 'room-topic',
        actorName: actor,
        previousTopic: string(previous['topic']),
        topic: string(content['topic']),
      };
    case EventType.RoomAvatar:
      return {
        kind: 'room-avatar',
        actorName: actor,
        previousUrl: string(previous['url']),
        url: string(content['url']),
      };
    case EventType.RoomCanonicalAlias:
      return {
        kind: 'canonical-alias',
        actorName: actor,
        previousAlias: string(previous['alias']),
        alias: string(content['alias']),
      };
    case EventType.RoomJoinRules:
      return {
        kind: 'join-rules',
        actorName: actor,
        previousRule: string(previous['join_rule']),
        rule: string(content['join_rule']),
      };
    case EventType.RoomHistoryVisibility:
      return {
        kind: 'history-visibility',
        actorName: actor,
        previousVisibility: string(previous['history_visibility']),
        visibility: string(content['history_visibility']),
      };
    case EventType.RoomGuestAccess:
      return {
        kind: 'guest-access',
        actorName: actor,
        previousAccess: string(previous['guest_access']),
        access: string(content['guest_access']),
      };
    case EventType.RoomServerAcl:
      return {
        kind: 'server-acl',
        actorName: actor,
        repeatsPrevious: SERVER_ACL_KEYS.every(
          (key) =>
            JSON.stringify(content[key]) === JSON.stringify(previous[key]),
        ),
      };
    case EventType.RoomEncryption:
      return { kind: 'encryption', actorName: actor };
    case EventType.RoomCreate:
      return { kind: 'create', actorName: actor };
    default:
      return null;
  }
}

/**
 * Matrix-facing adapter for Message Presentation. Every displayable message kind is
 * normalized into frozen SDK-free data before it reaches feature code. `roomEncrypted`
 * (see `RoomEncryptionFlags`) keeps unencrypted text out of reply quotes and poll tallies.
 */
export function normalizeTimelineEvent(
  client: MatrixClient,
  room: Room,
  event: MatrixEvent,
  shield: MessageShield | null,
  roomEncrypted: boolean,
  spoiler?: SpoilerLabel,
): NormalizedTimelineEvent | null {
  // An encrypted edit shows only once its own shield has resolved (see showsEdit).
  const applyEdit = read(() => showsEdit(event), false);
  const projection: Projection = {
    shield,
    roomEncrypted,
    applyEdit,
    spoiler,
  };
  const shownContent = (): Record<string, unknown> =>
    applyEdit ? displayContent(event) : event.getOriginalContent();
  const type = read(() => event.getType(), '');
  // Redaction first: the SDK keeps the failure reason on an event it redacts after a
  // failed decryption, and a removed message has nothing left to read, fix or vouch for.
  if (read(() => event.isRedacted(), false)) {
    return unsupported(
      client,
      room,
      event,
      { ...projection, shield: null },
      'redacted-message',
      false,
    );
  }
  if (read(() => event.isDecryptionFailure(), false)) {
    return unsupported(
      client,
      room,
      event,
      projection,
      'undecryptable-message',
      true,
      '',
      undecryptableReasonOf(read(() => event.decryptionFailureReason, null)),
    );
  }

  if (read(() => isPollStart(event), false)) {
    const poll = read(
      () => buildPollView(client, room, event, roomEncrypted, shownContent()),
      null,
    );
    return poll
      ? Object.freeze({
          ...normalizeCommon(client, room, event, projection),
          type: 'poll',
          poll: Object.freeze({
            ...poll,
            options: Object.freeze(
              poll.options.map((option) => Object.freeze({ ...option })),
            ),
          }),
        })
      : unsupported(
          client,
          room,
          event,
          projection,
          'unsupported-message',
          false,
        );
  }

  if (RING_EVENT_TYPES.includes(type) && !read(() => event.isState(), true)) {
    return Object.freeze({
      ...normalizeCommon(client, room, event, projection),
      type: 'system',
      change: Object.freeze({
        kind: 'call-started',
        actorName: actorName(event, room),
        video: ringVideo(record(event.getContent())),
      }),
    });
  }

  if (LEGACY_CALL_TYPES.includes(type) && !read(() => event.isState(), true)) {
    const content = record(event.getContent());
    const reason = content['reason'];
    return Object.freeze({
      ...normalizeCommon(client, room, event, projection),
      type: 'system',
      change: Object.freeze(
        type === 'm.call.invite'
          ? {
              kind: 'call-started' as const,
              actorName: actorName(event, room),
              video: String(record(content['offer'])['sdp']).includes(
                '\nm=video',
              ),
            }
          : {
              kind: 'call-ended' as const,
              actorName: actorName(event, room),
              outcome:
                reason === 'invite_timeout'
                  ? ('missed' as const)
                  : type === 'm.call.reject' || reason === 'user_busy'
                    ? ('declined' as const)
                    : ('ended' as const),
            },
      ),
    });
  }

  if (SYSTEM_EVENT_TYPES.has(type)) {
    if (!read(() => event.isState(), false)) return null;
    try {
      const content = record(event.getContent());
      const previous = record(event.getPrevContent());
      const change = normalizeSystemChange(
        event,
        room,
        type,
        content,
        previous,
      );
      return change
        ? Object.freeze({
            ...normalizeCommon(client, room, event, projection),
            type: 'system',
            change: Object.freeze(change),
          })
        : null;
    } catch {
      return unsupported(
        client,
        room,
        event,
        projection,
        'unsupported-message',
        false,
      );
    }
  }

  if (type !== EventType.RoomMessage && type !== EventType.Sticker) return null;
  try {
    const content = record(shownContent());
    const common = normalizeCommon(client, room, event, projection);
    if (type === EventType.Sticker) {
      return (
        normalizeSticker(common, content) ??
        unsupported(
          client,
          room,
          event,
          projection,
          'unsupported-message',
          false,
          string(content['body']) ?? '[sticker]',
        )
      );
    }
    const msgtype = content['msgtype'];
    const viewerId =
      string(read<unknown>(() => client.getUserId(), null)) ?? '';
    if (msgtype === MsgType.Location) {
      const geo = parseGeoUri(content['geo_uri']);
      if (!geo) {
        return unsupported(
          client,
          room,
          event,
          projection,
          'unsupported-message',
          false,
          string(content['body']) ?? '[location]',
        );
      }
      // Empty when the event names no place; the location card words its own fallback.
      const body = string(content['body']) ?? '';
      return Object.freeze({
        ...common,
        type: 'location',
        body,
        location: Object.freeze({ ...geo, label: body }),
      });
    }
    if (
      msgtype === MsgType.Image ||
      msgtype === MsgType.File ||
      msgtype === MsgType.Audio ||
      msgtype === MsgType.Video
    ) {
      return (
        normalizeMedia(common, content, msgtype, event, room, viewerId) ??
        unsupported(
          client,
          room,
          event,
          projection,
          'unsupported-message',
          false,
          string(content['body']) ?? `[${String(msgtype).replace(/^m\./, '')}]`,
        )
      );
    }
    if (
      msgtype !== MsgType.Text &&
      msgtype !== MsgType.Emote &&
      msgtype !== MsgType.Notice
    ) {
      return unsupported(
        client,
        room,
        event,
        projection,
        'unsupported-message',
        false,
        typeof content['body'] === 'string' ? content['body'] : '',
      );
    }
    if (typeof content['body'] !== 'string') {
      return unsupported(
        client,
        room,
        event,
        projection,
        'unsupported-message',
        false,
      );
    }
    const formattedBody =
      content['format'] === 'org.matrix.custom.html' &&
      typeof content['formatted_body'] === 'string'
        ? content['formatted_body']
        : null;
    return Object.freeze({
      ...common,
      type: 'text',
      messageKind:
        msgtype === MsgType.Emote
          ? 'emote'
          : msgtype === MsgType.Notice
            ? 'notice'
            : 'text',
      body: content['body'],
      formattedBody,
      replyFallback: read(() => Boolean(event.replyEventId), false),
      addressedViewerId: mentionedViewerId(content, viewerId),
      mentionNames: mentionNames(room, formattedBody),
      roomEncrypted: read(() => room.hasEncryptionStateEvent?.() ?? true, true),
      roomId: room.roomId,
    });
  } catch {
    return unsupported(
      client,
      room,
      event,
      projection,
      'unsupported-message',
      false,
    );
  }
}
