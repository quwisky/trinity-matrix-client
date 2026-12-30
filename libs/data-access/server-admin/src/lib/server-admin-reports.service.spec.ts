import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminReportsService } from './server-admin-reports.service';
import { ServerAdminRequests } from './server-admin-requests.service';

const ME = '@me:hs';

const RAW_MESSAGE_REPORT = {
  id: 12,
  received_ts: 1_700_000_000_000,
  room_id: '!room:hs',
  event_id: '$event',
  user_id: '@sam:hs',
  reason: 'keeps posting ads',
  score: -100,
  sender: '@deals:hs',
  canonical_alias: '#lounge:hs',
  name: 'Lounge',
};
const MESSAGE_REPORT = {
  id: 12,
  receivedAt: 1_700_000_000_000,
  roomId: '!room:hs',
  eventId: '$event',
  roomName: 'Lounge',
  senderId: '@deals:hs',
  reporterId: '@sam:hs',
  reason: 'keeps posting ads',
};
const RAW_PERSON_REPORT = {
  id: 3,
  received_ts: 1_700_000_000_000,
  target_user_id: '@deals:hs',
  user_id: '@sam:hs',
  reason: '',
};
const PERSON_REPORT = {
  id: 3,
  receivedAt: 1_700_000_000_000,
  userId: '@deals:hs',
  reporterId: '@sam:hs',
  reason: null,
};

function setup(answer: unknown, joinedRooms: string[] | Error = []) {
  const get = vi.fn(() =>
    answer instanceof Error ? throwError(() => answer) : of(answer),
  );
  const send = vi.fn(() => of({}));
  const getJoinedRooms = vi.fn(async () => {
    if (joinedRooms instanceof Error) throw joinedRooms;
    return { joined_rooms: joinedRooms };
  });
  TestBed.configureTestingModule({
    providers: [
      MockProvider(ServerAdminRequests, { get, send } as never),
      MockProvider(MatrixClientService, {
        clientFor: (id: string) =>
          (id === ME ? { getJoinedRooms } : null) as never,
      }),
    ],
  });
  return { reports: TestBed.inject(ServerAdminReportsService), get, send };
}

const contentOf = async (event: unknown) => {
  const { reports } = setup({ ...RAW_MESSAGE_REPORT, event_json: event });
  return (await firstValueFrom(reports.messageReport(ME, 12))).content;
};

