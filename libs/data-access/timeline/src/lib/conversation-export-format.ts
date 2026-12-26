import type { ExportedMessage } from './conversation-export';

export type ExportFormat = 'text' | 'json' | 'html';

/** What the text format writes where a message has no body to show. */
export interface ExportTextLabels {
  readonly redacted: string;
  /** A deleted encrypted event, which may have been a message, a reaction or an edit. */
  readonly deletedEvent: string;
  readonly undecryptable: string;
  /** Follows the body of an edited message. */
  readonly edited: string;
  /** What a message's warning mark says, from its reason's translation key. */
  readonly warning: (reasonKey: string) => string;
}

export interface ExportedRoom {
  readonly id: string;
  readonly name: string;
  readonly encrypted: boolean;
}

const LINE_BREAKS = /\r\n?|[\n\v\f\u0085\u2028\u2029]/g;

const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
/** Marks that reorder the text around them, so a name or body could seem to end elsewhere. */
const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Marks with no width that join nothing: between two letters they split a word, or an
 * address, where no reader sees it. The joiners that scripts and emoji need stay.
 */
const ZERO_WIDTH = /[\u180e\u200b\u2060\ufeff]/g;

/** `value` without the characters that hide or reorder text; its line breaks and tabs stay. */
export function withoutControls(value: string): string {
  return value
    .replace(CONTROLS, '')
    .replace(BIDI_CONTROLS, '')
    .replace(ZERO_WIDTH, '');
}

/** Whether {@link withoutControls} would change `value`. */
export function hasControls(value: string): boolean {
  return withoutControls(value) !== value;
}

/** A sender's id or name as it stands inside a line: it can't break the line or reorder it. */
export function inline(value: string): string {
  return withoutControls(value.replace(LINE_BREAKS, ' '));
}

/** Further lines of a body are indented, so none can pass for a line of the export. */
function block(body: string): string {
  return withoutControls(body.replace(LINE_BREAKS, '\n    '));
}

/**
 * A timestamp comes from another server and can be anything: no number at all, or a year
 * that is not four digits, which would be written in another shape.
 */
export function isoTime(ts: number): string {
  const date = new Date(typeof ts === 'number' ? ts : Number.NaN);
  const year = date.getUTCFullYear();
  return year >= 0 && year <= 9999
    ? date.toISOString().replace(/\.\d{3}Z$/, 'Z')
    : '?';
}

function textBody(message: ExportedMessage, labels: ExportTextLabels): string {
  if (message.state === 'redacted') return labels.redacted;
  if (message.state === 'deleted-event') return labels.deletedEvent;
  if (message.state === 'undecryptable') return labels.undecryptable;
  const body = message.content?.['body'];
  const shown = typeof body === 'string' ? block(body) : `[${message.type}]`;
  return [
    shown,
    ...(message.state === 'edited' ? [labels.edited] : []),
    ...(message.shield
      ? [`[${labels.warning(message.shield.reasonKey)}]`]
      : []),
  ].join(' ');
}

/**
 * One message per line, as `[time] @user:server (Name): body`, times in UTC. The user id
 * comes first because the name is the sender's own choice and could imitate what follows it.
 */
export function exportAsText(
  messages: readonly ExportedMessage[],
  labels: ExportTextLabels,
): string {
  return messages
    .map((message) => {
      const name = message.senderName ? inline(message.senderName) : '';
      const sender = inline(message.sender);
      const who = name && name !== sender ? `${sender} (${name})` : sender;
      return `[${isoTime(message.ts)}] ${who}: ${textBody(message, labels)}\n`;
    })
    .join('');
}

export function exportAsJson(
  room: ExportedRoom,
  messages: readonly ExportedMessage[],
  exportedAt: number,
): string {
  return JSON.stringify(
    {
      room_id: room.id,
      room_name: room.name,
      encrypted: room.encrypted,
      exported_at: isoTime(exportedAt),
      messages: messages.map((message) => ({
        event_id: message.eventId,
        sender: message.sender,
        sender_name: message.senderName,
        origin_server_ts: message.ts,
        type: message.type,
        state: message.state,
        warning: message.shield?.level ?? null,
        content: message.content,
      })),
    },
    null,
    2,
  );
}

/** A file name no room name can turn into a path, a hidden file or another extension. */
export function exportFileName(
  roomName: string,
  format: ExportFormat,
  exportedAt: number,
): string {
  const cleaned = roomName
    .replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  // By code point: a slice of the string could end on half a character.
  const safe = [...cleaned].slice(0, 60).join('');
  const day = isoTime(exportedAt).slice(0, 10);
  const extension = { text: 'txt', json: 'json', html: 'html' }[format];
  return `trinity-export-${safe || 'room'}-${day}.${extension}`;
}
