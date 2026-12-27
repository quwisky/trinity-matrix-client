import { TestBed } from '@angular/core/testing';
import {
  ClientEvent,
  EventStatus,
  MatrixEvent,
  MatrixEventEvent,
  RoomEvent,
  type IRoomEvent,
} from 'matrix-js-sdk';
import {
  EventShieldColour,
  EventShieldReason,
  type EventEncryptionInfo,
} from 'matrix-js-sdk/lib/crypto-api';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MediaPipeline } from '@trinity/data-access/media';
import type { MediaPayload } from '@trinity/util/matrix';
import { ConversationAttachmentsController } from './conversation-attachments.controller';
import {
  ME,
  ROOM,
  edit,
  encrypted,
  held,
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

/** Hands the controller an event as a sync does, and waits until it is judged. */
async function sync(s: HistoryServer, event: IRoomEvent): Promise<void> {
  s.client.emit(ClientEvent.Event, new MatrixEvent(event));
  for (let i = 0; i < 4; i++) await settle();
}

/** What the SDK emits when it replaces the room's live timeline. */
function resetTimeline(s: HistoryServer): void {
  s.client.emit(
    RoomEvent.TimelineReset,
    s.room,
    s.room.getUnfilteredTimelineSet(),
    false,
  );
}

function redaction(id: string, ts: number, redacts: string): IRoomEvent {
  return { ...text(id, ts), type: 'm.room.redaction', content: { redacts } };
}

const replaces = (id: string) => ({
  'm.relates_to': { rel_type: 'm.replace', event_id: id },
});

function editedTo(name: string): {
  type: string;
  content: Record<string, unknown>;
} {
  return {
    type: 'm.room.message',
    content: {
      ...attachment('m.file', `* ${name}`).content,
      'm.new_content': attachment('m.file', name).content,
    },
  };
}

const names = (c: ConversationAttachmentsController) =>
  c.items().map((item) => item.media.filename);

function unencryptedRoom(s: HistoryServer): void {
  vi.spyOn(s.client, 'getCrypto').mockReturnValue({
    isEncryptionEnabledInRoom: async () => false,
  } as unknown as ReturnType<HistoryServer['client']['getCrypto']>);
}

/** A crypto backend that answers every authenticity check with `info`. */
function cryptoRoom(s: HistoryServer, info: EventEncryptionInfo | null): void {
  vi.spyOn(s.client, 'getCrypto').mockReturnValue({
    isEncryptionEnabledInRoom: async () => true,
    getEncryptionInfoForEvent: async () => info,
  } as unknown as ReturnType<HistoryServer['client']['getCrypto']>);
}

// The controller imports this lazily. Its first load takes as long as the transform does,
// which under load outlasts the turns `finish` waits.
beforeAll(async () => {
  await import('./history-pages');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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

  it('keeps what it read across a reopening, and adds what is newer once the room has moved on', async () => {
    const s = historyServer();
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.clear.set('$old', attachment('m.image', 'old.png'));
    const tokens = [null, 't1', 't2', 't3', 't4', 't5'];
    tokens.forEach((from, n) => {
      const id = n === 0 ? '$i' : n === 5 ? '$old' : `$t${n}`;
      s.pages.set(
        `b:${from}`,
        page([encrypted(id, 10 - n)], tokens[n + 1] ?? undefined),
      );
    });
    const c = setup(s);
    c.open();
    await finish(c);

    c.open();
    expect(s.requests).toHaveLength(5);
    expect(names(c)).toEqual(['cat.png']);

    s.clear.set('$j', attachment('m.image', 'dog.png'));
    s.clear.set('$k', attachment('m.file', 'new.pdf'));
    s.pages.set(
      'b:null',
      page([encrypted('$k', 30), encrypted('$j', 20), encrypted('$i', 10)]),
    );
    await loadIntoRoom(s, [encrypted('$k', 30)]);
    c.open();
    expect(c.state()).toBe('more');
    await settle();
    await settle();

    expect(names(c)).toEqual(['new.pdf', 'dog.png', 'cat.png']);

    c.loadMore();
    await finish(c);
    expect(names(c)).toEqual(['new.pdf', 'dog.png', 'cat.png', 'old.png']);
    expect(s.backwardFroms()).toEqual([...tokens.slice(0, 5), null, 't5']);
  });

  it('reads afresh when a reopening finds the held attachments too far back', async () => {
    const s = historyServer();
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.pages.set('b:null', page([encrypted('$i', 10)]));
    const c = setup(s);
    c.open();
    await finish(c);

    const tokens = [null, 'c1', 'c2', 'c3'];
    tokens.forEach((from, n) => {
      const id = n === 3 ? '$i' : `$n${n}`;
      if (n < 3) s.clear.set(id, attachment('m.file', `n${n}.zip`));
      s.pages.set(
        `b:${from}`,
        page([encrypted(id, 50 - n)], tokens[n + 1] ?? undefined),
      );
    });
    await loadIntoRoom(s, [encrypted('$n0', 50)]);
    c.open();
    for (let n = 0; n < 50 && s.requests.length < 5; n++) await settle();
    await finish(c);

    expect(names(c)).toEqual(['n0.zip', 'n1.zip', 'n2.zip', 'cat.png']);
    expect(c.state()).toBe('done');
    expect(s.backwardFroms()).toEqual([null, ...tokens.slice(0, 3), ...tokens]);
  });

  it('reads what a gappy sync skipped', async () => {
    const s = historyServer();
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.pages.set('b:null', page([encrypted('$i', 10)]));
    const c = setup(s);
    c.open();
    await finish(c);

    s.clear.set('$j', attachment('m.image', 'dog.png'));
    s.pages.set('b:null', page([encrypted('$j', 20), encrypted('$i', 10)]));
    resetTimeline(s);
    await settle();
    await settle();

    expect(names(c)).toEqual(['dog.png', 'cat.png']);
  });

  it('shows what a catch-up read before it failed, once a later one succeeds', async () => {
    const s = historyServer();
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.pages.set('b:null', page([encrypted('$i', 10)]));
    const c = setup(s);
    c.open();
    await finish(c);

    s.clear.set('$n', attachment('m.file', 'new.zip'));
    s.pages.set('b:null', page([encrypted('$n', 30)], 'c1'));
    resetTimeline(s);
    for (let n = 0; n < 50 && s.requests.length < 3; n++) await settle();
    await settle();
    expect(names(c)).toEqual(['cat.png']);

    s.pages.set('b:c1', page([encrypted('$i', 10)]));
    c.open();
    for (let n = 0; n < 50 && s.requests.length < 5; n++) await settle();
    await settle();

    expect(names(c)).toEqual(['new.zip', 'cat.png']);
  });

  it('reads a gap whose first catch-up failed, though newer attachments came since', async () => {
    const s = historyServer();
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.pages.set('b:null', page([encrypted('$i', 10)]));
    const c = setup(s);
    c.open();
    await finish(c);

    s.pages.delete('b:null');
    resetTimeline(s);
    for (let n = 0; n < 50 && s.requests.length < 2; n++) await settle();
    s.clear.set('$live', attachment('m.image', 'live.png'));
    await sync(s, encrypted('$live', 30));
    expect(names(c)).toEqual(['live.png', 'cat.png']);

    s.clear.set('$gap', attachment('m.file', 'gap.zip'));
    s.pages.set(
      'b:null',
      page([
        encrypted('$live', 30),
        encrypted('$gap', 20),
        encrypted('$i', 10),
      ]),
    );
    c.open();
    for (let n = 0; n < 50 && s.requests.length < 3; n++) await settle();
    await settle();

    expect(names(c)).toEqual(['live.png', 'gap.zip', 'cat.png']);
  });

  it('catches up again for a gap that opens while a catch-up is reading', async () => {
    const s = historyServer();
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.pages.set('b:null', page([encrypted('$i', 10)]));
    const c = setup(s);
    c.open();
    await finish(c);

    const wait = held();
    s.pages.set('b:null', wait.answer);
    resetTimeline(s);
    for (let n = 0; n < 50 && s.requests.length < 2; n++) await settle();
    resetTimeline(s);
    await settle();
    s.clear.set('$j', attachment('m.image', 'dog.png'));
    s.pages.set('b:null', page([encrypted('$j', 20), encrypted('$i', 10)]));
    wait.send({ chunk: [encrypted('$i', 10)], start: 'x' });
    for (let n = 0; n < 50 && s.requests.length < 3; n++) await settle();
    await settle();

    expect(names(c)).toEqual(['dog.png', 'cat.png']);
    expect(s.requests).toHaveLength(3);
  });

  it('reads nothing when the timeline is reset with its newest event kept, as a trim does', async () => {
    const s = historyServer();
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.clear.set('$f', attachment('m.file', 'notes.pdf'));
    const chunk = [encrypted('$i', 20), encrypted('$f', 10)];
    await loadIntoRoom(s, [...chunk].reverse());
    s.pages.set('b:null', page(chunk));
    const c = setup(s);
    c.open();
    await finish(c);

    resetTimeline(s);
    for (let n = 0; n < 4; n++) await settle();
    c.open();
    await settle();

    expect(s.requests).toHaveLength(1);
    expect(names(c)).toEqual(['cat.png', 'notes.pdf']);
  });

  it('keeps the list when a reopening follows hundreds of messages a sync brought', async () => {
    const s = historyServer();
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.pages.set('b:null', page([encrypted('$i', 10)]));
    const c = setup(s);
    c.open();
    await finish(c);

    const live = Array.from({ length: 301 }, (_, n) =>
      encrypted(`$t${n}`, 100 + n),
    );
    await loadIntoRoom(s, live);
    for (const event of live) {
      s.client.emit(ClientEvent.Event, new MatrixEvent(event));
    }
    for (let n = 0; n < 500 && !s.mapped.has('$t300'); n++) await settle();
    for (let n = 0; n < 4; n++) await settle();
    c.open();
    await settle();
    expect(s.requests).toHaveLength(1);

    // One the listener never saw: the catch-up meets the last it did see on its first page.
    await loadIntoRoom(s, [encrypted('$u', 500)]);
    s.pages.set(
      'b:null',
      page([encrypted('$u', 500), encrypted('$t300', 400)], 'c1'),
    );
    s.pages.set('b:c1', page([encrypted('$t200', 300)], 'c2'));
    s.pages.set('b:c2', page([encrypted('$t100', 200)], 'c3'));
    c.open();
    for (let n = 0; n < 10; n++) await settle();

    expect(s.backwardFroms()).toEqual([null, null]);
    expect(names(c)).toEqual(['cat.png']);
  });

  it('puts an attachment a sync brings on top, and leaves other messages out', async () => {
    const s = historyServer();
    unencryptedRoom(s);
    s.pages.set('b:null', page([plain('$i', 10, 'm.image', 'cat.png')]));
    const c = setup(s);
    c.open();
    await finish(c);

    await sync(s, text('$t', 20));
    await sync(s, plain('$j', 30, 'm.file', 'notes.pdf'));
    await sync(s, plain('$j', 30, 'm.file', 'notes.pdf'));
    await sync(s, { ...plain('$x', 40, 'm.file', 'x.pdf'), room_id: '!o:hs' });

    expect(names(c)).toEqual(['notes.pdf', 'cat.png']);
  });

  it('decrypts what a sync brings, and does not count one it cannot read', async () => {
    const s = historyServer();
    s.pages.set('b:null', page([]));
    s.clear.set('$j', attachment('m.image', 'dog.png'));
    lock(s, '$locked');
    const c = setup(s);
    c.open();
    await finish(c);

    await sync(s, encrypted('$locked', 20));
    await sync(s, encrypted('$j', 30));

    expect(names(c)).toEqual(['dog.png']);
    expect(c.unreadable()).toBe(0);
  });

  it('takes in an attachment sent in a thread', async () => {
    const s = historyServer();
    // Thread support is a start option, and this client never starts.
    vi.spyOn(s.client, 'supportsThreads').mockReturnValue(true);
    s.pages.set('b:null', page([]));
    s.clear.set('$r', attachment('m.file', 'reply.pdf'));
    const c = setup(s);
    c.open();
    await finish(c);

    await sync(
      s,
      encrypted('$r', 20, {
        'm.relates_to': { rel_type: 'm.thread', event_id: '$root' },
      }),
    );

    expect(c.items()).toMatchObject([{ eventId: '$r', threadRootId: '$root' }]);
  });

  it('shows a sent attachment once, under the id the server gave it', async () => {
    const s = historyServer();
    unencryptedRoom(s);
    s.pages.set('b:null', page([]));
    const c = setup(s);
    c.open();
    await finish(c);

    // As a client does for its rooms: what a listener for the room's rows would hear.
    s.room.on(RoomEvent.Timeline, (...args) =>
      s.client.emit(RoomEvent.Timeline, ...args),
    );
    s.room.on(RoomEvent.LocalEchoUpdated, (...args) =>
      s.client.emit(RoomEvent.LocalEchoUpdated, ...args),
    );
    const sent = plain('$sent', 20, 'm.image', 'mine.png');
    const echo = new MatrixEvent({ ...sent, sender: ME, event_id: '~echo' });
    echo.setStatus(EventStatus.SENDING);
    s.room.addPendingEvent(echo, 'txn');
    for (let i = 0; i < 4; i++) await settle();
    expect(c.items()).toEqual([]);

    const remote = { ...sent, sender: ME, unsigned: { transaction_id: 'txn' } };
    await loadIntoRoom(s, [remote]);
    await sync(s, remote);

    expect(c.items().map((item) => item.eventId)).toEqual(['$sent']);
  });

  it('removes an attachment that is deleted', async () => {
    const s = historyServer();
    unencryptedRoom(s);
    s.pages.set(
      'b:null',
      page([
        plain('$i', 20, 'm.image', 'cat.png'),
        plain('$f', 10, 'm.file', 'notes.pdf'),
      ]),
    );
    const c = setup(s);
    c.open();
    await finish(c);

    await sync(s, {
      ...text('$gone', 30),
      type: 'm.room.redaction',
      content: {},
      redacts: '$i',
    } as IRoomEvent);

    expect(names(c)).toEqual(['notes.pdf']);
  });

  it('leaves out an attachment deleted while its page is being read', async () => {
    const s = historyServer();
    unencryptedRoom(s);
    const wait = held();
    s.pages.set('b:null', wait.answer);
    const c = setup(s);
    c.open();
    for (let n = 0; n < 50 && s.requests.length < 1; n++) await settle();

    await sync(s, redaction('$gone', 30, '$i'));
    wait.send({
      chunk: [
        plain('$i', 20, 'm.image', 'cat.png'),
        plain('$f', 10, 'm.file', 'notes.pdf'),
      ],
      start: 'x',
    });
    await finish(c);

    expect(names(c)).toEqual(['notes.pdf']);
  });

  it('leaves out an attachment deleted while a catch-up is reading it', async () => {
    const s = historyServer();
    unencryptedRoom(s);
    s.pages.set('b:null', page([plain('$i', 10, 'm.image', 'cat.png')]));
    const c = setup(s);
    c.open();
    await finish(c);

    const wait = held();
    s.pages.set('b:null', wait.answer);
    resetTimeline(s);
    for (let n = 0; n < 50 && s.requests.length < 2; n++) await settle();
    await sync(s, redaction('$gone', 30, '$j'));
    wait.send({
      chunk: [
        plain('$j', 20, 'm.image', 'dog.png'),
        plain('$i', 10, 'm.image', 'cat.png'),
      ],
      start: 'x',
    });
    for (let n = 0; n < 6; n++) await settle();

    expect(names(c)).toEqual(['cat.png']);
  });

  it('shows an attachment as edited when the edit came while its page was being read', async () => {
    const s = historyServer();
    cryptoRoom(s, null);
    s.clear.set('$f', attachment('m.file', 'draft.pdf'));
    s.clear.set('$e', editedTo('final.pdf'));
    const wait = held();
    s.pages.set('b:null', wait.answer);
    const c = setup(s);
    c.open();
    for (let n = 0; n < 50 && s.requests.length < 1; n++) await settle();

    await sync(s, encrypted('$e', 30, replaces('$f')));
    wait.send({ chunk: [encrypted('$f', 10)], start: 'x' });
    await finish(c);
    for (let n = 0; n < 6; n++) await settle();

    expect(names(c)).toEqual(['final.pdf']);
  });

  it('keeps the newest first when a second gap follows a catch-up that added attachments', async () => {
    const s = historyServer();
    unencryptedRoom(s);
    const cat = plain('$i', 10, 'm.image', 'cat.png');
    const one = plain('$g1', 20, 'm.file', 'one.zip');
    s.pages.set('b:null', page([cat]));
    const c = setup(s);
    c.open();
    await finish(c);

    const wait = held();
    s.pages.set('b:null', wait.answer);
    resetTimeline(s);
    for (let n = 0; n < 50 && s.requests.length < 2; n++) await settle();
    resetTimeline(s);
    await settle();
    s.pages.set(
      'b:null',
      page([plain('$g2', 30, 'm.file', 'two.zip'), one, cat]),
    );
    wait.send({ chunk: [one, cat], start: 'x' });
    for (let n = 0; n < 50 && s.requests.length < 3; n++) await settle();
    for (let n = 0; n < 4; n++) await settle();

    expect(names(c)).toEqual(['two.zip', 'one.zip', 'cat.png']);
  });

  it('keeps a new attachment on top when a catch-up also reads an edit of an older one', async () => {
    const s = historyServer();
    cryptoRoom(s, null);
    s.clear.set('$a', attachment('m.image', 'cat.png'));
    s.clear.set('$d', attachment('m.file', 'draft.pdf'));
    s.clear.set('$e', editedTo('final.pdf'));
    s.clear.set('$n', attachment('m.file', 'new.zip'));
    s.pages.set('b:null', page([encrypted('$a', 20), encrypted('$d', 10)]));
    const c = setup(s);
    c.open();
    await finish(c);

    s.pages.set(
      'b:null',
      page([
        encrypted('$n', 40),
        encrypted('$e', 30, replaces('$d')),
        encrypted('$a', 20),
      ]),
    );
    resetTimeline(s);
    for (let n = 0; n < 6; n++) await settle();

    expect(names(c)).toEqual(['new.zip', 'cat.png', 'final.pdf']);
  });

  it('shows an attachment as it was sent once its edit is deleted', async () => {
    const s = historyServer();
    cryptoRoom(s, null);
    s.clear.set('$f', attachment('m.file', 'draft.pdf'));
    s.clear.set('$e', editedTo('final.pdf'));
    s.pages.set('b:null', page([encrypted('$f', 10)]));
    const c = setup(s);
    c.open();
    await finish(c);
    await sync(s, encrypted('$e', 30, replaces('$f')));
    expect(names(c)).toEqual(['final.pdf']);

    await sync(s, redaction('$r', 40, '$e'));

    expect(names(c)).toEqual(['draft.pdf']);
  });

  it('drops an edit read before its message when the edit is deleted meanwhile', async () => {
    const s = historyServer();
    cryptoRoom(s, null);
    s.clear.set('$f', attachment('m.file', 'draft.pdf'));
    s.clear.set('$e', editedTo('final.pdf'));
    const tokens = [null, 't1', 't2', 't3', 't4', 't5'];
    tokens.forEach((from, n) => {
      const event =
        n === 0
          ? encrypted('$e', 30, replaces('$f'))
          : encrypted(n === 5 ? '$f' : `$t${n}`, 10 - n);
      s.pages.set(`b:${from}`, page([event], tokens[n + 1] ?? undefined));
    });
    const c = setup(s);
    c.open();
    await finish(c);
    expect(c.state()).toBe('more');

    await sync(s, redaction('$r', 40, '$e'));
    c.loadMore();
    await finish(c);

    expect(names(c)).toEqual(['draft.pdf']);
  });

  it('shows the edits the room gives an attachment it holds, without replacing it itself', async () => {
    const s = historyServer();
    cryptoRoom(s, null);
    s.pages.set('b:null', page([]));
    s.clear.set('$f', attachment('m.file', 'draft.pdf'));
    s.clear.set('$e', editedTo('final.pdf'));
    const c = setup(s);
    c.open();
    await finish(c);
    // As sync does: the room holds the very event object the client emits.
    const arrive = async (raw: IRoomEvent): Promise<MatrixEvent> => {
      const event = s.client.getEventMapper()(raw);
      await s.room.addLiveEvents([event], { addToState: false });
      s.client.emit(ClientEvent.Event, event);
      for (let n = 0; n < 6; n++) await settle();
      return event;
    };
    const original = await arrive(encrypted('$f', 10));
    expect(names(c)).toEqual(['draft.pdf']);
    const replaced = vi.spyOn(original, 'makeReplaced');

    const edit = await arrive(encrypted('$e', 30, replaces('$f')));

    expect(names(c)).toEqual(['final.pdf']);
    expect(replaced.mock.calls).toEqual([[edit]]);

    // The SDK reads only the top-level `redacts`, which servers still send alongside.
    await arrive({ ...redaction('$r', 40, '$e'), redacts: '$e' } as IRoomEvent);

    expect(names(c)).toEqual(['draft.pdf']);
  });

  it('shows an edit a sync brings in the place of the attachment it replaces', async () => {
    const s = historyServer();
    cryptoRoom(s, null);
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.clear.set('$f', attachment('m.file', 'draft.pdf'));
    s.clear.set('$e', {
      type: 'm.room.message',
      content: {
        ...attachment('m.file', '* final.pdf').content,
        'm.new_content': attachment('m.file', 'final.pdf').content,
      },
    });
    s.pages.set('b:null', page([encrypted('$i', 20), encrypted('$f', 10)]));
    const c = setup(s);
    c.open();
    await finish(c);

    await sync(
      s,
      encrypted('$e', 30, {
        'm.relates_to': { rel_type: 'm.replace', event_id: '$f' },
      }),
    );

    expect(names(c)).toEqual(['cat.png', 'final.pdf']);
    expect(c.items()[1].eventId).toBe('$f');
  });

  it('listens to nothing before it is opened or after it is released', async () => {
    const s = historyServer();
    s.pages.set('b:null', page([]));
    const listeners = () =>
      s.client.listenerCount(ClientEvent.Event) +
      s.client.listenerCount(RoomEvent.TimelineReset) +
      s.client.listenerCount(MatrixEventEvent.Replaced);
    const before = listeners();
    const c = setup(s);
    expect(listeners()).toBe(before);

    c.open();
    await finish(c);
    c.loadMore();
    expect(listeners()).toBe(before + 3);

    c.release();
    expect(listeners()).toBe(before);
  });

  it('marks an unencrypted attachment in an encrypted room', async () => {
    const s = historyServer();
    s.pages.set('b:null', page([plain('$i', 10, 'm.image', 'cat.png')]));
    const c = setup(s);

    c.open();
    await finish(c);

    expect(c.items()[0].shield).not.toBeNull();
  });

  it('lists no file sent as a state event', async () => {
    const s = historyServer();
    s.pages.set(
      'b:null',
      page([
        Object.assign(plain('$s', 11, 'm.image', 'forged.png'), {
          state_key: 'x',
        }),
        plain('$i', 10, 'm.image', 'cat.png'),
      ]),
    );
    const c = setup(s);

    c.open();
    await finish(c);

    expect(c.items().map((item) => item.eventId)).toEqual(['$i']);
  });

  it('shows an attachment as its newest edit, read a page before it', async () => {
    const s = historyServer();
    cryptoRoom(s, null);
    const replaces = {
      'm.relates_to': { rel_type: 'm.replace', event_id: '$f' },
    };
    const edited = (name: string) => ({
      type: 'm.room.message',
      content: {
        ...attachment('m.file', `* ${name}`).content,
        'm.new_content': attachment('m.file', name).content,
      },
    });
    s.clear.set('$f', attachment('m.file', 'draft.pdf'));
    s.clear.set('$e1', edited('second.pdf'));
    s.clear.set('$e2', edited('final.pdf'));
    s.pages.set(
      'b:null',
      page(
        [encrypted('$e2', 30, replaces), encrypted('$e1', 20, replaces)],
        't1',
      ),
    );
    s.pages.set('b:t1', page([encrypted('$f', 10)]));
    const c = setup(s);

    c.open();
    await finish(c);

    expect(names(c)).toEqual(['final.pdf']);
    expect(c.items()[0].eventId).toBe('$f');
  });

  it("keeps an attachment another member's edit claims to replace", async () => {
    const s = historyServer();
    cryptoRoom(s, null);
    s.clear.set('$f', attachment('m.file', 'report.pdf'));
    s.clear.set('$bogus', {
      type: 'm.room.message',
      content: {
        msgtype: 'm.text',
        body: '* gone',
        'm.new_content': { msgtype: 'm.text', body: 'gone' },
      },
    });
    s.pages.set(
      'b:null',
      page([
        encrypted(
          '$bogus',
          20,
          { 'm.relates_to': { rel_type: 'm.replace', event_id: '$f' } },
          '@mallory:hs',
        ),
        encrypted('$f', 10),
      ]),
    );
    const c = setup(s);

    c.open();
    await finish(c);

    expect(names(c)).toEqual(['report.pdf']);
  });

  it("shows an attachment as its sender's edit, though someone else sent a later one", async () => {
    const s = historyServer();
    cryptoRoom(s, null);
    const replaces = {
      'm.relates_to': { rel_type: 'm.replace', event_id: '$f' },
    };
    s.clear.set('$f', attachment('m.file', 'draft.pdf'));
    s.clear.set('$e', editedTo('final.pdf'));
    s.clear.set('$x', editedTo('not-theirs.pdf'));
    s.pages.set(
      'b:null',
      page([
        encrypted('$x', 30, replaces, '@carol:hs'),
        encrypted('$e', 20, replaces),
        encrypted('$f', 10),
      ]),
    );
    const c = setup(s);

    c.open();
    await finish(c);

    expect(names(c)).toEqual(['final.pdf']);
  });

  it('carries the authenticity shield the timeline row would show', async () => {
    const s = historyServer();
    cryptoRoom(s, {
      shieldColour: EventShieldColour.GREY,
      shieldReason: EventShieldReason.UNSIGNED_DEVICE,
    });
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    s.pages.set('b:null', page([encrypted('$i', 10)]));
    const c = setup(s);

    c.open();
    await finish(c);

    expect(c.items()[0].shield).toMatchObject({
      level: 'grey',
      reasonKey: 'timeline.shield.unsignedDevice.reason',
    });
  });

  it('reads past empty filtered pages, and stops at the cap with more to read', async () => {
    const s = historyServer();
    unencryptedRoom(s);
    const tokens = [null, 't1', 't2', 't3', 't4', 't5'];
    tokens.forEach((from, i) =>
      s.pages.set(
        `b:${from}`,
        page(
          i === 5 ? [plain('$f', 10, 'm.file', 'old.zip')] : [],
          tokens[i + 1] ?? undefined,
        ),
      ),
    );
    const c = setup(s);

    c.open();
    await finish(c);
    expect(c.state()).toBe('more');
    expect(s.requests).toHaveLength(5);

    c.loadMore();
    await finish(c);
    expect(names(c)).toEqual(['old.zip']);
    expect(c.state()).toBe('done');
  });

  it('keeps a list read on a retry, though the room grew after the failed read', async () => {
    const s = historyServer();
    await loadIntoRoom(s, [encrypted('$a', 10)]);
    const c = setup(s);
    c.open();
    await finish(c);
    expect(c.state()).toBe('failed');

    await loadIntoRoom(s, [encrypted('$b', 20)]);
    s.clear.set('$b', attachment('m.image', 'dog.png'));
    s.pages.set('b:null', page([encrypted('$b', 20)]));
    c.loadMore();
    await finish(c);
    const read = s.requests.length;

    c.open();

    expect(s.requests).toHaveLength(read);
    expect(names(c)).toEqual(['dog.png']);
  });

  it('fails a read the server never answers, and drops its late answer', async () => {
    const s = historyServer();
    const wait = held();
    s.pages.set('b:null', wait.answer);
    s.clear.set('$i', attachment('m.image', 'cat.png'));
    await import('./history-pages');
    vi.useFakeTimers();
    const c = setup(s);

    c.open();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(c.state()).toBe('loading');
    await vi.advanceTimersByTimeAsync(1);
    expect(c.state()).toBe('failed');

    wait.send({ chunk: [encrypted('$i', 10)], start: 'x' });
    await vi.advanceTimersByTimeAsync(0);
    expect(c.items()).toEqual([]);
    expect(c.state()).toBe('failed');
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
  describe('the links of text messages', () => {
    const said = (body: string, extra: Record<string, unknown> = {}) => ({
      type: 'm.room.message',
      content: { msgtype: 'm.text', body, ...extra },
    });
    const says = (id: string, ts: number, body: string): IRoomEvent => ({
      ...text(id, ts),
      content: said(body).content,
    });
    const urls = (c: ConversationAttachmentsController) =>
      c.links().map((item) => item.urls);
    const filterOf = (request: string) =>
      JSON.parse(
        new URL(request, 'https://hs').searchParams.get('filter') ?? '{}',
      ) as unknown;
    async function finishLinks(
      c: ConversationAttachmentsController,
    ): Promise<void> {
      for (let i = 0; i < 50 && c.linksState() === 'loading'; i++) {
        await settle();
      }
    }

    it('come from the pages the attachments are read from in an encrypted room', async () => {
      const s = historyServer();
      cryptoRoom(s, null);
      s.clear.set(
        '$two',
        said(
          'see https://a.example/x, https://b.example and https://a.example/x again',
        ),
      );
      s.clear.set('$i', attachment('m.image', 'cat.png'));
      s.clear.set(
        '$rich',
        said('docs and Alice', {
          format: 'org.matrix.custom.html',
          formatted_body:
            '<a href="https://docs.example/start">docs</a> and ' +
            '<a href="https://matrix.to/#/@alice:hs">Alice</a> ' +
            '<a href="https://matrix.to/#/!r:hs/$e">there</a> ' +
            '<span data-mx-spoiler><a href="https://hidden.example">x</a></span> ' +
            '<code>https://code.example</code>',
        }),
      );
      s.clear.set(
        '$mail',
        said('write to mailto:a@b.example or ftp://f.example'),
      );
      s.pages.set(
        'b:null',
        page([
          encrypted('$two', 50),
          encrypted('$i', 40),
          encrypted('$rich', 30),
          encrypted('$mail', 20),
          encrypted('$none', 10),
        ]),
      );
      const c = setup(s);

      c.open();
      await finish(c);

      expect(urls(c)).toEqual([
        ['https://a.example/x', 'https://b.example'],
        ['https://docs.example/start'],
      ]);
      expect(c.links()[0]).toMatchObject({
        eventId: '$two',
        senderId: '@alice:hs',
        senderName: 'Alice',
        ts: 50,
        threadRootId: null,
      });
      expect(names(c)).toEqual(['cat.png']);
      expect(c.linksState()).toBe('done');
      expect(s.requests).toHaveLength(1);
    });

    it('are read apart in an unencrypted room, and only when asked for', async () => {
      const s = historyServer();
      unencryptedRoom(s);
      s.pages.set('b:null', page([plain('$i', 30, 'm.image', 'cat.png')]));
      const c = setup(s);
      c.open();
      await finish(c);
      expect(c.linksState()).toBe('idle');
      expect(s.requests).toHaveLength(1);

      // The files come with the messages, and stay the other reading's.
      s.pages.set(
        'b:null',
        page([
          says('$l', 40, 'https://a.example'),
          plain('$i', 30, 'm.image', 'cat.png'),
          plain('$old', 20, 'm.file', 'https://old.example/notes.pdf'),
          says('$k', 10, 'and https://b.example'),
        ]),
      );
      c.loadMore(true);
      await finishLinks(c);

      expect(urls(c)).toEqual([['https://a.example'], ['https://b.example']]);
      expect(names(c)).toEqual(['cat.png']);
      expect(c.linksState()).toBe('done');
      expect(s.requests.map(filterOf)).toEqual([
        expect.objectContaining({ contains_url: true }),
        expect.objectContaining({ types: ['m.room.message'] }),
      ]);
      expect(filterOf(s.requests[1])).not.toHaveProperty('contains_url');
    });

    it('leave out what a reply quotes', async () => {
      const s = historyServer();
      cryptoRoom(s, null);
      const reply = { 'm.relates_to': { 'm.in_reply_to': { event_id: '$q' } } };
      s.clear.set(
        '$plain',
        said(
          '> <@alice:hs> https://quoted.example\n\nhttps://own.example',
          reply,
        ),
      );
      s.clear.set(
        '$rich',
        said('> <@alice:hs> https://quoted.example\n\nmine', {
          ...reply,
          format: 'org.matrix.custom.html',
          formatted_body:
            '<mx-reply><blockquote><a href="https://quoted.example">q</a>' +
            '</blockquote></mx-reply><a href="https://mine.example">mine</a>',
        }),
      );
      s.clear.set(
        '$only',
        said('> <@alice:hs> https://quoted.example\n\nok', reply),
      );
      s.pages.set(
        'b:null',
        page([
          encrypted('$plain', 30, reply),
          encrypted('$rich', 20, reply),
          encrypted('$only', 10, reply),
        ]),
      );
      const c = setup(s);

      c.open();
      await finish(c);

      expect(urls(c)).toEqual([
        ['https://own.example'],
        ['https://mine.example/'],
      ]);
    });

    it('follow an edit, to other links and to none, and go with a deleted message', async () => {
      const s = historyServer();
      cryptoRoom(s, null);
      s.clear.set('$a', said('https://a.example'));
      s.clear.set('$b', said('https://b.example'));
      s.pages.set('b:null', page([encrypted('$a', 20), encrypted('$b', 10)]));
      const c = setup(s);
      c.open();
      await finish(c);

      const changed = edit('$e1', 30, '$b', 'now https://c.example');
      s.clear.set('$e1', changed.clear);
      await sync(s, changed.wire);
      expect(urls(c)).toEqual([['https://a.example'], ['https://c.example']]);

      const emptied = edit('$e2', 40, '$b', 'never mind');
      s.clear.set('$e2', emptied.clear);
      await sync(s, emptied.wire);
      expect(urls(c)).toEqual([['https://a.example']]);

      const again = edit('$e3', 50, '$b', 'https://d.example after all');
      s.clear.set('$e3', again.clear);
      await sync(s, again.wire);
      expect(urls(c)).toEqual([['https://a.example'], ['https://d.example']]);

      await sync(s, redaction('$r', 60, '$a'));
      expect(urls(c)).toEqual([['https://d.example']]);
    });

    it('put what a sync brings on top, in the order it came', async () => {
      const s = historyServer();
      unencryptedRoom(s);
      s.pages.set('b:null', page([says('$a', 10, 'https://a.example')]));
      const c = setup(s);
      c.open();
      await finish(c);
      c.loadMore(true);
      await finishLinks(c);

      await sync(s, says('$b', 20, 'https://b.example'));
      await sync(s, says('$t', 30, 'no link'));
      await sync(s, says('$c', 40, 'https://c.example'));

      expect(urls(c)).toEqual([
        ['https://c.example'],
        ['https://b.example'],
        ['https://a.example'],
      ]);
    });

    it('never count towards the attachments a read looks for', async () => {
      const s = historyServer();
      cryptoRoom(s, null);
      const chatty = Array.from({ length: 40 }, (_, n) => `$l${n}`);
      for (const id of chatty) s.clear.set(id, said(`https://x.example/${id}`));
      s.clear.set('$f', attachment('m.file', 'old.zip'));
      s.pages.set(
        'b:null',
        page(
          chatty.map((id, n) => encrypted(id, 100 - n)),
          't1',
        ),
      );
      s.pages.set('b:t1', page([encrypted('$f', 10)]));
      const c = setup(s);

      c.open();
      await finish(c);

      expect(c.links()).toHaveLength(40);
      expect(names(c)).toEqual(['old.zip']);
      expect(s.backwardFroms()).toEqual([null, 't1']);
    });

    it('stop an unencrypted room’s read for links once it found enough', async () => {
      const s = historyServer();
      unencryptedRoom(s);
      s.pages.set('b:null', page([]));
      const c = setup(s);
      c.open();
      await finish(c);
      expect(c.state()).toBe('done');

      s.pages.set(
        'b:null',
        page(
          Array.from({ length: 30 }, (_, n) =>
            says(`$l${n}`, 100 - n, `https://x.example/${n}`),
          ),
          't1',
        ),
      );
      s.pages.set('b:t1', page([says('$old', 1, 'https://old.example')]));
      c.loadMore(true);
      await finishLinks(c);

      expect(c.links()).toHaveLength(30);
      expect(c.linksState()).toBe('more');
      // The attachments' reading had reached the room's start, and stays there.
      expect(c.state()).toBe('done');

      c.loadMore(true);
      await finishLinks(c);
      expect(c.links()).toHaveLength(31);
      expect(c.linksState()).toBe('done');
    });

    it('reads what a gappy sync skipped in both readings of an unencrypted room', async () => {
      const s = historyServer();
      unencryptedRoom(s);
      s.pages.set('b:null', page([plain('$i', 10, 'm.image', 'cat.png')]));
      const c = setup(s);
      c.open();
      await finish(c);
      s.pages.set('b:null', page([says('$a', 20, 'https://a.example')]));
      c.loadMore(true);
      await finishLinks(c);

      await loadIntoRoom(s, [says('$late', 50, 'after the gap')]);
      s.pages.set(
        'b:null',
        page([
          says('$b', 40, 'https://b.example'),
          plain('$j', 30, 'm.image', 'dog.png'),
          says('$a', 20, 'https://a.example'),
          plain('$i', 10, 'm.image', 'cat.png'),
        ]),
      );
      resetTimeline(s);
      for (let i = 0; i < 10; i++) await settle();

      expect(urls(c)).toEqual([['https://b.example'], ['https://a.example']]);
      expect(names(c)).toEqual(['dog.png', 'cat.png']);
    });
  });
});
