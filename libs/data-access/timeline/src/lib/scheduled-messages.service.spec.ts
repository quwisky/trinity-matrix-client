import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  MatrixClient,
  MatrixError,
  MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import { firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ImagePackEditorService } from '@trinity/data-access/media';
import { whenMarkdownReady } from '@trinity/util/matrix';
import {
  newMessageContent,
  replyContent,
} from './conversation-text-sender.service';
import { ScheduledMessages } from './scheduled-messages.service';

const KEY = { accountId: '@alice:example.org', roomId: '!r:hs' } as const;
const NOW = Date.UTC(2026, 0, 1, 12);
const DANA = '@dana:example.org';
const ROOT = '$root';

/** A message of Dana's that a reply can answer. */
function danaSaid(
  body: string,
  id = '$dana',
  extra: Record<string, unknown> = {},
): MatrixEvent {
  return new MatrixEvent(danaSaidRaw(body, id, extra));
}

function danaSaidRaw(
  body: string,
  id = '$dana',
  extra: Record<string, unknown> = {},
) {
  return {
    type: 'm.room.message',
    event_id: id,
    room_id: KEY.roomId,
    sender: DANA,
    content: { msgtype: 'm.text', body, ...extra },
  };
}

/**
 * The relation the SDK itself gives `content` sent into the thread, by the method both an
 * immediate and a delayed send call. `thread` is the room's `Thread` for the root, if any.
 */
function withSdkThreadRelation(
  content: object,
  thread: { lastReply: () => { getId: () => string } | null } | null,
): object {
  const sent = structuredClone(content);
  (
    MatrixClient.prototype as unknown as {
      addThreadRelationIfNeeded: (
        this: unknown,
        content: object,
        threadId: string,
        roomId: string,
      ) => void;
    }
  ).addThreadRelationIfNeeded.call(
    { getRoom: () => ({ getThread: () => thread }) },
    sent,
    ROOT,
    KEY.roomId,
  );
  return sent;
}

function delayed(overrides: Record<string, unknown> = {}) {
  return {
    delay_id: 'd1',
    room_id: KEY.roomId,
    type: 'm.room.message',
    content: { msgtype: 'm.text', body: 'later' },
    running_since: NOW,
    delay: 60_000,
    ...overrides,
  };
}

function setup({
  supported = true,
  capabilities = {
    'org.matrix.msc4140.delayed_events': { max_delay_ms: 86_400_000 },
  } as Record<string, unknown>,
  room = true,
  roomEncrypted = false,
  /** Who the client is signed in as. */
  userId = KEY.accountId as string,
  listed = { delayed_events: [delayed()] } as Record<string, unknown>,
  /** Stands in for the crypto backend: what an encrypted event turns out to be. */
  decrypted = null as { type: string; body: string } | null,
  /** The messages the room has loaded. */
  events = [] as MatrixEvent[],
  /** Whether the SDK has a `Thread` for the root, as it has once the thread has a reply. */
  threadKnown = true,
  /** The homeserver's answer for a message the room has not loaded. */
  fetchRoomEvent = vi.fn((): Promise<object> =>
    Promise.reject(new Error('offline')),
  ),
} = {}) {
  const fakeRoom = {
    roomId: KEY.roomId,
    hasEncryptionStateEvent: () => roomEncrypted,
    findEventById: (id: string) => events.find((event) => event.getId() === id),
    getMember: (id: string) => (id === DANA ? { name: 'Dana' } : null),
    getThread: () => (threadKnown ? {} : null),
  };
  const client = {
    getSafeUserId: () => userId,
    getUserId: () => userId,
    getRoom: () => (room ? fakeRoom : null),
    fetchRoomEvent,
    fetchRelations: () => Promise.resolve({ chunk: [] }),
    getEventMapper: () => (raw: object) => new MatrixEvent(raw),
    doesServerSupportUnstableFeature: vi.fn(() => Promise.resolve(supported)),
    getCapabilities: () => Promise.resolve(capabilities),
    decryptEventIfNeeded: (event: MatrixEvent) => {
      vi.spyOn(event, 'isDecryptionFailure').mockReturnValue(!decrypted);
      vi.spyOn(event, 'getType').mockReturnValue(
        decrypted?.type ?? 'm.room.message',
      );
      vi.spyOn(event, 'getContent').mockReturnValue({
        body: decrypted?.body ?? 'unreadable',
      });
      return Promise.resolve();
    },
    _unstable_getDelayedEvents: vi.fn(() => Promise.resolve(listed)),
    _unstable_sendDelayedEvent: vi.fn(() =>
      Promise.resolve({ delay_id: 'd1' }),
    ),
    _unstable_sendScheduledDelayedEvent: vi.fn(() => Promise.resolve({})),
    _unstable_cancelScheduledDelayedEvent: vi.fn(() => Promise.resolve({})),
  };
  const accountIds = signal<string[]>([KEY.accountId]);
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MatrixClientService,
        useValue: {
          accountIds,
          clientFor: (id: string) => (id === KEY.accountId ? client : null),
        },
      },
      {
        provide: ImagePackEditorService,
        useValue: { emoticons: signal(new Map()) },
      },
    ],
  });
  return {
    client,
    accountIds,
    room: fakeRoom as unknown as Room,
    service: TestBed.inject(ScheduledMessages),
  };
}

