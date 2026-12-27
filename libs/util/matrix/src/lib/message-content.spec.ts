import { describe, expect, it } from 'vitest';
import { MatrixEvent, type Room } from 'matrix-js-sdk';
import {
  editMessageContent,
  emoteMessageContent,
  locationMessageContent,
  mediaCaptionFields,
  messagePreview,
  replyMessageContent,
  textMessageContent,
} from './message-content';
import { placeMentions, type Mention } from './mention-text';
import {
  parseSlashAction,
  parseSlashCommand,
  slashArgumentIsLiteral,
  replyTextArt,
  slashCommandContent,
  slashCommandsFor,
} from './slash-commands';
import { renderMarkdown, type RenderedMarkdown } from './markdown-render';

describe('custom emoji in content builders', () => {
  it('an emoji-only message still sends formatted_body', () => {
    const content = textMessageContent(
      ':wave:',
      renderMarkdown(':wave:', new Map([['wave', 'mxc://hs/wave']])),
    );

    expect(content).toMatchObject({
      body: ':wave:',
      format: 'org.matrix.custom.html',
    });
    expect('formatted_body' in content ? content.formatted_body : '').toMatch(
      /^<p><img data-mx-emoticon="" src="mxc:\/\/hs\/wave" alt=":wave:" title=":wave:" height="32"><\/p>/,
    );
  });
});

describe('locationMessageContent', () => {
  it('builds an m.location with a geo URI and MSC3488 fields', () => {
    const content = locationMessageContent(52.51, 13.38, 'Berlin') as Record<
      string,
      unknown
    >;
    expect(content['msgtype']).toBe('m.location');
    expect(content['geo_uri']).toBe('geo:52.51,13.38');
    expect(content['body']).toBe('Berlin');
    expect(content['org.matrix.msc3488.location']).toMatchObject({
      uri: 'geo:52.51,13.38',
    });
  });
});

describe('parseSlashCommand', () => {
  it('parses a known command and its trimmed argument', () => {
    expect(parseSlashCommand('/me waves hello')).toEqual({
      command: 'me',
      arg: 'waves hello',
    });
    expect(parseSlashCommand('/shrug')).toEqual({ command: 'shrug', arg: '' });
  });

  it('is case-insensitive on the command', () => {
    expect(parseSlashCommand('/ME hi')?.command).toBe('me');
  });

  it('returns null for unknown commands and non-commands', () => {
    expect(parseSlashCommand('/method chain')).toBeNull(); // not /me
    expect(parseSlashCommand('/etc/passwd')).toBeNull();
    expect(parseSlashCommand('hello /me')).toBeNull(); // not leading
    expect(parseSlashCommand('/unknown x')).toBeNull();
  });
});

describe('parseSlashAction', () => {
  it('reads a command that acts on the room, with its argument', () => {
    expect(parseSlashAction('/myroomnick  Ada Lovelace ')).toEqual({
      command: 'myroomnick',
      arg: 'Ada Lovelace',
    });
    expect(parseSlashAction('/MyRoomAvatar')).toEqual({
      command: 'myroomavatar',
      arg: '',
    });
  });

  it('leaves the commands that send a message, and ordinary text, alone', () => {
    expect(parseSlashAction('/me waves')).toBeNull();
    expect(parseSlashAction('/myroomnickname Ada')).toBeNull();
    expect(parseSlashAction('see /myroomnick Ada')).toBeNull();
  });

  it('never reads the argument of an action as markdown, wherever it is typed', () => {
    for (const context of ['message', 'reply', 'none'] as const) {
      expect(slashArgumentIsLiteral('/myroomnick Ada_B', context)).toBe(true);
    }
    expect(slashArgumentIsLiteral('/plain x', 'reply')).toBe(false);
  });

  it('builds no message for an action, so its sender must run it first', () => {
    expect(
      slashCommandContent('/myroomnick Ada', () => ({
        formatted: false,
        html: '',
      })),
    ).toBeNull();
  });
});

describe('slashCommandsFor', () => {
  it('reads every command in a message, the text art in a reply, none in an edit', () => {
    const names = (context: Parameters<typeof slashCommandsFor>[0]) =>
      slashCommandsFor(context).map((command) => command.name);

    expect(names('message')).toEqual([
      'me',
      'shrug',
      'tableflip',
      'unflip',
      'lenny',
      'plain',
      'spoiler',
      'myroomnick',
      'myroomavatar',
    ]);
    expect(names('reply')).toEqual([
      'shrug',
      'tableflip',
      'unflip',
      'lenny',
      'myroomnick',
      'myroomavatar',
    ]);
    expect(names('none')).toEqual([]);
  });
});

describe('replyTextArt', () => {
  const html = (text: string) => replyTextArt(text, renderMarkdown)?.md.html;

  it('appends the art to a formatted message, on its last line and literal', () => {
    const art = replyTextArt('/shrug **oh** well', renderMarkdown);

    expect(art?.text).toBe('**oh** well ¯\\_(ツ)_/¯');
    expect(art?.md.html).toBe('<p><strong>oh</strong> well ¯\\_(ツ)_/¯</p>');
  });

  it('puts the art after a code block the message ends in, never inside it', () => {
    expect(html('/unflip a\n\n    code')).toMatch(
      /<\/pre><p>┬──┬ ノ\( ゜-゜ノ\)<\/p>$/u,
    );
  });

  it('leaves a plain message and the art alone to the reply, which escapes them whole', () => {
    expect(replyTextArt('/lenny', renderMarkdown)).toEqual({
      text: '( ͡° ͜ʖ ͡°)',
      md: { formatted: false, html: '( ͡° ͜ʖ ͡°)' },
    });
    expect(replyTextArt('/shrug oh well', renderMarkdown)?.md.formatted).toBe(
      false,
    );
  });

  it('leaves the other commands and plain text alone', () => {
    expect(replyTextArt('/me waves', renderMarkdown)).toBeNull();
    expect(replyTextArt('/spoiler x', renderMarkdown)).toBeNull();
    expect(replyTextArt('just text', renderMarkdown)).toBeNull();
  });
});

