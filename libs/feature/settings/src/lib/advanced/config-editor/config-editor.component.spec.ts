import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { currentCompletions, startCompletion } from '@codemirror/autocomplete';
import {
  diagnosticCount,
  forceLinting,
  forEachDiagnostic,
} from '@codemirror/lint';
import { EditorView } from '@codemirror/view';
import { TranslocoService } from '@jsverse/transloco';
import {
  APP_CONFIG_ENTRIES,
  choiceSetting,
  type ConfigEntry,
} from '@trinity/platform-native';
import { render } from '@trinity/testing';
import { describe, expect, it, vi } from 'vitest';
import { ConfigEditorComponent } from './config-editor.component';

const ENTRIES: readonly ConfigEntry[] = [
  {
    path: 'theme.palette',
    key: 'trinity.palette',
    description: 'The accent colour the whole app is themed from.',
    type: 'string',
    choices: ['trinity', 'amethyst'],
    read: () => 'trinity',
    reset: () => undefined,
    write: () => undefined,
    validate: (value) =>
      value === 'trinity' || value === 'amethyst'
        ? { ok: true, value }
        : { ok: false, problem: 'is not a known palette' },
  },
];

function documentOf(palette: string): string {
  return JSON.stringify(
    { version: 1, settings: { theme: { palette } } },
    null,
    2,
  );
}

/** Mount the editor and hand back the `EditorView` it built, found through its own DOM. */
async function open(value: string) {
  const edits: string[] = [];
  const rendered = await render(ConfigEditorComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      { provide: APP_CONFIG_ENTRIES, multi: true, useValue: ENTRIES },
    ],
    inputs: { value },
    on: { edited: (text: string) => edits.push(text) },
  });
  // `afterNextRender` is what creates the editor, and it runs on a real application tick
  // rather than on a fixture's own change detection.
  TestBed.inject(ApplicationRef).tick();
  const host = rendered.container.querySelector(
    '[data-testid=advanced-config-editor-host]',
  ) as HTMLElement;
  const view = EditorView.findFromDOM(host);
  return { ...rendered, edits, view };
}

