import { TestBed } from '@angular/core/testing';
import {
  EventStatus,
  EventTimeline,
  MatrixEvent,
  MatrixEventEvent,
  RoomEvent,
  type IContent,
  type IRoomEvent,
} from 'matrix-js-sdk';
import {
  CryptoEvent,
  EventShieldColour,
  EventShieldReason,
} from 'matrix-js-sdk/lib/crypto-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  pollEndContent,
  pollResponseContent,
  pollStartContent,
  trackEncryptedNonMessages,
} from '@trinity/util/matrix';
import { projectMessage } from './project-message';
import { revisionOf } from './event-revision';
import { trimLiveTimeline } from './live-timeline-trim';
import { privacyProvider, systemLinesProvider } from './timeline.spec-harness';
import {
  ME,
  ROOM,
  PAGE,
  T0,
  id,
  live,
  reply,
  member,
  receipt,
  settle,
  type ShieldProbe,
  TRUSTING,
  ENCRYPTED,
  decryptor,
  openConversation,
} from './timeline-incremental-projection.spec-harness';

// Counts the rows a refresh projects, through the real projection.
vi.mock('./project-message', async (original) => {
  const actual = await original<typeof import('./project-message')>();
  return { ...actual, projectMessage: vi.fn(actual.projectMessage) };
});

// What a refresh may skip is only as good as what tells it a row changed. These specs drive
// a real SDK client and Room through each way a loaded row can change, so a path the
// projection stops noticing fails here rather than leaving a stale row on screen.

beforeEach(() => {
  TestBed.configureTestingModule({ providers: [privacyProvider(true)] });
  // Unfocused: no read receipts go out, so nothing here waits on the network.
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
});
afterEach(() => vi.restoreAllMocks());