describe('slashCommandContent', () => {
  const plain: RenderedMarkdown = { formatted: false, html: '' };
  const render = () => plain;

  it('builds an m.emote for /me', () => {
    expect(slashCommandContent('/me waves', render)).toMatchObject({
      msgtype: 'm.emote',
      body: 'waves',
    });
  });

  it('carries @-mentions through /me (pill + m.mentions)', () => {
    const html = '<p>waves at @Bob</p>';
    const content = slashCommandContent(
      '/me waves at @Bob',
      () => ({ formatted: false, html }),
      [{ userId: '@bob:hs', display: '@Bob' }],
    ) as Record<string, unknown>;

    expect(content['msgtype']).toBe('m.emote');
    expect(content['formatted_body']).toContain(
      '<a href="https://matrix.to/#/@bob:hs">@Bob</a>',
    );
    expect(content['m.mentions']).toEqual({ user_ids: ['@bob:hs'] });
  });

  it('appends the shrug for /shrug (with and without text)', () => {
    expect(slashCommandContent('/shrug', render)).toMatchObject({
      msgtype: 'm.text',
      body: '¯\\_(ツ)_/¯',
    });
    expect(
      (slashCommandContent('/shrug oh well', render) as { body: string }).body,
    ).toBe('oh well ¯\\_(ツ)_/¯');
  });

  it.each([
    ['tableflip', '(╯°□°）╯︵ ┻━┻'],
    ['unflip', '┬──┬ ノ( ゜-゜ノ)'],
    ['lenny', '( ͡° ͜ʖ ͡°)'],
  ])('appends its art for /%s, as plain text', (command, art) => {
    expect(slashCommandContent(`/${command}`, render)).toEqual({
      msgtype: 'm.text',
      body: art,
      'm.mentions': {},
    });
    expect(slashCommandContent(`/${command} ugh @room`, render)).toEqual({
      msgtype: 'm.text',
      body: `ugh @room ${art}`,
      'm.mentions': { room: true },
    });
  });

  it('sends /plain as plain text (no formatting)', () => {
    expect(slashCommandContent('/plain **not bold**', render)).toEqual({
      msgtype: 'm.text',
      body: '**not bold**',
      // Every user-authored body carries the marker, or the command is a hole through it.
      'm.mentions': {},
    });
  });

  it('keeps line breaks inside a multi-line /spoiler', () => {
    // A spoiler always sets format: html, so it renders under `white-space: normal` and
    // cannot fall back to the plain-text branch that preserves newlines.
    const content = slashCommandContent(
      '/spoiler line one\nline two',
      renderMarkdown,
    ) as { formatted_body: string };

    expect(content.formatted_body).toBe(
      '<span data-mx-spoiler>line one<br>line two</span>',
    );
  });

  it('wraps /spoiler text in a spoiler span', () => {
    const content = slashCommandContent(
      '/spoiler the butler did it',
      render,
    ) as {
      formatted_body: string;
    };
    expect(content.formatted_body).toBe(
      '<span data-mx-spoiler>the butler did it</span>',
    );
  });

  it.each([
    [
      '/shrug sorry @Bob',
      `sorry <a href="https://matrix.to/#/@bob:hs">@Bob</a> ¯\\_(ツ)_/¯`,
    ],
    [
      '/plain **hi** @Bob',
      `**hi** <a href="https://matrix.to/#/@bob:hs">@Bob</a>`,
    ],
    [
      '/spoiler @Bob did it',
      `<span data-mx-spoiler=""><a href="https://matrix.to/#/@bob:hs">@Bob</a> did it</span>`,
    ],
  ])('notifies who is mentioned in %s', (text, html) => {
    expect(
      slashCommandContent(text, renderMarkdown, [
        { userId: '@bob:hs', display: '@Bob' },
      ]),
    ).toMatchObject({
      msgtype: 'm.text',
      formatted_body: html,
      'm.mentions': { user_ids: ['@bob:hs'] },
    });
  });

  it('returns null for a non-command (send it literally)', () => {
    expect(slashCommandContent('just a message', render)).toBeNull();
  });

  it('returns null for an empty-argument command (nothing to send)', () => {
    expect(slashCommandContent('/me', render)).toBeNull();
    expect(slashCommandContent('/spoiler', render)).toBeNull();
  });
});

describe('mediaCaptionFields', () => {
  it('uses the filename as the body when there is no caption', () => {
    expect(mediaCaptionFields('pic.png', '')).toEqual({
      body: 'pic.png',
    });
    // Whitespace-only is treated as no caption.
    expect(mediaCaptionFields('pic.png', '   ')).toEqual({
      body: 'pic.png',
    });
  });

  it('sets body=caption + filename for a plain caption (MSC2530)', () => {
    expect(mediaCaptionFields('pic.png', 'a caption')).toEqual({
      body: 'a caption',
      filename: 'pic.png',
      // A caption REPLACES the filename as the body, so a push rule matches it.
      'm.mentions': {},
    });
  });

  it('trims the caption', () => {
    expect(mediaCaptionFields('pic.png', '  hi  ')).toEqual({
      body: 'hi',
      filename: 'pic.png',
      'm.mentions': {},
    });
  });

  it('adds a formatted_body for a markdown caption', () => {
    const fields = mediaCaptionFields('pic.png', 'a **bold** caption');
    expect(fields['body']).toBe('a **bold** caption');
    expect(fields['filename']).toBe('pic.png');
    expect(fields['format']).toBe('org.matrix.custom.html');
    expect(fields['formatted_body']).toContain('<strong>bold</strong>');
  });

  it('notifies who is mentioned in a caption and shows them as a pill', () => {
    expect(
      mediaCaptionFields('pic.png', '@Bob look at this', [
        { userId: '@bob:hs', display: '@Bob' },
      ]),
    ).toEqual({
      body: '@Bob look at this',
      filename: 'pic.png',
      format: 'org.matrix.custom.html',
      formatted_body: expect.stringContaining(
        '<a href="https://matrix.to/#/@bob:hs">@Bob</a> look at this',
      ),
      'm.mentions': { user_ids: ['@bob:hs'] },
    });
  });

  it('omits format for a caption with no markdown formatting', () => {
    const fields = mediaCaptionFields('pic.png', 'just text');
    expect(fields['format']).toBeUndefined();
    expect(fields['formatted_body']).toBeUndefined();
  });
});

