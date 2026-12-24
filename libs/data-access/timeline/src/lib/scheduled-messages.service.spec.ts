import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixError, type MatrixEvent } from 'matrix-js-sdk';
import { firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ImagePackEditorService } from '@trinity/data-access/media';
import { whenMarkdownReady } from '@trinity/util/matrix';
import { newMessageContent } from './conversation-text-sender.service';
import { ScheduledMessages } from './scheduled-messages.service';

const KEY = { accountId: '@alice:example.org', roomId: '!r:hs' } as const;
const NOW = Date.UTC(2026, 0, 1, 12);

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
} = {}) {
  const client = {
    getSafeUserId: () => userId,
    getUserId: () => userId,
    getRoom: () =>
      room ? { hasEncryptionStateEvent: () => roomEncrypted } : null,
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
  return { client, accountIds, service: TestBed.inject(ScheduledMessages) };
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
    async function held(content: Record<string, unknown>) {
      const context = setup({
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

    it('offers no edit of a message that is not plain text or relates to another', async () => {
      const image = await held({ msgtype: 'm.image', body: 'cat.png' });
      expect(image.message.editable).toBe(false);
      TestBed.resetTestingModule();
      const reply = await held({
        msgtype: 'm.text',
        body: 'yes',
        'm.relates_to': { 'm.in_reply_to': { event_id: '$e' } },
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
