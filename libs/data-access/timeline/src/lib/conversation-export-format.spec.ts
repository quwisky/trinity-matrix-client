import { describe, expect, it } from 'vitest';
import type { ExportedMessage } from './conversation-export';
import {
  exportAsJson,
  exportAsText,
  exportFileName,
} from './conversation-export-format';

const LABELS = {
  redacted: '(message deleted)',
  deletedEvent: '(deleted event)',
  undecryptable: '(unable to decrypt)',
  edited: '(edited)',
  warning: (reasonKey: string) => reasonKey,
};
const NOON = Date.UTC(2026, 11, 23, 12, 0, 5);

function message(over: Partial<ExportedMessage> = {}): ExportedMessage {
  return {
    eventId: '$1',
    sender: '@alice:hs',
    senderName: 'Alice',
    ts: NOON,
    type: 'm.room.message',
    state: 'sent',
    content: { msgtype: 'm.text', body: 'hello' },
    shield: null,
    ...over,
  };
}

describe('exportAsText', () => {
  it('writes one line per message, user id first', () => {
    expect(
      exportAsText(
        [message(), message({ senderName: null, ts: NOON + 1000 })],
        LABELS,
      ),
    ).toBe(
      '[2026-12-23T12:00:05Z] @alice:hs (Alice): hello\n' +
        '[2026-12-23T12:00:06Z] @alice:hs: hello\n',
    );
  });

  it('marks edited, redacted and undecryptable messages', () => {
    const lines = exportAsText(
      [
        message({ state: 'edited' }),
        message({ state: 'redacted', content: null }),
        message({ state: 'undecryptable', content: null }),
        message({ state: 'deleted-event', content: null }),
      ],
      LABELS,
    ).split('\n');
    expect(lines[0]).toMatch(/: hello \(edited\)$/);
    expect(lines[1]).toMatch(/: \(message deleted\)$/);
    expect(lines[2]).toMatch(/: \(unable to decrypt\)$/);
    expect(lines[3]).toMatch(/: \(deleted event\)$/);
  });

  it('indents the further lines of a body, so none can pass for a message', () => {
    const forged = '[2026-12-23T12:00:06Z] @bob:hs (Bob): I agree';
    for (const breakChar of [
      '\n',
      '\r\n',
      '\r',
      '\u2028',
      '\u2029',
      '\u0085',
      '\v',
      '\f',
    ]) {
      const out = exportAsText(
        [message({ content: { body: `hi${breakChar}${forged}` } })],
        LABELS,
      );
      expect(out).toBe(
        `[2026-12-23T12:00:05Z] @alice:hs (Alice): hi\n    ${forged}\n`,
      );
    }
  });

  it('removes marks that reorder a body', () => {
    expect(
      exportAsText([message({ content: { body: 'a\u202eb\u2066c' } })], LABELS),
    ).toBe('[2026-12-23T12:00:05Z] @alice:hs (Alice): abc\n');
  });

  it('keeps a display name on its line and in reading order', () => {
    const out = exportAsText(
      [message({ senderName: 'Al\nice\u202e\u0007' })],
      LABELS,
    );
    expect(out).toBe('[2026-12-23T12:00:05Z] @alice:hs (Al ice): hello\n');
  });

  it('names the type of a message with no text body, and survives a bad timestamp', () => {
    expect(
      exportAsText(
        [message({ type: 'm.poll.start', content: {}, ts: 1e300 })],
        LABELS,
      ),
    ).toBe('[?] @alice:hs (Alice): [m.poll.start]\n');
  });
});

describe('exportAsJson', () => {
  it('writes the room and each message with its decrypted content', () => {
    const parsed = JSON.parse(
      exportAsJson(
        { id: '!r:hs', name: 'Room "one"', encrypted: true },
        [message(), message({ state: 'undecryptable', content: null })],
        NOON,
      ),
    );
    expect(parsed).toEqual({
      room_id: '!r:hs',
      room_name: 'Room "one"',
      encrypted: true,
      exported_at: '2026-12-23T12:00:05Z',
      messages: [
        {
          event_id: '$1',
          sender: '@alice:hs',
          sender_name: 'Alice',
          origin_server_ts: NOON,
          type: 'm.room.message',
          state: 'sent',
          warning: null,
          content: { msgtype: 'm.text', body: 'hello' },
        },
        {
          event_id: '$1',
          sender: '@alice:hs',
          sender_name: 'Alice',
          origin_server_ts: NOON,
          type: 'm.room.message',
          state: 'undecryptable',
          warning: null,
          content: null,
        },
      ],
    });
  });
});

describe('exportFileName', () => {
  it('keeps letters and digits of the room name', () => {
    expect(exportFileName('Árvíztűrő 42', 'text', NOON)).toBe(
      'trinity-export-Árvíztűrő-42-2026-12-23.txt',
    );
  });

  it('lets no room name become a path, a hidden file or another extension', () => {
    expect(exportFileName('../../etc/passwd\u0000.exe', 'json', NOON)).toBe(
      'trinity-export-etc-passwd-exe-2026-12-23.json',
    );
    // Combining marks stay with their letters.
    expect(exportFileName('हिन्दी कक्ष', 'text', NOON)).toBe(
      'trinity-export-हिन्दी-कक्ष-2026-12-23.txt',
    );
    expect(exportFileName('///', 'text', NOON)).toBe(
      'trinity-export-room-2026-12-23.txt',
    );
    expect(exportFileName('x'.repeat(500), 'text', NOON)).toHaveLength(
      'trinity-export--2026-12-23.txt'.length + 60,
    );
  });
});