/** A room whose `findEventById` returns the replied-to event, or nothing when omitted. */
function replyRoom(target?: {
  sender: string;
  body: unknown;
  formatted_body?: string;
}): Room {
  return {
    roomId: '!r:hs',
    findEventById: () =>
      target && {
        getSender: () => target.sender,
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEvent: () => null,
        getOriginalContent: () => ({
          body: target.body,
          formatted_body: target.formatted_body,
        }),
      },
  } as unknown as Room;
}

/** Extract `m.mentions.user_ids` from a built content object. */
function mentionIds(content: unknown): string[] {
  const block = (content as Record<string, { user_ids?: string[] }>)[
    'm.mentions'
  ];
  return block?.user_ids ?? [];
}

const ALICE: Mention = { userId: '@alice:hs', display: '@Alice' };

describe('mentions in content builders', () => {
  it('adds m.mentions and a matrix.to pill for a plain-text mention', () => {
    const text = 'hey @Alice';
    const content = textMessageContent(text, renderMarkdown(text), [
      ALICE,
    ]) as Record<string, unknown>;

    expect(content['body']).toBe('hey @Alice'); // plain body keeps the readable @name
    expect(content['format']).toBe('org.matrix.custom.html');
    expect(content['formatted_body']).toContain(
      '<a href="https://matrix.to/#/@alice:hs">@Alice</a>',
    );
    expect(mentionIds(content)).toEqual(['@alice:hs']);
  });

  it('stays plain text with no mention and no markdown', () => {
    const text = 'just text';
    expect(textMessageContent(text, renderMarkdown(text))).toEqual({
      msgtype: 'm.text',
      body: 'just text',
      // Present but EMPTY, deliberately: its presence is what makes the homeserver skip
      // the legacy body-matching push rules. See the m.mentions describe block below.
      'm.mentions': {},
    });
  });

  it("carries an edit's mentions at BOTH levels", () => {
    const text = 'fixed @Alice';
    const content = editMessageContent('$m', text, renderMarkdown(text), [
      ALICE,
    ]) as Record<string, unknown>;

    // The top-level block used to be omitted, on the reasoning that `.m.rule.suppress_edits`
    // would stop an edit re-notifying. Measured against Synapse 1.119, it does not: the
    // legacy body rules fire on the `* …` fallback FIRST, so an edit that merely corrects a
    // typo in a quote re-highlighted everyone the quote named. The nested copy is the
    // effective content; the top-level one is what suppresses the legacy rules.
    expect(mentionIds(content)).toEqual(['@alice:hs']);
    const newContent = content['m.new_content'];
    expect(mentionIds(newContent)).toEqual(['@alice:hs']);
    expect((newContent as Record<string, string>)['formatted_body']).toContain(
      'matrix.to/#/@alice:hs',
    );
  });

  it.each([
    ['@room lunch', '@room lunhc', { room: true }, {}, { room: true }],
    ['@room lunch', 'lunch', {}, { room: true }, { room: true }],
    ['lunch', '@room lunch', { room: true }, {}, {}],
    ['lunch', 'lunhc', { room: true }, {}, { room: true }],
  ])(
    'an edit to %j of %j mentioning %o notifies %o',
    (text, body, original, notified, current) => {
      const content = editMessageContent('$m', text, renderMarkdown(text), [], {
        body,
        'm.mentions': original,
      }) as Record<string, unknown>;

      expect(content['m.mentions']).toEqual(notified);
      expect(content['m.new_content']).toHaveProperty(['m.mentions'], current);
    },
  );

  it('keeps whom a message mentions without a pill, and drops a removed pill', () => {
    const pill = (href: string, name: string) =>
      `<a href="${href}">${name}</a>`;
    const content = editMessageContent('$m', 'hi', renderMarkdown('hi'), [], {
      body: '> <@author:hs> hey\n\nhi @Alice @Bob',
      formatted_body:
        `<mx-reply>${pill('https://matrix.to/#/@author:hs', '@author:hs')}</mx-reply>` +
        `hi ${pill('https://matrix.to/#/@alice:hs', '@Alice')} ` +
        pill('https://matrix.to/#/%40bob%3Ahs', '@Bob'),
      'm.mentions': { user_ids: ['@author:hs', '@alice:hs', '@bob:hs'] },
    }) as Record<string, unknown>;

    expect(content['m.mentions']).toEqual({});
    expect(mentionIds(content['m.new_content'])).toEqual(['@author:hs']);
  });

  it('notifies only the members an edit adds', () => {
    const text = 'fixed @Alice and @Bob';
    const content = editMessageContent(
      '$m',
      text,
      renderMarkdown(text),
      [ALICE, { userId: '@bob:hs', display: '@Bob' }],
      { 'm.mentions': { user_ids: ['@alice:hs'] } },
    );

    expect(mentionIds(content)).toEqual(['@bob:hs']);
    expect(mentionIds(content['m.new_content'])).toEqual([
      '@alice:hs',
      '@bob:hs',
    ]);
  });

  it.each([
    ['m.emote', 'm.emote'],
    ['m.notice', 'm.notice'],
    ['m.image', 'm.text'],
    [undefined, 'm.text'],
  ])('an edit of a %s message is sent as %s', (original, sent) => {
    const content = editMessageContent(
      '$m',
      '**waves**',
      renderMarkdown('**waves**'),
      [],
      { msgtype: original },
    );

    expect(content).toMatchObject({
      msgtype: sent,
      body: '* **waves**',
      'm.new_content': {
        msgtype: sent,
        body: '**waves**',
        formatted_body: expect.stringContaining('<strong>waves</strong>'),
      },
    });
  });

  it.each([
    ['<span data-mx-spoiler>the butler did it</span>', 'data-mx-spoiler'],
    [
      '<span data-mx-spoiler="the &quot;ending&quot;">the butler did it</span>',
      'data-mx-spoiler="the &quot;ending&quot;"',
    ],
  ])('an edit of the spoiler %s stays hidden', (html, attribute) => {
    const text = 'the butler did it! <b>*really*</b>';
    const content = editMessageContent('$m', text, renderMarkdown(text), [], {
      msgtype: 'm.text',
      body: 'the butler did it',
      format: 'org.matrix.custom.html',
      formatted_body: html,
    });

    // As `/spoiler` sends it: the text as typed, not read as markdown.
    const hidden = `<span ${attribute}>the butler did it! &lt;b&gt;*really*&lt;/b&gt;</span>`;
    expect(content).toMatchObject({
      format: 'org.matrix.custom.html',
      formatted_body: `* ${hidden}`,
      'm.new_content': {
        body: text,
        format: 'org.matrix.custom.html',
        formatted_body: hidden,
      },
    });
  });

  it.each([
    ['a trailing newline', '<span data-mx-spoiler="why">x</span>\n'],
    ['a paragraph around it', '<p><span data-mx-spoiler="why">x</span></p>\n'],
    [
      'the quote of a reply before it',
      '<mx-reply><blockquote>quoted</blockquote></mx-reply><span data-mx-spoiler="why">x</span>',
    ],
    ['a trailing line break', '<span data-mx-spoiler="why">x</span><br>'],
    ['a leading space', ' <span data-mx-spoiler="why">x</span>'],
  ])('an edit of one spoiler with %s keeps its reason', (_shape, html) => {
    const content = editMessageContent('$m', 'y', renderMarkdown('y'), [], {
      msgtype: 'm.text',
      body: 'x',
      formatted_body: html,
    });

    expect(content['m.new_content']).toMatchObject({
      formatted_body: '<span data-mx-spoiler="why">y</span>',
    });
  });

  // Nothing says which part of the retyped text was hidden, so all of it is.
  it.each([
    'the twist: <span data-mx-spoiler="why">she lives</span>',
    '<span data-mx-spoiler>she</span> <span data-mx-spoiler>lives</span>',
    '<p><span data-mx-spoiler>she lives</span></p><p>really</p>',
    '<span data-mx-spoiler="">she lives</span>',
  ])('an edit of %s is hidden whole, under no reason', (html) => {
    const content = editMessageContent(
      '$m',
      'she\ndies',
      renderMarkdown('she\ndies'),
      [],
      { msgtype: 'm.text', body: 'she lives', formatted_body: html },
    );

    const hidden = '<span data-mx-spoiler>she<br>dies</span>';
    expect(content).toMatchObject({
      formatted_body: `* ${hidden}`,
      'm.new_content': { body: 'she\ndies', formatted_body: hidden },
    });
  });

  it('an edit of an edited spoiler stays hidden under its reason', () => {
    const edit = (text: string, original: Record<string, unknown>) =>
      editMessageContent('$m', text, renderMarkdown(text), [], original);
    const first = edit('second', {
      msgtype: 'm.text',
      body: 'first',
      formatted_body: '<span data-mx-spoiler="why">first</span>',
    });

    // A row shows an edited message as its edit's `m.new_content`.
    expect(
      edit('third', first['m.new_content'])['m.new_content'],
    ).toMatchObject({
      formatted_body: '<span data-mx-spoiler="why">third</span>',
    });
  });

  it('an edit of a message with no spoiler is sent as typed', () => {
    const content = editMessageContent('$m', 'new', renderMarkdown('new'), [], {
      msgtype: 'm.text',
      body: 'old',
      format: 'org.matrix.custom.html',
      formatted_body: '<strong>old</strong>',
    });

    expect(content['m.new_content']).toEqual({
      msgtype: 'm.text',
      body: 'new',
      'm.mentions': {},
    });
  });

  it('escapes a hostile user id in a mention-pill href (no attribute breakout)', () => {
    const evil: Mention = {
      userId: '@a"><img src=x onerror=alert(1)>:hs',
      display: '@X',
    };
    const text = 'hi @X';
    const html = (
      textMessageContent(text, renderMarkdown(text), [evil]) as Record<
        string,
        unknown
      >
    )['formatted_body'] as string;

    expect(html).not.toContain('"><img'); // no raw attribute breakout
    expect(html).toContain('&quot;'); // the quote was escaped in the href
  });

  it('escapes a hostile sender id in a reply href', () => {
    const room = replyRoom({ sender: '@a"><img src=x>:hs', body: 'orig' });

    const html = replyMessageContent(
      room,
      '$t',
      'hello',
      renderMarkdown('hello'),
      [],
    ).formatted_body as string;

    expect(html).not.toContain('"><img');
    expect(html).toContain('&quot;');
  });

  it('keeps line breaks in a multi-line reply', () => {
    // A reply always sets format: html, so an unformatted one still renders under
    // `white-space: normal` — the plain-text branch that preserves newlines is not
    // available to it, and a raw \n would arrive as a space.
    const room = replyRoom({ sender: '@bob:hs', body: 'original' });
    const text = 'line one\nline two';

    const html = replyMessageContent(room, '$t', text, renderMarkdown(text), [])
      .formatted_body as string;

    expect(html).toContain('line one<br>line two');
    expect(html).not.toContain('line one\nline two');
  });

  it('a reply pings the replied-to author plus any reply mentions', () => {
    const room = replyRoom({ sender: '@bob:hs', body: 'original' });
    const text = 'thanks @Alice';
    const content = replyMessageContent(
      room,
      '$t',
      text,
      renderMarkdown(text),
      [ALICE],
    );

    expect(mentionIds(content)).toEqual(
      expect.arrayContaining(['@bob:hs', '@alice:hs']),
    );
    expect(content.formatted_body).toContain('matrix.to/#/@alice:hs');
  });

  it('quotes a target the caller fetched when the room no longer holds it', () => {
    const room = replyRoom();
    const target = {
      getSender: () => '@bob:hs',
      isDecryptionFailure: () => false,
      isRedacted: () => false,
      replacingEvent: () => null,
      getOriginalContent: () => ({ body: 'from the server' }),
    } as unknown as MatrixEvent;

    const content = replyMessageContent(
      room,
      '$t',
      'yes',
      renderMarkdown('yes'),
      [],
      target,
    );

    expect(content.body).toBe('> <@bob:hs> from the server\n\nyes');
    expect(mentionIds(content)).toEqual(['@bob:hs']);
  });

  it('pings the author of a target that failed to decrypt without quoting it', () => {
    const room = replyRoom();
    const target = {
      getSender: () => '@bob:hs',
      isRedacted: () => false,
      replacingEvent: () => null,
      getOriginalContent: () => ({ body: '** Unable to decrypt: no key **' }),
      isDecryptionFailure: () => true,
    } as unknown as MatrixEvent;

    const content = replyMessageContent(
      room,
      '$t',
      'yes',
      renderMarkdown('yes'),
      [],
      target,
    );

    expect(content.body).toBe('yes');
    expect(content.formatted_body).not.toContain('<mx-reply>');
    expect(content['m.relates_to']).toEqual({
      'm.in_reply_to': { event_id: '$t' },
    });
    expect(mentionIds(content)).toEqual(['@bob:hs']);
  });

  it('sends a reply to an unknown target without an empty quote', () => {
    const room = replyRoom();
    const text = 'thanks @Alice';

    const content = replyMessageContent(
      room,
      '$t',
      text,
      renderMarkdown(text),
      [ALICE],
    );

    expect(content.body).toBe(text);
    expect(content.formatted_body).not.toContain('<mx-reply>');
    expect(content.formatted_body).toContain('matrix.to/#/@alice:hs');
    expect(content['m.relates_to']).toEqual({
      'm.in_reply_to': { event_id: '$t' },
    });
    expect(mentionIds(content)).toEqual(['@alice:hs']);
  });

  it('pills and lists every mention in a multi-mention message', () => {
    const text = 'hi @Alice and @Bob';
    const content = textMessageContent(text, renderMarkdown(text), [
      ALICE,
      { userId: '@bob:hs', display: '@Bob' },
    ]) as Record<string, unknown>;

    expect(mentionIds(content)).toEqual(['@alice:hs', '@bob:hs']);
    expect(content['formatted_body']).toContain('matrix.to/#/@alice:hs');
    expect(content['formatted_body']).toContain('matrix.to/#/@bob:hs');
  });

  it('pills a shorter name on its own text, not inside a longer one', () => {
    const text = 'hi @Alice and @Al';
    const content = textMessageContent(text, renderMarkdown(text), [
      { userId: '@al:hs', display: '@Al' },
      ALICE,
    ]) as Record<string, unknown>;

    expect(content['formatted_body']).toContain(
      'hi <a href="https://matrix.to/#/@alice:hs">@Alice</a> and <a href="https://matrix.to/#/@al:hs">@Al</a>',
    );
  });

  /** The formatted body `text` sends with `mentions`. */
  const pilled = (text: string, mentions: Mention[]): unknown =>
    (
      textMessageContent(text, renderMarkdown(text), mentions) as Record<
        string,
        unknown
      >
    )['formatted_body'];
  const JO: Mention = { userId: '@jo:hs', display: '@Jo' };
  const JO_SMITH: Mention = { userId: '@jo.smith:hs', display: '@Jo Smith' };

  it('pills a name and a longer name that starts with it, each on its own text', () => {
    expect(pilled('@Jo Smith and @Jo', [JO, JO_SMITH])).toContain(
      '<a href="https://matrix.to/#/@jo.smith:hs">@Jo Smith</a> and <a href="https://matrix.to/#/@jo:hs">@Jo</a>',
    );
  });

  it('never pills a name inside any copy of a longer one', () => {
    const body = pilled('@Jo Smith, @Jo Smith and @Al-Rashid', [
      JO,
      JO_SMITH,
      { userId: '@al:hs', display: '@Al' },
      { userId: '@alr:hs', display: '@Al-Rashid' },
    ]);

    expect(body).not.toContain('@jo:hs');
    expect(body).not.toContain('@al:hs');
    expect(body).toContain(
      '<a href="https://matrix.to/#/@alr:hs">@Al-Rashid</a>',
    );
  });

  it('pills a shorter name written before a longer one, and several in one text node', () => {
    const lee: Mention = { userId: '@lee:hs', display: '@Lee' };
    const annLee: Mention = { userId: '@annlee:hs', display: '@Ann Lee' };

    expect(
      pilled('@Lee then @Ann Lee, @Jo and @Jo Smith', [
        lee,
        annLee,
        JO,
        JO_SMITH,
      ]),
    ).toContain(
      '<a href="https://matrix.to/#/@lee:hs">@Lee</a> then ' +
        '<a href="https://matrix.to/#/@annlee:hs">@Ann Lee</a>, ' +
        '<a href="https://matrix.to/#/@jo:hs">@Jo</a> and ' +
        '<a href="https://matrix.to/#/@jo.smith:hs">@Jo Smith</a>',
    );
  });

  it('places mentions in a long pasted message in time linear in its length', () => {
    const text = '@Jo Smith and @Jo, '.repeat(20_000);
    const started = performance.now();
    const placed = placeMentions(text, [JO, JO_SMITH]);
    const elapsed = performance.now() - started;

    expect(placed).toEqual([
      { mention: JO_SMITH, index: 0, length: 9 },
      { mention: JO, index: 14, length: 3 },
    ]);
    // Generous: the per-claim scan this replaced took seconds at this size.
    expect(elapsed).toBeLessThan(500);
  });

  describe('a name that holds markdown characters', () => {
    const named = (name: string): Mention => ({
      userId: '@mash:hs',
      display: `@${name}`,
    });
    const rendered = (text: string, mention: Mention) =>
      textMessageContent(text, renderMarkdown(text, undefined, [mention]), [
        mention,
      ]) as unknown as Record<string, string>;
    const pill = (html: string) =>
      `<a href="https://matrix.to/#/@mash:hs">${html}</a>`;

    it.each([
      ['M*A*S*H', 'M*A*S*H'],
      ['_bob_', '_bob_'],
      ['~~x~~', '~~x~~'],
      ['`x`', '`x`'],
      ['[x](https://x.test)', '[x](https://x.test)'],
      ['www.x.org', 'www.x.org'],
      ['M*A*S*H\uE221', 'M*A*S*H\uE221'],
      ['[x](https://x.test)\uE221', '[x](https://x.test)\uE221'],
      ['\uE280_x_\uE280\uE27E', '\uE280_x_\uE280\uE27E'],
      ['<b>x</b>&amp;', '&lt;b&gt;x&lt;/b&gt;&amp;amp;'],
    ])('is shown whole in its pill: %s', (name, html) => {
      const content = rendered(`**hi** @${name} *there*`, named(name));
      expect(content['formatted_body']).toBe(
        `<p><strong>hi</strong> ${pill(`@${html}`)} <em>there</em></p>\n`,
      );
      expect(content['body']).toBe(`**hi** @${name} *there*`);
      expect(mentionIds(content)).toEqual(['@mash:hs']);
    });

    it('is found with the backslashes the rich editor writes', () => {
      const mash = named('M*A*S*H');
      const text = 'hi @M\\*A\\*S*H';
      expect(placeMentions(text, [mash])).toEqual([
        { mention: mash, index: 3, length: 10 },
      ]);
      expect(rendered(text, mash)['formatted_body']).toBe(
        `<p>hi ${pill('@M*A*S*H')}</p>\n`,
      );
    });

    it('is shown whole each time it is written, and inside emphasis', () => {
      expect(
        rendered('*@M*A*S*H* and @M*A*S*H', named('M*A*S*H'))['formatted_body'],
      ).toBe(`<p><em>${pill('@M*A*S*H')}</em> and @M*A*S*H</p>\n`);
    });

    it('changes no private-use character of the text around it', () => {
      const text = '\uE221 \uE280\uE22A https://hs.test/\uE221\uE280 @_x_';
      const { html } = renderMarkdown(text, undefined, [named('_x_')]);
      expect(html).toBe(renderMarkdown(text.replace('_x_', '\\_x\\_')).html);
    });

    it('changes nothing in code or in an address', () => {
      const text = '`@a_b_c` https://hs.test/@a_b_c?q=1';
      expect(rendered(text, named('a_b_c'))['formatted_body']).toBe(
        renderMarkdown(text).html,
      );
    });

    it('is shown whole in an edit, a reply and a caption', () => {
      const mash = named('M*A*S*H');
      const text = '@M*A*S*H hi';
      const md = renderMarkdown(text, undefined, [mash]);
      const edit = editMessageContent('$m', text, md, [mash]);
      expect(edit['m.new_content']).toMatchObject({
        formatted_body: `<p>${pill('@M*A*S*H')} hi</p>\n`,
        'm.mentions': { user_ids: ['@mash:hs'] },
      });
      const reply = replyMessageContent(replyRoom(), '$t', text, md, [mash]);
      expect(reply.formatted_body).toContain(`${pill('@M*A*S*H')} hi`);
      expect(
        mediaCaptionFields('a.png', text, [mash])['formatted_body'],
      ).toContain(`${pill('@M*A*S*H')} hi`);
    });
  });

  it('pills a mention inside markdown emphasis', () => {
    expect(pilled('_thanks @Alice_', [ALICE])).toContain(
      '<em>thanks <a href="https://matrix.to/#/@alice:hs">@Alice</a></em>',
    );
  });

  it('pills a mention followed directly by more letters, as CJK writes it', () => {
    expect(
      pilled('@太郎さん', [{ userId: '@taro:hs', display: '@太郎' }]),
    ).toContain('<a href="https://matrix.to/#/@taro:hs">@太郎</a>さん');
  });

  it('leaves a shorter name unpilled when only a longer one is in the text', () => {
    const text = 'hi @Alice';
    const content = textMessageContent(text, renderMarkdown(text), [
      { userId: '@al:hs', display: '@Al' },
      ALICE,
    ]) as Record<string, unknown>;

    expect(content['formatted_body']).toContain(
      'hi <a href="https://matrix.to/#/@alice:hs">@Alice</a>',
    );
  });

  it('HTML-escapes a mention display in the pill', () => {
    const text = 'hi @A&B';
    const content = textMessageContent(text, renderMarkdown(text), [
      { userId: '@ab:hs', display: '@A&B' },
    ]) as Record<string, unknown>;

    // The pill text is escaped (matches the form marked emitted); no raw ampersand.
    expect(content['formatted_body']).toContain(
      '<a href="https://matrix.to/#/@ab:hs">@A&amp;B</a>',
    );
  });

  it.each([
    ['an apostrophe', "@O'Brien", '@ob:hs'],
    ['a quote', '@say "hi"', '@sh:hs'],
    ['a less-than', '@a<b', '@ab:hs'],
  ])('pills a display name containing %s', (_label, display, userId) => {
    // The pill is placed by finding the display in the sanitized HTML, so the needle has
    // to be escaped the way the SANITIZER writes text — not the way escapeHtml does.
    // DOMPurify re-serializes `&#39;`/`&quot;` back to raw characters, so matching on the
    // fully-escaped form silently found nothing and the mention rendered as inert text.
    const text = `hi ${display}`;
    const content = textMessageContent(text, renderMarkdown(text), [
      { userId, display },
    ]) as Record<string, unknown>;

    expect(content['formatted_body']).toContain(
      `<a href="https://matrix.to/#/${userId}">`,
    );
    expect(content['m.mentions']).toEqual({ user_ids: [userId] });
  });

  it('never sends an empty formatted_body, even with a mention', () => {
    // A mention takes the rich branch regardless of `formatted`, so input that sanitizes
    // away to nothing would have produced `formatted_body: ''` — and every client prefers
    // formatted_body over body, rendering a blank message.
    const content = textMessageContent(
      '<!-- x -->',
      renderMarkdown('<!-- x -->'),
      [{ userId: '@a:hs', display: '@A' }],
    ) as Record<string, unknown>;

    expect(content['formatted_body']).toBeUndefined();
    expect(content['format']).toBeUndefined();
    expect(content['body']).toBe('<!-- x -->');
  });

  it('still notifies the people mentioned when the markup sanitizes away', () => {
    // `m.mentions` is what makes a modern homeserver notify them. Dropping it along with the
    // empty formatted_body means the message arrives and the person named never hears of it.
    const content = textMessageContent(
      '<!-- x -->',
      renderMarkdown('<!-- x -->'),
      [{ userId: '@a:hs', display: '@A' }],
    ) as Record<string, unknown>;

    expect(content['m.mentions']).toEqual({ user_ids: ['@a:hs'] });
  });

  it('still notifies the people mentioned in an emote that sanitizes away', () => {
    const content = emoteMessageContent(
      '<!-- x -->',
      renderMarkdown('<!-- x -->'),
      [{ userId: '@a:hs', display: '@A' }],
    ) as Record<string, unknown>;

    expect(content['m.mentions']).toEqual({ user_ids: ['@a:hs'] });
  });
});

