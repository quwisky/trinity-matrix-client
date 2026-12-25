import { MsgType } from 'matrix-js-sdk';
import type { RenderedMarkdown } from './markdown-render';
import { emoteMessageContent, type Mention } from './message-content';
import { mentionsBlock, mentionsRoom } from './mentions-block';
import { escapeHtml, escapeInlineText } from './message-linkify';
import { spoilerHtml } from './spoiler-text';

/** The text-art commands, and the art each appends to its message. */
const TEXT_ART: Readonly<Record<string, string>> = {
  shrug: '¯\\_(ツ)_/¯',
  tableflip: '(╯°□°）╯︵ ┻━┻',
  unflip: '┬──┬ ノ( ゜-゜ノ)',
  lenny: '( ͡° ͜ʖ ͡°)',
};

/** One IRC-style command the composer recognises, and what to tell someone about it. */
export interface SlashCommand {
  /** The word after the slash, lower case. */
  readonly name: string;
  /** Translation key of what it does, in the words a menu would use. */
  readonly descriptionKey: string;
  /** What that message names, such as the art a command appends. */
  readonly descriptionParams?: Readonly<Record<string, string>>;
  /** What follows it, if anything — shown after the name so the shape is visible. */
  readonly argument?: string;
  /**
   * Read in a reply too: text art only appends text, so the reply's rich body can carry it,
   * and an action sends nothing.
   */
  readonly inReplies?: boolean;
  /** Does something in the room instead of sending a message; the composer runs it. */
  readonly action?: boolean;
}

/**
 * Where a leading slash command is read: an ordinary message reads every command, a reply
 * only those that just append text, and an edit or an attachment caption none.
 */
export type SlashCommandContext = 'message' | 'reply' | 'none';

/**
 * The IRC-style commands the composer recognises, with the descriptions any UI should use.
 *
 * Exported as data so {@link parseSlashCommand} (names) and the composer's autocomplete
 * (descriptions) cannot disagree.
 */
export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    name: 'me',
    descriptionKey: 'composer.slash.me',
    argument: '<message>',
  },
  ...Object.entries(TEXT_ART).map(([name, art]) => ({
    name,
    descriptionKey: 'composer.slash.append',
    descriptionParams: { art },
    argument: '[message]',
    inReplies: true,
  })),
  {
    name: 'plain',
    descriptionKey: 'composer.slash.plain',
    argument: '<message>',
  },
  {
    name: 'spoiler',
    descriptionKey: 'composer.slash.spoiler',
    argument: '<message>',
  },
  {
    name: 'myroomnick',
    descriptionKey: 'composer.slash.myroomnick',
    argument: '[name]',
    inReplies: true,
    action: true,
  },
  {
    name: 'myroomavatar',
    descriptionKey: 'composer.slash.myroomavatar',
    inReplies: true,
    action: true,
  },
];

/** The commands read in `context`, in menu order. */
export function slashCommandsFor(
  context: SlashCommandContext,
): readonly SlashCommand[] {
  if (context === 'none') return [];
  return context === 'reply'
    ? SLASH_COMMANDS.filter((command) => command.inReplies)
    : SLASH_COMMANDS;
}

// Escaped because the names are exported: a future `foo.bar` would otherwise act as a
// wildcard in this alternation and widen what the parser accepts.
const SLASH_RE = new RegExp(
  `^/(${SLASH_COMMANDS.map((command) =>
    command.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  ).join('|')})(?:[ \\t]+([\\s\\S]*))?$`,
  'i',
);

/**
 * Parse a leading slash command into its name and trimmed argument, or null when the text
 * isn't one (so `/method`, `/etc/passwd` and unknown commands send literally).
 */
export function parseSlashCommand(
  text: string,
): { command: string; arg: string } | null {
  const match = SLASH_RE.exec(text);
  return match
    ? { command: match[1].toLowerCase(), arg: (match[2] ?? '').trim() }
    : null;
}

/**
 * Parse a leading command that acts on the room instead of sending a message, or null when
 * the text isn't one. {@link slashCommandContent} builds nothing for these: whoever sends must
 * run them first, or the text goes out as typed.
 */
export function parseSlashAction(
  text: string,
): { command: string; arg: string } | null {
  const parsed = parseSlashCommand(text);
  const isAction = SLASH_COMMANDS.some(
    (command) => command.action && command.name === parsed?.command,
  );
  return isAction ? parsed : null;
}