describe('ScheduledMessages', () => {
  afterEach(() => vi.useRealTimers());

  it("reports the homeserver's maximum delay", async () => {
    const { service } = setup();
    expect(await firstValueFrom(service.maxDelayMs(KEY.accountId))).toBe(
      86_400_000,
    );
  });

  it('reports no delay when the homeserver has no delayed events', async () => {
    const { service } = setup({ supported: false });
    expect(await firstValueFrom(service.maxDelayMs(KEY.accountId))).toBe(0);
  });

  it('reports an unknown maximum as unlimited', async () => {
    const { service } = setup({ capabilities: {} });
    expect(await firstValueFrom(service.maxDelayMs(KEY.accountId))).toBe(
      Number.POSITIVE_INFINITY,
    );
  });

  it('schedules the message as a normal send would build it', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const { service, client } = setup();
    const outcome = await firstValueFrom(
      service.schedule(KEY, '**later**', [], NOW + 60_000),
    );
    expect(outcome).toEqual({ kind: 'scheduled' });
    expect(client._unstable_sendDelayedEvent).toHaveBeenCalledWith(
      KEY.roomId,
      60_000,
      null,
      'm.room.message',
      expect.objectContaining({
        msgtype: 'm.text',
        body: '**later**',
        formatted_body: expect.stringContaining('<strong>later</strong>'),
      }),
    );
    expect(service.scheduledIn(KEY)).toEqual([
      {
        delayId: 'd1',
        body: 'later',
        // Not as the composer builds it: it carries no `m.mentions`.
        source: null,
        content: { msgtype: 'm.text', body: 'later' },
        editable: true,
        threadId: null,
        replyTo: null,
        sendAt: NOW + 60_000,
        unencrypted: false,
      },
    ]);
  });

  it('refuses a room the client does not know, which it could not encrypt for', async () => {
    const { service, client } = setup({ room: false });
    expect(
      await firstValueFrom(service.schedule(KEY, 'later', [], NOW + 1)),
    ).toEqual({ kind: 'rejected', reason: 'failed' });
    expect(client._unstable_sendDelayedEvent).not.toHaveBeenCalled();
  });

  it('refuses to act for an account the client is no longer signed in as', async () => {
    const { service, client } = setup({ userId: '@mallory:example.org' });
    expect(
      await firstValueFrom(service.schedule(KEY, 'later', [], NOW + 1)),
    ).toEqual({ kind: 'rejected', reason: 'failed' });
    expect(await firstValueFrom(service.cancel(KEY, 'd1'))).toBe(false);
    expect(await firstValueFrom(service.sendNow(KEY, 'd1'))).toBe(false);
    expect(client._unstable_sendDelayedEvent).not.toHaveBeenCalled();
    expect(client._unstable_cancelScheduledDelayedEvent).not.toHaveBeenCalled();
    expect(client._unstable_sendScheduledDelayedEvent).not.toHaveBeenCalled();
  });

  it('marks a message held as plain text in a room that is encrypted now', async () => {
    const { service } = setup({ roomEncrypted: true });
    expect(await firstValueFrom(service.refresh(KEY))).toBe(true);
    expect(service.scheduledIn(KEY)).toEqual([
      expect.objectContaining({ delayId: 'd1', unencrypted: true }),
    ]);
  });

  it('reports a failed read and keeps the last list', async () => {
    const { service, client } = setup();
    await firstValueFrom(service.refresh(KEY));
    client._unstable_getDelayedEvents.mockRejectedValue(new Error('offline'));
    expect(await firstValueFrom(service.refresh(KEY))).toBe(false);
    expect(service.scheduledIn(KEY)).toHaveLength(1);
  });

  it('forgets the lists of an account that signed out', async () => {
    const { service, accountIds } = setup();
    await firstValueFrom(service.refresh(KEY));
    accountIds.set([]);
    TestBed.tick();
    expect(service.scheduledIn(KEY)).toEqual([]);
  });

  it('says so when the homeserver finds the time too far away', async () => {
    const { service, client } = setup();
    client._unstable_sendDelayedEvent.mockRejectedValue(
      new MatrixError({ errcode: 'ORG.MATRIX.MSC4140_DELAY_TOO_LARGE' }, 400),
    );
    expect(
      await firstValueFrom(service.schedule(KEY, 'later', [], NOW + 1)),
    ).toEqual({ kind: 'rejected', reason: 'too-far' });
  });

  it('lists only the text messages of the room, soonest first', async () => {
    const { service } = setup({
      listed: {
        scheduled: [
          delayed({ delay_id: 'late', delay: 120_000 }),
          delayed({ delay_id: 'soon' }),
          delayed({ delay_id: 'elsewhere', room_id: '!other:hs' }),
          delayed({ delay_id: 'state', state_key: '' }),
          delayed({ delay_id: 'call', type: 'org.matrix.msc4143.rtc.member' }),
        ],
      },
    });
    await firstValueFrom(service.refresh(KEY));
    expect(service.scheduledIn(KEY).map((message) => message.delayId)).toEqual([
      'soon',
      'late',
    ]);
  });

  it('reads an encrypted scheduled message', async () => {
    const { service } = setup({
      listed: { delayed_events: [delayed({ type: 'm.room.encrypted' })] },
      decrypted: { type: 'm.room.message', body: 'secret' },
    });
    await firstValueFrom(service.refresh(KEY));
    expect(service.scheduledIn(KEY)).toEqual([
      expect.objectContaining({
        delayId: 'd1',
        body: 'secret',
        sendAt: NOW + 60_000,
        unencrypted: false,
      }),
    ]);
  });

  it('leaves out an encrypted delayed event it cannot read or that is no message', async () => {
    const unreadable = setup({
      listed: { delayed_events: [delayed({ type: 'm.room.encrypted' })] },
    });
    await firstValueFrom(unreadable.service.refresh(KEY));
    expect(unreadable.service.scheduledIn(KEY)).toEqual([]);

    TestBed.resetTestingModule();
    const call = setup({
      listed: { delayed_events: [delayed({ type: 'm.room.encrypted' })] },
      decrypted: { type: 'org.matrix.msc4143.rtc.member', body: 'x' },
    });
    await firstValueFrom(call.service.refresh(KEY));
    expect(call.service.scheduledIn(KEY)).toEqual([]);
  });

  it('sends now and cancels by delay id, then reads the list again', async () => {
    const { service, client } = setup();
    expect(await firstValueFrom(service.sendNow(KEY, 'd1'))).toBe(true);
    expect(client._unstable_sendScheduledDelayedEvent).toHaveBeenCalledWith(
      'd1',
    );
    expect(await firstValueFrom(service.cancel(KEY, 'd1'))).toBe(true);
    expect(client._unstable_cancelScheduledDelayedEvent).toHaveBeenCalledWith(
      'd1',
    );
    expect(client._unstable_getDelayedEvents).toHaveBeenCalledTimes(2);
  });

  it('reports a refused cancel', async () => {
    const { service, client } = setup();
    client._unstable_cancelScheduledDelayedEvent.mockRejectedValue(
      new Error('gone'),
    );
    expect(await firstValueFrom(service.cancel(KEY, 'd1'))).toBe(false);
  });

  describe.each([false, true])(
    'into a reply or a thread (room encrypted: %s)',
    (roomEncrypted) => {
      /** What the SDK was handed: the thread and content an immediate send hands it. */
      async function scheduled(
        context: { threadId?: string; replyTo?: string },
        events: MatrixEvent[] = [],
        threadKnown = true,
      ) {
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
        const { service, client, room } = setup({
          roomEncrypted,
          events,
          threadKnown,
        });
        expect(
          await firstValueFrom(
            service.schedule(KEY, '**later**', [], NOW + 60_000, context),
          ),
        ).toEqual({ kind: 'scheduled' });
        const [, , threadId, type, content] = client._unstable_sendDelayedEvent
          .mock.calls[0] as unknown[];
        expect(type).toBe('m.room.message');
        return { threadId, content, room };
      }

      it('schedules a reply as a reply sent now is built', async () => {
        const target = danaSaid('lunch?');
        const { threadId, content, room } = await scheduled(
          { replyTo: '$dana' },
          [target],
        );
        expect(threadId).toBeNull();
        expect(content).toEqual(
          replyContent(room, '$dana', '**later**', [], new Map(), target),
        );
        expect(content).toMatchObject({
          body: '> <@dana:example.org> lunch?\n\n**later**',
          'm.relates_to': { 'm.in_reply_to': { event_id: '$dana' } },
          'm.mentions': { user_ids: [DANA] },
        });
      });

      it('schedules a reply to a message out of reach with its relation and no quote', async () => {
        const { content } = await scheduled({ replyTo: '$dana' });
        expect(content).toMatchObject({
          body: '**later**',
          'm.relates_to': { 'm.in_reply_to': { event_id: '$dana' } },
        });
      });

      it('schedules a thread message as one sent now: the SDK adds the relation', async () => {
        const { threadId, content } = await scheduled({ threadId: ROOT });
        expect(threadId).toBe(ROOT);
        expect(content).toEqual(newMessageContent('**later**', [], new Map()));
      });

      it('falls back to the root in a thread nobody answered yet, as a message sent now', async () => {
        const { threadId, content } = await scheduled(
          { threadId: ROOT },
          [],
          false,
        );
        expect(threadId).toBe(ROOT);
        expect(content).toEqual({
          ...newMessageContent('**later**', [], new Map()),
          'm.relates_to': {
            rel_type: 'm.thread',
            event_id: ROOT,
            is_falling_back: true,
            'm.in_reply_to': { event_id: ROOT },
          },
        });
      });

      // A message sent now has the thread created first; a scheduled one has none. With a
      // thread, both hand the SDK the same content and thread id (the tests around this).
      it('gets the first message of a thread the relation the SDK gives one sent now', async () => {
        const { content } = await scheduled({ threadId: ROOT }, [], false);
        expect(withSdkThreadRelation(content as object, null)).toEqual(
          withSdkThreadRelation(newMessageContent('**later**', [], new Map()), {
            lastReply: () => null,
          }),
        );
      });

      it('schedules a reply inside a thread as one sent now', async () => {
        const target = danaSaid('lunch?');
        const { threadId, content, room } = await scheduled(
          { threadId: ROOT, replyTo: '$dana' },
          [target],
        );
        expect(threadId).toBe(ROOT);
        expect(content).toEqual(
          replyContent(room, '$dana', '**later**', [], new Map()),
        );
      });
    },
  );

  it('reads the relation of an encrypted message from outside its ciphertext', async () => {
    const { service } = setup({
      listed: {
        delayed_events: [
          delayed({
            type: 'm.room.encrypted',
            content: {
              algorithm: 'm.megolm.v1.aes-sha2',
              ciphertext: 'x',
              'm.relates_to': {
                rel_type: 'm.thread',
                event_id: ROOT,
                is_falling_back: true,
                'm.in_reply_to': { event_id: ROOT },
              },
            },
          }),
        ],
      },
      decrypted: { type: 'm.room.message', body: 'secret' },
    });
    await firstValueFrom(service.refresh(KEY));
    expect(service.scheduledIn(KEY)).toEqual([
      expect.objectContaining({
        body: 'secret',
        threadId: ROOT,
        replyTo: null,
        content: expect.objectContaining({
          'm.relates_to': expect.objectContaining({ rel_type: 'm.thread' }),
        }),
      }),
    ]);
  });

  describe('editing', () => {
    const bob = { userId: '@bob:hs', display: '@Bob' };
    const jo = { userId: '@jo:hs', display: '@Jo' };
    const joSmith = { userId: '@josmith:hs', display: '@Jo Smith' };

    /** Formatting from another client, which no text typed here renders to. */
    const FOREIGN = {
      msgtype: 'm.text',
      body: 'hi',
      format: 'org.matrix.custom.html',
      formatted_body: '<font color="red">hi</font>',
    };

    /** What the composer text is held as, in the key order a homeserver returns. */
    async function contentOf(
      text: string,
      mentions: { userId: string; display: string }[] = [],
    ): Promise<Record<string, unknown>> {
      await firstValueFrom(whenMarkdownReady());
      const built = newMessageContent(text, mentions, new Map());
      return Object.fromEntries(Object.entries(built).sort().reverse());
    }

    /** A message held for an hour from now, read back as the list has it. */
    async function held(
      content: Record<string, unknown>,
      events: MatrixEvent[] = [],
      fetchRoomEvent?: NonNullable<
        Parameters<typeof setup>[0]
      >['fetchRoomEvent'],
    ) {
      const context = setup({
        events,
        ...(fetchRoomEvent && { fetchRoomEvent }),
        listed: {
          delayed_events: [
            delayed({ content, running_since: Date.now(), delay: 3_600_000 }),
          ],
        },
      });
      await firstValueFrom(context.service.refresh(KEY));
      const [message] = context.service.scheduledIn(KEY);
      if (!message) throw new Error('nothing held');
      return { ...context, message };
    }

    const sent = (client: Awaited<ReturnType<typeof held>>['client']) =>
      (client._unstable_sendDelayedEvent.mock.calls[0] as unknown[])[4];

    it.each([
      ['hello **there**', []],
      ['/me waves at @Bob', [bob]],
      ['/spoiler the butler did it', []],
      ['/plain **not bold**', []],
      ['/plain /me dances', []],
      ['hi @Bob', [bob]],
      // Text art is held unrendered, which is what `/plain` builds.
      ['/plain ¯\\_(ツ)_/¯', []],
    ])(
      'finds the composer text that builds %s again',
      async (text, mentions) => {
        const { message } = await held(await contentOf(text, mentions));
        expect(message.source).toBe(text);
        expect(message.editable).toBe(true);
      },
    );

    it('finds no text for what the composer cannot build again', async () => {
      const { message } = await held(FOREIGN);
      expect(message).toMatchObject({ source: null, editable: true });
    });

    it.each([
      ['an edit', { rel_type: 'm.replace', event_id: '$e' }],
      ['a reaction', { rel_type: 'm.annotation', event_id: '$e', key: 'x' }],
      [
        'an unknown relation',
        { rel_type: 'org.example.other', event_id: '$e' },
      ],
      ['a relation that names nothing', { event_id: '$e' }],
    ])('offers no edit of %s', async (_what, relation) => {
      const { message } = await held({
        msgtype: 'm.text',
        body: 'yes',
        'm.relates_to': relation,
      });
      expect(message).toMatchObject({ editable: false, source: null });
    });

    it('offers no edit of a message that is not plain text or is an edit itself', async () => {
      const image = await held({ msgtype: 'm.image', body: 'cat.png' });
      expect(image.message.editable).toBe(false);
      TestBed.resetTestingModule();
      const imageReply = await held({
        msgtype: 'm.image',
        body: 'cat.png',
        'm.relates_to': { 'm.in_reply_to': { event_id: '$e' } },
      });
      expect(imageReply.message.editable).toBe(false);
      TestBed.resetTestingModule();
      const reply = await held({
        msgtype: 'm.text',
        body: 'yes',
        'm.relates_to': { rel_type: 'm.replace', event_id: '$e' },
      });
      expect(reply.message.editable).toBe(false);
      expect(
        await firstValueFrom(
          reply.service.replace(KEY, reply.message, 'no', Date.now() + 60_000),
        ),
      ).toEqual({ kind: 'rejected', reason: 'failed' });
      expect(reply.client._unstable_sendDelayedEvent).not.toHaveBeenCalled();
    });

    it('sends a spoiler again as it is held when only the time changes', async () => {
      const content = await contentOf('/spoiler the butler did it');
      const { service, client, message } = await held(content);
      const sendAt = Date.now() + 7_200_000;
      expect(
        await firstValueFrom(
          service.replace(KEY, message, message.source as string, sendAt),
        ),
      ).toEqual({ kind: 'scheduled' });
      expect(sent(client)).toEqual(content);
      // The new one is held before the old one is cancelled.
      expect(
        client._unstable_sendDelayedEvent.mock.invocationCallOrder[0],
      ).toBeLessThan(
        client._unstable_cancelScheduledDelayedEvent.mock
          .invocationCallOrder[0] as number,
      );
      expect(client._unstable_cancelScheduledDelayedEvent.mock.calls).toEqual([
        ['d1'],
      ]);
    });

    it('sends what has no composer text again as it is held', async () => {
      const { service, client, message } = await held(FOREIGN);
      await firstValueFrom(
        service.replace(KEY, message, message.body, Date.now() + 7_200_000),
      );
      expect(sent(client)).toEqual(FOREIGN);
    });

    it('keeps a spoiler a spoiler and plain text plain when the text changes', async () => {
      const spoiler = await held(await contentOf('/spoiler the butler did it'));
      await firstValueFrom(
        spoiler.service.replace(
          KEY,
          spoiler.message,
          '/spoiler the gardener did it',
          Date.now() + 7_200_000,
        ),
      );
      expect(sent(spoiler.client)).toMatchObject({
        body: 'the gardener did it',
        formatted_body: '<span data-mx-spoiler>the gardener did it</span>',
      });

      TestBed.resetTestingModule();
      const plain = await held(await contentOf('/plain **not bold**'));
      await firstValueFrom(
        plain.service.replace(
          KEY,
          plain.message,
          '/plain **still not bold**',
          Date.now() + 7_200_000,
        ),
      );
      expect(sent(plain.client)).toEqual(
        expect.objectContaining({ body: '**still not bold**' }),
      );
      expect(sent(plain.client)).not.toHaveProperty('formatted_body');
    });

    it('notifies only the people still mentioned, longest name first', async () => {
      const { service, client, message } = await held(
        await contentOf('ask @Jo or @Jo Smith', [jo, joSmith]),
      );
      await firstValueFrom(
        service.replace(KEY, message, 'ask @Jo Smith', Date.now() + 7_200_000),
      );
      expect(sent(client)).toMatchObject({
        'm.mentions': { user_ids: ['@josmith:hs'] },
      });
    });

    describe('replies and thread messages', () => {
      const THREAD = {
        rel_type: 'm.thread',
        event_id: ROOT,
        is_falling_back: true,
        'm.in_reply_to': { event_id: '$last' },
      };
      const REPLY_IN_THREAD = {
        rel_type: 'm.thread',
        event_id: ROOT,
        is_falling_back: false,
        'm.in_reply_to': { event_id: '$dana' },
      };

      /** What a reply to Dana's message is held as. */
      async function replyTo(
        target: MatrixEvent,
        text: string,
        relation?: Record<string, unknown>,
      ): Promise<Record<string, unknown>> {
        await firstValueFrom(whenMarkdownReady());
        const { room } = setup({ events: [target] });
        TestBed.resetTestingModule();
        const built = replyContent(
          room,
          '$dana',
          text,
          [bob],
          new Map(),
          target,
        );
        return { ...built, ...(relation && { 'm.relates_to': relation }) };
      }

      it('finds the text of a reply and keeps its relation when the text changes', async () => {
        const target = danaSaid('lunch?');
        const content = await replyTo(target, 'yes, with @Bob');
        const { service, client, message } = await held(content, [target]);
        expect(message).toMatchObject({
          body: 'yes, with @Bob',
          source: 'yes, with @Bob',
          editable: true,
          threadId: null,
          replyTo: { quoted: { sender: 'Dana', snippet: 'lunch?' } },
        });

        await firstValueFrom(
          service.replace(KEY, message, 'no, @Bob', Date.now() + 7_200_000),
        );
        expect(sent(client)).toEqual({
          ...content,
          body: '> <@dana:example.org> lunch?\n\nno, @Bob',
          formatted_body: (content['formatted_body'] as string).replace(
            'yes, with',
            'no,',
          ),
        });
        expect(sent(client)).toMatchObject({
          'm.relates_to': { 'm.in_reply_to': { event_id: '$dana' } },
          'm.mentions': { user_ids: [DANA, '@bob:hs'] },
        });
      });

      it('sends a reply again as it is held when only the time changes', async () => {
        const target = danaSaid('lunch?');
        const content = await replyTo(target, 'yes @Bob');
        const { service, client, message } = await held(content, [target]);
        await firstValueFrom(
          service.replace(KEY, message, 'yes @Bob', Date.now() + 7_200_000),
        );
        expect(sent(client)).toEqual(content);
      });

      it('locks the text of a reply whose target reads differently now', async () => {
        const content = await replyTo(danaSaid('lunch?'), 'yes @Bob');
        const { message } = await held(content, [danaSaid('dinner?')]);
        expect(message).toMatchObject({ source: null, editable: true });
      });

      it('still lists a reply whose target is deleted or out of reach', async () => {
        const content = await replyTo(danaSaid('lunch?'), 'yes @Bob');
        const gone = await held(content);
        expect(gone.message).toMatchObject({
          body: 'yes @Bob',
          source: null,
          replyTo: { quoted: null },
        });

        TestBed.resetTestingModule();
        const redacted = danaSaid('lunch?');
        vi.spyOn(redacted, 'isRedacted').mockReturnValue(true);
        const deleted = await held(content, [redacted]);
        expect(deleted.message.replyTo).toEqual({ quoted: null });
      });

      it('shows a spoiler it replies to as its label, with the text around it', async () => {
        const target = danaSaid('who? the butler did it', '$dana', {
          format: 'org.matrix.custom.html',
          formatted_body: 'who? <span DATA-MX-SPOILER>the butler did it</span>',
        });
        const { message } = await held(await replyTo(target, 'no way'), [
          target,
        ]);
        expect(message.replyTo).toEqual({
          quoted: { sender: 'Dana', snippet: 'who? Spoiler' },
        });

        // A target that is an edit carries the new text a second time.
        TestBed.resetTestingModule();
        const edit = danaSaid('* the butler did it', '$dana', {
          'm.new_content': {
            msgtype: 'm.text',
            body: 'the butler did it',
            format: 'org.matrix.custom.html',
            formatted_body: '<span data-mx-spoiler>the butler did it</span>',
          },
          'm.relates_to': { rel_type: 'm.replace', event_id: '$first' },
        });
        const toEdit = await held(await replyTo(edit, 'no way'), [edit]);
        expect(toEdit.message.replyTo?.quoted?.snippet).toBe('Spoiler');
      });

      it('edits the text and the time of a reply to a spoiler, whose quote never holds its text', async () => {
        const target = danaSaid('the butler did it', '$dana', {
          format: 'org.matrix.custom.html',
          formatted_body: '<span data-mx-spoiler>the butler did it</span>',
        });
        const content = await replyTo(target, 'no way @Bob');
        expect(JSON.stringify(content)).not.toContain('butler');
        const { service, client, message } = await held(content, [target]);
        expect(message).toMatchObject({
          source: 'no way @Bob',
          editable: true,
        });

        expect(
          await firstValueFrom(
            service.replace(
              KEY,
              message,
              'no way @Bob',
              Date.now() + 7_200_000,
            ),
          ),
        ).toEqual({ kind: 'scheduled' });
        expect(sent(client)).toEqual(content);

        TestBed.resetTestingModule();
        const changed = await held(content, [target]);
        expect(
          await firstValueFrom(
            changed.service.replace(
              KEY,
              changed.message,
              'really @Bob',
              Date.now() + 7_200_000,
            ),
          ),
        ).toEqual({ kind: 'scheduled' });
        expect(sent(changed.client)).toMatchObject({
          body: '> <@dana:example.org> Spoiler\n\nreally @Bob',
        });
      });

      it('keeps no more of a long target than a row can show', async () => {
        const target = danaSaid('x'.repeat(500));
        const { message } = await held(await replyTo(target, 'ok'), [target]);
        expect(message.replyTo?.quoted?.snippet).toHaveLength(200);
      });

      it('refuses a changed text when the target is out of reach now, and still moves the time', async () => {
        const target = danaSaid('lunch?');
        const events = [target];
        const content = await replyTo(target, 'yes @Bob');
        const { service, client, message } = await held(content, events);
        expect(message.source).toBe('yes @Bob');
        // The room let go of it, and the homeserver cannot be asked.
        events.length = 0;

        expect(
          await firstValueFrom(
            service.replace(KEY, message, 'no @Bob', Date.now() + 7_200_000),
          ),
        ).toEqual({ kind: 'rejected', reason: 'target' });
        expect(client._unstable_sendDelayedEvent).not.toHaveBeenCalled();

        expect(
          await firstValueFrom(
            service.replace(KEY, message, 'yes @Bob', Date.now() + 7_200_000),
          ),
        ).toEqual({ kind: 'scheduled' });
        expect(sent(client)).toEqual(content);
      });

      describe('a target the room has not loaded', () => {
        const fetched = () =>
          vi.fn((): Promise<object> => Promise.resolve(danaSaidRaw('lunch?')));

        it('is asked for once by lists read at the same time, and again by the next read', async () => {
          const content = await replyTo(danaSaid('lunch?'), 'yes @Bob');
          const fetchRoomEvent = fetched();
          const { service, message } = await held(content, [], fetchRoomEvent);
          expect(message).toMatchObject({
            source: 'yes @Bob',
            replyTo: { quoted: { sender: 'Dana', snippet: 'lunch?' } },
          });
          expect(fetchRoomEvent).toHaveBeenCalledTimes(1);
          await Promise.all([
            firstValueFrom(service.refresh(KEY)),
            firstValueFrom(service.refresh(KEY)),
          ]);
          expect(fetchRoomEvent).toHaveBeenCalledTimes(2);
        });

        it('shows no text once its author deleted it', async () => {
          const content = await replyTo(danaSaid('lunch?'), 'yes @Bob');
          const fetchRoomEvent = fetched();
          const { service } = await held(content, [], fetchRoomEvent);
          fetchRoomEvent.mockResolvedValue({
            ...danaSaidRaw('lunch?'),
            content: {},
            unsigned: { redacted_because: { type: 'm.room.redaction' } },
          });
          await firstValueFrom(service.refresh(KEY));
          expect(service.scheduledIn(KEY)[0]).toMatchObject({
            source: null,
            replyTo: { quoted: null },
          });
        });

        it('shows no text an edit replaced, which it cannot read', async () => {
          const content = await replyTo(danaSaid('lunch?'), 'yes @Bob');
          const fetchRoomEvent = vi.fn((): Promise<object> =>
            Promise.resolve({
              ...danaSaidRaw('lunch?'),
              unsigned: {
                'm.relations': { 'm.replace': { event_id: '$edit' } },
              },
            }),
          );
          const { message } = await held(content, [], fetchRoomEvent);
          expect(message.replyTo).toEqual({
            quoted: { sender: 'Dana', snippet: null },
          });
        });

        it.each([
          new MatrixError({ errcode: 'M_NOT_FOUND' }, 404),
          new Error('offline'),
        ])('is asked for again after %s', async (error) => {
          const content = await replyTo(danaSaid('lunch?'), 'yes @Bob');
          const fetchRoomEvent = fetched().mockRejectedValueOnce(error);
          const { service, message } = await held(content, [], fetchRoomEvent);
          expect(message.replyTo).toEqual({ quoted: null });
          await firstValueFrom(service.refresh(KEY));
          expect(service.scheduledIn(KEY)[0]?.replyTo).toEqual({
            quoted: { sender: 'Dana', snippet: 'lunch?' },
          });
        });
      });

      it('finds the text of a thread message and keeps it in the thread', async () => {
        const content = {
          ...(await contentOf('/spoiler it was @Bob', [bob])),
          'm.relates_to': THREAD,
        };
        const { service, client, message } = await held(content);
        expect(message).toMatchObject({
          source: '/spoiler it was @Bob',
          editable: true,
          threadId: ROOT,
          replyTo: null,
        });

        await firstValueFrom(
          service.replace(KEY, message, 'never mind', Date.now() + 7_200_000),
        );
        expect(sent(client)).toEqual({
          ...(await contentOf('never mind')),
          'm.relates_to': THREAD,
        });
        // The relation is in the content already: the SDK is not asked to add one.
        expect(
          (client._unstable_sendDelayedEvent.mock.calls[0] as unknown[])[2],
        ).toBeNull();
      });

      it('keeps a reply inside a thread a reply in that thread', async () => {
        const target = danaSaid('lunch?');
        const content = await replyTo(target, 'yes @Bob', REPLY_IN_THREAD);
        const { service, client, message } = await held(content, [target]);
        expect(message).toMatchObject({
          source: 'yes @Bob',
          threadId: ROOT,
          replyTo: { quoted: { sender: 'Dana', snippet: 'lunch?' } },
        });
        await firstValueFrom(
          service.replace(KEY, message, 'no', Date.now() + 7_200_000),
        );
        expect(sent(client)).toMatchObject({
          body: '> <@dana:example.org> lunch?\n\nno',
          'm.relates_to': REPLY_IN_THREAD,
        });
      });
    });

    it('keeps the old message when its replacement is refused', async () => {
      const { service, client, message } = await held(await contentOf('hi'));
      client._unstable_sendDelayedEvent.mockRejectedValue(new Error('offline'));
      expect(
        await firstValueFrom(
          service.replace(KEY, message, 'changed', Date.now() + 7_200_000),
        ),
      ).toEqual({ kind: 'rejected', reason: 'failed' });
      expect(
        client._unstable_cancelScheduledDelayedEvent,
      ).not.toHaveBeenCalled();
    });

    it.each([
      [new MatrixError({ errcode: 'M_NOT_FOUND' }, 404), 'gone'],
      [new MatrixError({ errcode: 'M_LIMIT_EXCEEDED' }, 429), 'kept'],
      // A homeserver without the endpoint: the old message is not known to be gone.
      [new MatrixError({ errcode: 'M_UNRECOGNIZED' }, 404), 'kept'],
      [new Error('offline'), 'kept'],
    ])(
      'keeps the new message and says what became of the old one after %s',
      async (error, old) => {
        const { service, client, message } = await held(await contentOf('hi'));
        client._unstable_cancelScheduledDelayedEvent.mockRejectedValue(error);
        expect(
          await firstValueFrom(
            service.replace(KEY, message, 'changed', Date.now() + 7_200_000),
          ),
        ).toEqual({ kind: 'scheduled', old });
        // Nothing is taken back: the homeserver never ends up holding neither.
        expect(client._unstable_sendDelayedEvent).toHaveBeenCalledTimes(1);
        expect(client._unstable_cancelScheduledDelayedEvent.mock.calls).toEqual(
          [['d1']],
        );
        // The list is read again, so it shows what is held.
        expect(client._unstable_getDelayedEvents).toHaveBeenCalledTimes(2);
      },
    );

    it('refuses to change a message that is sent within moments', async () => {
      const { service, client, message } = await held(await contentOf('hi'));
      expect(
        await firstValueFrom(
          service.replace(
            KEY,
            { ...message, sendAt: Date.now() + 5000 },
            'changed',
            Date.now() + 7_200_000,
          ),
        ),
      ).toEqual({ kind: 'rejected', reason: 'due' });
      expect(client._unstable_sendDelayedEvent).not.toHaveBeenCalled();
    });
  });

  it('sends a message with edge whitespace again as it is held when untouched', async () => {
    const content = {
      msgtype: 'm.text',
      body: ' hi \n',
      'm.mentions': {},
    };
    const { service, client } = setup({
      listed: {
        delayed_events: [
          delayed({ content, running_since: Date.now(), delay: 3_600_000 }),
        ],
      },
    });
    await firstValueFrom(service.refresh(KEY));
    const [message] = service.scheduledIn(KEY);
    expect(message?.source).toBe(' hi \n');
    await firstValueFrom(
      service.replace(KEY, message!, 'hi', Date.now() + 7_200_000),
    );
    expect(
      (client._unstable_sendDelayedEvent.mock.calls[0] as unknown[])[4],
    ).toEqual(content);
  });

  it('keeps an older read when the newer one fails', async () => {
    const { service, client } = setup();
    let finishOlder: (listed: Record<string, unknown>) => void = () =>
      undefined;
    client._unstable_getDelayedEvents
      .mockReturnValueOnce(new Promise((resolve) => (finishOlder = resolve)))
      .mockRejectedValueOnce(new Error('offline'));
    const older = firstValueFrom(service.refresh(KEY));
    expect(await firstValueFrom(service.refresh(KEY))).toBe(false);
    finishOlder({ delayed_events: [delayed()] });
    await older;
    expect(service.scheduledIn(KEY)).toHaveLength(1);
  });

  it('lets an older read that finishes late change nothing', async () => {
    const { service, client } = setup();
    let finishOlder: (listed: Record<string, unknown>) => void = () =>
      undefined;
    client._unstable_getDelayedEvents
      .mockReturnValueOnce(new Promise((resolve) => (finishOlder = resolve)))
      .mockResolvedValueOnce({ delayed_events: [] });
    const older = firstValueFrom(service.refresh(KEY));
    await firstValueFrom(service.refresh(KEY));
    finishOlder({ delayed_events: [delayed()] });
    await older;
    expect(service.scheduledIn(KEY)).toEqual([]);
  });
});