// A fake shaped like the bits messagePreview() reads off a MatrixEvent.
function fakeEvent(o: {
  body?: unknown;
  formatted_body?: string;
  redacted?: boolean;
  decryptFail?: boolean;
  encrypted?: boolean;
  edit?: MatrixEvent;
}): MatrixEvent {
  return {
    getOriginalContent: () => ({
      body: o.body ?? '',
      formatted_body: o.formatted_body,
    }),
    isRedacted: () => o.redacted ?? false,
    isDecryptionFailure: () => o.decryptFail ?? false,
    isEncrypted: () => o.encrypted ?? false,
    isState: () => false,
    replacingEvent: () => o.edit ?? null,
    status: null,
  } as unknown as MatrixEvent;
}

describe('a reply to a message whose body is not text', () => {
  it('quotes it as empty instead of throwing', () => {
    const content = replyMessageContent(
      replyRoom({ sender: '@alice:hs', body: 1 }),
      '$t',
      'nice',
      renderMarkdown('nice'),
    );
    expect(content.body).toBe('> <@alice:hs> \n\nnice');
  });
});

describe('a reply to a spoiler', () => {
  it('quotes its label in place of its text, in the body and the HTML', () => {
    const content = replyMessageContent(
      replyRoom({
        sender: '@alice:hs',
        body: 'who? the butler did it\nsecond line',
        formatted_body:
          'who? <span data-mx-spoiler="the ending">the butler did it</span><br>second line',
      }),
      '$t',
      'nice',
      renderMarkdown('nice'),
    );

    expect(content.body).toBe('> <@alice:hs> who? Spoiler: the ending\n\nnice');
    expect(content.formatted_body).toContain(
      '<br>who? Spoiler: the ending</blockquote></mx-reply>',
    );
    expect(JSON.stringify(content)).not.toContain('butler');
  });
});

