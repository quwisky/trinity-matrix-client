import { type Signal } from '@angular/core';
import { type TrnEmojiIndex } from '@trinity/components/controls';
import {
  slashCommandsFor,
  type Mention,
  type SlashCommandContext,
} from '@trinity/util/matrix';
import { EmojiAutocomplete } from './emoji-autocomplete';
import {
  MentionAutocomplete,
  type MentionMember,
} from './mention-autocomplete';
import { SlashAutocomplete } from './slash-autocomplete';
import { type ComposerField } from './composer-field';

/** What the three menus need from the field they are anchored to. */
export interface ComposerAutocompletePorts {
  /** The text field the menus read their triggers from and splice into. */
  readonly field: () => ComposerField;
  /** Insert a bare character at the cursor (the emoji fallback path). */
  readonly insertAtCursor: (text: string) => void;
  /**
   * Which leading slash commands are READ on the way out.
   *
   * A port because it is a fact about the composer's MODE: ordinary Conversation and
   * exact-thread sends read every command, a reply only the text art, and an edit and an
   * attachment caption none. Offering a command that is not read completes text that then
   * sends literally.
   */
  readonly commandContext: Signal<SlashCommandContext>;
}

/**
 * The composer's three autocomplete menus, as one thing.
 *
 * Each engine owns its trigger detection, suggestions, highlighted index and the caret splice an
 * acceptance resolves to. This layer owns the caret handover, the shared accept/move plumbing
 * and the ORDER: which menu gets Enter, which rung of the Escape ladder closes what. That order
 * is what makes the three safe together.
 *
 * The ladder is mention → emoji → slash throughout. A slash only triggers at the start of the
 * message, where neither of the others can be open, so they never compete in practice, but
 * stating an order beats relying on that.
 */
export class ComposerAutocompletes {
  private readonly emoji: EmojiAutocomplete;
  private readonly mention: MentionAutocomplete;
  private readonly slash: SlashAutocomplete;

  /** The `:shortcode` fragment under the caret, or null when the menu is closed. */
  readonly emojiQuery: EmojiAutocomplete['query'];
  /** Ranked emoji suggestions for the current query (from emoji-mart's index). */
  readonly emojiMatches: EmojiAutocomplete['matches'];
  /** The menu is shown only when a query yields at least one match. */
  readonly emojiOpen: Signal<boolean>;
  /** Index of the highlighted suggestion. */
  readonly emojiActiveIndex: EmojiAutocomplete['activeIndex'];
  /** The `@mention` query under the caret, or null when the menu is closed. */
  readonly mentionQuery: MentionAutocomplete['query'];
  /** Members matching the current query (prefix matches first), capped for the menu. */
  readonly mentionMatches: MentionAutocomplete['matches'];
  /** The mention menu shows only when a query yields at least one member. */
  readonly mentionOpen: Signal<boolean>;
  /** Index of the highlighted member suggestion. */
  readonly mentionActiveIndex: MentionAutocomplete['activeIndex'];
  /** Commands matching the `/fragment` at the start of the message. */
  readonly slashMatches: SlashAutocomplete['matches'];
  /** Whether the slash menu is showing. */
  readonly slashOpen: Signal<boolean>;
  /** Index of the highlighted command. */
  readonly slashActiveIndex: SlashAutocomplete['activeIndex'];

  constructor(
    emojiIndex: TrnEmojiIndex,
    members: Signal<readonly MentionMember[]>,
    private readonly ports: ComposerAutocompletePorts,
  ) {
    this.emoji = new EmojiAutocomplete(emojiIndex);
    this.mention = new MentionAutocomplete(members);
    // Only the commands this mode reads: see `commandContext`.
    this.slash = new SlashAutocomplete(() =>
      slashCommandsFor(this.ports.commandContext()),
    );
    this.emojiQuery = this.emoji.query;
    this.emojiMatches = this.emoji.matches;
    this.emojiOpen = this.emoji.open;
    this.emojiActiveIndex = this.emoji.activeIndex;
    this.mentionQuery = this.mention.query;
    this.mentionMatches = this.mention.matches;
    this.mentionOpen = this.mention.open;
    this.mentionActiveIndex = this.mention.activeIndex;
    this.slashMatches = this.slash.matches;
    this.slashOpen = this.slash.open;
    this.slashActiveIndex = this.slash.activeIndex;
  }

  /**
   * Recompute all three menus from the text under the caret.
   *
   * The emoji engine is the only one that can splice here: a fully typed `:shortcode:` is
   * converted inline, which the others have no equivalent of. `convert: false` (an undo that
   * brought the shortcode back) leaves it as text.
   */
  sync(convert = true): void {
    const replacement = this.emoji.sync(this.text(), this.caret());
    if (replacement && convert) {
      this.ports
        .field()
        .replaceRange(replacement.start, replacement.end, replacement.insert);
    }
    this.mention.sync(this.text(), this.caret());
    if (this.ports.field().canStartCommand()) {
      this.slash.sync(this.text(), this.caret());
    } else {
      this.slash.close();
    }
  }