/**
 * Whether `text` is a command read in `context` whose argument is sent as typed rather than
 * read as markdown: `/plain`, `/spoiler` and, outside a reply, the text-art commands. The
 * argument of an action is never markdown, wherever it is typed.
 */
export function slashArgumentIsLiteral(
  text: string,
  context: SlashCommandContext,
): boolean {
  if (parseSlashAction(text)) return true;
  const command = parseSlashCommand(text)?.command;
  return context === 'message' && !!command && command !== 'me';
}

/**
 * A reply's text with a leading text-art command applied, and what to render for it, or null
 * when there is none. A reply is rich whenever its message has formatting, so the art goes into
 * the rendered HTML as escaped text after the message has been rendered: run through markdown
 * itself, the shrug's `\_` and `_` read as emphasis, and inside a code block the message ended
 * in, any escape shows as a backslash.
 */
export function replyTextArt(
  text: string,
  render: (markdown: string) => RenderedMarkdown,
): { text: string; md: RenderedMarkdown } | null {
  const parsed = parseSlashCommand(text);
  const art = parsed && TEXT_ART[parsed.command];
  if (!parsed || !art) {
    return null;
  }
  const full = parsed.arg ? `${parsed.arg} ${art}` : art;
  const md = parsed.arg ? render(parsed.arg) : null;
  if (!md?.formatted) {
    // Plain: the reply escapes the whole text itself. The HTML is for anything that builds
    // rich content from it anyway, as the preview does to show a mention pill.
    return {
      text: full,
      md: { formatted: false, html: escapeInlineText(full) },
    };
  }
  // On the message's last line when that is a paragraph; on a line of its own after a block.
  const html = md.html.trimEnd();
  const tail = escapeHtml(art);
  return {
    text: full,
    md: {
      formatted: true,
      html: html.endsWith('</p>')
        ? `${html.slice(0, -'</p>'.length)} ${tail}</p>`
        : `${html}<p>${tail}</p>`,
    },
  };
}

/** `m.text` spoiler content (`/spoiler`) — an `<span data-mx-spoiler>` formatted body. */
function spoilerMessageContent(text: string) {
  return {
    msgtype: MsgType.Text,
    body: text,
    format: 'org.matrix.custom.html',
    formatted_body: spoilerHtml(text),
    // The body is the sender's own text, so it needs the marker like any other.
    ...mentionsBlock([], mentionsRoom(text)),
  };
}

/**
 * Build the message content for a leading slash command, or null when the text isn't a
 * recognized command. Empty-argument `/me`/`/plain`/`/spoiler` also return null, so the raw
 * text isn't swallowed.
 *
 * `renderHtml` is the markdown renderer for the argument; the spec substitutes it to test
 * command parsing without the whole markdown pipeline. Both callers pass `renderMarkdown`.
 */
export function slashCommandContent(
  text: string,
  renderHtml: (markdown: string) => RenderedMarkdown,
  mentions: Mention[] = [],
): Record<string, unknown> | null {
  const parsed = parseSlashCommand(text);
  if (!parsed) {
    return null;
  }
  const { command, arg } = parsed;
  const art = TEXT_ART[command];
  if (art) {
    // Plain text with no HTML twin: the art's `\_` and `_` must not read as markdown. Like
    // the commands below, it needs the `m.mentions` marker an ordinary message carries.
    return {
      msgtype: MsgType.Text,
      body: arg ? `${arg} ${art}` : art,
      ...mentionsBlock([], mentionsRoom(arg)),
    };
  }
  switch (command) {
    case 'me':
      // `/me` carries @-mentions (pills + `m.mentions`) so `/me waves at @bob` notifies Bob.
      return arg ? emoteMessageContent(arg, renderHtml(arg), mentions) : null;
    // The remaining commands emit a body the sender authored, so they need the same
    // `m.mentions` marker as an ordinary message (else `/plain > @room …` re-pings the room).
    case 'plain':
      return arg
        ? {
            msgtype: MsgType.Text,
            body: arg,
            ...mentionsBlock([], mentionsRoom(arg)),
          }
        : null;
    case 'spoiler':
      return arg ? spoilerMessageContent(arg) : null;
    default:
      return null;
  }
}