describe('TimelineService incremental projection', () => {
  describe('paging history', () => {
    it('loads each page with the same work, however much history is already loaded', async () => {
      const { room, pageBack } = await openConversation(PAGE * 6, PAGE);
      // Each row's "seen by" receipts are read once per fingerprint, so the reads count the
      // rows a page re-examines.
      const reads = vi.spyOn(room, 'getUsersReadUpTo');
      const workOfOnePage = async () => {
        reads.mockClear();
        await pageBack();
        return reads.mock.calls.length;
      };

      const first = await workOfOnePage();
      await workOfOnePage();
      await workOfOnePage();
      const fourth = await workOfOnePage();

      expect(first).toBeGreaterThan(0);
      expect(fourth).toBe(first);
    });

    it('keeps the rows already shown as they were', async () => {
      const { svc, pageBack } = await openConversation(PAGE * 3, PAGE);
      const shown = svc.messages();

      await pageBack();

      const after = svc.messages();
      expect(after).toHaveLength(PAGE * 2);
      expect(after.slice(PAGE)).toEqual(shown);
      after.slice(PAGE).forEach((view, i) => expect(view).toBe(shown[i]));
    });

    it('fills in a quote once the message it quotes is paged in', async () => {
      const { row, pageBack } = await openConversation(PAGE * 2, PAGE, {
        [PAGE + 5]: reply(PAGE + 5, 3),
      });
      expect(row(id(PAGE + 5))?.replyTo).toBeNull();

      await pageBack();

      expect(row(id(PAGE + 5))?.replyTo?.body).toBe('message 3');
    });

    it('names a sender whose member event arrives with a page', async () => {
      const { row, pageBack, pageState } = await openConversation(
        PAGE * 2,
        PAGE,
        { [PAGE + 2]: { sender: '@c:hs' } },
      );
      expect(row(id(PAGE + 2))?.senderName).toBe('@c:hs');

      pageState.push(member('@c:hs', 'Carol'));
      await pageBack();

      expect(row(id(PAGE + 2))?.senderName).toBe('Carol');
    });
  });

  describe('a loaded row changes', () => {
    it('shows a message decrypted late, and the quote of it in a reply', async () => {
      const { row, event } = await openConversation(10, 10, {
        3: ENCRYPTED,
        7: reply(7, 3),
      });
      const decrypt = (outcome: () => Promise<unknown>) =>
        event(3).attemptDecryption(decryptor(outcome));

      // No key yet: an unreadable row, and a quote with nothing to show.
      await decrypt(() => Promise.reject(new Error('no key')));
      await settle();
      expect(row(id(3))?.decryptionFailed).toBe(true);
      expect(row(id(7))?.replyTo?.body).not.toBe('the secret');

      // The key arrives later.
      await decrypt(() =>
        Promise.resolve({
          clearEvent: {
            type: 'm.room.message',
            content: { msgtype: 'm.text', body: 'the secret' },
          },
        }),
      );
      await settle();

      expect(row(id(3))?.decryptionFailed).toBe(false);
      expect(row(id(3))?.body).toBe('the secret');
      expect(row(id(7))?.replyTo?.body).toBe('the secret');
    });

    it('shows an edit of an old message, in the message and in a quote of it', async () => {
      const { row, receive } = await openConversation(40, 40, {
        9: reply(9, 2),
      });

      await receive(
        live('$edit', {
          content: {
            msgtype: 'm.text',
            body: '* changed',
            'm.new_content': { msgtype: 'm.text', body: 'changed' },
            'm.relates_to': { rel_type: 'm.replace', event_id: id(2) },
          },
        }),
      );

      expect(row(id(2))?.body).toBe('changed');
      expect(row(id(2))?.edited).toBe(true);
      expect(row(id(9))?.replyTo?.body).toBe('changed');
    });

    it('shows an encrypted edit once it is decrypted', async () => {
      const { row, event, receive } = await openConversation(
        10,
        10,
        {},
        { crypto: TRUSTING },
      );
      await receive(
        live('$secret-edit', {
          type: 'm.room.encrypted',
          content: {
            algorithm: 'm.megolm.v1.aes-sha2',
            ciphertext: 'opaque',
            session_id: 's',
            sender_key: 'k',
            device_id: 'D',
            'm.relates_to': { rel_type: 'm.replace', event_id: id(2) },
          },
        }),
      );
      expect(row(id(2))?.body).toBe('message 2');

      await event('$secret-edit').attemptDecryption(
        decryptor(() =>
          Promise.resolve({
            clearEvent: {
              type: 'm.room.message',
              content: {
                msgtype: 'm.text',
                body: '* changed',
                'm.new_content': { msgtype: 'm.text', body: 'changed' },
                'm.relates_to': { rel_type: 'm.replace', event_id: id(2) },
              },
            },
          }),
        ),
      );

      await vi.waitFor(() => expect(row(id(2))?.body).toBe('changed'));
    });

    it('removes a deleted message, and the quote of it in a reply', async () => {
      const { row, receive } = await openConversation(40, 40, {
        9: reply(9, 2),
      });

      await receive(
        live('$redaction', {
          type: 'm.room.redaction',
          redacts: id(2),
          content: { redacts: id(2) },
        }),
      );

      expect(row(id(2))?.kind).toBe('redacted');
      expect(row(id(9))?.replyTo?.body).toBe('(message deleted)');
    });

    it("keeps no copy of a deleted message's text in its fingerprint", async () => {
      const { client, room, row, event, receive } = await openConversation(
        10,
        10,
        {
          2: { content: { msgtype: 'm.text', body: 'words to forget' } },
        },
      );
      expect(row(id(2))?.body).toBe('words to forget');

      await receive(
        live('$redaction', {
          type: 'm.room.redaction',
          redacts: id(2),
          content: { redacts: id(2) },
        }),
      );

      // The SDK empties the content object in place; a memo keyed by that object must not
      // keep serving (and the row cache keep storing) the text that was deleted.
      expect(row(id(2))?.kind).toBe('redacted');
      expect(revisionOf(client, room, event(2), false).content).not.toContain(
        'words to forget',
      );
    });

    describe('in an encrypted room', () => {
      const redact = (target: string): IRoomEvent =>
        live(`$redact-${target}`, {
          type: 'm.room.redaction',
          redacts: target,
          content: { redacts: target },
        });
      const decrypt = (
        event: MatrixEvent,
        type: string,
        content: Record<string, unknown>,
      ) =>
        event.attemptDecryption(
          decryptor(() => Promise.resolve({ clearEvent: { type, content } })),
        );
      const inEncrypted = async () => {
        const conversation = await openConversation(
          5,
          5,
          {},
          { crypto: TRUSTING },
        );
        // The client re-emits this for the rooms its sync creates; this test's room isn't one.
        conversation.client.reEmitter.reEmit(conversation.room, [
          RoomEvent.LocalEchoUpdated,
        ]);
        trackEncryptedNonMessages(conversation.client);
        return conversation;
      };

      it('keeps the row of a message deleted after it decrypted', async () => {
        const { row, event, receive } = await inEncrypted();
        await receive(live('$secret', ENCRYPTED));
        await decrypt(event('$secret'), 'm.room.message', {
          msgtype: 'm.text',
          body: 'words to forget',
        });
        await vi.waitFor(() =>
          expect(row('$secret')?.body).toBe('words to forget'),
        );

        await receive(redact('$secret'));

        expect(row('$secret')?.kind).toBe('redacted');
        expect(row('$secret')?.body).not.toContain('words to forget');
      });

      it('shows a row for a message that arrives already deleted', async () => {
        const { row, receive } = await inEncrypted();

        await receive(
          live('$gone', {
            type: 'm.room.encrypted',
            content: {},
            unsigned: {
              redacted_because: redact('$gone') as never,
            },
          }),
        );

        expect(row('$gone')?.kind).toBe('redacted');
      });

      it('drops the sender check from a deleted row', async () => {
        const { row, event, receive } = await openConversation(
          5,
          5,
          {},
          {
            crypto: {
              ...TRUSTING,
              getEncryptionInfoForEvent: () =>
                Promise.resolve({
                  shieldColour: EventShieldColour.RED,
                  shieldReason: EventShieldReason.UNSIGNED_DEVICE,
                }),
            },
          },
        );
        await receive(live('$secret', ENCRYPTED));
        await decrypt(event('$secret'), 'm.room.message', {
          msgtype: 'm.text',
          body: 'words',
        });
        await vi.waitFor(() =>
          expect(row('$secret')?.shield?.level).toBe('red'),
        );

        await receive(redact('$secret'));

        expect(row('$secret')?.kind).toBe('redacted');
        expect(row('$secret')?.shield).toBeNull();
      });

      it.each([
        ['reaction', 'm.reaction', {}],
        ['poll vote', 'org.matrix.msc3381.poll.response', {}],
      ])(
        'adds no row when a decrypted %s is deleted',
        async (_name, type, content) => {
          const { row, event, receive } = await inEncrypted();
          await receive(live('$other', ENCRYPTED));
          await decrypt(event('$other'), type, content);
          await settle();
          expect(row('$other')).toBeUndefined();

          await receive(redact('$other'));

          expect(event('$other').isRedacted()).toBe(true);
          expect(row('$other')).toBeUndefined();
        },
      );

      it('moves a deleted thread reply to the timeline, as in a plain room', async () => {
        const { room, row, event, receive } = await inEncrypted();
        await receive(
          live('$reply', {
            type: 'm.room.encrypted',
            content: {
              ...ENCRYPTED.content,
              'm.relates_to': { rel_type: 'm.thread', event_id: id(2) },
            },
          }),
        );
        await decrypt(event('$reply'), 'm.room.message', {
          msgtype: 'm.text',
          body: 'in the thread',
        });
        await settle();
        const thread = room.getThread(id(2));
        expect(thread?.events.map((e) => e.getId())).toContain('$reply');
        expect(row('$reply')).toBeUndefined();

        await receive(redact('$reply'));

        expect(thread?.events.map((e) => e.getId())).not.toContain('$reply');
        expect(row('$reply')?.kind).toBe('redacted');
      });

      // These orders never ask isDisplayableMessage about the event before its deletion.
      it('adds no row for a non-message decrypted and deleted while the room was closed', async () => {
        const { client, svc, row, event, receive } = await inEncrypted();
        svc.close();
        await receive(live('$other', ENCRYPTED));
        await decrypt(event('$other'), 'm.reaction', {});
        await receive(redact('$other'));

        svc.open(ROOM, client);
        await settle();

        expect(svc.messages().length).toBeGreaterThan(0);
        expect(row('$other')).toBeUndefined();
      });

      it('adds no row for an unopened thread event, deleted into the timeline', async () => {
        const { room, row, event, receive } = await inEncrypted();
        await receive(
          live('$other', {
            type: 'm.room.encrypted',
            content: {
              ...ENCRYPTED.content,
              'm.relates_to': { rel_type: 'm.thread', event_id: id(2) },
            },
          }),
        );
        await decrypt(event('$other'), 'm.reaction', {});
        await settle();
        const thread = room.getThread(id(2));
        expect(thread?.events.map((e) => e.getId())).toContain('$other');

        await receive(redact('$other'));

        expect(thread?.events.map((e) => e.getId())).not.toContain('$other');
        expect(room.getLiveTimeline().getEvents()).toContain(event('$other'));
        expect(row('$other')).toBeUndefined();
      });

      it('adds no row when the deletion beats the refresh after a decrypt', async () => {
        const { client, room, row, event, receive } = await inEncrypted();
        await receive(live('$other', ENCRYPTED));
        const redaction = client.getEventMapper({ decrypt: false })(
          redact('$other'),
        );
        event('$other').once(MatrixEventEvent.Decrypted, () =>
          event('$other').makeRedacted(redaction, room),
        );

        await decrypt(event('$other'), 'm.reaction', {});
        await settle();

        expect(event('$other').isRedacted()).toBe(true);
        expect(row('$other')).toBeUndefined();
      });

      it.each<[string, string, IContent]>([
        [
          'vote',
          'org.matrix.msc3381.poll.response',
          pollResponseContent(id(2), ['a0']),
        ],
        [
          'edit',
          'm.room.message',
          {
            msgtype: 'm.text',
            body: '* changed',
            'm.new_content': { msgtype: 'm.text', body: 'changed' },
            'm.relates_to': { rel_type: 'm.replace', event_id: id(2) },
          },
        ],
      ])(
        'adds no row when your own encrypted %s is deleted',
        async (_name, type, content) => {
          const { room, row, event, receive } = await inEncrypted();
          const wire = {
            ...ENCRYPTED.content,
            'm.relates_to': content['m.relates_to'],
          };
          const echo = new MatrixEvent({
            type,
            event_id: '~r:hs:txn',
            sender: ME,
            room_id: ROOM,
            origin_server_ts: T0 * 2,
            content,
          });
          echo.setStatus(EventStatus.SENDING);
          room.addPendingEvent(echo, 'txn');
          room.updatePendingEvent(echo, EventStatus.ENCRYPTING);
          echo.makeEncrypted(
            'm.room.encrypted',
            wire,
            'sender-key',
            'claimed-key',
          );
          room.updatePendingEvent(echo, EventStatus.SENDING);
          room.updatePendingEvent(echo, EventStatus.SENT, '$mine');
          await receive(
            live('$mine', {
              type: 'm.room.encrypted',
              content: wire,
              sender: ME,
              unsigned: { transaction_id: 'txn' },
            }),
          );
          expect(event('$mine')).toBe(echo);

          await receive(redact('$mine'));

          expect(echo.isRedacted()).toBe(true);
          expect(row('$mine')).toBeUndefined();
        },
      );

      // Accepted for now: Trinity's own "remove revision", once the edit comes back redacted.
      it('shows a removed revision that comes back redacted as a deleted row', async () => {
        const { row, receive } = await inEncrypted();

        await receive(
          live('$revision', {
            type: 'm.room.encrypted',
            sender: ME,
            origin_server_ts: T0 * 2,
            content: {},
            unsigned: { redacted_because: redact('$revision') as never },
          }),
        );

        expect(row('$revision')).toMatchObject({
          kind: 'redacted',
          body: '(message deleted)',
          senderId: ME,
          timestamp: T0 * 2,
        });
      });

      // The SDK's setClearData puts the type and body back on the redacted event.
      it('still shows a deleted row when a decrypt outlasts the deletion', async () => {
        const { row, event, receive } = await inEncrypted();
        await receive(live('$secret', ENCRYPTED));
        let answer: (result: unknown) => void = () => undefined;
        const decrypting = event('$secret').attemptDecryption(
          decryptor(() => new Promise((resolve) => (answer = resolve))),
        );

        await receive(redact('$secret'));
        answer({
          clearEvent: {
            type: 'm.room.message',
            content: { msgtype: 'm.text', body: 'words to forget' },
          },
        });
        await decrypting;
        await settle();

        expect(event('$secret').getContent()['body']).toBe('words to forget');
        expect(row('$secret')).toMatchObject({
          kind: 'redacted',
          body: '(message deleted)',
        });
      });

      // A ghost: the wiped wire was all that marked it as an edit, yet nothing restored shows.
      it('shows only a deleted row for an edit whose decrypt outlasts its deletion', async () => {
        const { row, event, receive } = await inEncrypted();
        const relates = { rel_type: 'm.replace', event_id: id(2) };
        await receive(
          live('$edit', {
            type: 'm.room.encrypted',
            content: { ...ENCRYPTED.content, 'm.relates_to': relates },
          }),
        );
        let answer: (result: unknown) => void = () => undefined;
        const decrypting = event('$edit').attemptDecryption(
          decryptor(() => new Promise((resolve) => (answer = resolve))),
        );

        await receive(redact('$edit'));
        answer({
          clearEvent: {
            type: 'm.room.message',
            content: {
              msgtype: 'm.text',
              body: '* words to forget',
              'm.new_content': { msgtype: 'm.text', body: 'words to forget' },
              'm.relates_to': relates,
            },
          },
        });
        await decrypting;
        await settle();

        expect(event('$edit').getType()).toBe('m.room.message');
        expect(event('$edit').getWireContent()).toEqual({});
        expect(event('$edit').isRelation()).toBe(false);
        expect(row('$edit')).toMatchObject({
          kind: 'redacted',
          body: '(message deleted)',
        });
        expect(row(id(2))?.body).toBe('message 2');
      });

      it('adds no row when a decrypted edit is deleted', async () => {
        const { row, event, receive } = await inEncrypted();
        const relates = { rel_type: 'm.replace', event_id: id(2) };
        await receive(
          live('$edit', {
            type: 'm.room.encrypted',
            content: {
              ...ENCRYPTED.content,
              'm.relates_to': relates,
            },
          }),
        );
        await decrypt(event('$edit'), 'm.room.message', {
          msgtype: 'm.text',
          body: '* changed',
          'm.new_content': { msgtype: 'm.text', body: 'changed' },
          'm.relates_to': relates,
        });
        await vi.waitFor(() => expect(row(id(2))?.body).toBe('changed'));

        await receive(redact('$edit'));

        expect(row('$edit')).toBeUndefined();
        expect(row(id(2))?.body).toBe('message 2');
      });
    });

    it('counts a reaction as it is added and removed', async () => {
      const { row, receive } = await openConversation(40, 40);

      await receive(
        live('$like', {
          type: 'm.reaction',
          sender: '@b:hs',
          content: {
            'm.relates_to': {
              rel_type: 'm.annotation',
              event_id: id(4),
              key: '👍',
            },
          },
        }),
      );
      expect(row(id(4))?.reactions).toEqual([
        { key: '👍', count: 1, reacted: false, reactors: ['@b:hs'] },
      ]);

      await receive(
        live('$unlike', {
          type: 'm.room.redaction',
          sender: '@b:hs',
          redacts: '$like',
          content: { redacts: '$like' },
        }),
      );
      expect(row(id(4))?.reactions).toEqual([]);
    });

    it('tallies a poll vote as it arrives', async () => {
      const { row, receive } = await openConversation(20, 20, {
        5: {
          type: 'org.matrix.msc3381.poll.start',
          content: pollStartContent('Lunch?', ['Soup', 'Salad']),
        },
      });
      expect(row(id(5))?.poll?.totalVotes).toBe(0);

      await receive(
        live('$vote', {
          type: 'org.matrix.msc3381.poll.response',
          sender: '@b:hs',
          content: pollResponseContent(id(5), ['a1']),
        }),
      );

      expect(row(id(5))?.poll?.totalVotes).toBe(1);
      expect(row(id(5))?.poll?.options[1].votes).toBe(1);
    });

    it('closes a poll in an encrypted room on its encrypted end after an unencrypted one', async () => {
      const { row, event, receive } = await openConversation(20, 20, {
        1: {
          type: 'm.room.encryption',
          state_key: '',
          content: { algorithm: 'm.megolm.v1.aes-sha2' },
        },
        5: {
          type: 'org.matrix.msc3381.poll.start',
          content: pollStartContent('Lunch?', ['Soup', 'Salad']),
        },
      });
      await receive(
        live('$clear-end', {
          type: 'org.matrix.msc3381.poll.end',
          origin_server_ts: T0 + 6000,
          content: pollEndContent(id(5)),
        }),
      );
      expect(row(id(5))?.poll?.ended).toBe(false);

      await receive(
        live('$end', {
          ...ENCRYPTED,
          content: {
            ...ENCRYPTED.content,
            'm.relates_to': { rel_type: 'm.reference', event_id: id(5) },
          },
        }),
      );
      await event('$end').attemptDecryption(
        decryptor(() =>
          Promise.resolve({
            clearEvent: {
              type: 'org.matrix.msc3381.poll.end',
              content: pollEndContent(id(5)),
            },
          }),
        ),
      );
      await settle();

      expect(row(id(5))?.poll?.ended).toBe(true);
    });

    describe('who may end a poll changes', () => {
      const pollRoom = () =>
        openConversation(20, 20, {
          1: {
            type: 'm.room.create',
            state_key: '',
            content: { room_version: '10' },
          },
          2: {
            type: 'm.room.member',
            state_key: '@mod:hs',
            sender: '@mod:hs',
            content: { membership: 'join' },
          },
          3: {
            type: 'm.room.member',
            state_key: '@c:hs',
            sender: '@c:hs',
            content: { membership: 'join' },
          },
          5: {
            type: 'org.matrix.msc3381.poll.start',
            content: pollStartContent('Lunch?', ['Soup', 'Salad']),
          },
        });
      const end = (sender: string) =>
        live(`$end-${sender}`, {
          type: 'org.matrix.msc3381.poll.end',
          sender,
          content: pollEndContent(id(5)),
        });
      let revision = 0;
      const levels = (users: Record<string, number>) =>
        live(`$levels-${revision++}`, {
          type: 'm.room.power_levels',
          state_key: '',
          content: { users },
        });

      it('ends the poll once the sender of an ignored end may redact it', async () => {
        const { row, receive } = await pollRoom();
        await receive(end('@c:hs'));
        expect(row(id(5))?.poll?.ended).toBe(false);

        await receive(levels({ '@mod:hs': 100, '@c:hs': 100 }));

        expect(row(id(5))?.poll?.ended).toBe(true);
      });

      it('reopens the poll when the moderator who ended it is demoted', async () => {
        const { row, receive } = await pollRoom();
        await receive(levels({ '@mod:hs': 100 }));
        await receive(end('@mod:hs'));
        expect(row(id(5))?.poll?.ended).toBe(true);

        await receive(levels({}));

        expect(row(id(5))?.poll?.ended).toBe(false);
      });

      it('reopens the poll when the moderator who ended it leaves', async () => {
        const { row, receive } = await pollRoom();
        await receive(levels({ '@mod:hs': 100 }));
        await receive(end('@mod:hs'));
        expect(row(id(5))?.poll?.ended).toBe(true);

        await receive(
          live('$left', {
            type: 'm.room.member',
            state_key: '@mod:hs',
            sender: '@mod:hs',
            content: { membership: 'leave' },
          }),
        );

        expect(row(id(5))?.poll?.ended).toBe(false);
      });
    });

    it("drops a vote when a ban takes the voter's messages with it", async () => {
      const { row, receive } = await openConversation(20, 20, {
        1: {
          type: 'm.room.power_levels',
          state_key: '',
          content: { users: { '@mod:hs': 100 } },
        },
        2: {
          type: 'm.room.member',
          state_key: '@mod:hs',
          sender: '@mod:hs',
          content: { membership: 'join' },
        },
        5: {
          type: 'org.matrix.msc3381.poll.start',
          content: pollStartContent('Lunch?', ['Soup', 'Salad']),
        },
      });
      await receive(
        live('$vote', {
          type: 'org.matrix.msc3381.poll.response',
          sender: '@c:hs',
          content: pollResponseContent(id(5), ['a0']),
        }),
      );
      expect(row(id(5))?.poll?.totalVotes).toBe(1);

      // MSC4293: the ban redacts everything the member sent; no redaction event arrives.
      await receive(
        live('$ban', {
          type: 'm.room.member',
          state_key: '@c:hs',
          sender: '@mod:hs',
          content: {
            membership: 'ban',
            'org.matrix.msc4293.redact_events': true,
          },
        }),
      );

      expect(row(id(5))?.poll?.totalVotes).toBe(0);
    });

    it('moves "seen by" when a read receipt moves', async () => {
      const { room, row } = await openConversation(10, 10);

      room.addReceipt(receipt(id(4), '@r:hs', 1));
      await settle();
      expect(row(id(4))?.readReceipts.map((r) => r.userId)).toEqual(['@r:hs']);

      room.addReceipt(receipt(id(8), '@r:hs', 2));
      await settle();
      expect(row(id(4))?.readReceipts).toEqual([]);
      expect(row(id(8))?.readReceipts.map((r) => r.userId)).toEqual(['@r:hs']);
    });

    it('moves "seen by" off a message once its reader sends one', async () => {
      const { room, row, receive } = await openConversation(10, 10);
      room.addReceipt(receipt(id(9), '@r:hs', 1));
      await settle();
      expect(row(id(9))?.readReceipts.map((r) => r.userId)).toEqual(['@r:hs']);

      await receive(live('$from-reader', { sender: '@r:hs' }));

      expect(row(id(9))?.readReceipts).toEqual([]);
    });

    it('renames someone everywhere they appear when their profile changes', async () => {
      const { row, receive } = await openConversation(40, 40, {
        2: { sender: '@c:hs' },
        30: reply(30, 2, { sender: '@b:hs' }),
      });
      await receive(
        live('$like', {
          type: 'm.reaction',
          sender: '@c:hs',
          content: {
            'm.relates_to': {
              rel_type: 'm.annotation',
              event_id: id(10),
              key: '👍',
            },
          },
        }),
      );

      await receive(member('@c:hs', 'Carol', 'mxc://hs/carol'));

      expect(row(id(2))?.senderName).toBe('Carol');
      expect(row(id(2))?.senderAvatarMxc).toBe('mxc://hs/carol');
      expect(row(id(30))?.replyTo?.senderName).toBe('Carol');
      expect(row(id(10))?.reactions[0].reactors).toEqual(['Carol']);
    });

    it('names a reader whose member loads after their receipt', async () => {
      const { room, row } = await openConversation(10, 10);
      room.addReceipt(receipt(id(6), '@r:hs', 1));
      await settle();
      expect(row(id(6))?.readReceipts[0].name).toBe('@r:hs');

      // A reader who never posted is known only once the members load.
      room
        .getLiveTimeline()
        .getState(EventTimeline.FORWARDS)
        ?.setStateEvents([new MatrixEvent(member('@r:hs', 'Rosa'))]);
      await settle();

      expect(row(id(6))?.readReceipts[0].name).toBe('Rosa');
    });

    it('turns a local echo into the sent message', async () => {
      const { room, row } = await openConversation(10, 10);
      const echo = new MatrixEvent({
        event_id: '~!r:hs:t1',
        room_id: ROOM,
        type: 'm.room.message',
        sender: ME,
        origin_server_ts: T0 * 2,
        content: { msgtype: 'm.text', body: 'on its way' },
        unsigned: { transaction_id: 't1' },
      });
      echo.setStatus(EventStatus.SENDING);
      room.addPendingEvent(echo, 't1');
      await settle();
      expect(row('~!r:hs:t1')?.status).toBe('sending');
      const key = row('~!r:hs:t1')?.key;

      room.updatePendingEvent(echo, EventStatus.SENT, '$sent');
      await settle();

      expect(key).toBe('~txn:t1');
      expect(row('$sent')?.key).toBe(key);

      expect(row('~!r:hs:t1')).toBeUndefined();
      expect(row('$sent')?.status).toBeNull();
      expect(row('$sent')?.body).toBe('on its way');
    });

    it('shows an edit of a thread root and keeps its thread out of the timeline', async () => {
      const { row, svc, receive } = await openConversation(10, 10);

      await receive(
        live('$in-thread', {
          sender: '@b:hs',
          content: {
            msgtype: 'm.text',
            body: 'threaded',
            'm.relates_to': { rel_type: 'm.thread', event_id: id(5) },
          },
        }),
      );
      await receive(
        live('$root-edit', {
          content: {
            msgtype: 'm.text',
            body: '* root, edited',
            'm.new_content': { msgtype: 'm.text', body: 'root, edited' },
            'm.relates_to': { rel_type: 'm.replace', event_id: id(5) },
          },
        }),
      );

      expect(svc.messages().map((m) => m.id)).not.toContain('$in-thread');
      expect(row(id(5))?.body).toBe('root, edited');
    });

    it('shows a message that failed to send', async () => {
      const { room, row } = await openConversation(10, 10);
      const echo = new MatrixEvent({
        event_id: '~!r:hs:t2',
        room_id: ROOM,
        type: 'm.room.message',
        sender: ME,
        origin_server_ts: T0 * 2,
        content: { msgtype: 'm.text', body: 'lost' },
        unsigned: { transaction_id: 't2' },
      });
      echo.setStatus(EventStatus.SENDING);
      room.addPendingEvent(echo, 't2');
      await settle();
      expect(row('~!r:hs:t2')?.status).toBe('sending');

      room.updatePendingEvent(echo, EventStatus.NOT_SENT);
      await settle();

      expect(row('~!r:hs:t2')?.status).toBe('failed');
    });

    it('marks old plaintext messages once the room turns encryption on', async () => {
      const { row, receive } = await openConversation(10, 10, {
        6: {
          content: { msgtype: 'm.text', body: 'see https://example.org' },
        },
      });
      expect(row(id(6))?.shield ?? null).toBeNull();
      expect(row(id(6))?.previewEncrypted).toBe(false);

      await receive(
        live('$encryption', {
          type: 'm.room.encryption',
          state_key: '',
          content: { algorithm: 'm.megolm.v1.aes-sha2' },
        }),
      );

      expect(row(id(6))?.shield?.level).toBe('unencrypted-history');
      expect(row(id(6))?.previewEncrypted).toBe(true);

      // The date is the sending server's word; the message came after encryption.
      await receive(live('$late', { origin_server_ts: T0 }));

      expect(row('$late')?.shield?.level).toBe('unencrypted');
    });

    it('marks the quoted clear message of an encrypted reply once the crypto store reports the room encrypted', async () => {
      let learn: (encrypted: boolean) => void = () => undefined;
      const crypto: ShieldProbe = {
        ...TRUSTING,
        isEncryptionEnabledInRoom: () =>
          new Promise<boolean>((resolve) => (learn = resolve)),
      };
      const { row, event } = await openConversation(
        10,
        10,
        { 7: { ...ENCRYPTED, ...reply(7, 6) } },
        { crypto },
      );
      await event(7).attemptDecryption(
        decryptor(() =>
          Promise.resolve({
            clearEvent: {
              type: 'm.room.message',
              content: {
                msgtype: 'm.text',
                body: 'reply 7',
                'm.relates_to': { 'm.in_reply_to': { event_id: id(6) } },
              },
            },
          }),
        ),
      );
      await settle();
      expect(row(id(7))?.replyTo?.body).toBe('message 6');
      expect(row(id(7))?.replyTo?.shield ?? null).toBeNull();

      learn(true);
      await settle();

      expect(row(id(7))?.replyTo?.shield?.level).toBe('unencrypted');
    });
  });

  describe('shields', () => {
    const shieldOf = (colour: EventShieldColour) => ({
      shieldColour: colour,
      shieldReason: EventShieldReason.UNSIGNED_DEVICE,
    });
    const plaintext = (body: string, extra: object = {}) =>
      decryptor(() =>
        Promise.resolve({
          clearEvent: {
            type: 'm.room.message',
            content: { msgtype: 'm.text', body, ...extra },
          },
        }),
      );

    it('shows the shield of an edit that replaced an encrypted message', async () => {
      const crypto: ShieldProbe = {
        getEncryptionInfoForEvent: (e) =>
          Promise.resolve(
            shieldOf(
              e.getId() === '$edit'
                ? EventShieldColour.RED
                : EventShieldColour.GREY,
            ),
          ),
        isEncryptionEnabledInRoom: () => Promise.resolve(true),
      };
      const { row, event, receive } = await openConversation(
        10,
        10,
        { 3: ENCRYPTED },
        { crypto },
      );
      await event(3).attemptDecryption(plaintext('original'));
      await vi.waitFor(() => expect(row(id(3))?.shield?.level).toBe('grey'));

      await receive(
        live('$edit', {
          ...ENCRYPTED,
          content: {
            ...ENCRYPTED.content,
            'm.relates_to': { rel_type: 'm.replace', event_id: id(3) },
          },
        }),
      );
      await event('$edit').attemptDecryption(
        plaintext('* changed', {
          'm.new_content': { msgtype: 'm.text', body: 'changed' },
          'm.relates_to': { rel_type: 'm.replace', event_id: id(3) },
        }),
      );

      await vi.waitFor(() => expect(row(id(3))?.shield?.level).toBe('red'));
      expect(row(id(3))?.body).toBe('changed');
    });

    it('drops a shield once the sender is verified', async () => {
      let verified = false;
      const crypto: ShieldProbe = {
        getEncryptionInfoForEvent: () =>
          Promise.resolve(
            shieldOf(
              verified ? EventShieldColour.NONE : EventShieldColour.GREY,
            ),
          ),
        isEncryptionEnabledInRoom: () => Promise.resolve(true),
      };
      const { client, row, event } = await openConversation(
        10,
        10,
        { 3: ENCRYPTED },
        { crypto },
      );
      await event(3).attemptDecryption(plaintext('hello'));
      await vi.waitFor(() => expect(row(id(3))?.shield?.level).toBe('grey'));

      verified = true;
      client.emit(CryptoEvent.UserTrustStatusChanged, '@a:hs', {} as never);

      await vi.waitFor(() => expect(row(id(3))?.shield ?? null).toBeNull());
    });
  });
  describe('system lines', () => {
    it('shows a hidden line again with a name that changed while it was hidden', async () => {
      const lines = systemLinesProvider({ membership: false });
      const { row, receive } = await openConversation(
        10,
        10,
        {
          4: {
            type: 'm.room.member',
            state_key: '@c:hs',
            sender: '@b:hs',
            content: { membership: 'invite' },
          },
        },
        { providers: [lines.provider] },
      );
      expect(row(id(4))).toBeUndefined();

      await receive(member('@c:hs', 'Carol'));
      lines.membership.set(true);
      TestBed.tick();
      await settle();

      expect(row(id(4))?.summary).toBe('@b:hs invited Carol');
    });
  });

  describe('a hidden room', () => {
    const SHOWN = 320;

    it('is shown again without projecting its rows again', async () => {
      const { svc } = await openConversation(SHOWN, SHOWN);
      expect(svc.messages()).toHaveLength(SHOWN);
      svc.setVisible(false);
      vi.mocked(projectMessage).mockClear();

      svc.setVisible(true);

      expect(projectMessage).not.toHaveBeenCalled();
      expect(svc.messages()).toHaveLength(SHOWN);
    });

    it('keeps and counts every row until it is closed', async () => {
      const { svc } = await openConversation(SHOWN, SHOWN);
      const shown = svc.resources().retainedBytes;

      svc.setVisible(false);

      expect(svc.messages()).toHaveLength(100);
      expect(svc.resources().retainedBytes).toBe(shown);

      svc.close();

      expect(svc.resources().retainedBytes).toBe(0);
    });

    it('shows an edit of a message it no longer showed while hidden', async () => {
      const { svc, row, receive } = await openConversation(SHOWN, SHOWN, {
        9: reply(9, 2),
      });
      svc.setVisible(false);

      await receive(
        live('$edit', {
          content: {
            msgtype: 'm.text',
            body: '* changed',
            'm.new_content': { msgtype: 'm.text', body: 'changed' },
            'm.relates_to': { rel_type: 'm.replace', event_id: id(2) },
          },
        }),
      );
      svc.setVisible(true);

      expect(row(id(2))?.body).toBe('changed');
      expect(row(id(9))?.replyTo?.body).toBe('changed');
    });

    it('updates the quote in a message it no longer showed of a message it still showed', async () => {
      const { svc, row, receive } = await openConversation(SHOWN, SHOWN, {
        2: reply(2, SHOWN - 1),
      });
      svc.setVisible(false);

      await receive(
        live('$edit', {
          content: {
            msgtype: 'm.text',
            body: '* changed',
            'm.new_content': { msgtype: 'm.text', body: 'changed' },
            'm.relates_to': { rel_type: 'm.replace', event_id: id(SHOWN - 1) },
          },
        }),
      );
      svc.setVisible(true);

      expect(row(id(2))?.replyTo?.body).toBe('changed');
    });

    it('renames a sender it no longer showed while hidden', async () => {
      const { svc, row, receive } = await openConversation(SHOWN, SHOWN, {
        2: { sender: '@c:hs' },
      });
      svc.setVisible(false);

      await receive(member('@c:hs', 'Carol'));
      svc.setVisible(true);

      expect(row(id(2))?.senderName).toBe('Carol');
    });

    it('moves "seen by" off a message it no longer showed while hidden', async () => {
      const { svc, room, row } = await openConversation(SHOWN, SHOWN);
      room.addReceipt(receipt(id(4), '@r:hs', 1));
      await settle();
      svc.setVisible(false);

      room.addReceipt(receipt(id(SHOWN), '@r:hs', 2));
      await settle();
      svc.setVisible(true);

      expect(row(id(4))?.readReceipts).toEqual([]);
    });

    it('drops a quote whose message a trim removed while hidden', async () => {
      const { svc, room, row, pageBack } = await openConversation(
        PAGE * 4,
        PAGE,
        { [PAGE * 4 - 5]: reply(PAGE * 4 - 5, 5) },
      );
      await pageBack();
      await pageBack();
      await pageBack();
      svc.setVisible(false);

      expect(trimLiveTimeline(room, ME)).toBeGreaterThan(0);
      await settle();
      svc.setVisible(true);

      expect(row(id(5))).toBeUndefined();
      expect(row(id(PAGE * 4 - 5))?.replyTo).toBeNull();
    });
  });

  describe('the live timeline is replaced', () => {
    it('drops a quote whose message a trim removed', async () => {
      const { room, row, pageBack } = await openConversation(PAGE * 4, PAGE, {
        [PAGE * 4 - 5]: reply(PAGE * 4 - 5, 5),
      });
      await pageBack();
      await pageBack();
      await pageBack();
      expect(row(id(PAGE * 4 - 5))?.replyTo?.body).toBe('message 5');

      expect(trimLiveTimeline(room, ME)).toBeGreaterThan(0);
      await settle();

      expect(row(id(5))).toBeUndefined();
      expect(row(id(PAGE * 4 - 5))?.replyTo).toBeNull();
    });

    it('shows only what a gappy sync delivers after it resets the timeline', async () => {
      const { room, svc, receive } = await openConversation(10, 10);

      room.resetLiveTimeline('gap');
      await receive(
        live('$after-gap', { content: { msgtype: 'm.text', body: 'new' } }),
      );

      expect(svc.messages().map((m) => m.id)).toEqual(['$after-gap']);
    });
  });
});
