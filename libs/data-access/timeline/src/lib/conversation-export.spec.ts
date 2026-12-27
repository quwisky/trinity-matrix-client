import { MatrixEventEvent } from 'matrix-js-sdk';
import { firstValueFrom, lastValueFrom, tap, toArray } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EXPORT_MESSAGE_LIMIT,
  exportHistory,
  type ExportRange,
  type ExportStep,
} from './conversation-export';
import {
  edit,
  encrypted,
  held,
  json,
  historyServer,
  lock,
  page,
  refusal,
  settle,
  text,
  unlock,
  type HistoryServer,
} from './history.spec-harness';

/** Two pages, newest first: m4, m3 | m2, m1. The first request carries no token. */
function twoPages(s: HistoryServer): void {
  s.pages.set(
    'b:null',
    page([encrypted('$m4', 40), encrypted('$m3', 30)], 'p2'),
  );
  s.pages.set('b:p2', page([encrypted('$m2', 20), encrypted('$m1', 10)]));
}

/** Short waits: a real export gives keys seconds to arrive and a failed page a second. */
const FAST = { decryptQuietMs: 20, retryMs: 1 };

async function run(s: HistoryServer, range: ExportRange) {
  const steps = await lastValueFrom(
    exportHistory(s.client, s.room, range, FAST).pipe(toArray()),
  );
  const done = steps.at(-1) as Extract<ExportStep, { kind: 'done' }>;
  return { steps, done, ids: done.messages.map((message) => message.eventId) };
}

