import {
  ElementRef,
  Injector,
  signal,
  type WritableSignal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { render } from '@trinity/testing';
import { loadMarkdownRenderer } from '@trinity/util/matrix';
import { type ComposerField } from './composer-field';
import { ComposerFormatting } from './composer-formatting';
import { ComposerTextField } from './composer-text-field';
import { ComposerRichEditorComponent } from './rich-text/composer-rich-editor.component';
import { type EditorView } from 'prosemirror-view';

type FieldKind = 'textarea' | 'rich editor';

function textareaField(text: WritableSignal<string>): ComposerField {
  const el = document.createElement('textarea');
  el.value = text();
  document.body.append(el);
  return new ComposerTextField(
    signal(new ElementRef(el)),
    text,
    TestBed.inject(Injector),
  );
}

/** The real rich editor, with `text` standing in for the composer's markdown. */
async function richField(text: WritableSignal<string>): Promise<ComposerField> {
  const { fixture } = await render(ComposerRichEditorComponent, {
    inputs: { value: text() },
    on: {
      valueChange: (change) => {
        text.set(change.markdown);
        fixture.componentRef.setInput('value', change.markdown);
      },
    },
  });
  return fixture.componentInstance.field;
}

/** `text` is the markdown either field stands for; offsets index `field.text()`. */
async function setup(kind: FieldKind, value = '', chord: string | null = null) {
  const text = signal(value);
  const previewing = signal(false);
  const composing = signal(false);
  const context = signal<object>({});
  const typing: boolean[] = [];
  const syncMenus = vi.fn();
  const field =
    kind === 'textarea' ? textareaField(text) : await richField(text);
  const formatting = TestBed.runInInjectionContext(
    () =>
      new ComposerFormatting(
        {
          field: () => field,
          previewing,
          composing,
          editing: signal(false),
          context,
          previewPanel: signal(undefined),
          shortcuts: { resolve: () => (chord ? { id: chord } : null) },
          syncMenus,
          typing: (hasText) => typing.push(hasText),
        },
        TestBed.inject(Injector),
      ),
  );
  TestBed.tick();
  const selected = () => {
    const { start, end } = field.selection();
    return field.text().slice(start, end);
  };
  return {
    field,
    text,
    previewing,
    composing,
    context,
    typing,
    syncMenus,
    formatting,
    selected,
  };
}

const key = (init: KeyboardEventInit) =>
  new KeyboardEvent('keydown', { cancelable: true, ...init });

describe.each<FieldKind>(['textarea', 'rich editor'])(
  'ComposerFormatting on the %s',
  (kind) => {
    beforeAll(() => loadMarkdownRenderer());

    it('formats the selection and does the keystroke bookkeeping', async () => {
      const s = await setup(kind, 'say hello there');
      s.field.select(4, 9);

      s.formatting.onFormat('bold');

      expect(s.text()).toBe('say **hello** there');
      expect(s.syncMenus).toHaveBeenCalledOnce();
      expect(s.typing).toEqual([true]);
    });

    it('applies nothing during an IME composition', async () => {
      const s = await setup(kind, 'abc');
      s.field.select(0, 3);
      s.composing.set(true);

      s.formatting.onFormat('bold');

      expect(s.text()).toBe('abc');
    });

    it('claims a formatting chord', async () => {
      const claimed = await setup(kind, 'abc', 'format.bold');
      claimed.field.select(0, 3);
      const event = key({ key: 'b', ctrlKey: true });
      claimed.formatting.onKeydown(event);
      expect(event.defaultPrevented).toBe(true);
      expect(claimed.text()).toBe('**abc**');
    });

    it('leaves other chords for the page', async () => {
      const other = await setup(kind, 'abc', 'nav.quickSwitcher');
      const passed = key({ key: 'k', ctrlKey: true });
      other.formatting.onKeydown(passed);
      expect(passed.defaultPrevented).toBe(false);
      expect(other.text()).toBe('abc');
    });

    it('leaves Shift+Enter on a plain line to the field', async () => {
      const plain = await setup(kind, 'one');
      plain.field.select(3, 3);
      const passed = key({ key: 'Enter', shiftKey: true });
      plain.formatting.onKeydown(passed);
      expect(passed.defaultPrevented).toBe(false);
      expect(plain.text()).toBe('one');
    });

    it('puts a quote above what is typed, caret at the end, and leaves the preview', async () => {
      const s = await setup(kind, 'reply');
      s.previewing.set(true);

      s.formatting.insertQuote('> quoted\n\n');

      expect(s.text()).toBe('> quoted\n\nreply');
      expect(s.previewing()).toBe(false);
      expect(s.field.selection().end).toBe(s.field.text().length);
    });

    it('applies the menu action to the saved selection, and only while it is current', async () => {
      const s = await setup(kind, 'say hello there');
      s.field.select(4, 9);
      s.formatting.captureSelection();
      s.field.select(0, 0); // focus moved into the menu

      s.formatting.onMenuFormat('bold');
      expect(s.text()).toBe('say **hello** there');

      s.field.replaceRange(0, 3, 'said');
      const changed = s.text();
      s.formatting.onMenuFormat('italic');
      expect(s.text()).toBe(changed);
    });

    it('keeps a selection made before the next render after a menu action', async () => {
      const s = await setup(kind, 'say hello there');
      s.field.select(4, 9);
      s.formatting.captureSelection();

      s.formatting.onMenuFormat('bold');
      expect(s.field.hasFocus()).toBe(true);
      // Select-all lands before change detection has run the deferred restore.
      s.field.select(0, s.field.text().length);
      TestBed.tick();

      expect(s.selected()).toBe(s.field.text());
    });

    it('takes focus back after a menu action when the menu teardown moved it', async () => {
      const s = await setup(kind, 'say hello there');
      const trigger = document.createElement('button');
      document.body.append(trigger);
      s.field.select(4, 9);
      s.formatting.captureSelection();

      s.formatting.onMenuFormat('bold');
      trigger.focus();
      TestBed.tick();

      expect(s.field.hasFocus()).toBe(true);
      expect(s.selected()).toBe('hello');
      trigger.remove();
    });

    it('drops the saved selection and the preview when the context changes', async () => {
      const s = await setup(kind, 'say hello there');
      s.field.select(4, 9);
      s.formatting.captureSelection();
      s.previewing.set(true);

      s.context.set({});
      TestBed.tick();

      expect(s.previewing()).toBe(false);
      s.formatting.onMenuFormat('bold');
      expect(s.text()).toBe('say hello there');
    });

    it('toggles the preview and keeps the selection it left', async () => {
      const s = await setup(kind, 'abc');
      s.field.select(1, 2);

      s.formatting.onTogglePreview();
      expect(s.previewing()).toBe(true);
      s.field.select(0, 0);

      s.formatting.onTogglePreview();
      expect(s.previewing()).toBe(false);
      expect(s.selected()).toBe('b');
    });
  },
);

describe('ComposerFormatting on the textarea', () => {
  it('continues a list on Shift+Enter', async () => {
    const list = await setup('textarea', '- one');
    list.field.select(5, 5);
    const event = key({ key: 'Enter', shiftKey: true });
    list.formatting.onKeydown(event);
    expect(event.defaultPrevented).toBe(true);
    expect(list.text()).toBe('- one\n- ');
  });
});

describe('active formats at the selection', () => {
  beforeAll(() => loadMarkdownRenderer());

  it('the markdown box cannot tell, so it claims none', () => {
    expect(textareaField(signal('**bold**')).activeFormats()).toBeNull();
  });

  it('the rich editor reports the marks at the caret', async () => {
    const field = await richField(signal('plain **bold** *slanted*'));

    field.select(8, 8); // inside "bold"
    expect(field.activeFormats()).toMatchObject({ bold: true, italic: false });
    field.select(2, 2); // inside "plain"
    expect(field.activeFormats()).toMatchObject({ bold: false, italic: false });
    field.select(14, 16); // a range inside "slanted"
    expect(field.activeFormats()).toMatchObject({ bold: false, italic: true });
  });

  it('the rich editor reports a quote the caret is in', async () => {
    const field = await richField(signal('> quoted'));

    expect(field.activeFormats()).toMatchObject({ quote: true, list: false });
  });

  it('the rich editor reports a list the caret is in', async () => {
    const field = await richField(signal('- item'));

    expect(field.activeFormats()).toMatchObject({ quote: false, list: true });
  });

  it('follows a format the user switches on with nothing selected', async () => {
    const field = await richField(signal('text'));

    field.format('bold');
    expect(field.activeFormats()).toMatchObject({ bold: true });
    field.format('bold');
    expect(field.activeFormats()).toMatchObject({ bold: false });
  });

  /** Type at the caret as the keyboard does, with the marks switched on there. */
  const typeAtCaret = (field: ComposerField, text: string): void => {
    const { view } = field as unknown as { view: EditorView };
    view.dispatch(view.state.tr.insertText(text));
  };

  it('switches bold on from the menu at a caret, for what is typed next', async () => {
    const s = await setup('rich editor', 'text');
    s.formatting.captureSelection();

    s.formatting.onMenuFormat('bold');
    TestBed.tick(); // the deferred second restore of the selection
    expect(s.field.activeFormats()).toMatchObject({ bold: true });
    typeAtCaret(s.field, 'x');

    expect(s.text()).toBe('text**x**');
  });

  it('switches bold off from the menu at a caret inside bold text', async () => {
    const s = await setup('rich editor', '**bold**');
    s.formatting.captureSelection();
    expect(s.field.activeFormats()).toMatchObject({ bold: true });

    s.formatting.onMenuFormat('bold');
    TestBed.tick();
    expect(s.field.activeFormats()).toMatchObject({ bold: false });
    typeAtCaret(s.field, ' plain');

    expect(s.text()).toBe('**bold** plain');
  });

  it('keeps a format switched on at a caret when the menu is dismissed', async () => {
    const s = await setup('rich editor', 'text');
    s.field.format('bold');
    s.formatting.captureSelection();

    s.formatting.restoreSelection(); // Escape
    s.formatting.restoreSelection(true); // Cancel
    TestBed.tick();

    expect(s.field.activeFormats()).toMatchObject({ bold: true });
  });

  it('leaves link and task list without a state: neither is a toggle', async () => {
    const formats = (await richField(signal('text'))).activeFormats();

    expect(formats).not.toHaveProperty('link');
    expect(formats).not.toHaveProperty('tasklist');
  });
});
