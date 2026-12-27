/** A user mentioned in a composed message (drives `m.mentions` + a matrix.to pill). */
export interface Mention {
  userId: string;
  /** The exact text inserted for the mention (e.g. "@Alice"), matched to place the pill. */
  display: string;
}

/** A mention found in a message's text, `length` characters at `index`. */
export interface PlacedMention {
  mention: Mention;
  index: number;
  length: number;
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;

/**
 * Where `display`, written at `start`, ends: as it is, or with backslashes that keep markdown
 * from reading it. -1 when it is not written there.
 */
function endOfDisplay(text: string, start: number, display: string): number {
  if (text.startsWith(display, start)) return start + display.length;
  let at = start;
  for (const unit of display.split('')) {
    if (text[at] === '\\' && text[at + 1] === unit && PUNCTUATION.test(unit)) {
      at++;
    }
    if (text[at] !== unit) return -1;
    at++;
  }
  return at;
}

/**
 * Every occurrence of the mentions in `text` that a longer mention doesn't cover: each
 * `@Jo Smith` hides the `@Jo` at its start, so `@Jo` counts only on its own. A
 * boundary-character rule can't do this: names contain spaces and hyphens, and CJK writers drop
 * the space after a name.
 */
function findMentions(
  text: string,
  mentions: readonly Mention[],
): PlacedMention[][] {
  // One flag per character, so checking an occurrence costs its length, not the claim count.
  const covered = new Uint8Array(text.length);
  const longestFirst = [...mentions].sort(
    (a, b) => b.display.length - a.display.length,
  );
  return longestFirst.map((mention) => {
    const { display } = mention;
    const first = display.charAt(0);
    const own: PlacedMention[] = [];
    for (
      let index = text.indexOf(first);
      index !== -1;
      index = text.indexOf(first, index + 1)
    ) {
      const end = endOfDisplay(text, index, display);
      if (end !== -1 && !covered.subarray(index, end).includes(1)) {
        own.push({ mention, index, length: end - index });
      }
    }
    for (const { index, length } of own) {
      covered.fill(1, index, index + length);
    }
    return own;
  });
}

/** Each mention's first occurrence of its own in `text`; mentions not found are left out. */
export function placeMentions(
  text: string,
  mentions: readonly Mention[],
): PlacedMention[] {
  return findMentions(text, mentions).flatMap((own) => own.slice(0, 1));
}

/**
 * `text` with `replace` applied to each punctuation character inside a mentioned name. A name's
 * first character stays when it is the `@`, or has a backslash already.
 */
export function replaceNamePunctuation(
  text: string,
  mentions: readonly Mention[],
  replace: (char: string) => string,
): string {
  const found = findMentions(text, mentions)
    .flat()
    .sort((a, b) => a.index - b.index);
  let out = '';
  let copied = 0;
  for (const { mention, index, length } of found) {
    if (index < copied) continue;
    const { display } = mention;
    const kept = display.startsWith('@') || text[index - 1] === '\\' ? 1 : 0;
    out += text.slice(copied, index) + display.slice(0, kept);
    for (const unit of display.slice(kept).split('')) {
      out += PUNCTUATION.test(unit) ? replace(unit) : unit;
    }
    copied = index + length;
  }
  return out + text.slice(copied);
}