describe('ServerAdminReportsService', () => {
  describe('the lists', () => {
    it('reads reported messages newest first, 50 at a time', async () => {
      const { reports, get } = setup({
        event_reports: [RAW_MESSAGE_REPORT],
        next_token: 50,
        total: 51,
      });

      expect(await firstValueFrom(reports.messageReports(ME, null))).toEqual({
        items: [MESSAGE_REPORT],
        next: '50',
      });
      expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v1/event_reports', {
        limit: 50,
        dir: 'b',
      });
    });

    it('reads reported people from a given page on', async () => {
      const { reports, get } = setup({
        user_reports: [RAW_PERSON_REPORT],
        total: 51,
      });

      expect(await firstValueFrom(reports.personReports(ME, '50'))).toEqual({
        items: [PERSON_REPORT],
        next: null,
      });
      expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v1/user_reports', {
        limit: 50,
        dir: 'b',
        from: '50',
      });
    });

    it('takes a room name nobody can see as none', async () => {
      const { reports } = setup({
        event_reports: [{ ...RAW_MESSAGE_REPORT, name: ' \u200b\u3164' }],
      });

      const { items } = await firstValueFrom(reports.messageReports(ME, null));

      expect(items).toEqual([{ ...MESSAGE_REPORT, roomName: null }]);
    });

    it.each([undefined, null, 0, 'now', Number.NaN, 1e20])(
      'knows no date when the server says %s',
      async (received_ts) => {
        const { reports } = setup({
          event_reports: [{ ...RAW_MESSAGE_REPORT, received_ts }],
          user_reports: [{ ...RAW_PERSON_REPORT, received_ts }],
        });

        const messages = await firstValueFrom(reports.messageReports(ME, null));
        const people = await firstValueFrom(reports.personReports(ME, null));

        expect(messages.items).toEqual([
          { ...MESSAGE_REPORT, receivedAt: null },
        ]);
        expect(people.items).toEqual([{ ...PERSON_REPORT, receivedAt: null }]);
      },
    );

    it('leaves out the sender and the room name the server lost', async () => {
      const { reports } = setup({
        event_reports: [{ ...RAW_MESSAGE_REPORT, sender: null, name: null }],
      });

      const { items } = await firstValueFrom(reports.messageReports(ME, null));

      expect(items).toEqual([
        { ...MESSAGE_REPORT, senderId: null, roomName: null },
      ]);
    });
  });

  describe('one report', () => {
    it('reads a reported person', async () => {
      const { reports, get } = setup(RAW_PERSON_REPORT);

      expect(await firstValueFrom(reports.personReport(ME, 3))).toEqual(
        PERSON_REPORT,
      );
      expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v1/user_reports/3');
    });

    it.each([
      ['in the room', ['!room:hs'], true],
      ['not in the room', ['!other:hs'], false],
    ])(
      'asks the server whether the account is %s',
      async (_case, rooms, joined) => {
        const { reports, get } = setup(RAW_MESSAGE_REPORT, rooms);

        expect(await firstValueFrom(reports.messageReport(ME, 12))).toEqual({
          report: MESSAGE_REPORT,
          messageId: '$event',
          content: { kind: 'gone' },
          joined,
        });
        expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v1/event_reports/12');
      },
    );

    it('still reads the report when the rooms could not be asked for', async () => {
      const { reports } = setup(RAW_MESSAGE_REPORT, new Error('x'));

      expect(await firstValueFrom(reports.messageReport(ME, 12))).toMatchObject(
        { report: MESSAGE_REPORT, joined: false },
      );
    });

    it('passes on that the report is gone', async () => {
      const gone = new ServerAdminError('not-found');
      const { reports } = setup(gone);

      await expect(firstValueFrom(reports.messageReport(ME, 12))).rejects.toBe(
        gone,
      );
    });

    it.each([
      [
        'a text',
        {
          type: 'm.room.message',
          content: { msgtype: 'm.text', body: 'Buy now' },
        },
        {
          kind: 'text',
          text: 'Buy now',
          formatted: null,
          isEdit: false,
          outer: null,
        },
      ],
      [
        'an image with a caption',
        {
          type: 'm.room.message',
          content: {
            msgtype: 'm.image',
            filename: 'cat.jpg',
            body: 'My cat',
          },
        },
        {
          kind: 'media',
          name: 'cat.jpg',
          caption: 'My cat',
          formatted: null,
          isEdit: false,
          outer: null,
        },
      ],
      [
        'an image whose body repeats its filename',
        {
          type: 'm.room.message',
          content: {
            msgtype: 'm.image',
            filename: 'cat.jpg',
            body: 'cat.jpg',
          },
        },
        {
          kind: 'media',
          name: 'cat.jpg',
          caption: null,
          formatted: null,
          isEdit: false,
          outer: null,
        },
      ],
      [
        'a file whose filename is not text',
        {
          type: 'm.room.message',
          content: { msgtype: 'm.file', filename: 5, body: 'notes.pdf' },
        },
        {
          kind: 'media',
          name: 'notes.pdf',
          caption: null,
          formatted: null,
          isEdit: false,
          outer: null,
        },
      ],
      [
        'a file named only by its body',
        {
          type: 'm.room.message',
          content: { msgtype: 'm.file', body: 'notes.pdf' },
        },
        {
          kind: 'media',
          name: 'notes.pdf',
          caption: null,
          formatted: null,
          isEdit: false,
          outer: null,
        },
      ],
      [
        'an encrypted message',
        { type: 'm.room.encrypted', content: { ciphertext: 'x' } },
        { kind: 'encrypted' },
      ],
      [
        'a poll',
        { type: 'm.poll.start', content: { 'm.poll': {} } },
        { kind: 'other', eventType: 'm.poll.start' },
      ],
      [
        'a message without readable text',
        { type: 'm.room.message', content: { msgtype: 'm.text', body: 5 } },
        { kind: 'other', eventType: 'm.room.message' },
      ],
      [
        'a deleted message',
        { type: 'm.room.message', content: {} },
        { kind: 'gone' },
      ],
      [
        'a deleted encrypted message',
        { type: 'm.room.encrypted', content: {} },
        { kind: 'gone' },
      ],
      ['a missing event', undefined, { kind: 'gone' }],
    ])('tells what can be shown of %s', async (_case, event, content) => {
      expect(await contentOf(event)).toEqual(content);
    });

    it.each([undefined, 5])(
      'tells what the formatted version says when the body is %s',
      async (body) => {
        const content = {
          msgtype: 'm.text',
          body,
          format: 'org.matrix.custom.html',
          formatted_body: 'Go away',
        };

        expect(await contentOf({ type: 'm.room.message', content })).toEqual({
          kind: 'text',
          text: '',
          formatted: 'Go away',
          isEdit: false,
          outer: null,
        });
      },
    );

    it('shows the whole body of a reply, its quote included', async () => {
      const body = '> <@sam:hs> Go away\n\nHi';
      const content = {
        msgtype: 'm.text',
        body,
        format: 'org.matrix.custom.html',
        formatted_body: 'Hi',
        'm.relates_to': { 'm.in_reply_to': { event_id: '$1' } },
      };

      expect(await contentOf({ type: 'm.room.message', content })).toEqual({
        kind: 'text',
        text: body,
        formatted: 'Hi',
        isEdit: false,
        outer: null,
      });
    });

    it('tells what the formatted version of a caption says', async () => {
      const content = {
        msgtype: 'm.image',
        filename: 'cat.jpg',
        body: 'My cat',
        format: 'org.matrix.custom.html',
        formatted_body: '<b>Go away</b>',
      };

      expect(await contentOf({ type: 'm.room.message', content })).toEqual({
        kind: 'media',
        name: 'cat.jpg',
        caption: 'My cat',
        formatted: 'Go away',
        isEdit: false,
        outer: null,
      });
    });

    describe('that is an edit', () => {
      const OWN_TEXT = {
        msgtype: 'm.text',
        body: '* Hi',
        format: 'org.matrix.custom.html',
        formatted_body: '* <b>Hello</b>',
      };
      const edit = (newContent: unknown, own: object = OWN_TEXT) =>
        contentOf({
          type: 'm.room.message',
          content: {
            ...own,
            'm.new_content': newContent,
            'm.relates_to': { rel_type: 'm.replace', event_id: '$1' },
          },
        });

      it('reads the text it changes the message to', async () => {
        expect(
          await edit({
            msgtype: 'm.text',
            body: 'Buy now',
            format: 'org.matrix.custom.html',
            formatted_body: '<b>Go away</b>',
          }),
        ).toEqual({
          kind: 'text',
          text: 'Buy now',
          formatted: 'Go away',
          isEdit: true,
          outer: '* Hi\n* Hello',
        });
      });

      it('reads the caption it changes the message to', async () => {
        expect(
          await edit({
            msgtype: 'm.image',
            filename: 'cat.jpg',
            body: 'Go away',
          }),
        ).toEqual({
          kind: 'media',
          name: 'cat.jpg',
          caption: 'Go away',
          formatted: null,
          isEdit: true,
          outer: '* Hi\n* Hello',
        });
      });

      it.each([
        ['the same text', { body: 'Buy  now' }],
        ['the same text after a star', { body: '* Buy now' }],
        [
          'the same formatted text after a star',
          {
            body: '* Buy now',
            format: 'org.matrix.custom.html',
            formatted_body: '* <p>Go away</p>',
          },
        ],
        ['no text', { body: ' ' }],
        ['a body that is not text', { body: 5 }],
      ])('says nothing of an own content with %s', async (_case, own) => {
        const newContent = {
          msgtype: 'm.text',
          body: 'Buy now',
          format: 'org.matrix.custom.html',
          formatted_body: 'Go away',
        };

        expect(await edit(newContent, own)).toMatchObject({
          text: 'Buy now',
          formatted: 'Go away',
          outer: null,
        });
      });

      it('tells the own text, once, when only that differs', async () => {
        expect(
          await edit(
            { msgtype: 'm.text', body: 'Buy now' },
            {
              body: '* Go away',
              format: 'org.matrix.custom.html',
              formatted_body: '* Buy now',
            },
          ),
        ).toMatchObject({ text: 'Buy now', outer: '* Go away' });
      });

      it.each([
        undefined,
        null,
        'Go away',
        {},
        { msgtype: 'm.text', body: 5 },
        { msgtype: 'm.text', body: ' ' },
      ])(
        'reads its own text when the new content is %o',
        async (newContent) => {
          expect(await edit(newContent)).toEqual({
            kind: 'text',
            text: '* Hi',
            formatted: '* Hello',
            isEdit: false,
            outer: null,
          });
        },
      );
    });

    describe('names the message to open', () => {
      const messageIdOf = async (event: object) => {
        const { reports } = setup({ ...RAW_MESSAGE_REPORT, event_json: event });
        return (await firstValueFrom(reports.messageReport(ME, 12))).messageId;
      };
      const editOf = (eventId: unknown) => ({
        'm.relates_to': { rel_type: 'm.replace', event_id: eventId },
      });

      it.each(['m.room.message', 'm.room.encrypted'])(
        'by the edited message for an edit of type %s',
        async (type) => {
          expect(await messageIdOf({ type, content: editOf('$edited') })).toBe(
            '$edited',
          );
        },
      );

      it.each<[string, object]>([
        ['the ID of something else', { content: editOf('!room:hs') }],
        ['an ID that is not text', { content: editOf(['$edited']) }],
        ['an ID with a space', { content: editOf('$edited $other') }],
        ['no ID', { content: editOf(undefined) }],
        [
          'a reply',
          {
            content: {
              'm.relates_to': { rel_type: 'm.thread', event_id: '$edited' },
            },
          },
        ],
        ['a state event', { state_key: '', content: editOf('$edited') }],
      ])('by the reported event for %s', async (_case, event) => {
        expect(await messageIdOf({ type: 'm.room.message', ...event })).toBe(
          '$event',
        );
      });
    });

    it.each([undefined, null, { rel_type: 'm.thread', event_id: '$1' }])(
      'does not take a message for an edit when its relation is %o',
      async (relation) => {
        const content = {
          msgtype: 'm.text',
          body: 'Go away',
          'm.new_content': { msgtype: 'm.text', body: 'Hi' },
          'm.relates_to': relation,
        };

        expect(await contentOf({ type: 'm.room.message', content })).toEqual({
          kind: 'text',
          text: 'Go away',
          formatted: null,
          isEdit: false,
          outer: null,
        });
      },
    );
  });

  it.each([
    ['message', '/v1/event_reports/12'],
    ['person', '/v1/user_reports/12'],
  ] as const)('deletes a dismissed %s report', async (kind, path) => {
    const { reports, send } = setup({});

    expect(await firstValueFrom(reports.dismiss(ME, kind, 12))).toBeUndefined();
    expect(send).toHaveBeenCalledExactlyOnceWith(ME, 'DELETE', path);
  });
});
