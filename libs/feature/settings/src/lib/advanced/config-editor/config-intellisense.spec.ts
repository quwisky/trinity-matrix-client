import { CompletionContext } from '@codemirror/autocomplete';
import { json } from '@codemirror/lang-json';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import {
  configJsonSchema,
  planConfigApply,
  rejectedConfigPlan,
  type ConfigApplyPlan,
  type ConfigEntry,
  type ConfigValue,
} from '@trinity/platform-native';
import { describe, expect, it } from 'vitest';
import type { SettingsTranslate } from '../../shared/settings-translator';
import { configDiagnostics } from './config-diagnostics';
import {
  configCompletionSource,
  configHoverInfo,
  translateConfigSchema,
} from './config-intellisense';

/**
 * A registry the shape of the real one — a closed choice, a flag, and a setting whose value is
 * an object or nothing — so the editor is driven by a `ConfigEntry` list exactly as it is in
 * the app, and the schema under test is the one `configJsonSchema` really generates.
 */
const PALETTES = ['trinity', 'amethyst'];

function entry(
  path: string,
  overrides: Partial<ConfigEntry> & Pick<ConfigEntry, 'description' | 'type'>,
): ConfigEntry {
  let held: ConfigValue = null;
  return {
    path,
    key: `trinity.${path}`,
    read: () => held,
    reset: () => undefined,
    write: (value) => {
      held = value;
    },
    validate: (value) => ({ ok: true, value: value as ConfigValue }),
    ...overrides,
  };
}

const ENTRIES: readonly ConfigEntry[] = [
  entry('theme.palette', {
    description: 'The accent colour the whole app is themed from.',
    type: 'string',
    choices: PALETTES,
    read: () => 'trinity',
    validate: (value) =>
      typeof value === 'string' && PALETTES.indexOf(value) >= 0
        ? { ok: true, value }
        : {
            ok: false,
            problem: `'${String(value)}' is not a known palette (expected trinity or amethyst)`,
          },
  }),
  entry('theme.mode', {
    description: 'Whether the app follows your system theme.',
    type: 'string',
    choices: ['system', 'light', 'dark'],
    read: () => 'system',
  }),
  entry('privacy.linkPreviews', {
    description: 'Whether links in messages are expanded into previews.',
    type: 'boolean',
    read: () => true,
    validate: (value) =>
      typeof value === 'boolean'
        ? { ok: true, value }
        : { ok: false, problem: 'is not true or false' },
  }),
  entry('push.gateway', {
    description: 'The push gateway your notifications are routed through.',
    type: ['object', 'null'],
    read: () => null,
  }),
];

const SCHEMA = configJsonSchema(ENTRIES);

/**
 * Stands in for Transloco: the key and its parameters, so a test reads which message was
 * asked for. Like Transloco, a message nobody has comes back as its bare key.
 */
const translate: SettingsTranslate = (key, params) =>
  params ? `${key} ${JSON.stringify(params)}` : key;

const complete = configCompletionSource(SCHEMA, translate);

function stateOf(doc: string): EditorState {
  const state = EditorState.create({ doc, extensions: [json()] });
  // Without a view no background parse finishes the tree the first, time-boxed parse left
  // partial; finish it, and hand it to the state with an empty transaction.
  ensureSyntaxTree(state, state.doc.length, Infinity);
  return state.update({}).state;
}

/** The completion labels offered at `|` in the document, in the order they are offered. */
function labelsAt(docWithCaret: string): readonly string[] {
  const pos = docWithCaret.indexOf('|');
  const state = stateOf(docWithCaret.replace('|', ''));
  const result = complete(new CompletionContext(state, pos, true));
  return result ? result.options.map((option) => option.label) : [];
}

/** What a completion would actually insert. */
function applyAt(docWithCaret: string, label: string): string | undefined {
  const pos = docWithCaret.indexOf('|');
  const state = stateOf(docWithCaret.replace('|', ''));
  const result = complete(new CompletionContext(state, pos, true));
  const option = result?.options.find((candidate) => candidate.label === label);
  return typeof option?.apply === 'string' ? option.apply : undefined;
}

/** The plan `AppConfigService.validateJson` would build for this text. */
function planFor(text: string): ConfigApplyPlan {
  try {
    return planConfigApply(JSON.parse(text) as unknown, ENTRIES);
  } catch {
    return rejectedConfigPlan('This is not valid JSON: unexpected token', {
      messageKey: 'settings.advanced.issue.invalidJson',
      messageParams: { detail: 'unexpected token' },
    });
  }
}