describe('ConfigEditorComponent', () => {
  it('shows the document it is given', async () => {
    const doc = documentOf('trinity');
    const { view } = await open(doc);

    expect(view?.state.doc.toString()).toBe(doc);
  });

  it('names itself for the harness and for a screen reader', async () => {
    const { container } = await open(documentOf('trinity'));
    const content = container.querySelector(
      '[data-testid=advanced-config-editor]',
    );

    expect(content?.getAttribute('aria-label')).toBe('Settings JSON');
  });

  it("mounts its semantic paint through CodeMirror's theme adapter", async () => {
    const { view } = await open(documentOf('trinity'));
    const runtimeTheme = [...document.head.querySelectorAll('style')].find(
      (style) => style.textContent?.includes('var(--trinity-chat)'),
    );

    expect(runtimeTheme?.textContent).toContain('var(--trinity-accent)');
    expect(runtimeTheme?.textContent).toContain('var(--trinity-syntax-string)');
    expect(view?.dom.className).toMatch(/cm-editor.*ͼ/u);
  });

  it('reports what the user types', async () => {
    const { view, edits } = await open(documentOf('trinity'));

    view?.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: '{"edited":true}',
      },
    });

    expect(edits).toEqual(['{"edited":true}']);
  });

  it('does not report moving the cursor as an edit', async () => {
    const { view, edits } = await open(documentOf('trinity'));

    view?.dispatch({ selection: { anchor: 3 } });

    expect(view?.state.selection.main.anchor).toBe(3);
    expect(edits).toEqual([]);
  });

  it('marks a value that Apply would refuse', async () => {
    const { view } = await open(documentOf('neon'));

    forceLinting(view as EditorView);

    await vi.waitFor(() =>
      expect(diagnosticCount((view as EditorView).state)).toBe(1),
    );
  });

  it("words a refused value from the settings messages, not the validator's English", async () => {
    const isPalette = (value: string): value is 'trinity' | 'amethyst' =>
      value === 'trinity' || value === 'amethyst';
    TestBed.overrideProvider(APP_CONFIG_ENTRIES, {
      useValue: [
        [
          {
            ...ENTRIES[0],
            ...choiceSetting({
              isValid: isPalette,
              options: ['trinity', 'amethyst'],
              noun: 'a palette',
              set: () => undefined,
            }),
          },
        ],
      ],
    });
    const view = (await open(documentOf('neon'))).view as EditorView;

    forceLinting(view);
    await vi.waitFor(() => expect(diagnosticCount(view.state)).toBe(1));

    const messages: string[] = [];
    forEachDiagnostic(view.state, ({ message }) => messages.push(message));
    expect(messages).toEqual([
      "'neon' is not a value this setting takes (expected one of: trinity, amethyst)",
    ]);
  });

  it('counts the settings of a group beside its completion', async () => {
    // The editor looks every path's description up, so the path is one the messages have.
    TestBed.overrideProvider(APP_CONFIG_ENTRIES, {
      useValue: [[{ ...ENTRIES[0], path: 'appearance.theme' }]],
    });
    const view = (await open('{"settings":{}}')).view as EditorView;

    view.dispatch({ selection: { anchor: view.state.doc.length - 2 } });
    startCompletion(view);
    await vi.waitFor(() =>
      expect(currentCompletions(view.state)).toHaveLength(1),
    );

    expect(currentCompletions(view.state)[0].detail).toBe('1 setting');
  });

  it('drops the mark once the value is one Apply would accept', async () => {
    const opened = await open(documentOf('neon'));
    const view = opened.view as EditorView;
    forceLinting(view);
    await vi.waitFor(() => expect(diagnosticCount(view.state)).toBe(1));

    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: documentOf('amethyst'),
      },
    });
    forceLinting(view);

    await vi.waitFor(() => expect(diagnosticCount(view.state)).toBe(0));
  });

  it('does not report a document that was pushed in from outside as an edit', async () => {
    const doc = documentOf('trinity');
    const { fixture, view, edits } = await open(doc);
    const next = documentOf('amethyst');

    fixture.componentRef.setInput('value', next);
    fixture.detectChanges();

    expect(view?.state.doc.toString()).toBe(next);
    // The section's own text coming back out would mark a box dirty that nobody touched.
    expect(edits).toEqual([]);
  });

  it('describes a setting in the language in use, and in a new one', async () => {
    TestBed.overrideProvider(APP_CONFIG_ENTRIES, {
      useValue: [[{ ...ENTRIES[0], path: 'appearance.theme' }]],
    });
    const { fixture, view } = await open('{"settings":{"appearance":{}}}');
    const editor = view as EditorView;
    const noteAt = async (): Promise<unknown> => {
      editor.dispatch({ selection: { anchor: editor.state.doc.length - 3 } });
      startCompletion(editor);
      await vi.waitFor(() =>
        expect(currentCompletions(editor.state)).toHaveLength(1),
      );
      return currentCompletions(editor.state)[0].info;
    };

    // The entry's own English is the accent-colour sentence; the message wins.
    expect(await noteAt()).toBe(
      'Choose the visual token set independently from light or dark mode.',
    );

    const transloco = TestBed.inject(TranslocoService);
    transloco.setAvailableLangs(['en', 'de']);
    transloco.setTranslation(transloco.getTranslation('en'), 'de');
    transloco.setTranslation(
      {
        config: {
          settings: { appearance: { theme: { description: 'Das Design.' } } },
        },
      },
      'settings/de',
    );
    transloco.setActiveLang('de');
    await fixture.whenStable();
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: '{}' },
    });
    editor.dispatch({
      changes: {
        from: 0,
        to: editor.state.doc.length,
        insert: '{"settings":{"appearance":{}}}',
      },
    });

    expect(await noteAt()).toBe('Das Design.');
  });

  it("words CodeMirror's own labels in the language in use, and in a new one", async () => {
    const { fixture, view } = await open(documentOf('trinity'));
    const editor = view as EditorView;

    expect(editor.state.phrase('Diagnostics')).toBe('Diagnostics');
    expect(editor.state.phrase('Completions')).toBe('Completions');

    const transloco = TestBed.inject(TranslocoService);
    transloco.setAvailableLangs(['en', 'de']);
    transloco.setTranslation(transloco.getTranslation('en'), 'de');
    transloco.setTranslation(
      { advanced: { editor: { diagnostics: 'Diagnose' } } },
      'settings/de',
    );
    transloco.setActiveLang('de');
    await fixture.whenStable();
    TestBed.inject(ApplicationRef).tick();

    expect(editor.state.phrase('Diagnostics')).toBe('Diagnose');
  });

  it('tears the editor down with the component', async () => {
    const { fixture, view } = await open(documentOf('trinity'));
    const destroy = vi.spyOn(view as EditorView, 'destroy');

    fixture.destroy();

    expect(destroy).toHaveBeenCalled();
  });
});

describe('config editor theme', () => {
  it('uses the monospace font token rather than its own font stack', () => {
    const source = readFileSync(
      join(import.meta.dirname, 'config-editor-theme.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/monospace/u);
    expect(
      source.match(/fontFamily: 'var\(--trinity-font-mono\)'/gu),
    ).toHaveLength(2);
  });
});
