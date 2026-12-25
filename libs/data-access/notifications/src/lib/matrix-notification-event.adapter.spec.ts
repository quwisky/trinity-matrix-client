import { TestBed } from '@angular/core/testing';
import { type CommonTranslate, commonTranslator } from '@trinity/runtime/i18n';
import { describe, expect, it } from 'vitest';
import type { MatrixEvent, Room } from 'matrix-js-sdk';
import { normalizeNotificationEvent } from './matrix-notification-event.adapter';

const translate: CommonTranslate = (key, params) =>
  TestBed.runInInjectionContext(commonTranslator)(key, params);

const room = { roomId: '!r:hs', name: 'Alice' } as unknown as Room;

function ringEvent(notificationType: string): MatrixEvent {
  const content = { notification_type: notificationType };
  return {
    getSender: () => '@alice:hs',
    sender: { name: 'Alice' },
    getId: () => '$ring',
    getType: () => 'org.matrix.msc4075.rtc.notification',
    getOriginalContent: () => content,
    isRedacted: () => false,
    replacingEvent: () => null,
    isEncrypted: () => true,
  } as unknown as MatrixEvent;
}

describe('normalizeNotificationEvent for a call event', () => {
  it('reads a ring as an incoming call', () => {
    expect(
      normalizeNotificationEvent('a', ringEvent('ring'), room, true, translate),
    ).toMatchObject({ body: 'Incoming call', kind: 'message' });
  });

  it('reads a plain call notification as a started call', () => {
    expect(
      normalizeNotificationEvent(
        'a',
        ringEvent('notification'),
        room,
        true,
        translate,
      ),
    ).toMatchObject({ body: 'Call started', kind: 'message' });
  });

  it('carries whether the room is a direct chat', () => {
    expect(
      normalizeNotificationEvent(
        'a',
        ringEvent('ring'),
        room,
        true,
        translate,
        true,
      ),
    ).toMatchObject({ direct: true });
    expect(
      normalizeNotificationEvent(
        'a',
        ringEvent('ring'),
        room,
        true,
        translate,
        false,
      ),
    ).toMatchObject({ direct: false });
  });
});

describe('normalizeNotificationEvent for a spoiler', () => {
  const messageEvent = (content: unknown) =>
    ({
      getSender: () => '@alice:hs',
      sender: { name: 'Alice' },
      getId: () => '$spoiler',
      getType: () => 'm.room.message',
      getOriginalContent: () => content,
      isRedacted: () => false,
      replacingEvent: () => null,
      isEncrypted: () => true,
    }) as unknown as MatrixEvent;
  const read = (content: unknown) =>
    normalizeNotificationEvent(
      'a',
      messageEvent(content),
      room,
      true,
      translate,
    );

  it('reads it as its label, not its text', () => {
    expect(
      read({
        body: 'who? the butler did it',
        format: 'org.matrix.custom.html',
        formatted_body:
          'who? <span data-mx-spoiler="the ending">the butler did it</span>',
      }),
    ).toMatchObject({ body: 'who? Spoiler: the ending', kind: 'message' });
  });

  it("leaves out another client's quote of one in a reply", () => {
    expect(
      read({
        body: '> <@alice:hs> the butler did it\n\nno way',
        format: 'org.matrix.custom.html',
        formatted_body:
          '<mx-reply><blockquote><a href="https://matrix.to/#/!r:hs/$t">In reply to</a> <a href="https://matrix.to/#/@alice:hs">@alice:hs</a><br>the butler did it</blockquote></mx-reply>no way',
      }),
    ).toMatchObject({ body: 'no way', kind: 'message' });
  });

  it('still reads a message without a text body as unsupported', () => {
    expect(read({ msgtype: 'm.custom' })).toMatchObject({
      body: null,
      kind: 'unsupported',
    });
  });
});