function documentOf(settings: object): string {
  return JSON.stringify(
    { version: 1, exportedAt: '2026-08-09T00:00:00.000Z', settings },
    null,
    2,
  );
}

describe('config completion', () => {
  it('offers the settings a group holds while a key is being typed', () => {
    const labels = labelsAt('{"settings":{"theme":{"pa|":"x"}}}');

    expect(labels).toContain('palette');
    expect(labels).toContain('mode');
    // A different group's settings are not offered here: the path is what scopes the list.
    expect(labels).not.toContain('linkPreviews');
  });

  it('offers settings past the window the first parse covers', () => {
    // The first parse stops at 3000 characters or 20 ms, whichever comes first; a loaded
    // runner hits the time limit inside a short document the way this one hits the length.
    const padding = `"note":"${'x'.repeat(4000)}",`;
    const labels = labelsAt(`{${padding}"settings":{"theme":{"pa|":"x"}}}`);

    expect(labels).toContain('palette');
  });

  it('does not offer a key the object already has', () => {
    const labels = labelsAt('{"settings":{"theme":{"mode":"dark","p|":null}}}');

    expect(labels).toContain('palette');
    expect(labels).not.toContain('mode');
  });

  it('offers the envelope at the top level, not the settings', () => {
    const labels = labelsAt('{"|":1}');

    expect(labels).toEqual(['exportedAt', 'settings', 'version']);
  });

  it('offers exactly the values the setting accepts, inside its quotes', () => {
    // The reason the whole feature exists: 'mauve' vs 'amethyst' is the mistake people make,
    // and the accepted set is declared once, beside the validator that enforces it.
    expect(labelsAt('{"settings":{"theme":{"palette":"am|"}}}')).toEqual(
      PALETTES,
    );
    // Already inside a string, so the completion replaces what is between the quotes and
    // must not bring quotes of its own — `""amethyst""` is the classic version of this bug.
    expect(
      applyAt('{"settings":{"theme":{"palette":"am|"}}}', 'amethyst'),
    ).toBe('amethyst');
  });

  it('brings its own quotes when the value has not been started', () => {
    expect(labelsAt('{"settings":{"theme":{"palette": |}}}')).toEqual(PALETTES);
    expect(applyAt('{"settings":{"theme":{"palette": |}}}', 'amethyst')).toBe(
      '"amethyst"',
    );
  });

  it('offers the JSON literals a setting takes when it is not a closed choice', () => {
    expect(labelsAt('{"settings":{"privacy":{"linkPreviews": |}}}')).toEqual([
      'false',
      'true',
    ]);
    expect(labelsAt('{"settings":{"push":{"gateway": |}}}')).toEqual(['null']);
  });

  it('says how many settings a group holds, as one countable message', () => {
    const state = stateOf('{"settings":{}}');
    const result = complete(new CompletionContext(state, 13, true));

    expect(
      result?.options.find((option) => option.label === 'theme')?.detail,
    ).toBe('settings.advanced.settingCount {"count":2}');
  });

  it('offers a key after an opening brace or a comma', () => {
    expect(labelsAt('{"settings":{"theme":{|}}}')).toContain('palette');
    expect(labelsAt('{"settings":{"theme":{"mode":"dark",|}}}')).toContain(
      'palette',
    );
  });

  it('offers nothing where the document says nothing', () => {
    // Mid-value in free text: guessing here would offer settings for a path nobody is on.
    expect(labelsAt('{"settings":{"theme":{"palette":"trinity"}}}|')).toEqual(
      [],
    );
  });
});

describe('translateConfigSchema', () => {
  const messages: Readonly<Record<string, string>> = {
    'settings.config.settings.description': 'Alle Einstellungen.',
    'settings.config.settings.theme.palette.description': 'Die Akzentfarbe.',
  };
  // Transloco answers with the key when no language has the message.
  const translated = translateConfigSchema(
    SCHEMA,
    (key) => messages[key] ?? key,
  );
  const settings = translated.properties?.['settings'];

  it("puts a description in the user's language", () => {
    expect(settings?.description).toBe('Alle Einstellungen.');
    expect(
      settings?.properties?.['theme'].properties?.['palette'],
    ).toMatchObject({ description: 'Die Akzentfarbe.', enum: PALETTES });
  });

  it('keeps the English of a description with no message', () => {
    expect(
      settings?.properties?.['theme'].properties?.['mode'].description,
    ).toBe('Whether the app follows your system theme.');
    expect(translated.description).toBe(SCHEMA.description);
  });

  it('keeps English until the messages have loaded', () => {
    expect(translateConfigSchema(SCHEMA, () => '')).toEqual(SCHEMA);
  });
});

