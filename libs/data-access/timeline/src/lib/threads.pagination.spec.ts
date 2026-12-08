import { firstValueFrom } from 'rxjs';
import { MatrixEvent, RoomEvent, ThreadEvent } from 'matrix-js-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fakeEvent,
  type FakeEvent,
  fakeThread,
  setup,
} from './threads.spec-harness';

function stubPaginate(client: unknown, fn: () => Promise<boolean>): void {
  (
    client as { paginateEventTimeline: () => Promise<boolean> }
  ).paginateEventTimeline = fn;
}

describe('ThreadsService', () => {
  beforeEach(() => {
    // Viewing a thread = the window is focused (the normal case). Thread receipts only go
    // out while focused; the unfocused and refocus paths are exercised explicitly below.
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  describe('history pagination', () => {
    it('exposes the oldest raw thread event as the backfill marker, a hidden one included', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const edit = fakeEvent({
        id: '$e1',
        sender: '@b:hs',
        body: '* edited',
        editRelation: true,
      });
      const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'reply' });
      const { svc } = setup([
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [edit, reply],
          paginationToken: 'tok',
        }),
      ]);
      svc.attachThreadRoot('$root');

      // Hidden from the replies, but a page that brought only it still moved the marker.
      expect(svc.threadMessages().map((m) => m.id)).not.toContain('$e1');
      expect(svc.oldestThreadEventId()).toBe('$e1');

      svc.closeThread();
      expect(svc.oldestThreadEventId()).toBeNull();
    });

    it('exposes canPaginate from the thread timeline’s backward token', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const { svc } = setup([
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [root],
          paginationToken: 'tok',
        }),
      ]);
      svc.attachThreadRoot('$root');

      expect(svc.canPaginateThread()).toBe(true);
    });

    it('reports nothing older once every reply the server counts is loaded', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({
        id: '$r1',
        sender: '@b:hs',
        body: 'only reply',
        ts: 1000,
      });
      const { svc } = setup([
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [root, reply],
          length: 1,
          paginationToken: 'tok',
        }),
      ]);
      svc.attachThreadRoot('$root');

      expect(svc.canPaginateThread()).toBe(false);
    });

    it('does not count an edit as a reply when deciding whether older replies remain', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({
        id: '$r2',
        sender: '@b:hs',
        body: 'reply',
        ts: 2000,
      });
      const edit = fakeEvent({
        id: '$e2',
        sender: '@b:hs',
        body: '* reply',
        ts: 2100,
        editRelation: true,
      });
      const { svc } = setup([
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [root, reply, edit],
          length: 2,
          paginationToken: 'tok',
        }),
      ]);
      svc.attachThreadRoot('$root');

      expect(svc.canPaginateThread()).toBe(true);
    });

    it('offers no older replies when the server count is zero', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const { svc } = setup([
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [root],
          length: 0,
          paginationToken: 'tok',
        }),
      ]);
      svc.attachThreadRoot('$root');

      expect(svc.canPaginateThread()).toBe(false);
    });

    it('keeps the button hidden when a live reply grows the count and is loaded', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const first = fakeEvent({
        id: '$r1',
        sender: '@b:hs',
        body: 'one',
        ts: 1000,
      });
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, first],
        length: 1,
        paginationToken: 'tok',
      });
      const { svc } = setup([thread]);
      svc.attachThreadRoot('$root');
      expect(svc.canPaginateThread()).toBe(false);

      thread.events.push(
        fakeEvent({ id: '$r2', sender: '@b:hs', body: 'two', ts: 2000 }),
      );
      thread.length = 2;
      thread.emit(ThreadEvent.NewReply);

      expect(svc.canPaginateThread()).toBe(false);
    });

    it('stops offering older replies when a page returns no events despite the count', async () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({
        id: '$r1',
        sender: '@b:hs',
        body: 'one',
        ts: 1000,
      });
      // The count includes a reply of a type the client never shows; the token never clears.
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply],
        length: 2,
        paginationToken: 'tok',
      });
      const { svc, client } = setup([thread]);
      stubPaginate(client, () => Promise.resolve(true));
      svc.attachThreadRoot('$root');
      expect(svc.canPaginateThread()).toBe(true);

      await firstValueFrom(svc.paginateOpenThread());
      expect(svc.canPaginateThread()).toBe(false);

      // Sticky: a later live reply refresh does not offer the empty page again.
      thread.emit(ThreadEvent.NewReply);
      expect(svc.canPaginateThread()).toBe(false);
    });

    // While the room pages back to the root, its pages add the replies to the thread too. The
    // thread's page then overlaps them, so the SDK keeps the old token and the next request
    // fetches the same page: nothing new, but the token moves on.
    it('keeps offering older replies when a repeated page adds nothing but moves the token', async () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const newest = fakeEvent({
        id: '$r9',
        sender: '@b:hs',
        body: 'nine',
        ts: 9000,
      });
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, newest],
        length: 9,
        paginationToken: 't126',
      });
      const { svc, client } = setup([thread]);
      const pages = [
        () =>
          thread.events.splice(
            1,
            0,
            fakeEvent({ id: '$r8', sender: '@b:hs', body: '8', ts: 8000 }),
          ),
        () => (thread.liveTimeline._token = 't96'),
      ];
      stubPaginate(client, () => {
        pages.shift()?.();
        return Promise.resolve(true);
      });
      svc.attachThreadRoot('$root');

      await firstValueFrom(svc.paginateOpenThread());
      await firstValueFrom(svc.paginateOpenThread());

      expect(svc.canPaginateThread()).toBe(true);
    });

    it('stops offering older replies when empty pages lead back to a token already paged from', async () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root],
        length: 3,
        paginationToken: 'a',
      });
      const { svc, client } = setup([thread]);
      // A server whose empty pages cycle a → b → a.
      stubPaginate(client, () => {
        thread.liveTimeline._token =
          thread.liveTimeline._token === 'a' ? 'b' : 'a';
        return Promise.resolve(true);
      });
      svc.attachThreadRoot('$root');

      await firstValueFrom(svc.paginateOpenThread());
      expect(svc.canPaginateThread()).toBe(true);
      await firstValueFrom(svc.paginateOpenThread());
      expect(svc.canPaginateThread()).toBe(false);
    });

    // A root with many reactions: their pages hold no replies, but each moves the token on.
    it('keeps offering older replies through many empty pages, up to a cap', async () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root],
        length: 3,
        paginationToken: 't0',
      });
      const { svc, client } = setup([thread]);
      let page = 0;
      stubPaginate(client, () => {
        thread.liveTimeline._token = `t${++page}`;
        return Promise.resolve(true);
      });
      svc.attachThreadRoot('$root');

      for (let i = 0; i < 19; i++) {
        await firstValueFrom(svc.paginateOpenThread());
      }
      expect(svc.canPaginateThread()).toBe(true);
      await firstValueFrom(svc.paginateOpenThread());
      expect(svc.canPaginateThread()).toBe(false);
    });

    it('runs one page when a second is asked for before the first starts', async () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const { svc, client } = setup([
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [root],
          length: 3,
          paginationToken: 'tok',
        }),
      ]);
      let finish: (v: boolean) => void = () => undefined;
      const paginate = vi.fn(
        () => new Promise<boolean>((resolve) => (finish = resolve)),
      );
      stubPaginate(client, paginate);
      svc.attachThreadRoot('$root');

      const first = svc.paginateOpenThread();
      const second = svc.paginateOpenThread();
      const done = Promise.all([firstValueFrom(first), firstValueFrom(second)]);
      finish(true);
      await done;

      expect(paginate).toHaveBeenCalledTimes(1);
    });

    it('keeps offering older replies after a real page, even though events re-enter the refresh mid-page', async () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const newest = fakeEvent({
        id: '$r3',
        sender: '@b:hs',
        body: 'three',
        ts: 3000,
      });
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, newest],
        length: 5,
        paginationToken: 'tok',
      });
      const { svc, client } = setup([thread]);
      // Mirror the SDK: each added event emits Timeline (re-emitted by Thread) before the
      // pagination promise resolves, so refreshThread runs with the page already loaded.
      stubPaginate(client, () => {
        for (const n of [2, 1]) {
          thread.events.splice(
            1,
            0,
            fakeEvent({ id: `$r${n}`, sender: '@b:hs', body: `${n}`, ts: n }),
          );
          thread.emit(RoomEvent.Timeline);
        }
        return Promise.resolve(true);
      });
      svc.attachThreadRoot('$root');

      await firstValueFrom(svc.paginateOpenThread());

      expect(svc.threadMessages()).toHaveLength(4);
      expect(svc.canPaginateThread()).toBe(true);
    });

    it('keeps offering older replies when a page returns only edits or reactions', async () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({
        id: '$r2',
        sender: '@b:hs',
        body: 'two',
        ts: 2000,
      });
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply],
        length: 3,
        paginationToken: 'tok',
      });
      const { svc, client } = setup([thread]);
      stubPaginate(client, () => {
        thread.events.splice(
          1,
          0,
          fakeEvent({ id: '$e1', sender: '@b:hs', editRelation: true }),
        );
        return Promise.resolve(true);
      });
      svc.attachThreadRoot('$root');

      await firstValueFrom(svc.paginateOpenThread());

      expect(svc.canPaginateThread()).toBe(true);
    });

    it('ignores a page that resolves after the user switched to another thread', async () => {
      const rootA = fakeEvent({ id: '$a', sender: '@a:hs', body: 'a' });
      const rootB = fakeEvent({ id: '$b', sender: '@a:hs', body: 'b' });
      const { svc, client } = setup([
        fakeThread({
          id: '$a',
          rootEvent: rootA,
          events: [rootA],
          length: 3,
          paginationToken: 'tok',
        }),
        fakeThread({
          id: '$b',
          rootEvent: rootB,
          events: [rootB],
          length: 3,
          paginationToken: 'tok',
        }),
      ]);
      let finish: (v: boolean) => void = () => undefined;
      stubPaginate(
        client,
        () => new Promise<boolean>((resolve) => (finish = resolve)),
      );
      svc.attachThreadRoot('$a');
      const done = firstValueFrom(svc.paginateOpenThread());

      svc.attachThreadRoot('$b');
      finish(true); // thread A's page returns nothing, after the switch
      await done;

      expect(svc.canPaginateThread()).toBe(true);
    });

    it('keeps offering older replies when a live redaction lowers the count to the loaded replies', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const redacted = fakeEvent({
        id: '$r2',
        sender: '@b:hs',
        ts: 2000,
        redacted: true,
      });
      const newest = fakeEvent({
        id: '$r3',
        sender: '@b:hs',
        body: 'three',
        ts: 3000,
      });
      // Three replies existed ($r1 older and unloaded); $r2 was redacted live, so the
      // server count dropped to 2 while only one non-redacted reply is loaded.
      const { svc } = setup([
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [root, redacted, newest],
          length: 2,
          paginationToken: 'tok',
        }),
      ]);
      svc.attachThreadRoot('$root');

      expect(svc.canPaginateThread()).toBe(true);
    });

    it('shows a reply deleted in an encrypted room as deleted, without counting it', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      // A real event: redacted, its only type is the encrypted wire type.
      const redacted = new MatrixEvent({
        type: 'm.room.encrypted',
        event_id: '$r2',
        sender: '@b:hs',
        room_id: '!r:hs',
        origin_server_ts: 2000,
        content: {},
        unsigned: {
          redacted_because: {
            type: 'm.room.redaction',
            event_id: '$redaction',
            sender: '@b:hs',
            room_id: '!r:hs',
            origin_server_ts: 2500,
            content: {},
            unsigned: {},
          },
        },
      });
      const newest = fakeEvent({
        id: '$r3',
        sender: '@b:hs',
        body: 'three',
        ts: 3000,
      });
      const { svc } = setup([
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [root, redacted as unknown as FakeEvent, newest],
          length: 2,
          paginationToken: 'tok',
        }),
      ]);
      svc.attachThreadRoot('$root');

      expect(svc.threadMessages().map((m) => [m.id, m.kind])).toEqual([
        ['$root', 'text'],
        ['$r2', 'redacted'],
        ['$r3', 'text'],
      ]);
      expect(svc.canPaginateThread()).toBe(true);
    });

    it('pages older replies into the thread, then re-maps + clears the token', async () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const newer = fakeEvent({
        id: '$r2',
        sender: '@b:hs',
        body: 'newer',
        ts: 2000,
      });
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, newer],
        paginationToken: 'tok',
      });
      const { svc, client } = setup([thread]);

      // Stub the SDK pagination: prepend an older reply and clear the token.
      const older = fakeEvent({
        id: '$r1',
        sender: '@a:hs',
        body: 'older',
        ts: 1000,
      });
      let calledWith: unknown;
      (
        client as unknown as {
          paginateEventTimeline: (t: unknown, o: unknown) => Promise<boolean>;
        }
      ).paginateEventTimeline = (timeline, opts) => {
        calledWith = { timeline, opts };
        // Older replies land after the root (a thread's oldest event) and before
        // the already-loaded ones, mirroring the SDK's backward pagination.
        thread.events.splice(1, 0, older);
        thread.liveTimeline._token = null;
        return Promise.resolve(true);
      };

      svc.attachThreadRoot('$root');
      expect(svc.threadMessages().map((m) => m.id)).toEqual(['$root', '$r2']);
      expect(svc.canPaginateThread()).toBe(true);

      await firstValueFrom(svc.paginateOpenThread());

      // Paginated the thread's own live timeline, backwards.
      expect(calledWith).toEqual({
        timeline: thread.liveTimeline,
        opts: { backwards: true, limit: 30 },
      });
      // Older reply prepended (root still first), token cleared, flag reset.
      expect(svc.threadMessages().map((m) => m.id)).toEqual([
        '$root',
        '$r1',
        '$r2',
      ]);
      expect(svc.canPaginateThread()).toBe(false);
      expect(svc.loadingOlderThread()).toBe(false);
    });

    it('is a no-op when no thread is open', async () => {
      const { svc, client } = setup([]);
      const paginate = vi.fn();
      (
        client as unknown as { paginateEventTimeline: unknown }
      ).paginateEventTimeline = paginate;

      await firstValueFrom(svc.paginateOpenThread());

      expect(paginate).not.toHaveBeenCalled();
    });
  });
});
