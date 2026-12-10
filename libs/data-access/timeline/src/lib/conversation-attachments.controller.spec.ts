import { TestBed } from '@angular/core/testing';
import type { IRoomEvent } from 'matrix-js-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MediaPipeline } from '@trinity/data-access/media';
import type { MediaPayload } from '@trinity/util/matrix';
import { ConversationAttachmentsController } from './conversation-attachments.controller';
import {
  ROOM,
  encrypted,
  historyServer,
  loadIntoRoom,
  lock,
  page,
  settle,
  text,
  type HistoryServer,
} from './history.spec-harness';

const KEY = { accountId: 'a', roomId: ROOM };

function attachment(
  msgtype: string,
  name: string,
  extra: Record<string, unknown> = {},
): { type: string; content: Record<string, unknown> } {
  return {
    type: 'm.room.message',
    content: { msgtype, body: name, url: `mxc://hs/${name}`, ...extra },
  };
}

function plain(id: string, ts: number, msgtype: string, name: string) {
  return { ...text(id, ts), content: attachment(msgtype, name).content };
}

function setup(s: HistoryServer): ConversationAttachmentsController {
  TestBed.configureTestingModule({
    providers: [
      ConversationAttachmentsController,
      {
        provide: MediaPipeline,
        useValue: {
          present: (media: MediaPayload) => ({
            kind: media.kind,
            filename: media.filename,
            isVoice: media.isVoice,
          }),
        },
      },
    ],
  });
  const controller = TestBed.inject(ConversationAttachmentsController);
  controller.attach(KEY, s.client);
  return controller;
}

async function finish(c: ConversationAttachmentsController): Promise<void> {
  for (let i = 0; i < 50 && c.state() === 'loading'; i++) await settle();
}

const names = (c: ConversationAttachmentsController) =>
  c.items().map((item) => item.media.filename);

function unencryptedRoom(s: HistoryServer): void {
  vi.spyOn(s.client, 'getCrypto').mockReturnValue({
    isEncryptionEnabledInRoom: async () => false,
  } as unknown as ReturnType<HistoryServer['client']['getCrypto']>);
}

afterEach(() => vi.restoreAllMocks());

describe('ConversationAttachmentsController', () => {
  it('asks the server for only attachments in an unencrypted room', async () => {
    const s = historyServer();
    unencryptedRoom(s);
    s.pages.set(
      'b:null',
      page([
        plain('$i', 30, 'm.image', 'cat.png'),
        plain('$f', 20, 'm.file', 'notes.pdf'),
      ]),
    );
    const c = setup(s);

    c.open();
    await finish(c);

    expect(names(c)).toEqual(['cat.png', 'notes.pdf']);
    expect(c.state()).toBe('done');
    const filter = new URL(s.requests[0], 'https://hs').searchParams.get(
      'filter',
    );
    expect(JSON.parse(filter ?? '{}')).toMatchObject({ contains_url: true });
  });

  it('decrypts an encrypted room and keeps its attachments, without a filter', async () => {
    const s = historyServer();
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.clear.set(
      '$v',
      attachment('m.audio', 'memo.ogg', {
        'org.matrix.msc3245.voice': {},
      }),
    );
    lock(s, '$locked');
    const chunk: IRoomEvent[] = [
      encrypted('$i', 50),
      encrypted('$text', 40),
      encrypted('$v', 30),
      encrypted('$locked', 20),
      {
        ...encrypted('$gone', 10),
        unsigned: { redacted_because: {} },
      } as IRoomEvent,
    ];
    s.pages.set('b:null', page(chunk));
    const c = setup(s);

    c.open();
    await finish(c);

    expect(names(c)).toEqual(['cat.png']);
    expect(c.unreadable()).toBe(1);
    expect(s.requests[0]).not.toContain('filter=');
    expect(s.room.getLiveTimeline().getEvents()).toEqual([]);
  });

  it('stops at the page cap and reads on from there when asked for more', async () => {
    const s = historyServer();
    const tokens = [null, 't1', 't2', 't3', 't4', 't5'];
    tokens.forEach((from, i) =>
      s.pages.set(
        `b:${from}`,
        page([encrypted(`$t${i}`, 100 - i)], tokens[i + 1] ?? undefined),
      ),
    );
    s.clear.set('$t5', attachment('m.file', 'last.zip'));
    const c = setup(s);

    c.open();
    await finish(c);
    expect(c.state()).toBe('more');
    expect(names(c)).toEqual([]);

    c.loadMore();
    await finish(c);
    expect(names(c)).toEqual(['last.zip']);
    expect(c.state()).toBe('done');
    expect(s.backwardFroms()).toEqual(tokens);
  });

  it('keeps what it read across a reopening, until the room has a newer message', async () => {
    const s = historyServer();
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.pages.set('b:null', page([encrypted('$i', 10)]));
    const c = setup(s);
    c.open();
    await finish(c);

    c.open();
    expect(s.requests).toHaveLength(1);
    expect(names(c)).toEqual(['cat.png']);

    s.clear.set('$j', attachment('m.image', 'dog.png'));
    s.pages.set('b:null', page([encrypted('$j', 20), encrypted('$i', 10)]));
    await loadIntoRoom(s, [encrypted('$j', 20)]);
    c.open();
    await finish(c);

    expect(names(c)).toEqual(['dog.png', 'cat.png']);
  });

  it('marks an unencrypted attachment in an encrypted room', async () => {
    const s = historyServer();
    s.pages.set('b:null', page([plain('$i', 10, 'm.image', 'cat.png')]));
    const c = setup(s);

    c.open();
    await finish(c);

    expect(c.items()[0].shield).not.toBeNull();
  });

  it('drops a read still in flight when the conversation is released', async () => {
    const s = historyServer();
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.pages.set('b:null', page([encrypted('$i', 10)]));
    const c = setup(s);

    c.open();
    c.release();
    await settle();
    await settle();

    expect(c.items()).toEqual([]);
    expect(c.state()).toBe('idle');
  });
});