describe('config hover', () => {
  const doc = documentOf({ theme: { palette: 'trinity' } });

  it('describes the setting under the key, with everything it accepts', () => {
    const state = stateOf(doc);
    const info = configHoverInfo(
      SCHEMA,
      state,
      doc.indexOf('"palette"') + 2,
      translate,
    );

    expect(info?.path).toBe('settings.theme.palette');
    expect(info?.description).toContain('accent colour');
    expect(info?.choices).toEqual(PALETTES);
    expect(info?.type).toBe('string');
  });

  it('describes it under the value too, which is where the question is asked', () => {
    const state = stateOf(doc);
    const info = configHoverInfo(
      SCHEMA,
      state,
      doc.indexOf('"trinity"') + 2,
      translate,
    );

    expect(info?.path).toBe('settings.theme.palette');
    expect(state.sliceDoc(info?.from, info?.to)).toBe('"trinity"');
  });

  it('names both JSON types where a setting has two', () => {
    const gateway = documentOf({ push: { gateway: null } });
    const state = stateOf(gateway);
    const info = configHoverInfo(
      SCHEMA,
      state,
      gateway.indexOf('"gateway"') + 2,
      translate,
    );

    expect(info?.type).toBe(
      'settings.advanced.typeOr {"types":"object","last":"null"}',
    );
  });

  it('says nothing about a path this build does not have', () => {
    const unknown = documentOf({ theme: { fromTheFuture: 'x' } });
    const state = stateOf(unknown);

    expect(
      configHoverInfo(
        SCHEMA,
        state,
        unknown.indexOf('"fromTheFuture"') + 2,
        translate,
      ),
    ).toBeNull();
  });
});

const INVALID_JSON = "This isn't valid JSON here.";

describe('config diagnostics', () => {
  it('underlines the refused value, with the reason the Apply gate gives', () => {
    const doc = documentOf({ theme: { palette: 'mauve' } });
    const state = stateOf(doc);

    const [diagnostic] = configDiagnostics(
      state,
      planFor(doc),
      INVALID_JSON,
      translate,
    );

    expect(diagnostic.severity).toBe('error');
    // The offending *value*, not the whole line and not the key.
    expect(state.sliceDoc(diagnostic.from, diagnostic.to)).toBe('"mauve"');
    // The path is already the range, so the message is only the reason. This validator
    // names no message, so its English is what there is to show.
    expect(diagnostic.message).toBe(
      "'mauve' is not a known palette (expected trinity or amethyst)",
    );
  });

  it('underlines the key of a setting this build does not have, as a warning', () => {
    const doc = documentOf({ theme: { fromTheFuture: 'x' } });
    const state = stateOf(doc);

    const diagnostics = configDiagnostics(
      state,
      planFor(doc),
      INVALID_JSON,
      translate,
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].severity).toBe('warning');
    expect(state.sliceDoc(diagnostics[0].from, diagnostics[0].to)).toBe(
      '"fromTheFuture"',
    );
    expect(diagnostics[0].message).toBe(
      'settings.advanced.issue.unknownSetting {"path":"theme.fromTheFuture"}',
    );
  });

  it('marks where the JSON broke, and does not repeat itself in prose', () => {
    const doc = '{"version": 1, "settings": {"theme": {';
    const state = stateOf(doc);

    const diagnostics = configDiagnostics(
      state,
      planFor(doc),
      INVALID_JSON,
      translate,
    );

    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.every((one) => one.severity === 'error')).toBe(true);
    // The plan's pathless "this is not valid JSON" would land on line 1 and say nothing the
    // underline does not already say.
    expect(
      diagnostics.some((one) => one.message.includes('not valid JSON')),
    ).toBe(false);
  });

  it('puts a problem about the document as a whole on its first line', () => {
    const doc = JSON.stringify({ settings: {} }, null, 2);
    const state = stateOf(doc);

    const [diagnostic] = configDiagnostics(
      state,
      planFor(doc),
      INVALID_JSON,
      translate,
    );

    expect(diagnostic.message).toContain('no version number');
    expect(diagnostic.from).toBe(0);
    expect(diagnostic.to).toBe(state.doc.lineAt(0).to);
  });

  it('finds nothing wrong with a document the Apply gate accepts', () => {
    const doc = documentOf({ theme: { palette: 'amethyst' } });

    expect(
      configDiagnostics(stateOf(doc), planFor(doc), INVALID_JSON, translate),
    ).toEqual([]);
  });
});
