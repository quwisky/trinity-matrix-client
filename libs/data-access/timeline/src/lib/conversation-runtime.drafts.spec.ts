import { TestBed } from '@angular/core/testing';
import type { WritableSignal } from '@angular/core';
import { Subject, firstValueFrom, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationTextSender } from './conversation-runtime.service';
import type { ConversationTextDelivery } from './conversation-compose';
import { conversationDraftKey } from './conversation-draft-key';
import type { TimelineLoadState } from './conversation-timeline-readiness';
import { fakeEvent } from './timeline.spec-harness';
import {
  ALICE,
  BOB,
  setup,
  message,
} from './conversation-runtime.spec-harness';

afterEach(() => {
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
});

describe('ConversationRuntime', () => {
  describe('keeping a draft for a conversation that is not on screen', () => {
    const KEY = { accountId: ALICE, roomId: '!room:example.org' };

    it('gives it to the handle that holds the conversation now', () => {
      const { runtime } = setup(2, undefined, [message('$edit')]);
      const held = runtime.focus(KEY);
      runtime.focus({ accountId: ALICE, roomId: '!other:example.org' });

      runtime.keepDraft(KEY, 'caption');

      expect(held.compose.draft()).toBe('caption');
    });

    it('keeps it in the message draft while an edit is in progress, shown once the edit ends', () => {
      const { runtime } = setup(2, undefined, [message('$edit')]);
      const held = runtime.focus(KEY);
      held.messages.beginEdit('$edit', 'original message');

      runtime.keepDraft(KEY, 'caption');

      expect(held.compose.draft()).toBe('original message');
      held.compose.cancelIntent();
      expect(held.compose.draft()).toBe('caption');
    });

    it('adds it after text already in the draft', () => {
      const { runtime } = setup();
      const held = runtime.focus(KEY);
      held.compose.setDraft('typed since');

      runtime.keepDraft(KEY, 'caption');

      expect(held.compose.draft()).toBe('typed since\n\ncaption');
    });

    it('keeps a caption that reads like the message still sending', async () => {
      const { runtime, sends, drafts } = setup();
      const held = runtime.focus(KEY);
      held.compose.setDraft('ok');
      const outcome = firstValueFrom(held.compose.submit());
      runtime.focus({ accountId: ALICE, roomId: '!other:example.org' });
      runtime.retireRetained();

      runtime.keepDraft(KEY, 'ok');
      sends.next({ kind: 'accepted', eventId: '$sent' });
      await outcome;

      expect(drafts.get(conversationDraftKey(KEY))).toBe('ok');
    });

    it('drops sent text from storage even when a reply began while it was sending', async () => {
      const { runtime, sends, drafts } = setup(2, undefined, [
        message('$target'),
      ]);
      const held = runtime.focus(KEY);
      held.compose.setDraft('hi');
      const outcome = firstValueFrom(held.compose.submit());

      held.messages.beginReply('$target');
      sends.next({ kind: 'accepted', eventId: '$sent' });
      await outcome;

      expect(drafts.get(conversationDraftKey(KEY))).toBe('');
      expect(held.compose.intent()).toEqual({
        kind: 'reply',
        eventId: '$target',
      });
    });

    describe('while a text send is in flight', () => {
      function sending(retire = false) {
        const fixture = setup(2, undefined, [message('$target')]);
        const held = fixture.runtime.focus(KEY);
        held.compose.setDraft('text');
        const outcome = firstValueFrom(held.compose.submit());
        if (retire) {
          fixture.runtime.focus({
            accountId: ALICE,
            roomId: '!other:example.org',
          });
          fixture.runtime.retireRetained();
        }
        fixture.runtime.keepDraft(KEY, 'caption');
        return {
          ...fixture,
          held,
          outcome,
          stored: () => fixture.drafts.get(conversationDraftKey(KEY)),
        };
      }

      it('keeps the failed text beside the caption, in the box and in storage', async () => {
        const { held, sends, outcome, stored } = sending();
        sends.next({ kind: 'rejected', retryable: true });
        await outcome;

        expect(held.compose.draft()).toBe('text\n\ncaption');
        expect(stored()).toBe('text\n\ncaption');
      });

      it('keeps only the caption once the text is sent', async () => {
        const { held, sends, outcome, stored } = sending();
        sends.next({ kind: 'accepted', eventId: '$sent' });
        await outcome;

        expect(held.compose.draft()).toBe('caption');
        expect(stored()).toBe('caption');
      });

      it('keeps a late caption alone in a retired handle’s stored draft, before and after the send settles', async () => {
        const { sends, outcome, stored } = sending(true);
        expect(stored()).toBe('caption');

        sends.next({ kind: 'accepted', eventId: '$sent' });
        await outcome;

        expect(stored()).toBe('caption');
      });

      it('keeps only the caption when the text fails into a failed message', async () => {
        const { held, sends, outcome, stored } = sending();
        sends.next({ kind: 'failed' });
        await outcome;

        expect(held.compose.draft()).toBe('caption');
        expect(stored()).toBe('caption');
      });

      it('lets a retired handle restore the failed text beside the caption', async () => {
        const { sends, outcome, stored } = sending(true);
        sends.next({ kind: 'rejected', retryable: true });
        await outcome;

        expect(stored()).toBe('text\n\ncaption');
      });
    });

    it('puts a failed send back in front of a newer handle’s text after its own handle retired', async () => {
      const { runtime, sends, drafts } = setup();
      const old = runtime.focus(KEY);
      old.compose.setDraft('failed text');
      const outcome = firstValueFrom(old.compose.submit());
      old.compose.setDraft(''); // the box clears on send
      runtime.focus({ accountId: ALICE, roomId: '!other:example.org' });
      runtime.retireRetained();
      const fresh = runtime.focus(KEY);
      fresh.compose.setDraft('new text');

      sends.next({ kind: 'rejected', retryable: true });
      await outcome;

      expect(fresh.compose.draft()).toBe('failed text\n\nnew text');
      expect(drafts.get(conversationDraftKey(KEY))).toBe(
        'failed text\n\nnew text',
      );
      fresh.compose.setDraft('failed text\n\nnew text!');
      expect(drafts.get(conversationDraftKey(KEY))).toBe(
        'failed text\n\nnew text!',
      );
    });

    describe('a send that succeeds after its handle retired', () => {
      async function reopenWhileSending() {
        const fixture = setup();
        const old = fixture.runtime.focus(KEY);
        old.compose.setDraft('hi');
        const outcome = firstValueFrom(old.compose.submit());
        fixture.runtime.focus({
          accountId: ALICE,
          roomId: '!other:example.org',
        });
        fixture.runtime.retireRetained();
        const fresh = fixture.runtime.focus(KEY);
        return { ...fixture, fresh, outcome };
      }

      it('shows the text nowhere in the reopened box, so it cannot go out twice', async () => {
        const { fresh, sends, sender, drafts, outcome } =
          await reopenWhileSending();
        expect(fresh.compose.draft()).toBe('');
        expect(drafts.get(conversationDraftKey(KEY))).toBe('');
        await expect(firstValueFrom(fresh.compose.submit())).resolves.toEqual({
          kind: 'rejected',
          failure: 'empty-draft',
          retryable: false,
        });

        sends.next({ kind: 'accepted', eventId: '$sent' });
        await outcome;

        expect(fresh.compose.draft()).toBe('');
        expect(sender.send).toHaveBeenCalledOnce();
      });

      it('keeps what the person changed in the reopened box', async () => {
        const { fresh, sends, drafts, outcome } = await reopenWhileSending();
        fresh.compose.setDraft('hi there');

        sends.next({ kind: 'accepted', eventId: '$sent' });
        await outcome;

        expect(fresh.compose.draft()).toBe('hi there');
        expect(drafts.get(conversationDraftKey(KEY))).toBe('hi there');
      });
    });

    describe('sends that settle after their handle retired', () => {
      /** Send `text` from a fresh handle for the room, then retire it. */
      function sendAndRetire(
        fixture: ReturnType<typeof setup>,
        text: string,
      ): Promise<unknown> {
        const handle = fixture.runtime.focus(KEY);
        handle.compose.setDraft(text);
        const outcome = firstValueFrom(handle.compose.submit());
        fixture.runtime.focus({
          accountId: ALICE,
          roomId: '!other:example.org',
        });
        fixture.runtime.retireRetained();
        return outcome;
      }

      /** One sender per send, so each can settle on its own. */
      function twoSends() {
        const first = new Subject<ConversationTextDelivery>();
        const second = new Subject<ConversationTextDelivery>();
        const outcomes = [first, second];
        const sender: ConversationTextSender = {
          send: vi.fn(() => ({
            outcome:
              outcomes.shift() ?? new Subject<ConversationTextDelivery>(),
            cancel: () => false,
          })),
        };
        return { fixture: setup(2, sender), first, second };
      }

      const stored = (fixture: ReturnType<typeof setup>) =>
        fixture.drafts.get(conversationDraftKey(KEY));

      it('does not store a failed send for an account that has signed out', async () => {
        const fixture = setup();
        const failed = sendAndRetire(fixture, 'private text');
        fixture.accountIds.set([BOB]);
        TestBed.tick();

        fixture.sends.next({ kind: 'rejected', retryable: true });
        await failed;

        expect(stored(fixture) ?? '').toBe('');
      });

      it('does not store a failed send from the open room of an account that has signed out', async () => {
        // The room on screen keeps its handle when its account's client is removed.
        const fixture = setup();
        const handle = fixture.runtime.focus(KEY);
        handle.compose.setDraft('private text');
        const failed = firstValueFrom(handle.compose.submit());
        vi.mocked(fixture.controller(KEY.roomId).clientStatus).mockReturnValue(
          'removed',
        );
        fixture.accountIds.set([BOB]);
        TestBed.tick();
        fixture.drafts.clearAll();

        fixture.sends.next({ kind: 'rejected', retryable: true });
        await failed;

        expect(stored(fixture) ?? '').toBe('');
      });

      it('puts back and drops from storage alone when no handle holds the room', async () => {
        const failing = setup();
        const failed = sendAndRetire(failing, 'x');
        failing.sends.next({ kind: 'rejected', retryable: true });
        await failed;
        expect(stored(failing)).toBe('x');

        TestBed.resetTestingModule();
        const sending = setup();
        const sent = sendAndRetire(sending, 'y');
        sending.sends.next({ kind: 'accepted', eventId: '$y' });
        await sent;
        expect(stored(sending)).toBe('');
      });

      it('puts a failed send into the message draft of a handle that is editing', async () => {
        const fixture = setup(2, undefined, [message('$edit')]);
        const outcome = sendAndRetire(fixture, 'x');
        const live = fixture.runtime.focus(KEY);
        live.compose.setDraft('mine');
        live.messages.beginEdit('$edit', 'edit body');

        fixture.sends.next({ kind: 'rejected', retryable: true });
        await outcome;

        expect(live.compose.draft()).toBe('edit body');
        expect(stored(fixture)).toBe('x\n\nmine');
        live.compose.cancelIntent();
        expect(live.compose.draft()).toBe('x\n\nmine');
      });

      it('keeps the message of a handle that is itself sending when another fails', async () => {
        const { fixture, first, second } = twoSends();
        const failed = sendAndRetire(fixture, 'x');
        const live = fixture.runtime.focus(KEY);
        live.compose.setDraft('y');
        const sent = firstValueFrom(live.compose.submit());

        first.next({ kind: 'rejected', retryable: true });
        await failed;
        expect(stored(fixture)).toBe('x'); // y left the draft when it was sent

        second.next({ kind: 'accepted', eventId: '$y' });
        await sent;
        expect(live.compose.draft()).toBe('x');
        expect(stored(fixture)).toBe('x');
      });

      for (const failFirst of [true, false]) {
        it(`leaves the box empty when two sends settle out of order, ${failFirst ? 'failure' : 'success'} first`, async () => {
          const { fixture, first, second } = twoSends();
          const failed = sendAndRetire(fixture, 'same');
          const sent = sendAndRetire(fixture, 'same');
          const live = fixture.runtime.focus(KEY);

          const settle = [
            () => first.next({ kind: 'failed' }),
            () => second.next({ kind: 'accepted', eventId: '$y' }),
          ];
          if (!failFirst) settle.reverse();
          settle.forEach((step) => step());
          await Promise.all([failed, sent]);

          expect(live.compose.draft()).toBe('');
          expect(stored(fixture)).toBe('');
        });
      }

      for (const failFirst of [true, false]) {
        it(`leaves only the failed text when two retired sends settle, ${failFirst ? 'failure' : 'success'} first`, async () => {
          const { fixture, first, second } = twoSends();
          const failed = sendAndRetire(fixture, 'x');
          const sent = sendAndRetire(fixture, 'y');
          const live = fixture.runtime.focus(KEY);

          const settle = [
            () => first.next({ kind: 'rejected', retryable: true }),
            () => second.next({ kind: 'accepted', eventId: '$y' }),
          ];
          if (!failFirst) settle.reverse();
          settle.forEach((step) => step());
          await Promise.all([failed, sent]);

          expect(live.compose.draft()).toBe('x');
          expect(stored(fixture)).toBe('x');
        });
      }
    });

    it('does not keep a reply open after its send succeeds', async () => {
      const { runtime, sends } = setup(2, undefined, [message('$target')]);
      const held = runtime.focus(KEY);
      held.messages.beginReply('$target');
      held.compose.setDraft('reply');
      const outcome = firstValueFrom(held.compose.submit());

      runtime.keepDraft(KEY, 'caption');
      sends.next({ kind: 'accepted', eventId: '$sent' });
      await outcome;

      expect(held.compose.intent()).toEqual({ kind: 'message' });
      expect(held.compose.draft()).toBe('caption');
    });

    it.each([
      ['succeeds', { kind: 'accepted', eventId: '$sent' }],
      ['is queued offline', { kind: 'queued' }],
      ['leaves a failed message', { kind: 'failed' }],
    ] as const)(
      'ends a reply when its send %s, keeping what was typed meanwhile as a new message',
      async (_case, delivery) => {
        const { runtime, sender, sends } = setup(2, undefined, [
          message('$target'),
        ]);
        const held = runtime.focus(KEY);
        held.messages.beginReply('$target');
        held.compose.setDraft('reply');
        const outcome = firstValueFrom(held.compose.submit());

        held.compose.setDraft('next message');
        sends.next(delivery);
        await outcome;

        expect(held.compose.intent()).toEqual({ kind: 'message' });
        expect(held.compose.draft()).toBe('next message');
        held.compose.submit().subscribe();
        expect(sender.send).toHaveBeenLastCalledWith(
          expect.objectContaining({
            body: 'next message',
            intent: { kind: 'message' },
          }),
        );
      },
    );

    it('keeps a reply to the same message that was started while one is sent', async () => {
      const { runtime, sends } = setup(2, undefined, [message('$target')]);
      const held = runtime.focus(KEY);
      held.messages.beginReply('$target');
      held.compose.setDraft('reply');
      const outcome = firstValueFrom(held.compose.submit());

      held.messages.beginReply('$target');
      sends.next({ kind: 'accepted', eventId: '$sent' });
      await outcome;

      expect(held.compose.intent()).toEqual({
        kind: 'reply',
        eventId: '$target',
      });
    });

    it('keeps an edit open whose text changed while it was saved', async () => {
      const { runtime, sends } = setup(2, undefined, [message('$target')]);
      const held = runtime.focus(KEY);
      held.messages.beginEdit('$target', 'original');
      held.compose.setDraft('edited');
      const outcome = firstValueFrom(held.compose.submit());

      held.compose.setDraft('edited again');
      sends.next({ kind: 'accepted', eventId: '$sent' });
      await outcome;

      expect(held.compose.intent()).toEqual({
        kind: 'edit',
        eventId: '$target',
      });
      expect(held.compose.draft()).toBe('edited again');
    });

    it('does not keep an edit open after it is saved', async () => {
      const { runtime, sends } = setup(2, undefined, [message('$target')]);
      const held = runtime.focus(KEY);
      held.messages.beginEdit('$target', 'original');
      held.compose.setDraft('edited');
      const outcome = firstValueFrom(held.compose.submit());

      runtime.keepDraft(KEY, 'caption');
      sends.next({ kind: 'accepted', eventId: '$sent' });
      await outcome;

      expect(held.compose.intent()).toEqual({ kind: 'message' });
      expect(held.compose.draft()).toBe('caption');
    });

    it('stores it for the next handle when none holds the conversation', () => {
      const { runtime } = setup();

      runtime.keepDraft(KEY, 'caption');

      expect(runtime.focus(KEY).compose.draft()).toBe('caption');
    });
  });

  describe('taking a failed message back to the composer', () => {
    const KEY = { accountId: ALICE, roomId: '!room:example.org' };
    const ID = '~!room:example.org:txn-1';

    it('cancels it and puts its text and reply in front of the draft, letting its hold go', async () => {
      const { runtime, drafts, messageAdapter } = setup();
      const handle = runtime.focus(KEY);
      drafts.holdWaiting(conversationDraftKey(KEY), 'txn-1', {
        body: 'refused',
        replyTo: '$target',
      });
      handle.compose.setDraft('typed since');

      await expect(
        firstValueFrom(handle.messages.toComposer(ID)),
      ).resolves.toEqual({ kind: 'applied', operation: 'cancel' });

      expect(messageAdapter.cancel).toHaveBeenCalledWith({
        key: KEY,
        messageId: ID,
      });
      expect(handle.compose.draft()).toBe('refused\n\ntyped since');
      expect(handle.compose.intent()).toEqual({
        kind: 'reply',
        eventId: '$target',
      });
      expect(drafts.pendingMessages(conversationDraftKey(KEY)).size).toBe(0);
    });

    it('leaves the draft and the hold alone when the cancel is refused', async () => {
      const { runtime, drafts, messageAdapter } = setup();
      const handle = runtime.focus(KEY);
      drafts.holdWaiting(conversationDraftKey(KEY), 'txn-1', {
        body: 'refused',
      });
      vi.mocked(messageAdapter.cancel).mockReturnValueOnce(
        of({
          kind: 'rejected',
          operation: 'cancel',
          failure: 'event-not-retryable',
          retryable: false,
        }),
      );

      await firstValueFrom(handle.messages.toComposer(ID));

      expect(handle.compose.draft()).toBe('');
      expect(drafts.pendingMessages(conversationDraftKey(KEY)).size).toBe(1);
    });

    it('switches a reply in progress to the one the failed message was written for', async () => {
      const { runtime, drafts } = setup(2, undefined, [message('$other')]);
      const handle = runtime.focus(KEY);
      drafts.holdWaiting(conversationDraftKey(KEY), 'txn-1', {
        body: 'refused',
        replyTo: '$target',
      });
      handle.messages.beginReply('$other');

      await firstValueFrom(handle.messages.toComposer(ID));

      expect(handle.compose.intent()).toEqual({
        kind: 'reply',
        eventId: '$target',
      });
    });

    it('refuses while another message is being edited, changing nothing', async () => {
      const { runtime, drafts, messageAdapter } = setup(2, undefined, [
        message('$edit'),
      ]);
      const handle = runtime.focus(KEY);
      drafts.holdWaiting(conversationDraftKey(KEY), 'txn-1', {
        body: 'refused',
      });
      handle.messages.beginEdit('$edit', 'edit body');

      await expect(
        firstValueFrom(handle.messages.toComposer(ID)),
      ).resolves.toMatchObject({
        kind: 'rejected',
        failure: 'edit-in-progress',
      });
      expect(messageAdapter.cancel).not.toHaveBeenCalled();
      expect(handle.compose.draft()).toBe('edit body');
      expect(drafts.pendingMessages(conversationDraftKey(KEY)).size).toBe(1);
    });

    it('does not add the text again when the draft already holds it', async () => {
      const { runtime, drafts } = setup();
      const handle = runtime.focus(KEY);
      drafts.holdWaiting(conversationDraftKey(KEY), 'txn-1', {
        body: 'refused',
      });
      handle.compose.setDraft('typed\n\nrefused');

      await firstValueFrom(handle.messages.toComposer(ID));

      expect(handle.compose.draft()).toBe('typed\n\nrefused');
    });

    it('refuses a message it holds no text for', async () => {
      const { runtime, messageAdapter } = setup();
      const handle = runtime.focus(KEY);

      await expect(
        firstValueFrom(handle.messages.toComposer(ID)),
      ).resolves.toMatchObject({
        kind: 'rejected',
        failure: 'message-unavailable',
      });
      expect(messageAdapter.cancel).not.toHaveBeenCalled();
    });
  });

  describe('showing held messages again', () => {
    const KEY = { accountId: ALICE, roomId: '!room:example.org' };
    function restoring() {
      const restore = vi.fn();
      const sender: ConversationTextSender = { send: vi.fn(), restore };
      return { restore, ...setup(2, sender) };
    }

    it('asks the sender when it opens a conversation', () => {
      const { runtime, restore } = restoring();

      runtime.focus(KEY);

      expect(restore).toHaveBeenCalledWith(KEY);
    });

    it('asks again once a room that was still loading has opened', () => {
      const { runtime, restore, controller } = restoring();
      runtime.focus(KEY);
      const loadState = controller(KEY.roomId).timeline
        .loadState as WritableSignal<TimelineLoadState>;
      loadState.set({
        kind: 'loading',
        reason: 'room-pending',
        partial: false,
      });
      TestBed.tick();
      restore.mockClear();

      loadState.set({ kind: 'ready' });
      TestBed.tick();

      expect(restore).toHaveBeenCalledWith(KEY);
    });

    it('asks again each time a retained conversation is focused', () => {
      const { runtime, restore } = restoring();
      runtime.focus(KEY);
      runtime.focus({ accountId: ALICE, roomId: '!other:example.org' });
      restore.mockClear();

      runtime.focus(KEY);

      expect(restore).toHaveBeenCalledWith(KEY);
    });
  });

  describe('the members picked for a draft', () => {
    const KEY = { accountId: ALICE, roomId: '!room:example.org' };
    const bob = { userId: '@bob:example.org', display: '@Bob' };
    const carol = { userId: '@carol:example.org', display: '@Carol' };

    it('stay with it while another room is open, and are saved with it', () => {
      const { runtime, drafts } = setup();
      const compose = runtime.focus(KEY).compose;
      compose.setMentions([bob]);
      compose.setDraft('hi @Bob');

      runtime.focus({ accountId: ALICE, roomId: '!other:example.org' });
      expect(runtime.compose.mentions()).toEqual([]);
      runtime.focus(KEY);

      expect(runtime.compose.mentions()).toEqual([bob]);
      expect(drafts.mentions(conversationDraftKey(KEY))).toEqual([bob]);
    });

    it('are read back with the saved draft', () => {
      const { runtime, drafts } = setup();
      drafts.set(conversationDraftKey(KEY), 'hi @Bob', [bob]);

      expect(runtime.focus(KEY).compose.mentions()).toEqual([bob]);
    });

    it('leave with a message that is sent, and come back with one nothing sent', async () => {
      const { runtime, sends } = setup();
      const compose = runtime.focus(KEY).compose;
      compose.setMentions([bob]);
      compose.setDraft('hi @Bob');
      const outcome = firstValueFrom(compose.submit([bob]));
      expect(compose.mentions()).toEqual([]);

      compose.setMentions([carol]);
      compose.setDraft('and @Carol');
      sends.next({ kind: 'rejected', retryable: true });
      await outcome;

      expect(compose.draft()).toBe('hi @Bob\n\nand @Carol');
      expect(compose.mentions()).toEqual([bob, carol]);
    });

    it('stay apart from the ones picked in an edit, which a refused edit keeps', async () => {
      const { runtime, sends } = setup(2, undefined, [message('$edit')]);
      const handle = runtime.focus(KEY);
      const { compose } = handle;
      compose.setMentions([bob]);
      compose.setDraft('hi @Bob');
      handle.messages.beginEdit('$edit', 'original');
      expect(compose.mentions()).toEqual([]);

      compose.setMentions([carol]);
      compose.setDraft('@Carol');
      const outcome = firstValueFrom(compose.submit([carol]));
      sends.next({ kind: 'rejected', retryable: true });
      await outcome;
      expect(compose.mentions()).toEqual([carol]);

      compose.cancelIntent();
      expect(compose.mentions()).toEqual([bob]);
    });

    it('start, for an edit, as the ones the message mentions', async () => {
      const edited = fakeEvent({
        id: '$edit',
        sender: ALICE,
        content: {
          msgtype: 'm.text',
          body: 'hi @Bob',
          formatted_body:
            'hi <a href="https://matrix.to/#/@bob:example.org">@Bob</a>',
          'm.mentions': { user_ids: [bob.userId] },
        },
      });
      const { runtime } = setup(2, undefined, [message('$edit')], [edited]);
      const handle = runtime.focus(KEY);

      handle.messages.beginEdit('$edit', 'hi @Bob');

      expect(handle.compose.mentions()).toEqual([bob]);
    });

    it('come with a caption kept for the conversation', () => {
      const { runtime, drafts } = setup();
      runtime.keepDraft(KEY, 'look @Bob', [bob]);

      expect(drafts.mentions(conversationDraftKey(KEY))).toEqual([bob]);
      expect(runtime.focus(KEY).compose.mentions()).toEqual([bob]);
    });
  });

  describe('a plain message sent beside what is being composed', () => {
    const ROOM = { accountId: ALICE, roomId: '!room:example.org' };

    it('goes out as a new message and leaves an edit in progress alone', async () => {
      const { runtime, sender, sends } = setup(2, undefined, [
        message('$edit'),
      ]);
      const handle = runtime.focus(ROOM);
      handle.messages.beginEdit('$edit', 'original');
      handle.compose.setDraft('half-edited');

      const sent = firstValueFrom(handle.compose.sendMessage('holiday'));
      sends.next({ kind: 'accepted', eventId: '$caption' });

      await expect(sent).resolves.toEqual({
        kind: 'sent',
        eventId: '$caption',
      });
      expect(sender.send).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          body: 'holiday',
          intent: { kind: 'message' },
        }),
      );
      expect(handle.compose.intent()).toEqual({
        kind: 'edit',
        eventId: '$edit',
      });
      expect(handle.compose.draft()).toBe('half-edited');
    });

    it('leaves typed text and a reply in progress alone', async () => {
      const { runtime, sender, sends } = setup(2, undefined, [
        message('$target'),
      ]);
      const handle = runtime.focus(ROOM);
      handle.messages.beginReply('$target');
      handle.compose.setDraft('next message');

      const sent = firstValueFrom(handle.compose.sendMessage('holiday'));
      sends.next({ kind: 'accepted', eventId: '$caption' });
      await sent;

      expect(sender.send).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ intent: { kind: 'message' } }),
      );
      expect(handle.compose.draft()).toBe('next message');
      expect(handle.compose.intent()).toEqual({
        kind: 'reply',
        eventId: '$target',
      });
    });

    it('keeps text nothing sent after the typed draft', async () => {
      const { runtime, sends } = setup();
      const compose = runtime.focus(ROOM).compose;
      compose.setDraft('next message');

      const sent = firstValueFrom(compose.sendMessage('holiday'));
      sends.next({ kind: 'rejected', retryable: true });

      await expect(sent).resolves.toMatchObject({ kind: 'rejected' });
      expect(compose.draft()).toBe('next message\n\nholiday');
    });

    it('carries its mentions', async () => {
      const { runtime, sender, sends } = setup();
      const mention = { userId: '@bob:example.org', display: '@Bob' };

      const sent = firstValueFrom(
        runtime.focus(ROOM).compose.sendMessage('holiday @Bob', [mention]),
      );
      sends.next({ kind: 'accepted', eventId: '$caption' });
      await sent;

      expect(sender.send).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ mentions: [mention] }),
      );
    });

    it('leaves the draft and a reply in progress alone when its echo failed', async () => {
      const { runtime, sends } = setup(2, undefined, [message('$target')]);
      const handle = runtime.focus(ROOM);
      handle.messages.beginReply('$target');
      handle.compose.setDraft('next message');

      const sent = firstValueFrom(handle.compose.sendMessage('holiday'));
      sends.next({ kind: 'failed' });

      await expect(sent).resolves.toEqual({
        kind: 'rejected',
        failure: 'send-rejected',
        retryable: true,
      });
      // The failed row holds the text, with Retry.
      expect(handle.compose.draft()).toBe('next message');
      expect(handle.compose.intent()).toEqual({
        kind: 'reply',
        eventId: '$target',
      });
    });

    it('keeps the text as its own draft once another conversation is focused', async () => {
      const { runtime, sender } = setup();
      const left = runtime.focus(ROOM);
      runtime.focus({ accountId: ALICE, roomId: '!other:example.org' });

      await expect(
        firstValueFrom(left.compose.sendMessage('holiday')),
      ).resolves.toMatchObject({ failure: 'conversation-unavailable' });

      expect(sender.send).not.toHaveBeenCalled();
      expect(left.compose.draft()).toBe('holiday');
    });
  });
});
