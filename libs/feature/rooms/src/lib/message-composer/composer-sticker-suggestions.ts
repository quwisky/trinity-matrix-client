import {
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  type Signal,
  untracked,
} from '@angular/core';
import { TrnEmojiIndex } from '@trinity/components/controls';
import { TrnSurfaceService } from '@trinity/components/overlay';
import type { ImagePack, ImagePackImage } from '@trinity/data-access/media';
import { roomsTranslator } from '../shared/rooms-translator';
import { stickerMatches } from './sticker-suggestions/sticker-matches';

export interface ComposerStickerSuggestionPorts {
  readonly text: Signal<string>;
  readonly packs: Signal<readonly ImagePack[]>;
  readonly roomId: Signal<string | null>;
  readonly accountId: Signal<string | null>;
  /** Whether the text is a new message that could go out now, and shows in its field. */
  readonly available: Signal<boolean>;
  readonly pickerOpen: Signal<boolean>;
  readonly focusField: () => void;
  readonly send: (sticker: ImagePackImage) => void;
  /** The sticker went out instead of `text`, so the box can let go of it. */
  readonly done: (text: string) => void;
}

/**
 * The stickers offered in place of a message that is one emoji. They show only while the field
 * or their own list has focus. Construct it in an injection context.
 */
export class ComposerStickerSuggestions {
  private readonly index = inject(TrnEmojiIndex);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly translate = roomsTranslator('composer');
  /** Reset by any change of the text or the conversation. */
  private readonly hidden = linkedSignal({
    source: () => ({
      text: this.ports.text(),
      roomId: this.ports.roomId(),
      accountId: this.ports.accountId(),
    }),
    computation: () => false,
  });

  /** Which of the two holds focus, if any, or the dialog that took it from the list. */
  readonly focused = signal<'field' | 'list' | 'dialog' | null>(null);
  readonly emoji = computed(() => this.ports.text().trim());
  readonly matches = computed(() =>
    this.ports.available() && !this.hidden()
      ? stickerMatches(this.emoji(), this.ports.packs(), this.index)
      : [],
  );
  readonly open = computed(
    () =>
      this.focused() !== null &&
      !this.ports.pickerOpen() &&
      this.matches().length > 0,
  );
  /** What a screen reader hears when they appear. */
  readonly notice = computed(() =>
    this.open()
      ? this.translate()('composer.sticker.suggestions', {
          emoji: this.emoji(),
        })
      : '',
  );

  constructor(private readonly ports: ComposerStickerSuggestionPorts) {
    // Removing a focused sticker would drop focus to <body>.
    effect(() => {
      if (this.matches().length || this.focused() !== 'list') return;
      untracked(() => {
        this.focused.set(null);
        this.ports.focusField();
      });
    });
    // A dialog returns focus as it closes, so by now it went elsewhere.
    effect(() => {
      if (this.focused() === 'dialog' && !this.surfaces.openState()) {
        this.focused.set(null);
      }
    });
  }

  /** A dialog returns focus to the sticker it was opened from, so the list stays for it. */
  onListFocusOut(): void {
    this.focused.set(this.surfaces.openState() ? 'dialog' : null);
  }

  choose(sticker: ImagePackImage): void {
    // A second press can land before the sent one's suggestions are gone.
    if (!this.matches().length) return;
    this.ports.send(sticker);
    this.ports.done(this.emoji());
  }

  /** At once, as the caller may be about to remove the focused sticker. */
  leave(): void {
    this.ports.focusField();
  }

  hide(): void {
    this.hidden.set(true);
    this.ports.focusField();
  }
}