describe('exportHistory', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the whole room oldest first, reporting progress, without growing the room', async () => {
    const s = historyServer();
    twoPages(s);
    const { steps, done, ids } = await run(s, { kind: 'all' });
    expect(ids).toEqual(['$m1', '$m2', '$m3', '$m4']);
    expect(steps.slice(0, -1)).toEqual([
      { kind: 'progress', messages: 2 },
      { kind: 'progress', messages: 4 },
    ]);
    expect(done.truncated).toBe(false);
    expect(done.messages[0]).toEqual({
      eventId: '$m1',
      shield: null,
      sender: '@alice:hs',
      senderName: 'Alice',
      ts: 10,
      type: 'm.room.message',
      state: 'sent',
      content: { msgtype: 'm.text', body: 'secret $m1' },
    });
    expect(s.room.getLiveTimeline().getEvents()).toHaveLength(0);
  });

  it('looks up what came before encryption once, not for every clear message', async () => {
    const s = historyServer();
    s.pages.set('b:null', page([text('$m3', 30), text('$m2', 20)], 'p2'));
    s.pages.set('b:p2', page([text('$m1', 10)]));
    vi.spyOn(s.room, 'hasEncryptionStateEvent').mockReturnValue(true);
    const timeline = vi.spyOn(s.room, 'getLiveTimeline');
    const { done } = await run(s, { kind: 'all' });
    expect(done.messages.map(({ shield }) => shield?.level)).toEqual([
      'unencrypted',
      'unencrypted',
      'unencrypted',
    ]);
    expect(timeline).toHaveBeenCalledOnce();
  });

  it('filters by the start date and stops at the first page wholly before it', async () => {
    const s = historyServer();
    // $old carries an old timestamp among newer messages, as another server's clock can.
    s.pages.set(
      'b:null',
      page([encrypted('$m4', 40), encrypted('$old', 5)], 'p2'),
    );
    s.pages.set(
      'b:p2',
      page([encrypted('$m3', 30), encrypted('$m2', 20)], 'p3'),
    );
    s.pages.set(
      'b:p3',
      page([encrypted('$m1', 10), encrypted('$m0', 9)], 'p4'),
    );
    const { ids, done } = await run(s, { kind: 'since', ts: 20 });
    expect(ids).toEqual(['$m2', '$m3', '$m4']);
    expect(done.truncated).toBe(false);
    expect(s.backwardFroms()).toEqual([null, 'p2', 'p3']);
  });

  it('stops at the newest N messages', async () => {
    const s = historyServer();
    twoPages(s);
    const { ids, done } = await run(s, { kind: 'last', count: 1 });
    expect(ids).toEqual(['$m4']);
    expect(done.truncated).toBe(false);
    expect(s.backwardFroms()).toEqual([null]);
  });

  it('asks for no further page once unsubscribed', async () => {
    const s = historyServer();
    const first = held();
    s.pages.set('b:null', first.answer);
    s.pages.set('b:p2', page([encrypted('$m1', 10)]));
    const steps: ExportStep[] = [];
    const subscription = exportHistory(
      s.client,
      s.room,
      { kind: 'all' },
      FAST,
    ).subscribe((step) => steps.push(step));
    await settle();
    subscription.unsubscribe();
    first.send({ chunk: [encrypted('$m2', 20)], start: 'x', end: 'p2' });
    await settle();
    await settle();
    expect(steps).toEqual([]);
    expect(s.backwardFroms()).toEqual([null]);
  });

  it('reads again for each subscription', async () => {
    const s = historyServer();
    twoPages(s);
    const read = exportHistory(
      s.client,
      s.room,
      { kind: 'last', count: 1 },
      FAST,
    );
    await lastValueFrom(read);
    await lastValueFrom(read);
    expect(s.backwardFroms()).toEqual([null, null]);
  });

  it('applies an edit met before its message and leaves reactions out', async () => {
    const s = historyServer();
    const fixed = edit('$e1', 30, '$m1', 'fixed');
    s.clear.set('$e1', fixed.clear);
    s.clear.set('$r1', { type: 'm.reaction', content: {} });
    s.pages.set(
      'b:null',
      page([encrypted('$r1', 40), fixed.wire, encrypted('$m1', 10)]),
    );
    const { done } = await run(s, { kind: 'all' });
    expect(done.messages).toHaveLength(1);
    expect(done.messages[0]).toMatchObject({
      eventId: '$m1',
      state: 'edited',
      content: { msgtype: 'm.text', body: 'fixed' },
    });
  });

  it("applies the sender's edit, though someone else sent a later one", async () => {
    const s = historyServer();
    const fixed = edit('$e1', 30, '$m1', 'fixed');
    const other = edit('$x1', 40, '$m1', 'not theirs', '@carol:hs');
    const late = edit('$e2', 31, '$m2', 'fixed late');
    const otherLate = edit('$x2', 41, '$m2', 'not theirs', '@carol:hs');
    for (const { wire, clear } of [fixed, other, late, otherLate]) {
      s.clear.set(wire.event_id, clear);
    }
    lock(s, '$e2');
    lock(s, '$x2');
    s.pages.set(
      'b:null',
      page([
        otherLate.wire,
        other.wire,
        late.wire,
        fixed.wire,
        encrypted('$m2', 20),
        encrypted('$m1', 10),
      ]),
    );
    const steps: ExportStep[] = [];
    const finished = lastValueFrom(
      exportHistory(
        s.client,
        s.room,
        { kind: 'all' },
        { decryptQuietMs: 200, retryMs: 1 },
      ).pipe(tap((step) => steps.push(step))),
    );
    await vi.waitFor(() =>
      expect(steps).toContainEqual({ kind: 'decrypting', pending: 2 }),
    );
    await unlock(s, '$e2');
    await unlock(s, '$x2');
    const done = (await finished) as Extract<ExportStep, { kind: 'done' }>;
    expect(
      done.messages.map(({ eventId, content }) => [eventId, content?.['body']]),
    ).toEqual([
      ['$m1', 'fixed'],
      ['$m2', 'fixed late'],
    ]);
  });

  const redacted = (event: ReturnType<typeof text>) => ({
    ...event,
    content: {},
    unsigned: { redacted_because: { ...text('$x', 21), unsigned: {} } },
  });

  it('keeps undecryptable and deleted messages, marked, with no content', async () => {
    const s = historyServer();
    lock(s, '$locked');
    s.pages.set(
      'b:null',
      page([
        encrypted('$locked', 40),
        redacted(encrypted('$goneEncrypted', 30)),
        redacted(text('$gone', 20)),
        text('$plain', 10),
      ]),
    );
    const { done, steps } = await run(s, { kind: 'all' });
    expect(
      done.messages.map(({ eventId, state, content }) => [
        eventId,
        state,
        content,
      ]),
    ).toEqual([
      ['$plain', 'sent', { msgtype: 'm.text', body: 'plain $plain' }],
      ['$gone', 'redacted', null],
      ['$goneEncrypted', 'deleted-event', null],
      ['$locked', 'undecryptable', null],
    ]);
    expect(steps).toContainEqual({ kind: 'decrypting', pending: 1 });
  });

  it('does not count a deleted encrypted event toward the newest N', async () => {
    const s = historyServer();
    s.pages.set(
      'b:null',
      page([
        encrypted('$m3', 30),
        redacted(encrypted('$gone', 25)),
        encrypted('$m2', 20),
        encrypted('$m1', 10),
      ]),
    );
    const { ids } = await run(s, { kind: 'last', count: 2 });
    expect(ids).toEqual(['$m2', '$gone', '$m3']);
  });

  it('waits for a key that arrives after the page was read', async () => {
    const s = historyServer();
    lock(s, '$late');
    lock(s, '$never');
    s.pages.set(
      'b:null',
      page([encrypted('$never', 30), encrypted('$late', 20), text('$m1', 10)]),
    );
    const steps: ExportStep[] = [];
    const finished = lastValueFrom(
      exportHistory(
        s.client,
        s.room,
        { kind: 'all' },
        {
          decryptQuietMs: 200,
          retryMs: 1,
        },
      ).pipe(
        tap((step) => steps.push(step)),
        toArray(),
      ),
    );
    await vi.waitFor(() =>
      expect(steps).toContainEqual({ kind: 'decrypting', pending: 2 }),
    );
    await unlock(s, '$late');
    const done = (await finished).at(-1) as Extract<
      ExportStep,
      { kind: 'done' }
    >;
    expect(steps).toContainEqual({ kind: 'decrypting', pending: 1 });
    expect(done.messages.map(({ eventId, state }) => [eventId, state])).toEqual(
      [
        ['$m1', 'sent'],
        ['$late', 'sent'],
        ['$never', 'undecryptable'],
      ],
    );
    expect(done.messages[1].content).toEqual({
      msgtype: 'm.text',
      body: 'secret $late',
    });
  });

  it('stops waiting for keys once unsubscribed', async () => {
    const s = historyServer();
    lock(s, '$never');
    s.pages.set('b:null', page([encrypted('$never', 30)]));
    const steps: ExportStep[] = [];
    const subscription = exportHistory(
      s.client,
      s.room,
      { kind: 'all' },
      {
        decryptQuietMs: 60_000,
        retryMs: 1,
      },
    ).subscribe((step) => steps.push(step));
    await vi.waitFor(() =>
      expect(steps).toContainEqual({ kind: 'decrypting', pending: 1 }),
    );
    const listeners = (): number | undefined =>
      s.mapped.get('$never')?.listenerCount(MatrixEventEvent.Decrypted);
    expect(listeners()).toBe(1);
    subscription.unsubscribe();
    expect(listeners()).toBe(0);
  });

  it('applies an edit whose key arrives late, and gives an undecryptable edit no row', async () => {
    const s = historyServer();
    const late = edit('$late', 40, '$m1', 'fixed late');
    const never = edit('$never', 30, '$m2', 'never read');
    s.clear.set('$late', late.clear);
    lock(s, '$late');
    lock(s, '$never');
    s.pages.set(
      'b:null',
      page([late.wire, never.wire, encrypted('$m2', 20), encrypted('$m1', 10)]),
    );
    const steps: ExportStep[] = [];
    const finished = lastValueFrom(
      exportHistory(
        s.client,
        s.room,
        { kind: 'all' },
        {
          decryptQuietMs: 200,
          retryMs: 1,
        },
      ).pipe(tap((step) => steps.push(step))),
    );
    await vi.waitFor(() =>
      expect(steps).toContainEqual({ kind: 'decrypting', pending: 2 }),
    );
    await unlock(s, '$late');
    const done = (await finished) as Extract<ExportStep, { kind: 'done' }>;
    expect(
      done.messages.map(({ eventId, state, content }) => [
        eventId,
        state,
        content?.['body'],
      ]),
    ).toEqual([
      ['$m1', 'edited', 'fixed late'],
      ['$m2', 'sent', 'secret $m2'],
    ]);
  });

  it('names the message a reply answers, through an edit, but not a thread fallback', async () => {
    const s = historyServer();
    const answers = { 'm.in_reply_to': { event_id: '$m1' } };
    const fixed = edit('$e1', 50, '$reply', 'fixed');
    s.clear.set('$e1', fixed.clear);
    s.pages.set(
      'b:null',
      page([
        fixed.wire,
        encrypted('$threaded', 40, {
          'm.relates_to': {
            rel_type: 'm.thread',
            event_id: '$m1',
            is_falling_back: true,
            ...answers,
          },
        }),
        encrypted('$reply', 20, { 'm.relates_to': answers }),
        encrypted('$m1', 10),
      ]),
    );
    const { done } = await run(s, { kind: 'all' });
    expect(
      done.messages.map(({ eventId, state, replyTo }) => [
        eventId,
        state,
        replyTo,
      ]),
    ).toEqual([
      ['$m1', 'sent', undefined],
      ['$reply', 'edited', '$m1'],
      ['$threaded', 'sent', undefined],
    ]);
  });

  it('leaves the address and key of an attachment out', async () => {
    const s = historyServer();
    const file = { url: 'mxc://hs/secret', key: { k: 'KEY' }, iv: 'IV' };
    s.clear.set('$img', {
      type: 'm.room.message',
      content: {
        msgtype: 'm.image',
        body: 'photo.jpg',
        file,
        url: 'mxc://hs/plain',
        info: {
          w: 10,
          thumbnail_file: file,
          thumbnail_url: 'mxc://hs/thumb',
        },
        'org.matrix.msc1767.file': { url: 'mxc://hs/voice', file, name: 'v' },
        nested: [{ deeper: { thumbnail_file: file, kept: 1 } }],
      },
    });
    s.pages.set('b:null', page([encrypted('$img', 10)]));
    const { done } = await run(s, { kind: 'all' });
    expect(done.messages[0].content).toEqual({
      msgtype: 'm.image',
      body: 'photo.jpg',
      info: { w: 10 },
      'org.matrix.msc1767.file': { name: 'v' },
      nested: [{ deeper: { kept: 1 } }],
    });
    expect(JSON.stringify(done)).not.toMatch(/KEY|mxc:/);
  });

  it('reads a page again after a failure that may pass, waiting as a 429 asks', async () => {
    const s = historyServer();
    const answers = [
      refusal(500, 'M_UNKNOWN'),
      () => json({ errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: 5 }, 429),
      page([encrypted('$m1', 10)]),
    ];
    s.pages.set('b:null', () => (answers.shift() as () => Promise<Response>)());
    const { ids } = await run(s, { kind: 'all' });
    expect(ids).toEqual(['$m1']);
    expect(s.backwardFroms()).toEqual([null, null, null]);
  });

  it('fails at once when a 429 asks for a longer wait than the export gives', async () => {
    const s = historyServer();
    s.pages.set('b:null', () =>
      json({ errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: 3_600_000 }, 429),
    );
    await expect(run(s, { kind: 'all' })).rejects.toBeTruthy();
    expect(s.backwardFroms()).toEqual([null]);
  });

  it('retries on its own schedule when a 429 names no usable wait', async () => {
    const s = historyServer();
    const answers = [
      () => json({ errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: 'soon' }, 429),
      page([encrypted('$m1', 10)]),
    ];
    s.pages.set('b:null', () => (answers.shift() as () => Promise<Response>)());
    const { ids } = await run(s, { kind: 'all' });
    expect(ids).toEqual(['$m1']);
  });

  it('fails at once when the server refuses, and after the retries when it keeps failing', async () => {
    const refused = historyServer();
    refused.pages.set('b:null', refusal(403, 'M_FORBIDDEN'));
    await expect(run(refused, { kind: 'all' })).rejects.toBeTruthy();
    expect(refused.backwardFroms()).toEqual([null]);

    const down = historyServer();
    down.pages.set('b:null', refusal(502, 'M_UNKNOWN'));
    await expect(run(down, { kind: 'all' })).rejects.toBeTruthy();
    expect(down.backwardFroms()).toHaveLength(4);
  });

  it('stops at the message limit and says the room holds more', async () => {
    const s = historyServer();
    const chunk = [encrypted('$m2', 20), encrypted('$m1', 10)];
    // The same page for ever: only the limit ends the read.
    let n = 0;
    vi.spyOn(s.client, 'createMessagesRequest').mockImplementation(
      async () => ({
        chunk: Array.from({ length: 5000 }, () => ({
          ...chunk[0],
          event_id: `$n${n++}`,
        })),
        start: 'x',
        end: `t${n}`,
      }),
    );
    const done = (await firstValueFrom(
      exportHistory(s.client, s.room, { kind: 'all' }).pipe(toArray()),
    ).then((steps) => steps.at(-1))) as Extract<ExportStep, { kind: 'done' }>;
    expect(done.messages).toHaveLength(EXPORT_MESSAGE_LIMIT);
    expect(done.truncated).toBe(true);
  });
});
