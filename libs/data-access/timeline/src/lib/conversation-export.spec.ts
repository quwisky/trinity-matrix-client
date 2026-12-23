import { firstValueFrom, lastValueFrom, toArray } from 'rxjs';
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
  historyServer,
  lock,
  page,
  settle,
  text,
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

async function run(s: HistoryServer, range: ExportRange) {
  const steps = await lastValueFrom(
    exportHistory(s.client, s.room, range).pipe(toArray()),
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
      sender: '@alice:hs',
      senderName: 'Alice',
      ts: 10,
      type: 'm.room.message',
      state: 'sent',
      content: { msgtype: 'm.text', body: 'secret $m1' },
    });
    expect(s.room.getLiveTimeline().getEvents()).toHaveLength(0);
  });

  it('stops at the start date and asks for no page past it', async () => {
    const s = historyServer();
    s.pages.set(
      'b:null',
      page([encrypted('$m4', 40), encrypted('$m3', 30)], 'p2'),
    );
    s.pages.set(
      'b:p2',
      page([encrypted('$m2', 20), encrypted('$m1', 10)], 'p3'),
    );
    const { ids, done } = await run(s, { kind: 'since', ts: 20 });
    expect(ids).toEqual(['$m2', '$m3', '$m4']);
    expect(done.truncated).toBe(false);
    expect(s.backwardFroms()).toEqual([null, 'p2']);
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
    const subscription = exportHistory(s.client, s.room, {
      kind: 'all',
    }).subscribe((step) => steps.push(step));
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
    const read = exportHistory(s.client, s.room, { kind: 'last', count: 1 });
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

  it('keeps undecryptable and redacted messages, marked, with no content', async () => {
    const s = historyServer();
    lock(s, '$locked');
    s.pages.set(
      'b:null',
      page([
        encrypted('$locked', 30),
        {
          ...text('$gone', 20),
          content: {},
          unsigned: { redacted_because: { ...text('$x', 21), unsigned: {} } },
        },
        text('$plain', 10),
      ]),
    );
    const { done } = await run(s, { kind: 'all' });
    expect(
      done.messages.map(({ eventId, state, content }) => [
        eventId,
        state,
        content,
      ]),
    ).toEqual([
      ['$plain', 'sent', { msgtype: 'm.text', body: 'plain $plain' }],
      ['$gone', 'redacted', null],
      ['$locked', 'undecryptable', null],
    ]);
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

  it('fails when a page fails', async () => {
    const s = historyServer();
    await expect(
      lastValueFrom(exportHistory(s.client, s.room, { kind: 'all' })),
    ).rejects.toBeTruthy();
  });
});
