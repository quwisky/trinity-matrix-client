import type { RoomsTranslate } from './rooms-translator';

/**
 * The "X is typing" sentence for the members currently typing (the caller excludes the local
 * user), or `''` when nobody is. The message names up to three people, then summarises. No
 * trailing ellipsis: the indicator draws animated dots after it.
 */
export function typingNotice(
  names: readonly string[],
  translate: RoomsTranslate,
): string {
  const [first, second, third] = names;
  return names.length
    ? translate('rooms.shared.typing', {
        count: names.length,
        first,
        second,
        third,
      })
    : '';
}
