import {
  ClientEvent,
  EventStatus,
  EventTimeline,
  MatrixEvent,
  MatrixEventEvent,
  RoomEvent,
  type IRoomEvent,
} from 'matrix-js-sdk';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryScan, type HeldScan } from './history-scan';
import {
  ALICE,
  ME,
  ROOM,
  edit,
  encrypted,
  held,
  historyServer,
  json,
  loadIntoRoom,
  lock,
  page,
  refusal,
  settle,
  text,
  unlock,
  type HistoryServer,
} from './history.spec-harness';
import type { HistoryRecord } from './history-pages';

const ids = (scan: HistoryScan) => scan.records().map((r) => r.eventId);

async function finish(scan: HistoryScan): Promise<void> {
  for (let i = 0; i < 50 && scan.state() === 'scanning'; i++) await settle();
}

function record(eventId: string, ts: number): HistoryRecord {
  return {
    eventId,
    sender: ALICE,
    ts,
    body: `kept ${eventId}`,
    shield: null,
    threadRootId: null,
  };
}

/** Two pages: `$m3, $m2` from `t0`, then `$m1` at the room's start. */
function twoPages(s: HistoryServer): void {
  s.pages.set('b:t0', page([encrypted('$m3', 30), encrypted('$m2', 20)], 't1'));
  s.pages.set('b:t1', page([encrypted('$m1', 10)]));
}

/** Sync's report of an event, which joins no timeline when the room lacks its target. */
const hear = (s: HistoryServer, wire: IRoomEvent) =>
  s.client.emit(ClientEvent.Event, new MatrixEvent(wire));
const redact = (s: HistoryServer, redacts: string) =>
  hear(s, {
    event_id: `$red-${redacts}`,
    room_id: ROOM,
    type: 'm.room.redaction',
    sender: ALICE,
    origin_server_ts: 60,
    redacts,
    content: { redacts },
  } as IRoomEvent);

afterEach(() => vi.restoreAllMocks());

