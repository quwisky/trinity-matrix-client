import { firstValueFrom } from 'rxjs';
import {
  ConnectionError,
  EventStatus,
  MatrixError,
  MatrixEvent,
  RoomEvent,
  ThreadEvent,
} from 'matrix-js-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { threadDraftKey } from './conversation-draft-key';
import { fakeEvent, fakeThread, setup } from './threads.spec-harness';

describe('ThreadsService', () => {
  beforeEach(() => {
    // Viewing a thread = the window is focused (the normal case). Thread receipts only go
    // out while focused; the unfocused and refocus paths are exercised explicitly below.
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  describe('in-thread composing', () => {
    function openedThread(replyMsgtype?: string) {
      const root = fakeEvent({
        id: '$root',
        sender: '@a:hs',
        body: 'root msg',
      });
      const reply = fakeEvent({
        id: '$r1',
        sender: '@b:hs',
        body: 'a reply',
        msgtype: replyMsgtype,
      });
      const out = setup(
        [fakeThread({ id: '$root', rootEvent: root, events: [root, reply] })],
        [],
        {},
      );
      out.svc.attachThreadRoot('$root');
      return out;
    }

    it('sends a plain-text message into the thread (thread root as threadId)', async () => {
      const { svc, sent } = openedThread();

      await firstValueFrom(svc.sendToThread('hello thread'));

      // Built content via sendMessage now (so mentions can add m.mentions); the SDK
      // adds the m.thread relation from the threadId, so the message stays in-thread.
      expect(sent[0][0]).toBe('message');
      expect(sent[0][1]).toBe('$root'); // threadId
      // Empty `m.mentions` rides along on every message — see message-content.ts.
      expect(sent[0][2]).toEqual({
        msgtype: 'm.text',
        body: 'hello thread',
        'm.mentions': {},
      });
    });

    /** The SDK marks the reply's echo NOT_SENT with `error`, then rejects the send. */
    function failingSend(out: ReturnType<typeof openedThread>, error: Error) {
      const echo = new MatrixEvent({
        type: 'm.room.message',
        content: { msgtype: 'm.text', body: 'offline reply' },
      });
      echo.setTxnId('txn-1');
      out.room.getEventForTxnId = (txnId) =>
        txnId === 'txn-1' ? echo : undefined;
      out.client.sendMessage = () => {
        echo.error = error as never;
        echo.setStatus(EventStatus.NOT_SENT);
        return Promise.reject(error);
      };
      return { echo };
    }

    it('keeps a thread send that failed offline waiting, out of the composer', async () => {
      const out = openedThread();
      failingSend(out, new ConnectionError('offline'));

      await expect(
        firstValueFrom(out.svc.sendToThread('offline reply')),
      ).resolves.toBeUndefined();
      await expect(
        firstValueFrom(out.svc.replyInThread('$r1', 'offline reply')),
      ).resolves.toBeUndefined();

      expect(out.drafts.holdWaiting).toHaveBeenCalledTimes(2);
      expect(out.drafts.holdWaiting).toHaveBeenCalledWith(
        threadDraftKey('@me:hs', '$root'),
        'txn-1',
        'offline reply',
      );
    });

    it('stores nothing of a send that fails after its account was removed', async () => {
      const out = openedThread();
      failingSend(out, new ConnectionError('offline'));
      out.keepsDraftsOf.mockReturnValue(false);

      await firstValueFrom(out.svc.sendToThread('offline reply'));

      expect(out.keepsDraftsOf).toHaveBeenCalledWith('@me:hs');
      expect(out.drafts.holdWaiting).not.toHaveBeenCalled();
    });

    it('keeps the members picked for a waiting thread send with it', async () => {
      const out = openedThread();
      failingSend(out, new ConnectionError('offline'));
      const mentions = [{ userId: '@bob:hs', display: '@Bob' }];
      const held = [
        threadDraftKey('@me:hs', '$root'),
        'txn-1',
        { body: 'hi @Bob', mentions },
      ];

      await firstValueFrom(out.svc.sendToThread('hi @Bob', mentions));
      expect(out.drafts.holdWaiting).toHaveBeenLastCalledWith(...held);

      out.drafts.holdWaiting.mockClear();
      await firstValueFrom(out.svc.replyInThread('$r1', 'hi @Bob', mentions));
      expect(out.drafts.holdWaiting).toHaveBeenLastCalledWith(...held);
    });

    it('still fails a thread send the server refused', async () => {
      const out = openedThread();
      const refused = new MatrixError({ errcode: 'M_FORBIDDEN' }, 403);
      failingSend(out, refused);

      await expect(
        firstValueFrom(out.svc.sendToThread('offline reply')),
      ).rejects.toBe(refused);
    });

    it('keeps the text of a thread send from its start until the server has it', async () => {
      const out = openedThread();
      const { echo } = failingSend(out, new ConnectionError('unused'));
      out.client.sendMessage = () => {
        echo.setStatus(EventStatus.SENDING);
        return new Promise(() => undefined);
      };

      out.svc.sendToThread('on its way').subscribe();
      const key = threadDraftKey('@me:hs', '$root');
      expect(out.drafts.holdWaiting).toHaveBeenCalledExactlyOnceWith(
        key,
        'txn-1',
        'on its way',
      );

      // Refused, the row offers Retry, and a reload still finds the text.
      echo.setStatus(EventStatus.NOT_SENT);
      expect(out.drafts.releaseWaiting).not.toHaveBeenCalled();

      echo.setStatus(EventStatus.SENDING);
      echo.setStatus(EventStatus.SENT);
      expect(out.drafts.releaseWaiting).toHaveBeenCalledWith(key, 'txn-1');
    });

    it('sends markdown as formatted HTML into the thread', async () => {
      const { svc, sent } = openedThread();

      await firstValueFrom(svc.sendToThread('**bold**'));

      expect(sent[0][0]).toBe('message');
      expect(sent[0][1]).toBe('$root'); // threadId
      const content = sent[0][2] as Record<string, unknown>;
      expect(content['body']).toBe('**bold**');
      expect(content['formatted_body']).toContain('<strong>bold</strong>');
    });

    it('sends a :code: from Your emoji as an inline image into the thread', async () => {
      const { svc, sent } = openedThread();

      await firstValueFrom(svc.sendToThread('hi :wave:'));
      await firstValueFrom(svc.editInThread('$root', 'hi :wave:'));

      for (const [, , content] of sent) {
        expect(
          (content as Record<string, unknown>)['formatted_body'],
        ).toContain('src="mxc://hs/wave" alt=":wave:"');
      }
      expect(sent).toHaveLength(2);
    });

    it('interprets a /me slash command in the thread as an emote', async () => {
      const { svc, sent } = openedThread();

      await firstValueFrom(svc.sendToThread('/me waves'));

      expect(sent[0][0]).toBe('message');
      expect(sent[0][1]).toBe('$root'); // threadId
      expect(sent[0][2]).toMatchObject({ msgtype: 'm.emote', body: 'waves' });
    });

    it('carries @-mentions through a /me sent into a thread', async () => {
      const { svc, sent } = openedThread();

      await firstValueFrom(
        svc.sendToThread('/me waves at @Bob', [
          { userId: '@bob:hs', display: '@Bob' },
        ]),
      );

      const content = sent[0][2] as Record<string, unknown>;
      expect(content['msgtype']).toBe('m.emote');
      expect(content['m.mentions']).toEqual({ user_ids: ['@bob:hs'] });
    });

    it('edits an own thread message via an m.replace, scoped to the thread', async () => {
      const { svc, sent } = openedThread();

      await firstValueFrom(svc.editInThread('$r1', 'fixed text'));

      expect(sent[0][0]).toBe('message');
      expect(sent[0][1]).toBe('$root'); // threadId routes the edit into the thread
      const content = sent[0][2] as Record<string, unknown>;
      expect(content['m.relates_to']).toEqual({
        rel_type: 'm.replace',
        event_id: '$r1',
      });
      expect(content['body']).toBe('* fixed text');
      expect(
        (content['m.new_content'] as Record<string, unknown>)['body'],
      ).toBe('fixed text');
    });

    it.each(['m.emote', 'm.notice'])(
      'keeps an edited %s thread message that type',
      async (msgtype) => {
        const { svc, sent } = openedThread(msgtype);

        await firstValueFrom(svc.editInThread('$r1', 'waves again'));

        expect(sent[0][2]).toMatchObject({
          msgtype,
          'm.new_content': { msgtype, body: 'waves again' },
        });
      },
    );

    it('fetches an edited spoiler the room no longer holds and keeps the edit hidden', async () => {
      const { svc, sent, client } = openedThread();
      client.fetchRoomEvent.mockResolvedValueOnce({
        event_id: '$trimmed',
        type: 'm.room.message',
        sender: '@b:hs',
        room_id: '!r:hs',
        origin_server_ts: 0,
        content: {
          msgtype: 'm.text',
          body: 'the butler did it',
          formatted_body: '<span data-mx-spoiler>the butler did it</span>',
        } as never,
      });

      await firstValueFrom(svc.editInThread('$trimmed', 'the gardener did it'));

      expect(sent[0][2]).toMatchObject({
        'm.new_content': {
          formatted_body: '<span data-mx-spoiler>the gardener did it</span>',
        },
      });
    });

    it('sends no edit of a thread message that failed to decrypt', async () => {
      const { svc, sent, room } = openedThread();
      Object.assign(room.findEventById('$r1') as object, {
        isEncrypted: () => true,
        isDecryptionFailure: () => true,
      });

      await expect(
        firstValueFrom(svc.editInThread('$r1', 'the gardener did it')),
      ).rejects.toThrow();

      expect(sent).toHaveLength(0);
    });

    it('sends no edit of a thread message it cannot read, and fails it', async () => {
      const { svc, sent, client } = openedThread();
      const offline = new Error('offline');
      client.fetchRoomEvent.mockRejectedValueOnce(offline);

      await expect(
        firstValueFrom(svc.editInThread('$trimmed', 'the gardener did it')),
      ).rejects.toBe(offline);

      expect(sent).toHaveLength(0);
    });

    /** The send fails with its echo in `status`, as the SDK reports it to the rejection. */
    function failingEdit(status: EventStatus) {
      const out = openedThread();
      const echo = new MatrixEvent({ type: 'm.room.message' });
      echo.setStatus(status);
      const refused = new MatrixError({ errcode: 'M_FORBIDDEN' }, 403);
      const cancel = vi.fn();
      Object.assign(out.client, { cancelPendingEvent: cancel });
      out.room.getEventForTxnId = (txnId) =>
        txnId === 'txn-1' ? echo : undefined;
      out.client.sendMessage = () => Promise.reject(refused);
      return { ...out, echo, refused, cancel };
    }

    it('cancels the echo of a refused edit and still fails it', async () => {
      const { svc, echo, refused, cancel } = failingEdit(EventStatus.NOT_SENT);

      await expect(
        firstValueFrom(svc.editInThread('$r1', 'fixed text')),
      ).rejects.toBe(refused);

      expect(cancel).toHaveBeenCalledExactlyOnceWith(echo);
    });

    it('leaves an echo the SDK would refuse to cancel', async () => {
      const { svc, refused, cancel } = failingEdit(EventStatus.SENDING);

      await expect(
        firstValueFrom(svc.editInThread('$r1', 'fixed text')),
      ).rejects.toBe(refused);

      expect(cancel).not.toHaveBeenCalled();
    });

    it('still fails the edit when cancelling its echo throws', async () => {
      const { svc, cancel } = failingEdit(EventStatus.NOT_SENT);
      cancel.mockImplementation(() => {
        throw new Error('cannot cancel');
      });

      await expect(
        firstValueFrom(svc.editInThread('$r1', 'fixed text')),
      ).rejects.toThrow();
    });

    it('replies to a thread message with an in_reply_to + quote fallback', async () => {
      const { svc, sent } = openedThread();

      await firstValueFrom(svc.replyInThread('$r1', 'replying'));

      expect(sent[0][0]).toBe('message');
      expect(sent[0][1]).toBe('$root'); // threadId; SDK sets is_falling_back: false
      const content = sent[0][2] as Record<string, unknown>;
      expect(content['m.relates_to']).toEqual({
        'm.in_reply_to': { event_id: '$r1' },
      });
      expect(content['body']).toBe('> <@b:hs> a reply\n\nreplying');
      expect(content['formatted_body']).toContain('<mx-reply>');
      expect(content['formatted_body']).toContain('</mx-reply>replying');
    });

    it('applies a text-art command in a thread reply', async () => {
      const { svc, sent } = openedThread();

      await firstValueFrom(svc.replyInThread('$r1', '/shrug oh well'));

      const content = sent[0][2] as Record<string, unknown>;
      expect(content['body']).toBe('> <@b:hs> a reply\n\noh well ¯\\_(ツ)_/¯');
      expect(content['formatted_body']).toContain('oh well ¯\\_(ツ)_/¯');
    });

    it('resolves the thread context on subscribe, not when called', async () => {
      // The in-thread actions are cold, so the thread (and the account behind it)
      // must be resolved at subscribe. Capturing the context eagerly means a send
      // built before the user closed the thread still fires into it afterwards.
      const { svc, sent } = openedThread();

      const send$ = svc.sendToThread('hi');
      svc.closeThread();
      await firstValueFrom(send$);

      expect(sent).toHaveLength(0);
    });

    it('reflects an optimistic echo and re-maps its send status on update', () => {
      const root = fakeEvent({
        id: '$root',
        sender: '@a:hs',
        body: 'root msg',
      });
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root],
      });
      const { svc, room } = setup([thread]);
      svc.attachThreadRoot('$root');
      expect(svc.threadMessages().map((m) => m.id)).toEqual(['$root']);

      // Optimistic local echo: a pending reply appears in the thread timeline.
      const echo = fakeEvent({
        id: '$echo',
        sender: '@me:hs',
        body: 'hi',
        status: 'sending',
      });
      thread.events.push(echo);
      thread.emit(ThreadEvent.NewReply);
      let echoView = svc.threadMessages().find((m) => m.id === '$echo');
      expect(echoView?.status).toBe('sending');

      // The send confirms (status clears) — the room-level LocalEchoUpdated listener
      // re-maps the resolved event, just like the main timeline.
      echo.status = 'sent';
      room.emit(RoomEvent.LocalEchoUpdated);
      echoView = svc.threadMessages().find((m) => m.id === '$echo');
      expect(echoView?.status).toBeNull();
    });

    it('is a no-op when no thread is open', async () => {
      const { svc, sent } = setup([]);
      // openThread was never called → no active thread context.
      await firstValueFrom(svc.sendToThread('nope'));
      expect(sent).toHaveLength(0);
    });
  });

  // The SDK's thread timeline can hold its events out of order when sync events arrive
  // while a fetch is still landing (and the root mid-stream once the start is reached).
  it('orders the thread as root first, then replies by time, whatever order the timeline holds', () => {
    const root = fakeEvent({
      id: '$root',
      sender: '@a:hs',
      body: 'root',
      ts: 100,
    });
    const reply = (n: number) =>
      fakeEvent({
        id: `$r${n}`,
        sender: '@b:hs',
        body: `Reply ${n}`,
        ts: 1000 + n,
      });
    const events = [reply(63), reply(64)];
    const thread = fakeThread({
      id: '$root',
      rootEvent: root,
      events,
      length: 66,
    });
    const { svc } = setup([thread]);
    svc.attachThreadRoot('$root');
    expect(svc.threadMessages().map((m) => m.id)).toEqual([
      '$root',
      '$r63',
      '$r64',
    ]);

    // A page landed behind the sync events: root and older replies after the newer ones,
    // and one reply the sync and the page both delivered.
    events.push(root, reply(0), reply(1), reply(64), reply(65));
    thread.emit(ThreadEvent.NewReply);

    expect(svc.threadMessages().map((m) => m.id)).toEqual([
      '$root',
      '$r0',
      '$r1',
      '$r63',
      '$r64',
      '$r65',
    ]);
  });

  // A local echo carries the device clock until its server copy lands; a clock running behind
  // would sort the send above newer replies, then drop it to the bottom when it is confirmed.
  it('keeps a send last while it is pending, and there once the server confirms it', () => {
    const root = fakeEvent({
      id: '$root',
      sender: '@a:hs',
      body: 'root',
      ts: 100,
    });
    const older = fakeEvent({
      id: '$r1',
      sender: '@b:hs',
      body: 'one',
      ts: 2000,
    });
    const newer = fakeEvent({
      id: '$r2',
      sender: '@b:hs',
      body: 'two',
      ts: 3000,
    });
    const echo = fakeEvent({
      id: '$echo',
      sender: '@me:hs',
      body: 'mine',
      ts: 1000,
      status: 'sending',
    });
    const thread = fakeThread({
      id: '$root',
      rootEvent: root,
      events: [root, older, newer, echo],
    });
    const { svc } = setup([thread]);
    svc.attachThreadRoot('$root');
    expect(svc.threadMessages().map((m) => m.id)).toEqual([
      '$root',
      '$r1',
      '$r2',
      '$echo',
    ]);

    // The server copy: confirmed, with the server's (newest) time.
    echo.status = null;
    echo.getTs = () => 4000;
    thread.emit(ThreadEvent.NewReply);

    expect(svc.threadMessages().map((m) => m.id)).toEqual([
      '$root',
      '$r1',
      '$r2',
      '$echo',
    ]);
  });

  it('keeps the timeline order of replies sent in the same millisecond', () => {
    const root = fakeEvent({
      id: '$root',
      sender: '@a:hs',
      body: 'root',
      ts: 1,
    });
    const b = fakeEvent({ id: '$b', sender: '@b:hs', body: 'b', ts: 5 });
    const a = fakeEvent({ id: '$a', sender: '@b:hs', body: 'a', ts: 5 });
    const { svc } = setup([
      fakeThread({ id: '$root', rootEvent: root, events: [root, b, a] }),
    ]);
    svc.attachThreadRoot('$root');

    expect(svc.threadMessages().map((m) => m.id)).toEqual([
      '$root',
      '$b',
      '$a',
    ]);
  });

  // `origin_server_ts` is the sending server's word. Dated in 2100, a reply would otherwise
  // sort last for good, and the receipt, sent once for it, would never move to a later reply.
  it('keeps a future-dated reply where it arrived, and reads past it', () => {
    const now = Date.now();
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
    const events = [
      root,
      fakeEvent({ id: '$r1', sender: '@b:hs', body: 'one', ts: now - 3000 }),
      fakeEvent({
        id: '$future',
        sender: '@evil:hs',
        body: 'from 2100',
        ts: Date.UTC(2100, 0, 1),
      }),
      fakeEvent({ id: '$r2', sender: '@b:hs', body: 'two', ts: now - 1000 }),
    ];
    const { svc, acknowledge } = setup([
      fakeThread({ id: '$root', rootEvent: root, events }),
    ]);
    svc.attachThreadRoot('$root');

    expect(svc.threadMessages().map((m) => m.id)).toEqual([
      '$root',
      '$r1',
      '$future',
      '$r2',
    ]);
    expect(acknowledge).toHaveBeenLastCalledWith(
      expect.objectContaining({ messageId: '$r2' }),
    );
  });

  it('does not move an older reply below a future-dated one that follows two out-of-order replies', () => {
    const now = Date.now();
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
    const events = [
      root,
      fakeEvent({ id: '$late', sender: '@b:hs', body: 'b', ts: now - 5000 }),
      fakeEvent({ id: '$early', sender: '@b:hs', body: 'a', ts: now - 5010 }),
      fakeEvent({
        id: '$future',
        sender: '@evil:hs',
        body: 'from 2100',
        ts: Date.UTC(2100, 0, 1),
      }),
    ];
    const { svc } = setup([
      fakeThread({ id: '$root', rootEvent: root, events }),
    ]);
    svc.attachThreadRoot('$root');

    expect(svc.threadMessages().map((m) => m.id)).toEqual([
      '$root',
      '$early',
      '$late',
      '$future',
    ]);
  });
});
