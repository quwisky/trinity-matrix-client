import type { EventEmitter } from 'node:events';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom, of } from 'rxjs';
import {
  MatrixEventEvent,
  RoomEvent,
  RoomStateEvent,
  ThreadEvent,
  type MatrixClient,
} from 'matrix-js-sdk';
import {
  CryptoEvent,
  EventShieldColour,
  EventShieldReason,
} from 'matrix-js-sdk/lib/crypto-api';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest';
import { ThreadsService } from './threads.service';
import { resolvedShields } from './shields';
import { CONVERSATION_ATTENTION } from './conversation-attention.port';
import {
  ImagePackEditorService,
  MediaService,
} from '@trinity/data-access/media';
import { switchableMatrixProvider } from './timeline.spec-harness';
import { fakeEmitter } from '@trinity/testing';
import { CONVERSATION_MESSAGE_ADAPTER } from './conversation-message-adapter.service';
import {
  MEMBERS,
  fakeEdit,
  fakeEvent,
  type FakeEvent,
  fakeThread,
  fakeMediaService,
  setup,
} from './threads.spec-harness';

describe('ThreadsService', () => {
  beforeEach(() => {
    // Viewing a thread = the window is focused (the normal case). Thread receipts only go
    // out while focused; the unfocused and refocus paths are exercised explicitly below.
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  it('projects a room’s threads into summaries keyed by root id', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const reply = fakeEvent({
      id: '$r1',
      sender: '@b:hs',
      body: 'a reply',
      ts: 1000,
    });
    const { svc } = setup([
      fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply],
        replyToEvent: reply,
        length: 1,
      }),
    ]);

    const summary = svc.summaries()['$root'];
    expect(summary).toMatchObject({
      rootEventId: '$root',
      replyCount: 1,
      latestReplyTs: 1000,
      latestReplyPreview: 'a reply',
      latestReplySenderName: 'Bob',
    });
    // Distinct participants (root author + replier), deduped, in first-seen order.
    expect(summary.participants.map((p) => p.id)).toEqual(['@a:hs', '@b:hs']);
    expect(summary.participants[0]).toMatchObject({
      name: 'Alice',
      initial: 'A',
    });
  });

  it('previews a spoiler in a thread summary as its label, not its text', () => {
    const html = '<span data-mx-spoiler>the butler did it</span>';
    const root = fakeEvent({
      id: '$root',
      sender: '@a:hs',
      body: 'the butler did it',
      html,
    });
    const reply = fakeEvent({
      id: '$r1',
      sender: '@b:hs',
      body: 'the butler did it',
      html,
      ts: 1000,
    });
    const { svc } = setup([
      fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply],
        replyToEvent: reply,
        length: 1,
      }),
    ]);

    expect(svc.summaries()['$root']).toMatchObject({
      rootPreview: 'Spoiler',
      latestReplyPreview: 'Spoiler',
    });
  });

  it('marks a thread summary’s root and latest reply that arrived unencrypted in an encrypted room', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const reply = fakeEvent({
      id: '$r1',
      sender: '@b:hs',
      body: 'a reply',
      ts: 1000,
      encrypted: true,
    });
    const { svc } = setup(
      [
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [root, reply],
          replyToEvent: reply,
          length: 1,
        }),
      ],
      [],
      {},
      [],
      true,
      undefined,
      true,
    );

    expect(svc.summaries()['$root']).toMatchObject({
      rootPreview: 'root msg',
      rootShield: { level: 'unencrypted' },
      latestReplyPreview: 'a reply',
      latestReplyShield: null,
    });
  });

  it('shows no text of a state event as a thread’s root or latest reply', () => {
    const root = fakeEvent({
      id: '$root',
      sender: '@a:hs',
      body: 'forged root',
      stateKey: 'x',
    });
    const reply = fakeEvent({
      id: '$r1',
      sender: '@b:hs',
      body: 'forged reply',
      ts: 1000,
      stateKey: 'y',
    });
    const { svc } = setup(
      [
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [root, reply],
          replyToEvent: reply,
          length: 1,
        }),
      ],
      [],
      {},
      [],
      true,
      undefined,
      true,
    );

    expect(svc.summaries()['$root']).toMatchObject({
      rootPreview: null,
      latestReplyPreview: null,
    });
    svc.attachThreadRoot('$root');
    expect(svc.threadMessages()).toEqual([]);
  });

  it("marks an unencrypted root and latest reply while their encrypted edits' shields are pending", () => {
    const sealedEdit = (id: string) => ({
      ...fakeEdit(id, true),
      getOriginalContent: () => ({
        'm.new_content': { msgtype: 'm.text', body: 'as edited' },
      }),
    });
    const root = fakeEvent({
      id: '$root',
      sender: '@a:hs',
      body: 'root msg',
      replacement: sealedEdit('$root'),
    });
    const reply = fakeEvent({
      id: '$r1',
      sender: '@b:hs',
      body: 'a reply',
      ts: 1000,
      replacement: sealedEdit('$r1'),
    });
    const { svc } = setup(
      [
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [root, reply],
          replyToEvent: reply,
          length: 1,
        }),
      ],
      [],
      {},
      [],
      true,
      undefined,
      true,
    );

    expect(svc.summaries()['$root']).toMatchObject({
      rootPreview: 'root msg',
      rootShield: { level: 'unencrypted' },
      latestReplyPreview: 'a reply',
      latestReplyShield: { level: 'unencrypted' },
    });
  });

  it('marks thread summaries once the crypto store says the room is encrypted', async () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const { svc } = setup(
      [fakeThread({ id: '$root', rootEvent: root, events: [root] })],
      [],
      {},
      [],
      true,
      undefined,
      false,
      true,
    );

    await vi.waitFor(() =>
      expect(svc.summaries()['$root']?.rootShield).toMatchObject({
        level: 'unencrypted',
      }),
    );
  });

  it("summarises a thread by what its messages' senders wrote, not someone else's edit", () => {
    const forged = () => ({
      ...fakeEdit('$x'),
      getSender: () => '@m:hs',
      getContent: () => ({
        'm.new_content': { msgtype: 'm.text', body: 'forged' },
      }),
    });
    const root = fakeEvent({
      id: '$root',
      sender: '@a:hs',
      body: 'root msg',
      replacement: forged(),
    });
    const reply = fakeEvent({
      id: '$r1',
      sender: '@b:hs',
      body: 'a reply',
      replacement: forged(),
    });
    const { svc } = setup([
      fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply],
        replyToEvent: reply,
        length: 1,
      }),
    ]);

    expect(svc.summaries()['$root']).toMatchObject({
      rootPreview: 'root msg',
      latestReplyPreview: 'a reply',
    });
  });

  it("summarises a thread by an encrypted edit only once the edit's shield is checked", async () => {
    const edit = {
      ...fakeEdit('$root', true),
      getOriginalContent: () => ({
        'm.new_content': { msgtype: 'm.text', body: 'root, as edited' },
      }),
    };
    const root = fakeEvent({
      id: '$root',
      sender: '@a:hs',
      body: 'root msg',
      encrypted: true,
      replacement: edit,
    });
    const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'a reply' });
    const { svc, room } = setup([
      fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply],
        replyToEvent: reply,
        length: 1,
      }),
    ]);
    expect(svc.summaries()['$root'].rootPreview).toBe('root msg');

    resolvedShields.set(edit as never, null);
    room.emit(RoomEvent.Timeline, reply, room);
    await Promise.resolve();

    expect(svc.summaries()['$root'].rootPreview).toBe('root, as edited');
  });

  it('refreshes a thread summary when a participant’s profile loads late', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const reply = fakeEvent({
      id: '$r1',
      sender: '@b:hs',
      body: 'a reply',
      ts: 1000,
    });
    const { svc, room, client } = setup([
      fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply],
        replyToEvent: reply,
        length: 1,
      }),
    ]);
    // The replier @b:hs isn't in room state yet (lazy loading), then arrives.
    let bobLoaded = false;
    room.getMember = ((id: string) =>
      id === '@b:hs'
        ? bobLoaded
          ? { name: 'Bob', getMxcAvatarUrl: () => 'mxc://hs/bob' }
          : null
        : {
            name: MEMBERS[id] ?? id,
            getMxcAvatarUrl: () => null,
          }) as unknown as typeof room.getMember;
    svc.close();
    svc.attach(
      { accountId: '@me:hs', roomId: '!r:hs' },
      client as unknown as MatrixClient,
    );

    const before = svc.summaries()['$root'];
    const bobBefore = before.participants.find((p) => p.id === '@b:hs');
    expect(bobBefore?.name).toBe('@b:hs'); // mxid fallback
    expect(bobBefore?.avatarMxc).toBeNull();
    expect(before.latestReplySenderName).toBe('@b:hs');

    // The member's profile arrives; the room re-emits its state Members event.
    bobLoaded = true;
    room.emit(
      RoomStateEvent.Members,
      {},
      {},
      { roomId: '!r:hs', userId: '@b:hs' },
    );

    const after = svc.summaries()['$root'];
    const bobAfter = after.participants.find((p) => p.id === '@b:hs');
    expect(bobAfter?.name).toBe('Bob');
    expect(bobAfter?.avatarMxc).toBe('mxc://hs/bob');
    expect(after.latestReplySenderName).toBe('Bob');
  });

  it('does not rebuild a summary when a non-participant member changes', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const reply = fakeEvent({
      id: '$r1',
      sender: '@b:hs',
      body: 'a reply',
      ts: 1000,
    });
    const { svc, room } = setup([
      fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply],
        replyToEvent: reply,
        length: 1,
      }),
    ]);
    const before = svc.summaries()['$root'];

    // A member the summary doesn't render → no rebuild, same object identity.
    room.emit(
      RoomStateEvent.Members,
      {},
      {},
      { roomId: '!r:hs', userId: '@stranger:hs' },
    );
    expect(svc.summaries()['$root']).toBe(before);

    // A rendered participant → the summary is rebuilt (fresh object).
    room.emit(
      RoomStateEvent.Members,
      {},
      {},
      { roomId: '!r:hs', userId: '@a:hs' },
    );
    expect(svc.summaries()['$root']).not.toBe(before);
  });

  it('opens a thread into root-first, decrypted message views', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'a reply' });
    const { svc } = setup([
      fakeThread({ id: '$root', rootEvent: root, events: [root, reply] }),
    ]);
    svc.attachThreadRoot('$root');

    const msgs = svc.threadMessages();
    expect(msgs.map((m) => m.id)).toEqual(['$root', '$r1']);
    expect(msgs[0].body).toBe('root msg');
    expect(svc.openThreadRootId()).toBe('$root');
  });

  it('leaves out an event the SDK lists in the thread but keeps in the room', () => {
    // A reply to a plain reply to the root, where the plain reply is older than the thread.
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'a reply' });
    const roomReply = fakeEvent({ id: '$room', sender: '@c:hs', body: 'hi' });
    const { svc, room } = setup([
      fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply, roomReply],
      }),
    ]);
    room.eventShouldLiveIn = (event) => ({
      shouldLiveInRoom: event.getId() !== '$r1',
    });
    svc.attachThreadRoot('$root');

    expect(svc.threadMessages().map((m) => m.id)).toEqual(['$root', '$r1']);
    // The summary was first built before this test taught the room where `$room` lives.
    room.emit(
      RoomStateEvent.Members,
      {},
      {},
      { roomId: '!r:hs', userId: '@c:hs' },
    );
    expect(svc.summaries()['$root'].participants.map((p) => p.id)).toEqual([
      '@a:hs',
      '@b:hs',
    ]);
  });

  it('follows a read receipt onto an open thread’s replies', async () => {
    // A receipt is none of the thread-level events attachThreadRoot listens to, so without a
    // room-level Receipt listener the "seen by" avatars under a reply sat unchanged
    // until some unrelated event happened to re-refresh the thread. The summaries
    // projection has bound this all along; the open thread had not.
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'a reply' });
    const { svc, room } = setup([
      fakeThread({ id: '$root', rootEvent: root, events: [root, reply] }),
    ]);
    svc.attachThreadRoot('$root');
    expect(svc.threadMessages()[1].readReceipts).toEqual([]);

    let readers: string[] = [];
    room.getUsersReadUpTo = (event: { getId: () => string }) =>
      event.getId() === '$r1' ? readers : [];
    readers = ['@c:hs'];
    room.emit(RoomEvent.Receipt);
    await Promise.resolve(); // the re-projection is coalesced into a microtask

    expect(svc.threadMessages()[1].readReceipts.map((r) => r.userId)).toEqual([
      '@c:hs',
    ]);
  });

  it('reuses reply views whose inputs are unchanged across a refresh', () => {
    // Each rebuild is a markdown render + DOMPurify sanitize, and refreshThread runs on
    // Timeline/LocalEcho/Decrypted/Members — so without a cache an unrelated event
    // rebuilt every reply and handed every OnPush row a new identity.
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'a reply' });
    const { svc, room } = setup([
      fakeThread({ id: '$root', rootEvent: root, events: [root, reply] }),
    ]);
    svc.attachThreadRoot('$root');
    const before = svc.threadMessages();

    // A member event for someone the thread renders re-projects it — but nothing these
    // replies read has actually changed, so the view objects must survive.
    room.emit(
      RoomStateEvent.Members,
      {},
      {},
      { roomId: '!r:hs', userId: '@b:hs' },
    );

    const after = svc.threadMessages();
    expect(after[0]).toBe(before[0]); // same object, not merely equal
    expect(after[1]).toBe(before[1]);
  });

  it('refreshes an in-thread reply preview when the quoted sender loads late', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const reply = fakeEvent({
      id: '$r1',
      sender: '@me:hs',
      body: 'my reply',
      replyTo: '$root',
    });
    const { svc, room } = setup([
      fakeThread({ id: '$root', rootEvent: root, events: [root, reply] }),
    ]);
    // The quoted sender @a:hs isn't in room state yet (lazy loading), then arrives.
    let aliceLoaded = false;
    room.getMember = ((id: string) =>
      id === '@a:hs'
        ? aliceLoaded
          ? { name: 'Alice', getMxcAvatarUrl: () => 'mxc://hs/av' }
          : null
        : {
            name: MEMBERS[id] ?? id,
            getMxcAvatarUrl: () => null,
          }) as unknown as typeof room.getMember;
    svc.attachThreadRoot('$root');

    const before = svc.threadMessages().find((m) => m.id === '$r1');
    expect(before?.replyTo?.senderName).toBe('@a:hs'); // mxid fallback
    expect(before?.replyTo?.senderAvatarMxc).toBeNull();

    // The member's profile arrives; the room re-emits its state Members event.
    aliceLoaded = true;
    room.emit(
      RoomStateEvent.Members,
      {},
      {},
      { roomId: '!r:hs', userId: '@a:hs' },
    );

    const after = svc.threadMessages().find((m) => m.id === '$r1');
    expect(after?.replyTo?.senderName).toBe('Alice');
    expect(after?.replyTo?.senderAvatarMxc).toBe('mxc://hs/av');
  });

  it('does not re-project the thread when an unreferenced member changes', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'a reply' });
    const { svc, room } = setup([
      fakeThread({ id: '$root', rootEvent: root, events: [root, reply] }),
    ]);
    let memberCalls = 0;
    const base = room.getMember;
    room.getMember = (id: string) => {
      memberCalls++;
      return base(id);
    };
    svc.attachThreadRoot('$root');
    const baseline = memberCalls;

    // A member the thread doesn't render → gated out, no re-projection.
    room.emit(
      RoomStateEvent.Members,
      {},
      {},
      { roomId: '!r:hs', userId: '@stranger:hs' },
    );
    expect(memberCalls).toBe(baseline);

    // A referenced sender → re-projects.
    room.emit(
      RoomStateEvent.Members,
      {},
      {},
      { roomId: '!r:hs', userId: '@a:hs' },
    );
    expect(memberCalls).toBeGreaterThan(baseline);
  });

  it('excludes m.replace edit events from the thread messages', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'a reply' });
    const edit = fakeEvent({
      id: '$e1',
      sender: '@b:hs',
      body: '* edited reply',
      editRelation: true,
    });
    const { svc } = setup([
      fakeThread({ id: '$root', rootEvent: root, events: [root, reply, edit] }),
    ]);
    svc.attachThreadRoot('$root');

    // The edit (an m.replace relation) is filtered out by isDisplayableMessage —
    // only the root and the original reply remain.
    expect(svc.threadMessages().map((m) => m.id)).toEqual(['$root', '$r1']);
  });

  it('creates the thread only on the first send, not on open, so the reply surfaces', async () => {
    // "Reply in thread" on a plain message: no thread exists yet, but the root does.
    const root = fakeEvent({ id: '$root', sender: '@me:hs', body: 'root msg' });
    const { svc, room } = setup([], [], {}, [root]);
    svc.attachThreadRoot('$root');

    // Opening alone must NOT create a thread — else an empty 0-reply thread lingers
    // if the user never sends. The view is just the root.
    expect(room.getThread('$root')).toBeNull();
    expect(room.getThreads()).toHaveLength(0);
    expect(svc.threadMessages().map((m) => m.id)).toEqual(['$root']);

    // The first send creates + attaches the thread (matrix-js-sdk never forms one
    // from the sender's own first reply alone); the reply then surfaces live.
    await firstValueFrom(svc.sendToThread('first reply'));
    const thread = room.getThread('$root');
    expect(thread).not.toBeNull();
    if (!thread) return;

    const reply = fakeEvent({
      id: '$r1',
      sender: '@me:hs',
      body: 'first reply',
    });
    thread.events.push(reply);
    thread.emit(ThreadEvent.NewReply);
    expect(svc.threadMessages().map((m) => m.id)).toEqual(['$root', '$r1']);
  });

  it('fetches the thread root when missing so the first reply still shows', async () => {
    // Replying in a thread whose root isn't in memory (scrolled out / unsynced).
    const { svc, room, client, sent } = setup([]);
    svc.attachThreadRoot('$missing');
    expect(room.getThread('$missing')).toBeNull();

    await firstValueFrom(svc.sendToThread('hi'));

    // The root is fetched and a local Thread created so the echo has a home...
    expect(client.fetchRoomEvent).toHaveBeenCalledWith('!r:hs', '$missing');
    expect(room.getThread('$missing')).not.toBeNull();
    // ...and only then is the threaded reply sent.
    expect(sent).toEqual([
      [
        'message',
        '$missing',
        { msgtype: 'm.text', body: 'hi', 'm.mentions': {} },
      ],
    ]);
  });

  it('aborts the threaded send when the root cannot be fetched', async () => {
    const { svc, room, client, sent } = setup([]);
    (client.fetchRoomEvent as Mock).mockRejectedValue(new Error('not found'));
    svc.attachThreadRoot('$gone');

    // The send surfaces the fetch error instead of emitting a homeless echo.
    await expect(firstValueFrom(svc.sendToThread('hi'))).rejects.toThrow(
      'not found',
    );
    expect(room.getThread('$gone')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('prepends the root when the thread timeline omits it', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'a reply' });
    const { svc } = setup([
      // events lacks the root — it should still appear first.
      fakeThread({ id: '$root', rootEvent: root, events: [reply] }),
    ]);
    svc.attachThreadRoot('$root');

    expect(svc.threadMessages().map((m) => m.id)).toEqual(['$root', '$r1']);
  });

  it('projects an authenticity shield onto an encrypted thread message', async () => {
    const getInfo = vi.fn().mockResolvedValue({
      shieldColour: EventShieldColour.GREY,
      shieldReason: EventShieldReason.UNSIGNED_DEVICE,
    });
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
    const reply = fakeEvent({
      id: '$r1',
      sender: '@a:hs',
      body: 'secret reply',
      encrypted: true,
    });
    const { svc } = setup(
      [fakeThread({ id: '$root', rootEvent: root, events: [reply] })],
      [],
      {},
      [],
      true,
      getInfo,
    );

    svc.attachThreadRoot('$root');

    await vi.waitFor(() =>
      expect(
        svc.threadMessages().find((m) => m.id === '$r1')?.shield?.level,
      ).toBe('grey'),
    );
    expect(getInfo).toHaveBeenCalled();
  });

  describe('trust-change re-checks', () => {
    const info = {
      shieldColour: EventShieldColour.GREY,
      shieldReason: EventShieldReason.UNSIGNED_DEVICE,
    };

    async function openThread(getInfo: Mock) {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const replies = ['a', 'b'].map((n) =>
        fakeEvent({
          id: `$${n}`,
          sender: `@${n}:hs`,
          body: n,
          encrypted: true,
        }),
      );
      const { svc, client } = setup(
        [fakeThread({ id: '$root', rootEvent: root, events: replies })],
        [],
        {},
        [],
        true,
        getInfo,
      );
      svc.attachThreadRoot('$root');
      await vi.waitFor(() => expect(getInfo).toHaveBeenCalledTimes(2));
      await vi.waitFor(() =>
        expect(
          svc.threadMessages().find((m) => m.id === '$b')?.shield?.level,
        ).toBe('grey'),
      );
      getInfo.mockClear();
      return { svc, client: client as unknown as MatrixClient };
    }

    const probed = (getInfo: Mock): string[] =>
      getInfo.mock.calls.map(([e]) => e.getSender()).sort();

    it('runs one pass for a burst, only for the named senders', async () => {
      const getInfo = vi.fn().mockResolvedValue(info);
      const { client } = await openThread(getInfo);
      for (let i = 0; i < 5; i++) {
        client.emit(CryptoEvent.DevicesUpdated, ['@b:hs'], false);
      }
      await vi.waitFor(() => expect(getInfo).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 10));
      expect(probed(getInfo)).toEqual(['@b:hs']);
    });

    it('re-checks everyone for a key change or the own user', async () => {
      const getInfo = vi.fn().mockResolvedValue(info);
      const { client } = await openThread(getInfo);
      (client as unknown as EventEmitter).emit(CryptoEvent.KeysChanged);
      await vi.waitFor(() => expect(getInfo).toHaveBeenCalledTimes(2));
      await new Promise((r) => setTimeout(r, 10));
      getInfo.mockClear();
      (client as unknown as EventEmitter).emit(
        CryptoEvent.UserTrustStatusChanged,
        '@me:hs',
      );
      await vi.waitFor(() => expect(getInfo).toHaveBeenCalledTimes(2));
    });

    it('does not let an older pass overwrite a newer one', async () => {
      const getInfo = vi.fn().mockResolvedValue(info);
      const { svc, client } = await openThread(getInfo);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let held = false;
      getInfo.mockImplementation(async (e: { getSender: () => string }) => {
        if (e.getSender() === '@a:hs' && !held) {
          held = true;
          await gate;
          return info;
        }
        return {
          shieldColour: EventShieldColour.RED,
          shieldReason: EventShieldReason.UNSIGNED_DEVICE,
        };
      });
      client.emit(CryptoEvent.DevicesUpdated, ['@a:hs'], false);
      await vi.waitFor(() => expect(held).toBe(true));
      client.emit(CryptoEvent.DevicesUpdated, ['@b:hs'], false);
      await vi.waitFor(() => expect(getInfo).toHaveBeenCalledTimes(3));
      release();
      await vi.waitFor(() =>
        expect(
          svc
            .threadMessages()
            .filter((m) => m.id !== '$root')
            .map((m) => m.shield?.level),
        ).toEqual(['red', 'red']),
      );
    });

    it('runs no probe for a trust event followed by closeThread in the same tick', async () => {
      const getInfo = vi.fn().mockResolvedValue(info);
      const { svc, client } = await openThread(getInfo);
      client.emit(CryptoEvent.DevicesUpdated, ['@a:hs'], false);
      svc.closeThread();
      await new Promise((r) => setTimeout(r, 10));
      expect(getInfo).not.toHaveBeenCalled();
    });
  });

  describe('in a room with encryption enabled', () => {
    function openEncryptedThread(
      replies: FakeEvent[],
      getInfo: Mock = vi.fn(),
      {
        stateEncrypted = true,
        storeEncrypted = false,
        encryptionTs,
      }: {
        stateEncrypted?: boolean;
        storeEncrypted?: boolean;
        encryptionTs?: number;
      } = {},
    ) {
      const root = fakeEvent({
        id: '$root',
        sender: '@a:hs',
        body: 'root',
        encrypted: true,
      });
      const encryption = fakeEvent({
        id: '$enc',
        sender: '@a:hs',
        type: 'm.room.encryption',
        stateKey: '',
      });
      const made = setup(
        [fakeThread({ id: '$root', rootEvent: root, events: replies })],
        [],
        {},
        [encryption],
        true,
        getInfo,
        stateEncrypted,
        storeEncrypted,
        encryptionTs,
      );
      made.svc.attachThreadRoot('$root');
      return { ...made, getInfo };
    }

    const shieldOf = (
      svc: ThreadsService,
      id: string,
    ): { level: string } | null =>
      svc.threadMessages().find((m) => m.id === id)?.shield ?? null;

    it('marks a plaintext thread reply as not encrypted', () => {
      const { svc } = openEncryptedThread([
        fakeEvent({ id: '$plain', sender: '@a:hs', body: 'hi' }),
      ]);

      expect(shieldOf(svc, '$plain')).toEqual({
        level: 'unencrypted',
        reasonKey: 'timeline.shield.unencrypted.reason',
        explanationKey: 'timeline.shield.unencrypted.explanation',
      });
    });

    it('leaves an encrypted reply on its crypto-derived shield', async () => {
      const getInfo = vi.fn().mockResolvedValue({
        shieldColour: EventShieldColour.GREY,
        shieldReason: EventShieldReason.UNSIGNED_DEVICE,
      });
      const { svc } = openEncryptedThread(
        [
          fakeEvent({
            id: '$sealed',
            sender: '@a:hs',
            body: 'hi',
            encrypted: true,
          }),
        ],
        getInfo,
      );

      await vi.waitFor(() =>
        expect(shieldOf(svc, '$sealed')).toMatchObject({ level: 'grey' }),
      );
    });

    it('marks a reply dated before encryption grey and one dated after it red', () => {
      const { svc } = openEncryptedThread(
        [
          fakeEvent({ id: '$old', sender: '@a:hs', body: 'one', ts: 500 }),
          fakeEvent({ id: '$new', sender: '@a:hs', body: 'two', ts: 1500 }),
        ],
        vi.fn(),
        { encryptionTs: 1000 },
      );

      expect(shieldOf(svc, '$old')).toEqual({
        level: 'unencrypted-history',
        reasonKey: 'timeline.shield.unencrypted.reason',
        explanationKey: 'timeline.shield.unencryptedHistory.explanation',
      });
      expect(shieldOf(svc, '$new')).toMatchObject({ level: 'unencrypted' });
    });

    it('probes the crypto API with the edit, which supplies the text, and the reply', async () => {
      const getInfo = vi.fn().mockResolvedValue({
        shieldColour: EventShieldColour.GREY,
        shieldReason: EventShieldReason.UNSIGNED_DEVICE,
      });
      const { svc } = openEncryptedThread(
        [
          fakeEvent({
            id: '$sealed',
            sender: '@a:hs',
            body: 'edited text',
            encrypted: true,
            replacement: fakeEdit('$sealed', true),
          }),
        ],
        getInfo,
      );

      await vi.waitFor(() =>
        expect(shieldOf(svc, '$sealed')).toMatchObject({ level: 'grey' }),
      );
      const probed = getInfo.mock.calls.map(([event]) => event.getId());
      // The reply's own shield is checked too: the row shows it while the edit's is pending.
      expect(probed).toContain('$sealed~edit');
      expect(probed).toContain('$sealed');
    });

    it("shows a reply as its sender wrote it, judged by itself, when someone else's edit is attached", async () => {
      const getInfo = vi.fn().mockResolvedValue({
        shieldColour: EventShieldColour.GREY,
        shieldReason: EventShieldReason.UNSIGNED_DEVICE,
      });
      const { svc } = openEncryptedThread(
        [
          fakeEvent({
            id: '$sealed',
            sender: '@a:hs',
            body: 'what I said',
            encrypted: true,
            replacement: {
              ...fakeEdit('$sealed', true),
              getSender: () => '@m:hs',
              getContent: () => ({
                'm.new_content': { msgtype: 'm.text', body: 'forged' },
              }),
            },
          }),
        ],
        getInfo,
      );

      await vi.waitFor(() =>
        expect(shieldOf(svc, '$sealed')).toMatchObject({ level: 'grey' }),
      );
      const row = svc.threadMessages().find((m) => m.id === '$sealed');
      expect(row?.body).toBe('what I said');
      expect(row?.edited).toBe(false);
      const probed = getInfo.mock.calls.map(([event]) => event.getId());
      expect(probed).toContain('$sealed');
      expect(probed).not.toContain('$sealed~edit');
    });

    it("shows a late edit of a trusted reply only once the edit's own shield resolves", async () => {
      let resolveEdit: (info: unknown) => void = () => undefined;
      const editInfo = new Promise((resolve) => (resolveEdit = resolve));
      const getInfo = vi.fn((event: { getId: () => string }) =>
        event.getId() === '$sealed~edit' ? editInfo : Promise.resolve(null),
      );
      const reply: Parameters<typeof fakeEvent>[0] = {
        id: '$sealed',
        sender: '@a:hs',
        body: 'what I said',
        encrypted: true,
      };
      const { svc, room } = openEncryptedThread([fakeEvent(reply)], getInfo);
      await vi.waitFor(() => expect(getInfo).toHaveBeenCalled());
      const view = () => svc.threadMessages().find((m) => m.id === '$sealed');

      reply.replacement = {
        ...fakeEdit('$sealed', true),
        getOriginalContent: () => ({
          'm.new_content': { msgtype: 'm.text', body: 'what I meant' },
        }),
      };
      room.emit(RoomEvent.Receipt);
      await vi.waitFor(() =>
        expect(getInfo.mock.calls.map(([e]) => e.getId())).toContain(
          '$sealed~edit',
        ),
      );

      expect(view()?.body).toBe('what I said');
      expect(view()?.edited).toBe(false);
      expect(view()?.shield).toBeNull();

      resolveEdit(null);
      await vi.waitFor(() => expect(view()?.body).toBe('what I meant'));
      expect(view()?.edited).toBe(true);
    });

    it("shows the reply's own shield while its edit's is pending", async () => {
      const getInfo = vi.fn((event: { getId: () => string }) =>
        event.getId() === '$sealed~edit'
          ? new Promise(() => undefined)
          : Promise.resolve({
              shieldColour: EventShieldColour.GREY,
              shieldReason: EventShieldReason.UNSIGNED_DEVICE,
            }),
      );
      const { svc, room } = openEncryptedThread(
        [
          fakeEvent({
            id: '$sealed',
            sender: '@a:hs',
            body: 'what I said',
            encrypted: true,
            replacement: {
              ...fakeEdit('$sealed', true),
              getOriginalContent: () => ({
                'm.new_content': { msgtype: 'm.text', body: 'what I meant' },
              }),
            },
          }),
        ],
        getInfo,
      );

      await vi.waitFor(() =>
        expect(getInfo.mock.calls.map(([e]) => e.getId())).toContain(
          '$sealed~edit',
        ),
      );
      // Any later refresh shows what has resolved so far.
      room.emit(RoomEvent.Receipt);
      await Promise.resolve();

      expect(shieldOf(svc, '$sealed')).toMatchObject({ level: 'grey' });
      expect(svc.threadMessages().find((m) => m.id === '$sealed')?.body).toBe(
        'what I said',
      );
    });

    it("shows the edit's own shield, not the reply's, once the edit is checked", async () => {
      let resolveEdit: (info: unknown) => void = () => undefined;
      const editInfo = new Promise((resolve) => (resolveEdit = resolve));
      const getInfo = vi.fn((event: { getId: () => string }) =>
        event.getId() === '$sealed~edit' ? editInfo : Promise.resolve(null),
      );
      const { svc } = openEncryptedThread(
        [
          fakeEvent({
            id: '$sealed',
            sender: '@a:hs',
            body: 'what I said',
            encrypted: true,
            replacement: {
              ...fakeEdit('$sealed', true),
              getOriginalContent: () => ({
                'm.new_content': { msgtype: 'm.text', body: 'what I meant' },
              }),
            },
          }),
        ],
        getInfo,
      );
      const view = () => svc.threadMessages().find((m) => m.id === '$sealed');
      await vi.waitFor(() =>
        expect(getInfo.mock.calls.map(([e]) => e.getId())).toContain(
          '$sealed~edit',
        ),
      );

      expect(view()?.body).toBe('what I said');
      expect(view()?.shield).toBeNull();

      resolveEdit({
        shieldColour: EventShieldColour.RED,
        shieldReason: EventShieldReason.UNKNOWN_DEVICE,
      });
      await vi.waitFor(() => expect(view()?.body).toBe('what I meant'));
      expect(view()?.shield?.level).toBe('red');
    });

    it('does not show a state event of a message type as a reply', () => {
      const { svc } = openEncryptedThread([
        fakeEvent({
          id: '$state-message',
          sender: '@a:hs',
          body: 'keyed',
          stateKey: 'x',
        }),
        fakeEvent({ id: '$real', sender: '@a:hs', body: 'real' }),
      ]);

      const ids = svc.threadMessages().map((m) => m.id);
      expect(ids).not.toContain('$state-message');
      expect(ids).toContain('$real');
    });

    // Same rule as the main timeline: the SDK encrypts when the state says so OR the crypto
    // store has the room recorded as encrypted.
    it('marks a plaintext reply when only the crypto store knows the room is encrypted', async () => {
      const { svc } = openEncryptedThread(
        [fakeEvent({ id: '$plain', sender: '@a:hs', body: 'hi' })],
        vi.fn(),
        { stateEncrypted: false, storeEncrypted: true },
      );

      await vi.waitFor(() =>
        expect(shieldOf(svc, '$plain')).toMatchObject({ level: 'unencrypted' }),
      );
    });

    it('does not mark a pending reply', () => {
      const { svc } = openEncryptedThread([
        fakeEvent({
          id: '$echo',
          sender: '@me:hs',
          body: 'sending',
          status: 'sending',
        }),
      ]);

      expect(svc.threadMessages().map((m) => m.id)).toContain('$echo');
      expect(shieldOf(svc, '$echo')).toBeNull();
    });
  });

  it('shows no unencrypted shield in a room without encryption', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
    const reply = fakeEvent({ id: '$r1', sender: '@a:hs', body: 'plain' });
    const { svc } = setup([
      fakeThread({ id: '$root', rootEvent: root, events: [reply] }),
    ]);
    svc.attachThreadRoot('$root');

    expect(
      svc.threadMessages().find((m) => m.id === '$r1')?.shield ?? null,
    ).toBeNull();
  });

  it('renders the unable-to-decrypt fallback for an E2EE failure in a thread', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const failed = fakeEvent({ id: '$f', sender: '@b:hs', decryptFail: true });
    const { svc } = setup([
      fakeThread({ id: '$root', rootEvent: root, events: [root, failed] }),
    ]);
    svc.attachThreadRoot('$root');

    const failedView = svc.threadMessages().find((m) => m.id === '$f');
    expect(failedView?.decryptionFailed).toBe(true);
    expect(failedView?.body).toContain('Unable to decrypt');
  });

  it('clears state on close / closeThread', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const { svc, client } = setup([
      fakeThread({ id: '$root', rootEvent: root, events: [root] }),
    ]);

    expect(Object.keys(svc.summaries())).toHaveLength(1);
    svc.close();
    expect(svc.summaries()).toEqual({});

    svc.attach(
      { accountId: '@me:hs', roomId: '!r:hs' },
      client as unknown as MatrixClient,
    );
    svc.attachThreadRoot('$root');
    expect(svc.threadMessages()).toHaveLength(1);
    svc.closeThread();
    expect(svc.threadMessages()).toEqual([]);
    expect(svc.openThreadRootId()).toBeNull();
  });

  it('detaches the client listeners attachThreadRoot inherited on closeThread', () => {
    const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root msg' });
    const { svc, client } = setup([
      fakeThread({ id: '$root', rootEvent: root, events: [root] }),
    ]);
    const on = vi.spyOn(client, 'on');
    const off = vi.spyOn(client, 'off');

    svc.attachThreadRoot('$root');
    // Only the final five calls belong to the exact thread child under test.
    const attached = on.mock.calls.slice(-5);
    expect(attached.map(([event]) => event)).toEqual([
      MatrixEventEvent.Decrypted,
      MatrixEventEvent.Replaced,
      CryptoEvent.UserTrustStatusChanged,
      CryptoEvent.DevicesUpdated,
      CryptoEvent.KeysChanged,
    ]);

    svc.closeThread();
    // The handler references must be the ones that were attached — an `off` with a
    // fresh function leaves the listener bound.
    for (const [event, handler] of attached) {
      expect(off).toHaveBeenCalledWith(event, handler);
    }
    expect(off).toHaveBeenCalledTimes(attached.length);
  });

  it('detaches thread listeners from the account it opened on, not the active one', () => {
    // The child binds its client-level listeners (Decrypted/Crypto) to one exact
    // Account. Closing after an account switch must detach from that original client,
    // not whichever account is active now.
    const rootA = fakeEvent({ id: '$a', sender: '@a:hs', body: 'first root' });
    const rootB = fakeEvent({ id: '$b', sender: '@a:hs', body: 'second root' });
    const threads = [
      fakeThread({ id: '$a', rootEvent: rootA, events: [rootA] }),
      fakeThread({ id: '$b', rootEvent: rootB, events: [rootB] }),
    ];
    const room = {
      roomId: '!r:hs',
      getThreads: () => threads,
      eventShouldLiveIn: () => ({ shouldLiveInRoom: false }),
      getThread: (id: string) => threads.find((t) => t.id === id) ?? null,
      findEventById: (id: string) =>
        [rootA, rootB].find((e) => e.getId() === id),
      getMember: (id: string) => ({
        name: MEMBERS[id] ?? id,
        getMxcAvatarUrl: () => null,
      }),
      getUsersReadUpTo: (): string[] => [],
      relations: { getChildEventsForEvent: () => undefined },
      hasEncryptionStateEvent: () => false,
      ...fakeEmitter(),
    };
    const makeClient = () => ({
      getRoom: () => room,
      getUserId: () => '@me:hs',
      sendReadReceipt: () => Promise.resolve({}),
      ...fakeEmitter(),
    });
    const clientA = makeClient();
    const clientB = makeClient();
    const active = { client: clientA as unknown };

    TestBed.configureTestingModule({
      providers: [
        ThreadsService,
        switchableMatrixProvider(active),
        MockProvider(MediaService, {
          uploadMedia: fakeMediaService().uploadMedia,
        }),
        MockProvider(ImagePackEditorService, {
          emoticons: signal(new Map<string, string>()),
        }),
        {
          provide: CONVERSATION_MESSAGE_ADAPTER,
          useValue: {
            acknowledge: () =>
              of({ kind: 'applied' as const, operation: 'receipt' as const }),
          },
        },
      ],
    });
    const svc = TestBed.inject(ThreadsService);

    svc.attach(
      { accountId: '@me:hs', roomId: '!r:hs' },
      clientA as unknown as MatrixClient,
    );
    svc.attachThreadRoot('$a');
    expect(clientA.listenerCount(MatrixEventEvent.Decrypted)).toBe(2);

    active.client = clientB; // the user switches accounts
    svc.attach(
      { accountId: '@me:hs', roomId: '!r:hs' },
      clientB as unknown as MatrixClient,
    ); // closes the first Account's exact child on the way in
    svc.attachThreadRoot('$b');

    expect(clientA.listenerCount(MatrixEventEvent.Decrypted)).toBe(0);
    expect(clientA.listenerCount(MatrixEventEvent.Replaced)).toBe(0);
    expect(clientA.listenerCount(CryptoEvent.UserTrustStatusChanged)).toBe(0);
    expect(clientA.listenerCount(CryptoEvent.DevicesUpdated)).toBe(0);
    expect(clientA.listenerCount(CryptoEvent.KeysChanged)).toBe(0);
  });

  describe('unread badges', () => {
    it('carries each thread’s unread count + highlight in the summary', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({
        id: '$r1',
        sender: '@b:hs',
        body: 'reply',
        ts: 1000,
      });
      const { svc, room, client } = setup([
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [root, reply],
          replyToEvent: reply,
          length: 1,
        }),
      ]);
      (
        room as unknown as {
          getThreadUnreadNotificationCount: (i: string, t: string) => number;
        }
      ).getThreadUnreadNotificationCount = (_id, type) =>
        type === 'highlight' ? 1 : 3;
      svc.close();
      svc.attach(
        { accountId: '@me:hs', roomId: '!r:hs' },
        client as unknown as MatrixClient,
      );

      const summary = svc.summaries()['$root'];
      expect(summary.unreadCount).toBe(3);
      expect(summary.highlight).toBe(true);
    });

    it('defaults to read when the per-thread count API is unavailable', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const { svc } = setup([
        fakeThread({ id: '$root', rootEvent: root, events: [root] }),
      ]);
      // setup()'s room has no getThreadUnreadNotificationCount — must not throw.

      expect(svc.summaries()['$root'].unreadCount).toBe(0);
      expect(svc.summaries()['$root'].highlight).toBe(false);
    });

    it('refreshes unread counts live on UnreadNotifications', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({
        id: '$r1',
        sender: '@b:hs',
        body: 'reply',
        ts: 1000,
      });
      const { svc, room } = setup([
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [root, reply],
          replyToEvent: reply,
          length: 1,
        }),
      ]);
      let total = 0;
      (
        room as unknown as {
          getThreadUnreadNotificationCount: () => number;
        }
      ).getThreadUnreadNotificationCount = () => total;

      expect(svc.summaries()['$root'].unreadCount).toBe(0);

      total = 4;
      room.emit(RoomEvent.UnreadNotifications);
      expect(svc.summaries()['$root'].unreadCount).toBe(4);
    });

    it('marks the opened thread read through the exact-root message adapter', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({
        id: '$r1',
        sender: '@b:hs',
        body: 'reply',
        ts: 1000,
      });
      const { svc, acknowledge } = setup([
        fakeThread({ id: '$root', rootEvent: root, events: [root, reply] }),
      ]);

      svc.attachThreadRoot('$root');

      expect(acknowledge).toHaveBeenCalledWith({
        key: { accountId: '@me:hs', roomId: '!r:hs' },
        messageId: '$r1',
        threadRootId: '$root',
      });
    });

    it('marks read the latest reply by time, not the last one the timeline holds', () => {
      const root = fakeEvent({
        id: '$root',
        sender: '@a:hs',
        body: 'root',
        ts: 1,
      });
      const latest = fakeEvent({
        id: '$r2',
        sender: '@b:hs',
        body: 'two',
        ts: 3000,
      });
      const earlier = fakeEvent({
        id: '$r1',
        sender: '@b:hs',
        body: 'one',
        ts: 2000,
      });
      const { svc, acknowledge } = setup([
        // Out of order, as a page landing behind sync events leaves it.
        fakeThread({
          id: '$root',
          rootEvent: root,
          events: [latest, root, earlier],
        }),
      ]);

      svc.attachThreadRoot('$root');

      expect(acknowledge).toHaveBeenLastCalledWith(
        expect.objectContaining({ messageId: '$r2' }),
      );
    });

    it('holds the thread receipt while App lock covers the app and sends it after unlock', () => {
      const attentive = signal(false);
      TestBed.configureTestingModule({
        providers: [
          {
            provide: CONVERSATION_ATTENTION,
            useValue: { attentive: attentive.asReadonly() },
          },
        ],
      });
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({
        id: '$r1',
        sender: '@b:hs',
        body: 'reply',
        ts: 1000,
      });
      const { svc, acknowledge } = setup([
        fakeThread({ id: '$root', rootEvent: root, events: [root, reply] }),
      ]);

      svc.attachThreadRoot('$root');
      TestBed.tick();
      expect(acknowledge).not.toHaveBeenCalled();

      attentive.set(true);
      TestBed.tick();
      expect(acknowledge).toHaveBeenCalledExactlyOnceWith({
        key: { accountId: '@me:hs', roomId: '!r:hs' },
        messageId: '$r1',
        threadRootId: '$root',
      });
    });

    it('waits for both focus and unlock: unlocked in the background, then focus returns', () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(false); // locked, window unfocused
      const attentive = signal(false);
      TestBed.configureTestingModule({
        providers: [
          {
            provide: CONVERSATION_ATTENTION,
            useValue: { attentive: attentive.asReadonly() },
          },
        ],
      });
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'reply' });
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply],
      });
      const { svc, acknowledge } = setup([thread]);
      svc.attachThreadRoot('$root');
      TestBed.tick();

      // Focus alone is not enough: the cover still hides the thread.
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      window.dispatchEvent(new Event('focus'));
      expect(acknowledge).not.toHaveBeenCalled();

      // Unlocked in the background: nobody is looking at an unfocused window either.
      vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      thread.events.push(
        fakeEvent({ id: '$r2', sender: '@b:hs', body: 'another' }),
      );
      attentive.set(true);
      TestBed.tick();
      expect(acknowledge).not.toHaveBeenCalled();

      // Focus returns: the held receipt goes out once, for the latest reply.
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      window.dispatchEvent(new Event('focus'));
      expect(acknowledge).toHaveBeenCalledExactlyOnceWith({
        key: { accountId: '@me:hs', roomId: '!r:hs' },
        messageId: '$r2',
        threadRootId: '$root',
      });
    });

    it('does not acknowledge the same latest thread event twice', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({
        id: '$r1',
        sender: '@b:hs',
        body: 'reply',
        ts: 1000,
      });
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply],
      });
      const { svc, room, acknowledge } = setup([thread]);

      svc.attachThreadRoot('$root');
      room.emit(RoomEvent.Receipt);

      expect(acknowledge).toHaveBeenCalledTimes(1);
    });

    it('holds the thread receipt while the window is unfocused (#1356)', () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(false); // app not in focus
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'reply' });
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply],
      });
      const { svc, acknowledge } = setup([thread]);

      svc.attachThreadRoot('$root');
      // A live reply while still unfocused is held back too.
      thread.events.push(
        fakeEvent({ id: '$r2', sender: '@b:hs', body: 'another' }),
      );
      thread.emit(ThreadEvent.NewReply);

      expect(acknowledge).not.toHaveBeenCalled();
    });

    it('sends the held thread receipt once, for the latest reply, when focus returns (#1356)', () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(false); // start unfocused
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'reply' });
      const thread = fakeThread({
        id: '$root',
        rootEvent: root,
        events: [root, reply],
      });
      const { svc, acknowledge } = setup([thread]);
      svc.attachThreadRoot('$root');
      // A newer reply lands while unfocused, with no refresh before focus returns.
      thread.events.push(
        fakeEvent({ id: '$r2', sender: '@b:hs', body: 'another' }),
      );

      vi.spyOn(document, 'hasFocus').mockReturnValue(true); // the person returns
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus')); // already acked: not re-sent

      expect(acknowledge).toHaveBeenCalledTimes(1);
      expect(acknowledge).toHaveBeenCalledWith({
        key: { accountId: '@me:hs', roomId: '!r:hs' },
        messageId: '$r2',
        threadRootId: '$root',
      });
    });

    it('does not ack a closed thread when the window regains focus (#1356)', () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(false); // start unfocused
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const reply = fakeEvent({ id: '$r1', sender: '@b:hs', body: 'reply' });
      const { svc, acknowledge } = setup([
        fakeThread({ id: '$root', rootEvent: root, events: [root, reply] }),
      ]);
      const add = vi.spyOn(window, 'addEventListener');
      const remove = vi.spyOn(window, 'removeEventListener');
      svc.attachThreadRoot('$root');
      const focusListeners = add.mock.calls
        .filter(([type]) => type === 'focus')
        .map(([, listener]) => listener);
      expect(focusListeners).toHaveLength(1);

      // Closing the thread (or hiding its Conversation, which closes it) stops listening.
      svc.closeThread();
      expect(remove).toHaveBeenCalledWith('focus', focusListeners[0]);
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      expect(() => window.dispatchEvent(new Event('focus'))).not.toThrow();

      expect(acknowledge).not.toHaveBeenCalled();
      expect(svc.resources().listenerCount).toBe(9); // summaries only
    });

    it('acks only the thread open now when focus returns after a switch (#1356)', () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(false); // start unfocused
      const rootA = fakeEvent({ id: '$a', sender: '@a:hs', body: 'root a' });
      const replyA = fakeEvent({ id: '$a1', sender: '@b:hs', body: 'reply a' });
      const rootB = fakeEvent({ id: '$b', sender: '@a:hs', body: 'root b' });
      const replyB = fakeEvent({ id: '$b1', sender: '@b:hs', body: 'reply b' });
      const { svc, acknowledge } = setup([
        fakeThread({ id: '$a', rootEvent: rootA, events: [rootA, replyA] }),
        fakeThread({ id: '$b', rootEvent: rootB, events: [rootB, replyB] }),
      ]);
      svc.attachThreadRoot('$a');
      svc.attachThreadRoot('$b'); // switched while still unfocused

      vi.spyOn(document, 'hasFocus').mockReturnValue(true); // the person returns
      window.dispatchEvent(new Event('focus'));

      expect(acknowledge).toHaveBeenCalledTimes(1);
      expect(acknowledge).toHaveBeenCalledWith({
        key: { accountId: '@me:hs', roomId: '!r:hs' },
        messageId: '$b1',
        threadRootId: '$b',
      });
    });

    it('does not throw when the message adapter rejects the acknowledgement', () => {
      const root = fakeEvent({ id: '$root', sender: '@a:hs', body: 'root' });
      const { svc, acknowledge } = setup([
        fakeThread({ id: '$root', rootEvent: root, events: [root] }),
      ]);
      acknowledge.mockReturnValue(
        of({
          kind: 'rejected',
          operation: 'receipt',
          failure: 'request-rejected',
          retryable: true,
        }),
      );

      expect(() => svc.attachThreadRoot('$root')).not.toThrow();
      expect(svc.threadMessages().map((m) => m.id)).toEqual(['$root']);
    });
  });

  describe('threads list', () => {
    it('lists threads sorted by latest activity, newest first', () => {
      const older = fakeThread({
        id: '$old',
        rootEvent: fakeEvent({
          id: '$old',
          sender: '@a:hs',
          body: 'old root',
          ts: 100,
        }),
        replyToEvent: fakeEvent({
          id: '$or',
          sender: '@b:hs',
          body: 'old reply',
          ts: 200,
        }),
        length: 1,
      });
      const newer = fakeThread({
        id: '$new',
        rootEvent: fakeEvent({
          id: '$new',
          sender: '@a:hs',
          body: 'new root',
          ts: 300,
        }),
        replyToEvent: fakeEvent({
          id: '$nr',
          sender: '@b:hs',
          body: 'new reply',
          ts: 900,
        }),
        length: 1,
      });
      const { svc } = setup([older, newer]);

      const list = svc.threadList();
      expect(list.map((t) => t.rootEventId)).toEqual(['$new', '$old']);
      expect(list[0].latestActivityTs).toBe(900);
      expect(list[0].rootPreview).toBe('new root');
    });
  });
});