describe('HistoryScan', () => {
  it('reads back from the live timeline to the room start, one page at a time', async () => {
    const s = historyServer();
    twoPages(s);
    const scan = new HistoryScan(s.client, s.room);
    expect(scan.state()).toBe('idle');

    scan.start();
    expect(scan.state()).toBe('scanning');
    await finish(scan);

    expect(scan.state()).toBe('done');
    expect(s.backwardFroms()).toEqual(['t0', 't1']);
    expect(s.maxInFlight()).toBe(1);
    expect(ids(scan)).toEqual(['$m3', '$m2', '$m1']);
    expect(scan.records()[0].body).toBe('secret $m3');
    expect(scan.reachedTs()).toBe(10);
    expect(scan.scanned()).toBe(3);
    expect(s.room.getLiveTimeline().getEvents()).toHaveLength(0);
  });

  it('asks for the next page only once the last one has arrived', async () => {
    const s = historyServer();
    const first = held();
    s.pages.set('b:t0', first.answer);
    s.pages.set('b:t1', page([]));
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await settle();
    expect(s.backwardFroms()).toEqual(['t0']);

    first.send({ chunk: [encrypted('$m', 5)], end: 't1' });
    await finish(scan);
    expect(s.backwardFroms()).toEqual(['t0', 't1']);
  });

  it('is done without a request when the room has no older history', async () => {
    const s = historyServer();
    s.room.getLiveTimeline().setPaginationToken(null, EventTimeline.BACKWARDS);
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await settle();

    expect(scan.state()).toBe('done');
    expect(s.backwardFroms()).toEqual([]);
  });

  it('ends when the server hands back the token it was given', async () => {
    const s = historyServer();
    s.pages.set('b:t0', page([encrypted('$m', 5)], 't0'));
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await finish(scan);

    expect(scan.state()).toBe('done');
    expect(s.backwardFroms()).toEqual(['t0']);
  });

  it('starts from the loaded messages and never holds an id twice', async () => {
    const s = historyServer();
    await loadIntoRoom(s, [text('$new', 50)]);
    s.pages.set('b:t0', page([text('$new', 50), encrypted('$m2', 20)], 't1'));
    s.pages.set('b:t1', page([encrypted('$m2', 20), encrypted('$m1', 10)]));
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    expect(ids(scan)).toEqual(['$new']);
    await finish(scan);

    expect(ids(scan)).toEqual(['$new', '$m2', '$m1']);
  });

  it('keeps a page that lands after stop and resumes after it', async () => {
    const s = historyServer();
    const first = held();
    s.pages.set('b:t0', first.answer);
    s.pages.set('b:t1', page([encrypted('$m1', 10)]));
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await settle();
    scan.stop();
    expect(scan.state()).toBe('stopped');
    first.send({ chunk: [encrypted('$m2', 20)], end: 't1' });
    await settle();

    expect(ids(scan)).toEqual(['$m2']);
    expect(s.backwardFroms()).toEqual(['t0']);
    expect(scan.held()).toEqual({
      records: scan.records(),
      resumeToken: 't1',
      done: false,
      gaps: [],
      unreadableIds: [],
    });

    scan.start();
    await finish(scan);
    expect(s.backwardFroms()).toEqual(['t0', 't1']);
    expect(ids(scan)).toEqual(['$m2', '$m1']);
    expect(scan.state()).toBe('done');
  });

  it('waits for a page stop left in flight before asking for another', async () => {
    const s = historyServer();
    const first = held();
    s.pages.set('b:t0', first.answer);
    s.pages.set('b:t1', page([encrypted('$m1', 10)]));
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await settle();
    scan.stop();
    scan.start();
    await settle();
    expect(s.backwardFroms()).toEqual(['t0']);

    first.send({ chunk: [encrypted('$m2', 20)], end: 't1' });
    await finish(scan);
    expect(s.backwardFroms()).toEqual(['t0', 't1']);
    expect(s.maxInFlight()).toBe(1);
    expect(ids(scan)).toEqual(['$m2', '$m1']);
  });

  it('fails on a refused page and retries the same token on start', async () => {
    const s = historyServer();
    let refuse = true;
    s.pages.set('b:t0', () =>
      refuse
        ? json({ errcode: 'M_UNKNOWN', error: 'down' }, 500)
        : page([encrypted('$m', 5)])(),
    );
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await finish(scan);
    expect(scan.state()).toBe('failed');

    refuse = false;
    scan.start();
    await finish(scan);
    expect(s.backwardFroms()).toEqual(['t0', 't0']);
    expect(scan.state()).toBe('done');
    expect(ids(scan)).toEqual(['$m']);
  });

  it('gives an original the newer edit seen before it', async () => {
    const s = historyServer();
    const newer = edit('$e', 20, '$orig', 'edited');
    s.clear.set('$e', newer.clear);
    s.pages.set('b:t0', page([newer.wire], 't1'));
    s.pages.set('b:t1', page([encrypted('$orig', 5)]));
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await finish(scan);

    expect(scan.records().map((r) => r.body)).toEqual(['edited']);
  });

  it('ignores an edit from someone other than the sender', async () => {
    const s = historyServer();
    const forged = edit('$e', 20, '$orig', 'forged', '@mallory:hs');
    s.clear.set('$e', forged.clear);
    s.pages.set('b:t0', page([forged.wire], 't1'));
    s.pages.set('b:t1', page([encrypted('$orig', 5)]));
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await finish(scan);

    expect(scan.records().map((r) => r.body)).toEqual(['secret $orig']);
  });

  it('keeps the bundled edit of an original over an edit seen before it', async () => {
    const s = historyServer();
    const seen = edit('$e2', 20, '$orig', 'seen');
    const bundled = edit('$e1', 10, '$orig', 'bundled');
    s.clear.set('$e2', seen.clear).set('$e1', bundled.clear);
    s.pages.set('b:t0', page([seen.wire], 't1'));
    s.pages.set(
      'b:t1',
      page([
        {
          ...encrypted('$orig', 5),
          unsigned: { 'm.relations': { 'm.replace': bundled.wire } },
        } as IRoomEvent,
      ]),
    );
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await finish(scan);

    expect(scan.records().map((r) => r.body)).toEqual(['bundled']);
  });

  it('adds an unreadable message once its key arrives', async () => {
    const s = historyServer();
    lock(s, '$x');
    lock(s, '$e');
    s.pages.set(
      'b:t0',
      page([
        encrypted('$m', 20),
        edit('$e', 15, '$m', 'unread edit').wire,
        encrypted('$x', 10),
      ]),
    );
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await finish(scan);
    expect(ids(scan)).toEqual(['$m']);
    // The edit is held for later but is not an unreadable message.
    expect(scan.unreadable()).toBe(1);

    await s.mapped.get('$x')?.attemptDecryption(s.crypto, { isRetry: true });
    expect(ids(scan)).toEqual(['$m']);
    expect(scan.unreadable()).toBe(1);

    await unlock(s, '$x');

    expect(ids(scan)).toEqual(['$m', '$x']);
    expect(scan.records()[1].body).toBe('secret $x');
    expect(scan.unreadable()).toBe(0);
    expect(s.mapped.get('$x')?.listenerCount(MatrixEventEvent.Decrypted)).toBe(
      0,
    );
  });

  it('drops a scanned message the room hears is redacted', async () => {
    const s = historyServer();
    s.pages.set('b:t0', page([encrypted('$m', 20), encrypted('$k', 10)]));
    const scan = new HistoryScan(s.client, s.room);
    scan.start();
    await finish(scan);

    redact(s, '$m');

    expect(ids(scan)).toEqual(['$k']);
  });

  it('forgets an unreadable message the room hears is redacted', async () => {
    const s = historyServer();
    lock(s, '$m');
    s.pages.set('b:t0', page([encrypted('$m', 20), encrypted('$k', 10)]));
    const scan = new HistoryScan(s.client, s.room);
    scan.start();
    await finish(scan);
    expect(scan.unreadable()).toBe(1);

    redact(s, '$m');
    expect(scan.unreadable()).toBe(0);
    expect(s.mapped.get('$m')?.listenerCount(MatrixEventEvent.Decrypted)).toBe(
      0,
    );

    await unlock(s, '$m');
    expect(ids(scan)).toEqual(['$k']);
  });

  it('keeps an unencrypted edit from replacing an encrypted original', async () => {
    const s = historyServer();
    const forged = edit('$e', 20, '$orig', 'in the clear');
    s.pages.set(
      'b:t0',
      page(
        [
          {
            ...forged.wire,
            type: 'm.room.message',
            content: {
              ...forged.clear.content,
              'm.relates_to': { rel_type: 'm.replace', event_id: '$orig' },
            },
          },
        ],
        't1',
      ),
    );
    s.pages.set('b:t1', page([encrypted('$orig', 5)]));
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await finish(scan);

    expect(scan.records().map((r) => r.body)).toEqual(['secret $orig']);
  });

  it('is done when a stop lands while the last page is in flight', async () => {
    const s = historyServer();
    const last = held();
    s.pages.set('b:t0', last.answer);
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await settle();
    scan.stop();
    last.send({ chunk: [encrypted('$m', 5)] });
    await settle();

    expect(scan.state()).toBe('done');
    expect(scan.held()).toEqual({
      records: scan.records(),
      resumeToken: null,
      done: true,
      gaps: [],
      unreadableIds: [],
    });
  });

  it('takes nothing from a page that lands after dispose and leaves no listener', async () => {
    const s = historyServer();
    lock(s, '$x');
    const timelineListeners = s.room.listenerCount(RoomEvent.Timeline);
    const first = held();
    s.pages.set('b:t0', first.answer);
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await settle();
    scan.dispose();
    first.send({
      chunk: [encrypted('$m', 20), encrypted('$x', 10)],
      end: 't1',
    });
    await settle();
    await settle();

    expect(scan.records()).toEqual([]);
    expect(scan.unreadable()).toBe(0);
    expect(s.backwardFroms()).toEqual(['t0']);
    expect(s.room.listenerCount(RoomEvent.Timeline)).toBe(timelineListeners);
    expect(s.mapped.get('$x')?.listenerCount(MatrixEventEvent.Decrypted)).toBe(
      0,
    );
  });

  it('lets go of unreadable messages on dispose and hands its records over', async () => {
    const s = historyServer();
    lock(s, '$x');
    s.pages.set('b:t0', page([encrypted('$m', 20), encrypted('$x', 10)]));
    const scan = new HistoryScan(s.client, s.room);
    scan.start();
    await finish(scan);

    scan.dispose();
    await unlock(s, '$x');

    expect(ids(scan)).toEqual(['$m']);
    expect(s.mapped.get('$x')?.listenerCount(MatrixEventEvent.Decrypted)).toBe(
      0,
    );
    expect(scan.unreadable()).toBe(1);
    expect(scan.held()).toEqual({
      records: scan.records(),
      resumeToken: null,
      done: true,
      gaps: [],
      unreadableIds: ['$x'],
    });
  });

  it('holds seed records before start and fetches nothing for a finished seed', async () => {
    const s = historyServer();
    await loadIntoRoom(s, [text('$old', 5)]);
    const seed: HeldScan = {
      records: [record('$old', 5)],
      resumeToken: null,
      done: true,
      gaps: [],
      unreadableIds: [],
    };
    const scan = new HistoryScan(s.client, s.room, seed);
    expect(ids(scan)).toEqual(['$old']);
    expect(scan.state()).toBe('done');

    scan.start();
    await settle();

    expect(s.backwardFroms()).toEqual([]);
    expect(ids(scan)).toEqual(['$old']);
  });

  it('resumes a seed from its token', async () => {
    const s = historyServer();
    await loadIntoRoom(s, [text('$old', 5)]);
    lock(s, '$x');
    s.pages.set(
      'b:t5',
      page([encrypted('$old', 5), encrypted('$older', 4), encrypted('$x', 3)]),
    );
    const scan = new HistoryScan(s.client, s.room, {
      records: [record('$old', 5)],
      resumeToken: 't5',
      done: false,
      gaps: [],
      unreadableIds: ['$u1', '$u2'],
    });
    expect(scan.unreadable()).toBe(2);
    expect(scan.state()).toBe('stopped');

    scan.start();
    await finish(scan);

    expect(scan.unreadable()).toBe(3);

    expect(s.backwardFroms()).toEqual(['t5']);
    expect(ids(scan)).toEqual(['$old', '$older']);
    expect(scan.records()[0].body).toBe('kept $old');
  });

  it('never logs a message body', async () => {
    const s = historyServer();
    const calls = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (level) => vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    s.locked.add('$x');
    const changed = edit('$e', 30, '$m', 'secret edit');
    s.clear.set('$e', changed.clear);
    s.pages.set(
      'b:t0',
      page([changed.wire, encrypted('$m', 20), encrypted('$x', 10)], 't1'),
    );
    s.pages.set('b:t1', () =>
      json({ errcode: 'M_UNKNOWN', error: 'down' }, 500),
    );
    const scan = new HistoryScan(s.client, s.room);

    scan.start();
    await finish(scan);
    await unlock(s, '$x');

    expect(scan.records().map((r) => r.body)).toEqual([
      'secret edit',
      'secret $x',
    ]);
    const logged = calls
      .flatMap((spy) => spy.mock.calls)
      .map((args) => inspect(args, { depth: 6 }));
    expect(logged.filter((line) => line.includes('secret'))).toEqual([]);
  });
  describe('as the room moves on', () => {
    /** A finished scan of `$m2, $m1` from `t0`. */
    async function finished(s: HistoryServer): Promise<HistoryScan> {
      s.pages.set('b:t0', page([encrypted('$m2', 20), encrypted('$m1', 10)]));
      const scan = new HistoryScan(s.client, s.room);
      scan.start();
      await finish(scan);
      return scan;
    }

    it('keeps a message that arrives after the start once the live timeline lets it go', async () => {
      const s = historyServer();
      const scan = await finished(s);
      const replace = vi.spyOn(scan['recordsSignal'], 'update');

      await loadIntoRoom(s, [text('$a', 60), text('$b', 61), text('$c', 62)]);
      await settle();
      // The trim, or a gappy sync, takes it out of the live timeline.
      s.room.getLiveTimeline().removeEvent('$a');

      expect(ids(scan)).toEqual(['$m2', '$m1', '$a', '$b', '$c']);
      expect(scan.state()).toBe('done');
      // A sync burst replaces the records once, not once per message.
      expect(replace).toHaveBeenCalledTimes(1);
    });

    describe('an event of a sync that no timeline takes in', () => {
      /** `target` as `/event` returns it, with `latest` as its bundled edit. */
      const answer = (
        s: HistoryServer,
        target: string,
        latest?: ReturnType<typeof edit>,
      ) => {
        if (latest) s.clear.set(latest.wire.event_id, latest.clear);
        s.events.set(target, () =>
          json({
            ...encrypted(target, 20),
            unsigned: latest
              ? { 'm.relations': { 'm.replace': latest.wire } }
              : {},
          }),
        );
      };
      const bodies = (scan: HistoryScan) => scan.records().map((r) => r.body);

      it('drops a scanned message that is deleted', async () => {
        const s = historyServer();
        const scan = await finished(s);

        redact(s, '$m2');

        expect(ids(scan)).toEqual(['$m1']);
      });

      it('keeps showing messages after a page with a deletion that names none', async () => {
        const s = historyServer();
        const nothing = {
          event_id: '$red',
          room_id: ROOM,
          type: 'm.room.redaction',
          sender: ALICE,
          origin_server_ts: 40,
          content: { redacts: '' },
        } as IRoomEvent;
        s.pages.set('b:t0', page([nothing], 't1'));
        s.pages.set('b:t1', page([encrypted('$m1', 10)]));
        answer(s, '$m1');
        const scan = new HistoryScan(s.client, s.room);

        scan.start();
        await finish(scan);
        await settle();
        await settle();

        expect(bodies(scan)).toEqual(['secret $m1']);
      });

      it('does not bring back a message deleted while its page was on the way', async () => {
        const s = historyServer();
        const late = held();
        s.pages.set('b:t0', late.answer);
        const scan = new HistoryScan(s.client, s.room);
        scan.start();
        await settle();

        redact(s, '$m2');
        late.send({ chunk: [encrypted('$m2', 20), encrypted('$m1', 10)] });
        await finish(scan);

        expect(ids(scan)).toEqual(['$m1']);
      });

      it('shows the new text of a scanned message that is edited', async () => {
        const s = historyServer();
        const scan = await finished(s);
        const latest = edit('$e', 60, '$m2', 'corrected');
        answer(s, '$m2', latest);

        hear(s, latest.wire);
        await settle();
        await settle();

        expect(bodies(scan)).toEqual(['corrected', 'secret $m1']);
        expect(scan.held().outdated).toBeUndefined();
      });

      it('asks for nothing when someone else edits a scanned message', async () => {
        const s = historyServer();
        const scan = await finished(s);
        const asked = s.requests.length;

        hear(s, edit('$e', 60, '$m2', 'not theirs', '@carol:hs').wire);
        await settle();

        expect(s.requests).toHaveLength(asked);
        expect(bodies(scan)).toEqual(['secret $m2', 'secret $m1']);
      });

      it('shows an edit whose key arrives late once it can be read', async () => {
        const s = historyServer();
        const scan = await finished(s);
        const latest = edit('$e', 60, '$m2', 'corrected');
        answer(s, '$m2', latest);
        lock(s, '$e');

        hear(s, latest.wire);
        await settle();
        await settle();
        expect(bodies(scan)).toEqual(['', 'secret $m1']);

        await unlock(s, '$e');
        await settle();
        await settle();
        expect(bodies(scan)).toEqual(['corrected', 'secret $m1']);
      });

      it('hides the text of a deleted edit at once, then shows the message as it is', async () => {
        const s = historyServer();
        const scan = await finished(s);
        const latest = edit('$e', 60, '$m2', 'corrected');
        answer(s, '$m2', latest);
        hear(s, latest.wire);
        await settle();
        await settle();
        answer(s, '$m2');

        redact(s, '$e');
        expect(bodies(scan)).toEqual(['', 'secret $m1']);
        await settle();
        await settle();

        expect(bodies(scan)).toEqual(['secret $m2', 'secret $m1']);
      });

      it('shows a message as sent once an edit it has no key for is deleted', async () => {
        const s = historyServer();
        const scan = await finished(s);
        const latest = edit('$e', 60, '$m2', 'corrected');
        answer(s, '$m2', latest);
        lock(s, '$e');
        hear(s, latest.wire);
        await settle();
        await settle();
        expect(bodies(scan)).toEqual(['', 'secret $m1']);
        answer(s, '$m2');

        redact(s, '$e');
        await settle();
        await settle();

        expect(bodies(scan)).toEqual(['secret $m2', 'secret $m1']);
      });

      it('hands over a message it could not read again after an edit', async () => {
        const s = historyServer();
        const scan = await finished(s);
        const latest = edit('$e', 60, '$m2', 'corrected');
        hear(s, latest.wire);
        await settle();
        await settle();
        expect(bodies(scan)).toEqual(['', 'secret $m1']);
        scan.dispose();
        expect(scan.held().outdated).toEqual(['$m2']);
        answer(s, '$m2', latest);

        const resumed = new HistoryScan(s.client, s.room, scan.held());
        await finish(resumed);
        await settle();
        await settle();

        expect(bodies(resumed)).toEqual(['corrected', 'secret $m1']);
      });

      it('shows a message of a held scan as sent once an edit it has no key for is deleted', async () => {
        const s = historyServer();
        const scan = await finished(s);
        const latest = edit('$e', 60, '$m2', 'corrected');
        answer(s, '$m2', latest);
        lock(s, '$e');
        hear(s, latest.wire);
        await settle();
        await settle();
        const held = scan.held();
        scan.dispose();
        const resumed = new HistoryScan(s.client, s.room, held);
        resumed.start();
        await finish(resumed);
        await settle();
        await settle();
        expect(bodies(resumed)).toEqual(['', 'secret $m1']);
        answer(s, '$m2');

        redact(s, '$e');
        await settle();
        await settle();

        expect(bodies(resumed)).toEqual(['secret $m2', 'secret $m1']);
      });

      describe('when the server does not bring the edited text at first', () => {
        const reads = (s: HistoryServer) =>
          s.requests.filter((request) => request.includes('/event/')).length;
        /** Any later event of the room, `after` ms from now. */
        const later = async (s: HistoryServer, after: number) => {
          vi.setSystemTime(Date.now() + after);
          hear(s, text(`$later${Date.now()}`, 90));
          for (let i = 0; i < 4; i++) await settle();
        };

        beforeEach(() => {
          vi.useFakeTimers({ toFake: ['Date'] });
        });
        afterEach(() => {
          vi.useRealTimers();
        });

        it('asks again on a later event, at most once in 30 seconds', async () => {
          const s = historyServer();
          const scan = await finished(s);
          const latest = edit('$e', 60, '$m2', 'corrected');
          s.events.set('$m2', refusal(502, 'M_UNKNOWN'));
          hear(s, latest.wire);
          await later(s, 0);
          expect(reads(s)).toBe(1);

          await later(s, 29_000);
          expect(reads(s)).toBe(1);
          await later(s, 1_000);
          await later(s, 0);
          expect(reads(s)).toBe(2);
          expect(bodies(scan)).toEqual(['', 'secret $m1']);

          answer(s, '$m2', latest);
          await later(s, 30_000);
          expect(bodies(scan)).toEqual(['corrected', 'secret $m1']);
          await later(s, 30_000);
          expect(reads(s)).toBe(3);
        });

        it('stops asking at the first refusal, and begins with another message next time', async () => {
          const s = historyServer();
          const scan = await finished(s);
          const second = edit('$e2', 61, '$m1', 'corrected');
          s.events.set('$m2', refusal(429, 'M_LIMIT_EXCEEDED'));
          s.events.set('$m1', refusal(429, 'M_LIMIT_EXCEEDED'));
          hear(s, edit('$e1', 60, '$m2', 'corrected').wire);
          hear(s, second.wire);
          await later(s, 0);
          expect(reads(s)).toBe(2);

          await later(s, 30_000);
          expect(reads(s)).toBe(3);
          answer(s, '$m1', second);
          await later(s, 30_000);
          expect(bodies(scan)).toEqual(['', 'corrected']);
        });

        it('asks again when the scan is continued', async () => {
          const s = historyServer();
          s.pages.set('b:t0', page([encrypted('$m2', 20)], 't1'));
          s.pages.set('b:t1', refusal(502, 'M_UNKNOWN'));
          const scan = new HistoryScan(s.client, s.room);
          scan.start();
          await finish(scan);
          const latest = edit('$e', 60, '$m2', 'corrected');
          s.events.set('$m2', refusal(502, 'M_UNKNOWN'));
          hear(s, latest.wire);
          await later(s, 0);
          answer(s, '$m2', latest);
          s.pages.set('b:t1', page([encrypted('$m1', 10)]));

          scan.start();
          await finish(scan);
          await settle();
          await settle();

          expect(bodies(scan)).toEqual(['corrected', 'secret $m1']);
        });

        it.each([false, true])(
          'hides a deleted edit the server still sends, and asks again (no key: %s)',
          async (noKey) => {
            const s = historyServer();
            const scan = await finished(s);
            const latest = edit('$e', 60, '$m2', 'corrected');
            answer(s, '$m2', latest);
            hear(s, latest.wire);
            await later(s, 0);
            if (noKey) lock(s, '$e');

            redact(s, '$e');
            await later(s, 0);
            expect(bodies(scan)).toEqual(['', 'secret $m1']);
            expect(scan.held().outdated).toEqual(['$m2']);

            answer(s, '$m2');
            await later(s, 30_000);
            expect(bodies(scan)).toEqual(['secret $m2', 'secret $m1']);
            expect(scan.held().outdated).toBeUndefined();
          },
        );

        it('asks for nothing once the scan is disposed', async () => {
          const s = historyServer();
          const scan = await finished(s);
          s.events.set('$m2', refusal(502, 'M_UNKNOWN'));
          hear(s, edit('$e', 60, '$m2', 'corrected').wire);
          await later(s, 0);

          scan.dispose();
          await later(s, 30_000);

          expect(reads(s)).toBe(1);
        });
      });

      it('keeps a message whose deletion the server refuses', async () => {
        const s = historyServer();
        const scan = await finished(s);
        const echo = new MatrixEvent({
          event_id: '~local',
          room_id: ROOM,
          type: 'm.room.redaction',
          sender: ME,
          origin_server_ts: 60,
          redacts: '$m2',
          content: {},
        } as IRoomEvent);
        echo.setStatus(EventStatus.SENDING);
        s.room.addPendingEvent(echo, 'txn');
        await settle();

        s.room.updatePendingEvent(echo, EventStatus.NOT_SENT);
        s.room.updatePendingEvent(echo, EventStatus.CANCELLED);

        expect(ids(scan)).toEqual(['$m2', '$m1']);
      });

      it.each([
        [
          'the live timeline holds',
          async (s: HistoryServer, events: readonly IRoomEvent[]) => {
            await loadIntoRoom(s, events);
            // As the open room does with its timeline.
            await s.room.findEventById('$e')?.attemptDecryption(s.crypto);
          },
        ],
        [
          'only sync reports',
          async (s: HistoryServer, [event]: readonly IRoomEvent[]) => {
            hear(s, event);
          },
        ],
      ])('gives a message read later the edit %s', async (_name, bring) => {
        const s = historyServer();
        const late = held();
        s.pages.set('b:t0', page([encrypted('$m2', 20)], 't1'));
        s.pages.set('b:t1', late.answer);
        s.pages.set('b:t2', page([encrypted('$m1', 10)]));
        const scan = new HistoryScan(s.client, s.room);
        scan.start();
        await settle();
        const latest = edit('$e', 60, '$m1', 'corrected');
        answer(s, '$m1', latest);
        // This server sends no edit along with a page's messages.
        await bring(s, [latest.wire]);
        await settle();

        late.send({ chunk: [encrypted('$m0', 15)], end: 't2' });
        await finish(scan);
        await settle();
        await settle();

        expect(bodies(scan)).toEqual(['secret $m2', 'secret $m0', 'corrected']);
      });

      it("reads the sender's edit first, though someone else sent a later one", async () => {
        const s = historyServer();
        const latest = edit('$e', 30, '$m1', 'corrected');
        const other = edit('$x', 35, '$m1', 'not theirs', '@carol:hs');
        s.clear.set('$e', latest.clear);
        s.clear.set('$x', other.clear);
        // This server sends no edit along with a page's messages.
        s.pages.set('b:t0', page([other.wire, latest.wire], 't1'));
        s.pages.set('b:t1', page([encrypted('$m1', 10)]));
        const scan = new HistoryScan(s.client, s.room);

        scan.start();
        await finish(scan);

        expect(bodies(scan)).toEqual(['corrected']);
      });

      it("reads the sender's edit once the key of the message arrives, not a later one by someone else", async () => {
        const s = historyServer();
        const latest = edit('$e', 30, '$m1', 'corrected');
        const other = edit('$x', 35, '$m1', 'not theirs', '@carol:hs');
        s.clear.set('$e', latest.clear);
        s.clear.set('$x', other.clear);
        lock(s, '$m1');
        s.pages.set(
          'b:t0',
          page([other.wire, latest.wire, encrypted('$m1', 10)]),
        );
        const scan = new HistoryScan(s.client, s.room);
        scan.start();
        await finish(scan);

        await unlock(s, '$m1');

        expect(bodies(scan)).toEqual(['corrected']);
      });

      it("reads the sender's edit in a gap, not a later one by someone else", async () => {
        const s = historyServer();
        const scan = await finished(s);
        const latest = edit('$e', 30, '$m1', 'corrected');
        answer(s, '$m1', latest);
        s.pages.set(
          'b:g0',
          page([
            edit('$x', 35, '$m1', 'not theirs', '@carol:hs').wire,
            edit('$y', 34, '$m2', 'not theirs', '@carol:hs').wire,
            latest.wire,
          ]),
        );

        s.room.resetLiveTimeline('g0', undefined);
        await finish(scan);
        await settle();
        await settle();

        expect(bodies(scan)).toEqual(['secret $m2', 'corrected']);
        expect(s.requests.filter((r) => r.includes('/event/'))).toHaveLength(1);
      });

      it('applies a deletion and an edit that fell in a gap', async () => {
        const s = historyServer();
        const scan = await finished(s);
        const latest = edit('$e', 30, '$m1', 'corrected');
        answer(s, '$m1', latest);
        s.pages.set(
          'b:g0',
          page([
            {
              event_id: '$red',
              room_id: ROOM,
              type: 'm.room.redaction',
              sender: ALICE,
              origin_server_ts: 40,
              redacts: '$m2',
              content: { redacts: '$m2' },
            } as IRoomEvent,
            latest.wire,
          ]),
        );

        s.room.resetLiveTimeline('g0', undefined);
        await finish(scan);
        await settle();
        await settle();

        expect(bodies(scan)).toEqual(['corrected']);
      });
    });

    it('takes in nothing before the scan starts', async () => {
      const s = historyServer();
      s.pages.set('b:t0', page([]));
      const scan = new HistoryScan(s.client, s.room);

      await loadIntoRoom(s, [text('$early', 60)]);
      s.room.getLiveTimeline().removeEvent('$early');
      await settle();

      expect(ids(scan)).toEqual([]);
    });

    it('adds a live message that could not be decrypted once its key arrives', async () => {
      const s = historyServer();
      const scan = await finished(s);
      lock(s, '$late');

      await loadIntoRoom(s, [encrypted('$late', 60)]);
      const late = s.room.findEventById('$late');
      await late?.attemptDecryption(s.crypto);
      await settle();
      expect(ids(scan)).toEqual(['$m2', '$m1']);
      expect(scan.unreadable()).toBe(1);

      s.locked.delete('$late');
      await late?.attemptDecryption(s.crypto, { isRetry: true });

      expect(ids(scan)).toEqual(['$m2', '$m1', '$late']);
      expect(scan.unreadable()).toBe(0);
    });

    it('takes in a message of its own once the server has it', async () => {
      const s = historyServer();
      const scan = await finished(s);
      const echo = new MatrixEvent({
        ...text('~local', 60),
        sender: ME,
        unsigned: { transaction_id: 'txn' },
      });
      echo.setStatus(EventStatus.SENDING);
      s.room.addPendingEvent(echo, 'txn');
      await settle();
      expect(ids(scan)).toEqual(['$m2', '$m1']);

      await loadIntoRoom(s, [
        { ...text('$sent', 60, ME), unsigned: { transaction_id: 'txn' } },
      ]);
      await settle();

      expect(ids(scan)).toEqual(['$m2', '$m1', '$sent']);
    });

    it('reads back over the gap a replaced live timeline leaves before it is done again', async () => {
      const s = historyServer();
      const scan = await finished(s);
      const gap = held();
      s.pages.set('b:g0', gap.answer);
      s.pages.set(
        'b:g1',
        page([encrypted('$g1', 30), encrypted('$m2', 20)], 't-old'),
      );

      s.room.resetLiveTimeline('g0', undefined);
      await loadIntoRoom(s, [text('$new', 90)]);
      await settle();
      expect(scan.state()).toBe('scanning');
      expect(scan.held()).toMatchObject({ done: true, gaps: ['g0'] });

      gap.send({ chunk: [encrypted('$g2', 40)], end: 'g1' });
      await finish(scan);

      expect(scan.state()).toBe('done');
      expect(s.backwardFroms()).toEqual(['t0', 'g0', 'g1']);
      expect(s.maxInFlight()).toBe(1);
      expect(ids(scan)).toEqual(['$m2', '$m1', '$new', '$g2', '$g1']);
      expect(scan.held().gaps).toEqual([]);
    });

    it('is not done while reading back over the gap fails', async () => {
      const s = historyServer();
      const scan = await finished(s);
      s.pages.set('b:g0', () =>
        json({ errcode: 'M_UNKNOWN', error: 'down' }, 500),
      );

      s.room.resetLiveTimeline('g0', undefined);
      await finish(scan);
      expect(scan.state()).toBe('failed');

      s.pages.set('b:g0', page([encrypted('$g', 30), encrypted('$m2', 20)]));
      scan.start();
      await finish(scan);
      expect(scan.state()).toBe('done');
      expect(ids(scan)).toContain('$g');
    });

    it('reads the gap first when a stopped scan continues', async () => {
      const s = historyServer();
      const first = held();
      s.pages.set('b:t0', first.answer);
      s.pages.set(
        'b:g0',
        page([encrypted('$g', 30), encrypted('$m2', 20)], 'g1'),
      );
      s.pages.set('b:t1', page([encrypted('$m1', 10)]));
      const scan = new HistoryScan(s.client, s.room);
      scan.start();
      await settle();
      scan.stop();
      first.send({ chunk: [encrypted('$m2', 20)], end: 't1' });
      await settle();

      s.room.resetLiveTimeline('g0', undefined);
      expect(scan.state()).toBe('stopped');
      expect(scan.held()).toMatchObject({ resumeToken: 't1', gaps: ['g0'] });

      scan.start();
      await finish(scan);
      expect(s.backwardFroms()).toEqual(['t0', 'g0', 't1']);
      expect(ids(scan)).toEqual(['$m2', '$g', '$m1']);
    });

    it('reads a finished seed back to the live timeline it no longer reaches', async () => {
      const s = historyServer();
      const gap = held();
      s.pages.set('b:t0', gap.answer);
      const scan = new HistoryScan(s.client, s.room, {
        records: [record('$old', 5)],
        resumeToken: null,
        done: true,
        gaps: [],
        unreadableIds: [],
      });
      await settle();
      expect(scan.state()).toBe('scanning');

      gap.send({ chunk: [encrypted('$new', 50), encrypted('$old', 5)] });
      await finish(scan);

      expect(scan.state()).toBe('done');
      expect(s.backwardFroms()).toEqual(['t0']);
      expect(ids(scan)).toEqual(['$old', '$new']);
    });

    it('leaves a gap for Continue while it may not read on by itself', async () => {
      const s = historyServer();
      s.pages.set('b:t0', page([encrypted('$m2', 20), encrypted('$m1', 10)]));
      s.pages.set('b:g0', page([encrypted('$g', 30), encrypted('$m2', 20)]));
      let locked = false;
      const scan = new HistoryScan(s.client, s.room, undefined, () => !locked);
      scan.start();
      await finish(scan);

      locked = true;
      s.room.resetLiveTimeline('g0', undefined);
      await settle();
      expect(scan.state()).toBe('stopped');
      expect(s.backwardFroms()).toEqual(['t0']);

      locked = false;
      scan.start();
      await finish(scan);
      expect(scan.state()).toBe('done');
      expect(s.backwardFroms()).toEqual(['t0', 'g0']);
      expect(ids(scan)).toContain('$g');
    });

    it('leaves a held scan that no longer reaches the live timeline stopped while it may not read on', async () => {
      const s = historyServer();
      const scan = new HistoryScan(
        s.client,
        s.room,
        {
          records: [record('$old', 5)],
          resumeToken: null,
          done: true,
          gaps: [],
          unreadableIds: [],
        },
        () => false,
      );
      await settle();

      expect(scan.state()).toBe('stopped');
      expect(s.backwardFroms()).toEqual([]);
    });

    /** Puts `id` in the live timeline as a message this device has no key for. */
    async function unreadableLive(s: HistoryServer, id: string, ts: number) {
      lock(s, id);
      await loadIntoRoom(s, [encrypted(id, ts)]);
      await s.room.findEventById(id)?.attemptDecryption(s.crypto);
      await settle();
    }

    it('counts an unreadable live message once however often the room reopens', async () => {
      const s = historyServer();
      await loadIntoRoom(s, [text('$t', 50)]);
      await unreadableLive(s, '$u', 40);
      s.pages.set('b:t0', page([encrypted('$m', 10)]));
      let scan = new HistoryScan(s.client, s.room);
      scan.start();
      await finish(scan);
      expect(scan.unreadable()).toBe(1);

      for (let reopen = 0; reopen < 2; reopen++) {
        scan.dispose();
        scan = new HistoryScan(s.client, s.room, scan.held());
        await settle();
        expect(scan.state()).toBe('done');
        expect(scan.unreadable()).toBe(1);
      }
      expect(scan.held().unreadableIds).toEqual(['$u']);
      expect(s.backwardFroms()).toEqual(['t0']);
    });

    it('counts a message a gap page brings again once', async () => {
      const s = historyServer();
      const scan = await finished(s);
      await unreadableLive(s, '$u', 40);
      expect(scan.unreadable()).toBe(1);
      s.pages.set(
        'b:g0',
        page([encrypted('$u', 40), encrypted('$g', 30), encrypted('$m2', 20)]),
      );

      s.room.resetLiveTimeline('g0', undefined);
      await finish(scan);

      expect(scan.state()).toBe('done');
      expect(scan.unreadable()).toBe(1);
    });

    it('reads a gap a held scan carried before it is done', async () => {
      const s = historyServer();
      await loadIntoRoom(s, [text('$old', 5)]);
      s.pages.set('b:g0', page([encrypted('$g', 7), encrypted('$old', 5)]));
      const scan = new HistoryScan(s.client, s.room, {
        records: [record('$old', 5)],
        resumeToken: null,
        done: true,
        gaps: ['g0'],
        unreadableIds: [],
      });
      await finish(scan);

      expect(scan.state()).toBe('done');
      expect(s.backwardFroms()).toEqual(['g0']);
      expect(ids(scan)).toEqual(['$old', '$g']);
    });
  });
});