describe('messagePreview', () => {
  it('covers a spoiler', () => {
    const event = fakeEvent({
      body: 'who? the butler did it',
      formatted_body: 'who? <span data-mx-spoiler>the butler did it</span>',
    });
    expect(messagePreview(event)).toBe('who? Spoiler');
    expect(messagePreview(event, undefined, () => 'Hidden')).toBe(
      'who? Hidden',
    );
  });

  it('previews a body that is not text as empty instead of throwing', () => {
    expect(messagePreview(fakeEvent({ body: 1 }))).toBe('…');
  });

  // The SDK's setClearData puts the content back when a decrypt outlasts the deletion.
  it('hides the text of a message deleted while it was decrypting', async () => {
    const event = new MatrixEvent({
      type: 'm.room.encrypted',
      event_id: '$event',
      sender: '@alice:hs',
      room_id: '!r:hs',
      content: { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'opaque' },
    });
    let answer: (result: { clearEvent: object }) => void = () => undefined;
    const decrypting = event.attemptDecryption({
      decryptEvent: () => new Promise((resolve) => (answer = resolve)),
    } as unknown as Parameters<MatrixEvent['attemptDecryption']>[0]);
    await Promise.resolve();
    event.makeRedacted(
      new MatrixEvent({ type: 'm.room.redaction', content: {} }),
      {} as Room,
    );
    answer({
      clearEvent: {
        type: 'm.room.message',
        content: { msgtype: 'm.text', body: 'secret' },
      },
    });
    await decrypting;

    expect(event.getContent()['body']).toBe('secret');
    expect(messagePreview(event)).toBe('(message deleted)');
  });

  it('returns the body trimmed and with internal whitespace collapsed', () => {
    expect(messagePreview(fakeEvent({ body: '  hello   world  \n\n' }))).toBe(
      'hello world',
    );
  });

  it('strips a reply fallback quote, keeping only the actual message', () => {
    const event = fakeEvent({
      body: '> <@user:hs> quoted\n\nactual',
    });
    expect(messagePreview(event)).toBe('actual');
  });

  it("returns '(message deleted)' for a redacted event", () => {
    const event = fakeEvent({ body: 'gone now', redacted: true });
    expect(messagePreview(event)).toBe('(message deleted)');
  });

  it("returns '⚠️ Unable to decrypt' for a decryption failure, before checking redaction", () => {
    const event = fakeEvent({ decryptFail: true, redacted: true });
    expect(messagePreview(event)).toBe('⚠️ Unable to decrypt');
  });

  it("returns '…' for an empty or whitespace-only body", () => {
    expect(messagePreview(fakeEvent({ body: '' }))).toBe('…');
    expect(messagePreview(fakeEvent({ body: '   \n  ' }))).toBe('…');
  });

  it('previews an encrypted message as sent, not its edit that arrived in the clear', () => {
    const edit = {
      getSender: () => '@a:hs',
      getType: () => 'm.room.message',
      getRelation: () => ({ rel_type: 'm.replace', event_id: '$e' }),
      getOriginalContent: () => ({ 'm.new_content': { body: 'edited' } }),
      isEncrypted: () => false,
      isRedacted: () => false,
      isState: () => false,
      status: null,
    } as unknown as MatrixEvent;
    const event = Object.assign(
      fakeEvent({ body: 'original', encrypted: true, edit }),
      {
        getId: () => '$e',
        getSender: () => '@a:hs',
        getType: () => 'm.room.message',
        isRelation: () => false,
      },
    );
    expect(messagePreview(event)).toBe('original');
  });
});