  /**
   * Accept whatever is highlighted in the topmost open menu.
   *
   * Returns whether a menu took the key, so the caller knows not to let Enter send or Tab
   * move focus.
   */
  acceptHighlighted(): boolean {
    if (this.mentionOpen()) {
      this.acceptMention();
      return true;
    }
    if (this.emojiOpen()) {
      this.acceptEmoji();
      return true;
    }
    if (this.slashOpen()) {
      this.acceptSlash();
      return true;
    }
    return false;
  }

  /** Move the highlight in the topmost open menu. Returns whether a menu took the key. */
  moveHighlight(delta: number): boolean {
    if (this.mentionOpen()) {
      this.move(this.mention.move(delta), 'mention');
      return true;
    }
    if (this.emojiOpen()) {
      this.move(this.emoji.move(delta), 'emoji');
      return true;
    }
    if (this.slashOpen()) {
      this.move(this.slash.move(delta), 'slash');
      return true;
    }
    return false;
  }

  /** Close the topmost open menu. Returns whether there was one — the Escape ladder's rung. */
  closeTopmost(): boolean {
    if (this.mentionOpen()) {
      this.mentionQuery.set(null);
      return true;
    }
    if (this.emojiOpen()) {
      this.emojiQuery.set(null);
      return true;
    }
    if (this.slashOpen()) {
      this.slash.close();
      return true;
    }
    return false;
  }

  /** Close every menu, leaving the chosen mentions alone (a blur is not a send). */
  closeAll(): void {
    this.emojiQuery.set(null);
    this.mentionQuery.set(null);
    this.slash.close();
  }

  /** Close every menu AND forget the tracked mentions — they belong to the message just sent. */
  reset(): void {
    this.closeAll();
    this.mention.clearChosen();
  }

  /** Forget the tracked mentions without touching the menus (a room change). */
  clearChosen(): void {
    this.mention.clearChosen();
  }

  /** Accept a suggestion: swap the `:fragment` under the caret for the emoji. */
  acceptEmoji(index = this.emojiActiveIndex()): void {
    const acceptance = this.emoji.accept(this.text(), this.caret(), index);
    if (!acceptance) {
      return;
    }
    if (acceptance.kind === 'replace') {
      const { start, end, insert } = acceptance.replacement;
      this.ports.field().replaceRange(start, end, insert);
    } else {
      // Caret drifted off the fragment: fall back to a plain cursor insert.
      this.ports.insertAtCursor(acceptance.native);
    }
    this.emojiQuery.set(null);
  }

  /** Accept a member: swap the `@query` for `@Name ` and record the mention. */
  acceptMention(index = this.mentionActiveIndex()): void {
    const replacement = this.mention.accept(this.text(), this.caret(), index);
    if (!replacement) {
      return;
    }
    this.ports
      .field()
      .replaceRange(replacement.start, replacement.end, replacement.insert);
    this.mentionQuery.set(null);
  }

  /** Mention a member picked outside the menu: record them and write `@Name ` at the caret. */
  insertMention(member: MentionMember): void {
    const before = this.text()[this.caret() - 1];
    const gap = before && !/\s/.test(before) ? ' ' : '';
    this.ports.insertAtCursor(gap + this.mention.choose(member));
  }

  /** Accept a command: swap the `/fragment` for `/name ` and close the menu. */
  acceptSlash(index = this.slashActiveIndex()): void {
    const replacement = this.slash.accept(this.text(), this.caret(), index);
    if (!replacement) {
      return;
    }
    this.ports
      .field()
      .replaceRange(replacement.start, replacement.end, replacement.insert);
    this.slash.close();
  }

  /** Chosen mentions still present in the text (deleted ones dropped), deduped. */
  activeMentions(): Mention[] {
    return this.mention.active(this.text());
  }

  private text(): string {
    return this.ports.field().text();
  }

  private caret(): number {
    return this.ports.field().selection().start;
  }

  /**
   * Keep the highlighted option in view: `aria-activedescendant` doesn't auto-scroll the
   * listbox, and the result set can overflow the menu's max-height. The id must be the one
   * `ComposerSuggestionsComponent` stamps on the option.
   */
  private move(next: number | null, kind: string): void {
    if (next !== null) {
      queueMicrotask(() =>
        document
          .getElementById(`${kind}-suggestion-${next}`)
          ?.scrollIntoView?.({ block: 'nearest' }),
      );
    }
  }
}
