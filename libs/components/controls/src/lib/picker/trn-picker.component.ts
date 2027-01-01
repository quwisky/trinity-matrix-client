import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  contentChild,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TrnIconComponent } from '@trinity/components/foundations';
import { commonTranslator } from '@trinity/runtime/i18n';
import { isImeKeydown, matchesQuery } from '@trinity/util/ui';
import { TrnButton } from '../button/trn-button';
import { TrnInput } from '../input/trn-input';
import { TrnEmojiIndex } from './emoji/trn-emoji-index.service';
import { SkinToneMenuComponent } from './skin-tone-menu.component';
import { EmojiTabComponent } from './tabs/emoji-tab.component';
import {
  TrnPickerAddTemplate,
  TrnPickerImageTemplate,
} from './trn-picker-templates';
import type {
  TrnPick,
  TrnPickerImage,
  TrnPickerImageGroup,
  TrnSkinTone,
} from './trn-picker.model';

const HAND_TONES = ['✋', '✋🏻', '✋🏼', '✋🏽', '✋🏾', '✋🏿'];

/**
 * Picks emoji, the host's own images included. It draws no frame and no role: the surface
 * around it does, and names itself. That surface also sees every Escape but the one that
 * closes the tone menu.
 */
@Component({
  selector: 'trn-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    EmojiTabComponent,
    SkinToneMenuComponent,
    TrnButton,
    TrnIconComponent,
    TrnInput,
  ],
  templateUrl: './trn-picker.component.html',
  host: {
    // The tone menu is placed within it.
    class:
      'relative flex min-h-0 flex-col text-[var(--trinity-text-bright)] data-[layout=sheet]:flex-auto data-[layout=panel]:h-[min(27.5rem,calc(100dvh-var(--trinity-title-row-inset,0px)-1rem-var(--trinity-keyboard-shrink,0px)))] data-[layout=panel]:w-[min(22rem,calc(100vw-1rem))] data-[layout=panel]:max-w-full',
    '[attr.id]': 'pickerId()',
    '[attr.data-layout]': 'layout()',
    'data-testid': 'emoji-picker',
    '(keydown.escape)': 'dismiss.emit()',
  },
})
export class TrnPickerComponent<I extends TrnPickerImage, G = unknown> {
  private readonly injector = inject(Injector);
  private readonly index = inject(TrnEmojiIndex);
  private readonly field =
    viewChild.required<ElementRef<HTMLInputElement>>('field');
  private readonly emojiTab = viewChild.required(EmojiTabComponent<I>);

  protected readonly t = commonTranslator();
  protected readonly query = signal('');
  protected readonly isToneMenuOpen = signal(false);
  protected readonly handTones = HAND_TONES;

  /** Host id, for a trigger's `aria-controls`. */
  readonly pickerId = input<string | null>(null);
  /** A card of a fixed size, or the host's whole size with finger-sized cells. */
  readonly layout = input<'panel' | 'sheet'>('panel');
  /** Characters, or `mxc://` addresses of `customEmoji`; the latest first. */
  readonly recent = input<readonly string[]>([]);
  readonly customEmoji = input<TrnPickerImageGroup<I> | null>(null);
  readonly skinTone = model<TrnSkinTone>(0);
  /** Counts the times a kept picker has been shown; a change starts it afresh. */
  readonly shown = input(0);

  readonly picked = output<TrnPick<I, G>>();
  /** Escape with nothing left to close inside. */
  readonly dismiss = output<void>();

  protected readonly imageTemplate = contentChild(TrnPickerImageTemplate);
  protected readonly addTemplate = contentChild(TrnPickerAddTemplate);

  protected readonly toneLabel = computed(
    () =>
      `${this.t('components.picker.skinTone')}: ${this.t(`components.picker.tone.${this.skinTone()}`)}`,
  );

  constructor() {
    effect(() => {
      this.shown();
      untracked(() => this.startAfresh());
    });
  }

  protected onInput(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  protected onFieldKeydown(event: KeyboardEvent): void {
    if (isImeKeydown(event)) {
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      this.emojiTab().pickFirstResult();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.emojiTab().focusGrid();
    }
  }

  protected clearSearch(): void {
    this.query.set('');
    this.focusField();
  }

  protected closeToneMenu(tone: TrnSkinTone | null): void {
    this.isToneMenuOpen.set(false);
    if (tone !== null) {
      this.skinTone.set(tone);
    }
  }

  private startAfresh(): void {
    void this.index.load();
    this.query.set('');
    this.isToneMenuOpen.set(false);
    afterNextRender(
      () => {
        this.emojiTab().reset();
        // On a touch screen focus would open the keyboard over the picker.
        if (matchesQuery('(pointer: fine)')) {
          this.focusField();
        }
      },
      { injector: this.injector },
    );
  }

  private focusField(): void {
    this.field().nativeElement.focus();
  }
}