/**
 * `m.mentions` is always sent, which is what stops a message notifying people it merely
 * NAMES rather than addresses. Verified against Synapse 1.119: an identical quoted body
 * highlights the named user when the key is absent and is silent when it is present.
 */
describe('m.mentions is always present', () => {
  it('emits an empty block for a message that mentions nobody', () => {
    const text = 'hello';
    const content = textMessageContent(text, renderMarkdown(text)) as Record<
      string,
      unknown
    >;

    // The KEY has to exist. Omitting it when there is nothing to say is what let a quoted
    // display name re-fire `.m.rule.contains_display_name` on the reader's account.
    expect(content).toHaveProperty('m.mentions');
    expect(content['m.mentions']).toEqual({});
  });

  it('marks a room mention the sender actually wrote', () => {
    const text = '@room standup in five';
    const content = textMessageContent(text, renderMarkdown(text)) as Record<
      string,
      unknown
    >;

    // Without this, always sending m.mentions would silently remove @room entirely: the
    // legacy `.m.rule.roomnotif` is the only thing that made a typed @room work before.
    expect(content['m.mentions']).toEqual({ room: true });
  });

  it('does NOT mark a room mention that is only being quoted', () => {
    const text = '> @room heads up\n\nseen it';
    const content = textMessageContent(text, renderMarkdown(text)) as Record<
      string,
      unknown
    >;

    // The whole point: carrying someone else's words must not re-ping everyone.
    expect(content['m.mentions']).toEqual({});
  });

  it('recognises @room however it is punctuated', () => {
    // A whitespace-only boundary was the first attempt and is a trap: sending m.mentions
    // SUPPRESSES the legacy `.m.rule.roomnotif`, so any phrasing the client fails to
    // recognise loses its room ping entirely rather than falling back to the old rule.
    // These all matched the legacy word-boundary rule and must keep working.
    for (const text of [
      '@room standup in five',
      '@room, standup in five',
      '@room! now',
      'please review @room.',
      '(@room) heads up',
      '**@room** heads up',
      'ping @room',
    ]) {
      const content = textMessageContent(text, renderMarkdown(text)) as Record<
        string,
        unknown
      >;
      expect(content['m.mentions'], text).toEqual({ room: true });
    }
  });

  it('marks an edited @room, and an edited quote of one', () => {
    const own = 'heads up @room!';
    expect(
      (
        editMessageContent('$m', own, renderMarkdown(own)) as Record<
          string,
          unknown
        >
      )['m.mentions'],
    ).toEqual({ room: true });

    // And the case the top-level block exists for: an edit whose body quotes an @room.
    const quoted = '> @room heads up\n\nseen it';
    expect(
      (
        editMessageContent('$m', quoted, renderMarkdown(quoted)) as Record<
          string,
          unknown
        >
      )['m.mentions'],
    ).toEqual({});
  });

  it('reads @room as a word, not a substring', () => {
    for (const text of ['mail me @roomservice', 'the @rooms list', 'a@room']) {
      const content = textMessageContent(text, renderMarkdown(text)) as Record<
        string,
        unknown
      >;
      expect(content['m.mentions'], text).toEqual({});
    }
  });

  it('scans a reply’s OWN words, not the message it quotes', () => {
    // `replyMessageContent`'s fallback body starts `> <sender> …`, so scanning the BODY
    // would re-ping the room for anyone replying to a message that contained @room.
    const room = replyRoom({ sender: '@bob:hs', body: '@room everyone look' });
    const text = 'thanks';
    const reply = replyMessageContent(
      room,
      '$t',
      text,
      renderMarkdown(text),
    ) as Record<string, unknown>;

    expect(reply['body']).toContain('@room'); // the quoted fallback really does carry it
    expect(reply['m.mentions']).toEqual({ user_ids: ['@bob:hs'] });
  });
});
