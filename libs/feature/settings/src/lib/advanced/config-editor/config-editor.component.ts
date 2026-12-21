import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import {
  bracketMatching,
  indentOnInput,
  indentUnit,
} from '@codemirror/language';
import { lintKeymap, linter, lintGutter } from '@codemirror/lint';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  EditorView,
  hoverTooltip,
  keymap,
  lineNumbers,
  type Tooltip,
} from '@codemirror/view';
import { AppConfigService, configJsonSchema } from '@trinity/platform-native';
import { settingsTranslator } from '../../shared/settings-translator';
import type { ConfigEditorHost } from '../config-editor-loader';
import { configDiagnostics } from './config-diagnostics';
import {
  configCompletionSource,
  configHoverInfo,
  translateConfigSchema,
  type ConfigHoverInfo,
} from './config-intellisense';
import { TRINITY_CONFIG_EDITOR_THEME_EXTENSIONS } from './config-editor-theme';

/** The exported document is written with two spaces; typing in it should match. */
const INDENT = '  ';

/** How long typing settles before the document is re-checked. */
const LINT_DELAY = 300;

/**
 * The configuration document in a real editor: completion, hover text and live diagnostics,
 * all driven by this app's own settings registry.
 *
 * **Loaded only through `config-editor-loader.ts`'s dynamic import**, which keeps CodeMirror
 * in a chunk of its own: nothing may import this module directly, or every settings page
 * pays for the editor.
 *
 * The model comes from `configJsonSchema(entries)`, generated from the same `ConfigEntry`
 * registry that reads the document and validates and writes an apply. The diagnostics are the
 * plan Apply would build (`validateJson`), placed by the syntax tree, so the editor and the
 * gate are the same check run twice and cannot disagree.
 *
 * The section owns the text: `value` comes in, `edited` goes out, and the editor holds nothing
 * of its own. The update listener therefore compares before emitting: a document pushed in
 * from outside must not come back out as if it had been typed.
 */
@Component({
  selector: 'trn-config-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './config-editor.component.html',
})
export class ConfigEditorComponent implements ConfigEditorHost {
  private readonly config = inject(AppConfigService);
  private readonly host =
    viewChild.required<ElementRef<HTMLElement>>('editorHost');
  private readonly view = signal<EditorView | null>(null);
  private readonly translate = settingsTranslator();
  private readonly phrases = new Compartment();

  /** CodeMirror's own words (lint panel, completion list, announcements) in the UI language. */
  private readonly phraseMap = computed(() => {
    const translate = this.translate();
    const phrases: Record<string, string> = {
      Diagnostics: translate('settings.advanced.editor.diagnostics'),
      'No diagnostics': translate('settings.advanced.editor.noDiagnostics'),
      Completions: translate('settings.advanced.editor.completions'),
      close: translate('settings.advanced.editor.close'),
      'Selection deleted': translate(
        'settings.advanced.editor.selectionDeleted',
      ),
      'Control character': translate(
        'settings.advanced.editor.controlCharacter',
      ),
    };
    // Before the scope loads every message is '': keep CodeMirror's English until then.
    return Object.fromEntries(
      Object.entries(phrases).filter(([, text]) => text),
    );
  });

  /** The settings the registry publishes, as the editor's model of the document. */
  private readonly schema = computed(() =>
    translateConfigSchema(
      configJsonSchema(this.config.entries),
      this.translate(),
    ),
  );

  /** The document to show. */
  readonly value = input.required<string>();

  /** The document as the user has typed it, on every change they make. */
  readonly edited = output<string>();

  constructor() {
    afterNextRender(() => {
      this.view.set(
        new EditorView({
          state: EditorState.create({
            doc: this.value(),
            extensions: this.extensions(),
          }),
          parent: this.host().nativeElement,
        }),
      );
    });

    effect(() => {
      const text = this.value();
      const view = this.view();
      if (!view || view.state.doc.toString() === text) {
        return;
      }
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
      });
    });

    effect(() => {
      const phrases = this.phraseMap();
      this.view()?.dispatch({
        effects: this.phrases.reconfigure(EditorState.phrases.of(phrases)),
      });
    });

    inject(DestroyRef).onDestroy(() => this.view()?.destroy());
  }

  private extensions(): readonly Extension[] {
    return [
      this.phrases.of(EditorState.phrases.of(this.phraseMap())),
      lineNumbers(),
      lintGutter(),
      history(),
      json(),
      indentUnit.of(INDENT),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      ...TRINITY_CONFIG_EDITOR_THEME_EXTENSIONS,
      autocompletion({
        // Read on each request, so the notes follow a language change.
        override: [
          (context) =>
            configCompletionSource(this.schema(), this.translate())(context),
        ],
      }),
      hoverTooltip((view, pos) => this.tooltip(view.state, pos)),
      linter(
        (view) =>
          configDiagnostics(
            view.state,
            this.config.validateJson(view.state.doc.toString()),
            this.translate()('settings.advanced.invalidJson'),
            this.translate(),
          ),
        { delay: LINT_DELAY },
      ),
      keymap.of([
        ...closeBracketsKeymap,
        ...completionKeymap,
        ...historyKeymap,
        ...lintKeymap,
        ...defaultKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) {
          return;
        }
        const text = update.state.doc.toString();
        // A document pushed in from the section arrives here as a change too; emitting it
        // would report the section's own text back as an edit and mark an untouched box dirty.
        if (text !== this.value()) {
          this.edited.emit(text);
        }
      }),
      EditorView.contentAttributes.of(() => ({
        'data-testid': 'advanced-config-editor',
        'aria-label': this.translate()('settings.advanced.json'),
      })),
    ];
  }

  private tooltip(state: EditorState, pos: number): Tooltip | null {
    const info = configHoverInfo(this.schema(), state, pos, this.translate());
    return info
      ? {
          pos: info.from,
          end: info.to,
          above: true,
          create: () => ({
            dom: hoverCard(
              info,
              this.translate()('settings.advanced.accepts', {
                choices: info.choices.join(', '),
              }),
            ),
          }),
        }
      : null;
  }
}

/**
 * The hover card: what this setting is and, for a closed choice, everything it accepts. Built
 * with `textContent` rather than markup, so a description can never be read as HTML.
 */
function hoverCard(info: ConfigHoverInfo, accepts: string): HTMLElement {
  const card = document.createElement('div');
  card.className = 'trn-cm-hover';
  card.setAttribute('data-testid', 'advanced-config-hover');

  const path = document.createElement('div');
  path.className = 'trn-cm-hover__path';
  path.textContent = info.type ? `${info.path} — ${info.type}` : info.path;
  card.appendChild(path);

  const description = document.createElement('div');
  description.className = 'trn-cm-hover__description';
  description.textContent = info.description;
  card.appendChild(description);

  if (info.choices.length > 0) {
    const choices = document.createElement('div');
    choices.className = 'trn-cm-hover__choices';
    choices.textContent = accepts;
    card.appendChild(choices);
  }
  return card;
}
