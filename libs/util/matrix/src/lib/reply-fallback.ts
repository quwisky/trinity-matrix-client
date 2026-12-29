/**
 * A reply whose body quotes the message it answers (`replyMessageContent`). A thread's own
 * fallback reply (`is_falling_back`) carries no quote, so its body is left alone.
 */
export function isRichReply(
  content: Readonly<Record<string, unknown>>,
): boolean {
  const relation: unknown = content['m.relates_to'];
  if (typeof relation !== 'object' || relation === null) return false;
  const { 'm.in_reply_to': inReplyTo, is_falling_back: fallingBack } =
    relation as Record<string, unknown>;
  return (
    typeof inReplyTo === 'object' && inReplyTo !== null && fallingBack !== true
  );
}

/**
 * How a rich-reply fallback opens: `> <@user:server> …`, or `> * <@user:server> …` for an
 * emote. Any other leading `>` is the writer's own text (`>_>`, a quote they typed).
 */
const REPLY_FALLBACK_START = /^> (?:\* )?<@[^>\s:]+:[^>\s]+>/;

/**
 * Strip the rich-reply fallback from a body: the leading `> …` quote lines and
 * the blank line that separates them from the actual reply text. A body that is not
 * text, which only a malformed event carries, reads as empty.
 */
export function stripReplyFallbackText(body: unknown): string {
  if (typeof body !== 'string') {
    return '';
  }
  if (!REPLY_FALLBACK_START.test(body)) {
    return body;
  }
  const lines = body.split('\n');
  let i = 0;
  while (i < lines.length && lines[i].startsWith('>')) {
    i++;
  }
  if (i < lines.length && lines[i].trim() === '') {
    i++;
  }
  return lines.slice(i).join('\n');
}

/** Strip the `<mx-reply>…</mx-reply>` fallback block from formatted (HTML) replies. */
export function stripReplyFallbackHtml(html: string): string {
  return html.replace(/<mx-reply>[\s\S]*?<\/mx-reply>/i, '');
}
