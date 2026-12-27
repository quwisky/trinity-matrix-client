import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EditorState, Selection, type Transaction } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { finalize, take } from 'rxjs';
import { TrnAlertService } from '@trinity/components/overlay';
import { escapeMentionNames, type Mention } from '@trinity/util/matrix';
import { roomsTranslator } from '../../shared/rooms-translator';
import { type ComposerField } from '../composer-field';
import {
  HISTORY_STEP,
  linkAt,
  linkCommand,
  richTextPlugins,
} from './rich-text-commands';
import { RichTextField } from './rich-text-field';
import { parseMarkdown, serializeMarkdown } from './rich-text-markdown';
import { linkHref, SAFE_LINK } from './rich-text-schema';

/** A change the user made in the rich editor. */
export interface RichTextChange {
  /** The whole message as markdown. */
  readonly markdown: string;
  /** An IME composition is still in progress. */
  readonly composing: boolean;
  /** The change was an undo or a redo. */
  readonly history: boolean;
}

/**
 * The composer's rich-text field: a second view of the same markdown the textarea edits. It
 * reads markdown and writes markdown, and writes nothing until the user edits.
 *
 * The host element is the editable box, so the composer styles and labels it like its
 * textarea; the document inside is styled as a rendered message (`msg__text--html`). Mount it
 * only once the markdown engine has loaded.
 */
@Component({
  selector: 'trn-composer-rich-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
  host: {
    role: 'textbox',
    'aria-multiline': 'true',
    '[attr.aria-label]': 'placeholder()',
    '[attr.data-placeholder]': 'placeholder()',
    '[class.composer-rich--empty]': 'empty()',
  },
})
export class ComposerRichEditorComponent {
  private readonly alert = inject(TrnAlertService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = roomsTranslator('composer');
  private readonly plugins = richTextPlugins();
  private readonly view: EditorView;
  /** The markdown the document currently stands for. */
  private written = '';
  private linking = false;

  protected readonly empty = signal(true);

  /** The message as markdown. */
  readonly value = input.required<string>();
  /** Shown while empty, and the field's accessible name, as the textarea's placeholder is. */
  readonly placeholder = input('');
  /** Whether a message is sent as typed rather than read as markdown (`/plain`). */
  readonly literal = input<(message: string) => boolean>(() => false);
  /** The members the message mentions; markdown characters in their names are only text. */
  readonly mentions = input<readonly Mention[]>([]);
  readonly valueChange = output<RichTextChange>();
  /** A key, before the editor acts on it; cancel it to keep it from the editor. */
  readonly key = output<KeyboardEvent>();
  /** A paste, before the editor acts on it; cancel it to keep it from the editor. */
  readonly pasted = output<ClipboardEvent>();

  /** The editor as the composer's text field. */
  readonly field: ComposerField;

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    this.view = new EditorView(
      { mount: host },
      {
        state: this.stateOf(''),
        dispatchTransaction: (tr) => this.apply(tr),
        handleKeyDown: (_view, event) => {
          this.key.emit(event);
          return event.defaultPrevented;
        },
        // Pasted HTML is read into the schema's own nodes and marks, never inserted as HTML.
        handlePaste: (_view, event) => {
          this.pasted.emit(event);
          return event.defaultPrevented;
        },
      },
    );
    this.destroyRef.onDestroy(() => this.view.destroy());
    this.field = new RichTextField(
      this.view,
      inject(Injector),
      () => this.askLink(),
      () => this.linking,
      (markdown) => parseMarkdown(markdown, this.literal()),
    );
    // Text set from outside (a draft, an edit, a send that cleared it) replaces the document.
    effect(() => {
      const value = this.value();
      untracked(() => {
        if (value === this.written) return;
        this.written = this.literal()(value)
          ? value
          : escapeMentionNames(value, this.mentions());
        this.view.updateState(this.stateOf(this.written));
        this.empty.set(value === '');
      });
    });
    // What a command means changes with a reply, an edit or an attachment, and with it how
    // the same document is written.
    effect(() => {
      const literal = this.literal();
      untracked(() => {
        const markdown = serializeMarkdown(
          this.view.state.doc,
          undefined,
          literal,
        );
        if (markdown === this.written) return;
        this.written = markdown;
        this.valueChange.emit({ markdown, composing: false, history: false });
      });
    });
  }

  private stateOf(markdown: string): EditorState {
    const doc = parseMarkdown(markdown, untracked(this.literal));
    return EditorState.create({
      doc,
      selection: Selection.atEnd(doc),
      plugins: this.plugins,
    });
  }

  private apply(tr: Transaction): void {
    const state = this.view.state.apply(tr);
    this.view.updateState(state);
    if (!tr.docChanged) return;
    this.written = serializeMarkdown(state.doc, undefined, this.literal());
    this.empty.set(
      state.doc.childCount === 1 &&
        state.doc.firstChild?.type.name === 'paragraph' &&
        state.doc.textContent === '',
    );
    this.valueChange.emit({
      markdown: this.written,
      composing: this.view.composing,
      history: tr.getMeta(HISTORY_STEP) === true,
    });
  }

  /**
   * Ask for the address the selection links to; an empty answer removes the link. With nothing
   * selected the address becomes the link's text.
   */
  private askLink(): void {
    const { state } = this.view;
    const t = this.translate();
    this.linking = true;
    this.alert
      .prompt$({
        header: t('composer.rich.link.header'),
        inputLabel: t('composer.rich.link.label'),
        placeholder: 'https://',
        value: linkAt(state) ?? '',
        confirmText: t('composer.rich.link.confirm'),
      })
      .pipe(
        take(1),
        finalize(() => (this.linking = false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((answer) => {
        if (answer !== null) {
          const href = linkHref(answer);
          // An address a message may not carry is refused, not turned into a web address.
          const refused = /^(javascript|data|vbscript|file|blob):/i.test(href);
          // Anything without a scheme a message may carry is read as a web address: `example.org`.
          const safe = SAFE_LINK.test(href) ? href : `https://${href}`;
          if (!refused) {
            linkCommand(href ? safe : null)(
              this.view.state,
              this.view.dispatch,
            );
          }
        }
        this.view.focus();
      });
  }
}
