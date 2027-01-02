import { computed, inject, signal, type Signal } from '@angular/core';
import {
  withSkinTone,
  type TrnEmojiIndex,
  type TrnEmojiSuggestion,
  type TrnSkinTone,
} from '@trinity/components/controls';
import { AddToMyEmojiService } from '../shared/add-to-my-emoji.service';
import { type CaretReplacement } from './caret-replacement';

/**
 * A `:shortcode` being typed at the caret: a `:` at a word boundary, then at least two
 * shortcode characters, with no closing colon yet. Any letter counts, as the search also looks at
 * words in the app's language. The leading boundary keeps URLs and times (`http://`, `8:30`)
 * from opening the menu.
 */
const EMOJI_TRIGGER = /(?:^|\s):([\p{L}\p{M}\p{N}_+-]{2,})$/u;
/** A fully typed `:shortcode:` (closing colon present) for inline replacement. */
const EMOJI_COMPLETE = /(?:^|\s):([a-z0-9_+-]+):$/i;

/**
 * What accepting an emoji suggestion resolves to: a splice over the `:fragment` under the
 * caret, or, if the caret has drifted off the fragment, an insert at the cursor.
 */
export type EmojiAcceptance =
  | { readonly kind: 'replace'; readonly replacement: CaretReplacement }
  | { readonly kind: 'insert'; readonly native: string };

/**
 * The composer's `:shortcode` emoji autocomplete.
 *
 * Owns the trigger regexes, the ranked suggestion list, the highlighted index and the caret
 * splice an acceptance resolves to: everything except the textarea. A plain class because
 * every composer instance (room and thread) needs its own.
 */
export class EmojiAutocomplete {
  /** A personal emoji's `:shortcode:` stays text, so the send path can inline its image. */
  private readonly personal = inject(AddToMyEmojiService).emoticons;

  /** The `:shortcode` fragment under the caret, or null when the menu is closed. */
  readonly query = signal<string | null>(null);

  /** Ranked emoji suggestions for the current query, in the chosen skin tone. */
  readonly matches = computed<readonly TrnEmojiSuggestion[]>(() => {
    const q = this.query();
    if (q === null) {
      return [];
    }
    // The facade owns the result limit and defaults it to a menu's worth.
    return this.index.suggest(q).map((suggestion) => ({
      ...suggestion,
      native: this.withTone(suggestion.native),
    }));
  });

  /** The menu is shown only when a query yields at least one match. */
  readonly open = computed(() => this.matches().length > 0);

  /** Index of the highlighted suggestion. */
  readonly activeIndex = signal(0);

  constructor(
    private readonly index: TrnEmojiIndex,
    private readonly tone: Signal<TrnSkinTone>,
  ) {}

  /**
   * Recompute the menu from the text before the caret. A fully typed `:shortcode:` is returned
   * as an inline splice for the caller to apply, with the menu closed; otherwise an in-progress
   * `:fragment` opens (or, with no match, closes) the menu and nothing is spliced.
   */
  sync(text: string, caret: number): CaretReplacement | null {
    const before = text.slice(0, caret);

    const complete = EMOJI_COMPLETE.exec(before);
    if (complete && !this.personal().has(complete[1])) {
      const char = this.nativeForShortcode(complete[1].toLowerCase());
      if (char) {
        this.query.set(null);
        const start = caret - complete[1].length - 2; // ":" + code + ":"
        return { start, end: caret, insert: char };
      }
    }

    const trigger = EMOJI_TRIGGER.exec(before);
    this.query.set(trigger ? trigger[1].toLowerCase() : null);
    return null;
  }

  /**
   * Resolve the suggestion at `index` against the `:fragment` under the caret. Null when there
   * is no such suggestion or it carries no native character.
   */
  accept(text: string, caret: number, index: number): EmojiAcceptance | null {
    const native = this.matches()[index]?.native;
    if (!native) {
      return null;
    }
    const trigger = EMOJI_TRIGGER.exec(text.slice(0, caret));
    if (!trigger) {
      return { kind: 'insert', native };
    }
    const start = caret - trigger[1].length - 1; // ":" + fragment
    return {
      kind: 'replace',
      replacement: { start, end: caret, insert: native },
    };
  }

  /** Move the highlight by `delta`, wrapping. Returns the new index, or null when empty. */
  move(delta: number): number | null {
    const n = this.matches().length;
    if (n === 0) {
      return null;
    }
    const next = (this.activeIndex() + delta + n) % n;
    this.activeIndex.set(next);
    return next;
  }

  /** The emoji for an exact shortcode, or null if it isn't a real one. */
  private nativeForShortcode(code: string): string | null {
    const native = this.index.nativeFor(code);
    return native && this.withTone(native);
  }

  private withTone(native: string): string {
    const entry = this.index.find(native);
    return entry ? withSkinTone(entry, this.tone()) : native;
  }
}
