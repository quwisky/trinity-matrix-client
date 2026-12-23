import type { ExportedMessage } from './conversation-export';

export type ExportFormat = 'text' | 'json';

/** What the text format writes where a message has no body to show. */
export interface ExportTextLabels {
  readonly redacted: string;
  /** A deleted encrypted event, which may have been a message, a reaction or an edit. */
  readonly deletedEvent: string;
  readonly undecryptable: string;
  /** Follows the body of an edited message. */
  readonly edited: string;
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

/** A sender's id or name as it stands inside a line: it can't break the line or reorder it. */
function inline(value: string): string {
  return value
    .replace(LINE_BREAKS, ' ')
    .replace(CONTROLS, '')
    .replace(BIDI_CONTROLS, '');
}

/** Further lines of a body are indented, so none can pass for a line of the export. */
function block(body: string): string {
  return body
    .replace(LINE_BREAKS, '\n    ')
    .replace(CONTROLS, '')
    .replace(BIDI_CONTROLS, '');
}

/** A timestamp comes from another server and can be anything. */
function isoTime(ts: number): string {
  const date = new Date(ts);
  return Number.isNaN(date.getTime())
    ? '?'
    : date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function textBody(message: ExportedMessage, labels: ExportTextLabels): string {
  if (message.state === 'redacted') return labels.redacted;
  if (message.state === 'deleted-event') return labels.deletedEvent;
  if (message.state === 'undecryptable') return labels.undecryptable;
  const body = message.content?.['body'];
  const shown = typeof body === 'string' ? block(body) : `[${message.type}]`;
  return message.state === 'edited' ? `${shown} ${labels.edited}` : shown;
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
  const extension = format === 'json' ? 'json' : 'txt';
  return `trinity-export-${safe || 'room'}-${day}.${extension}`;
}
