import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkAll,
  checkConfig,
  checkSourceKeys,
  checkTranslation,
  checkUnusedKeys,
  oldNames,
} from './i18n-contract.mjs';

const en = {
  a: {
    hello: 'Hello {name}',
    n: '{count, plural, one {# item} other {# items}}',
  },
};

describe('translation contract', () => {
  it('accepts a faithful translation', () => {
    expect(checkTranslation(en, { a: { hello: 'Hallo {name}' } })).toEqual([]);
  });

  it('reports an unknown key', () => {
    expect(checkTranslation(en, { a: { bye: 'Tschüss' } })[0]).toMatch(
      /a\.bye.*not in en/,
    );
  });

  it('reports an unknown parameter', () => {
    expect(checkTranslation(en, { a: { hello: 'Hallo {nam}' } })[0]).toMatch(
      /a\.hello.*nam/,
    );
  });

  it('reports unparseable ICU', () => {
    expect(
      checkTranslation(en, { a: { n: '{count, plural, one {# Ding' } })[0],
    ).toMatch(/a\.n/);
  });

  it('allows extra plural categories', () => {
    expect(
      checkTranslation(en, {
        a: { n: '{count, plural, one {#} few {#} many {#} other {#}}' },
      }),
    ).toEqual([]);
  });

  it('accepts an ordinary apostrophe', () => {
    expect(
      checkTranslation(
        { a: { err: "Couldn't load {name}" } },
        { a: { err: "Konnte {name} nicht laden, it's" } },
      ),
    ).toEqual([]);
  });

  it('accepts tag-like text and still checks its parameter', () => {
    const english = { a: { b: '<b>{name}</b>' } };
    expect(checkTranslation(english, { a: { b: '<b>{name}</b>' } })).toEqual(
      [],
    );
    expect(checkTranslation(english, { a: { b: '<b>{nam}</b>' } })[0]).toMatch(
      /a\.b.*nam/,
    );
  });

  it('finds a parameter nested in a plural branch', () => {
    expect(
      checkTranslation(en, {
        a: { n: '{count, plural, one {{who} has #} other {#}}' },
      })[0],
    ).toMatch(/a\.n.*who/);
  });

  it.each([5, true, null, ['x']])('reports %j as not a string', (value) => {
    expect(checkTranslation(en, { a: { hello: value } })[0]).toMatch(
      /a\.hello.*not a string/,
    );
  });

  it('reports a non-string value under an unknown key too', () => {
    expect(checkTranslation(en, { a: { bye: 5 } })[0]).toMatch(/a\.bye/);
  });

  it('reports a malformed English message instead of throwing', () => {
    expect(
      checkTranslation(
        { a: { hello: 'Hi {name' } },
        { a: { hello: 'Hallo' } },
      )[0],
    ).toMatch(/a\.hello.*English/);
  });
});

describe('oldNames', () => {
  it.each([
    'Trinity can’t',
    'Trinityben',
    'Trinity Next',
    'TrinityChat',
    'Trinity-Chat',
  ])('reports a text that says Trinity without Chat: %s', (text) => {
    expect(oldNames([['a.b', text]])).toEqual(['a.b']);
  });

  it.each([
    'Trinity Chat',
    'Trinity Chatben',
    'Trinity Chat Next',
    'Trinity Chat-adatok',
  ])('accepts the new name: %s', (text) => {
    expect(oldNames([['a.b', text]])).toEqual([]);
  });
});

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'i18n-contract-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe('checkAll', () => {
  const english = JSON.stringify(en);

  it('accepts sound catalogs and skips en and en-XA', () => {
    const root = tree({
      'common/en.json': english,
      'common/en-XA.json': '{ not json',
      'common/de.json': JSON.stringify({ a: { hello: 'Hallo {name}' } }),
    });
    expect(checkAll(root)).toEqual([]);
  });

  it.each([
    ['an empty file', ''],
    ['an array', '[]'],
    ['null', 'null'],
    ['a number', '5'],
  ])('reports %s as a problem', (_name, content) => {
    const root = tree({
      'common/en.json': english,
      'common/de.json': content,
    });
    expect(checkAll(root)).toEqual([expect.stringContaining('common/de.json')]);
  });

  it('reports malformed English ICU when English is the only language', () => {
    const root = tree({
      'common/en.json': JSON.stringify({ a: { bad: '{count, plural, one' } }),
    });
    expect(checkAll(root)).toEqual([
      expect.stringMatching(/^common\/en\.json: a\.bad: not valid ICU \(/),
    ]);
  });

  it('prefixes problems with the file', () => {
    const root = tree({
      'common/en.json': english,
      'common/de.json': JSON.stringify({ a: { bye: 'x' } }),
    });
    expect(checkAll(root)[0]).toMatch(/^common\/de\.json: a\.bye/);
  });

  it('reports the old app name in English and in a translation', () => {
    const root = tree({
      'common/en.json': JSON.stringify({ a: { open: 'Open Trinity' } }),
      'common/hu.json': JSON.stringify({ a: { open: 'Trinity megnyitása' } }),
    });
    expect(checkAll(root)).toEqual([
      expect.stringMatching(/^common\/en\.json: a\.open: .*Trinity Chat/),
      expect.stringMatching(/^common\/hu\.json: a\.open: .*Trinity Chat/),
    ]);
  });

  it('reports a scope without en.json instead of crashing', () => {
    const root = tree({ 'auth/de.json': '{}' });
    expect(checkAll(root)).toEqual([expect.stringContaining('auth/en.json')]);
  });
});

describe('checkConfig', () => {
  const config = {
    rootTranslationsPath: 'i18n/common',
    keysManager: { input: ['src'] },
  };

  it('accepts a config whose paths exist', () => {
    const root = tree({ 'i18n/common/en.json': '{}', 'src/a.ts': '' });
    expect(checkConfig(config, root)).toEqual([]);
  });

  it('reports a missing catalog and a missing input directory', () => {
    expect(checkConfig(config, tree({}))).toEqual([
      expect.stringContaining('i18n/common/en.json'),
      expect.stringContaining('src'),
    ]);
  });
});

describe('checkSourceKeys', () => {
  const catalogs = {
    'i18n/common/en.json': '{}',
    'i18n/settings/en.json': JSON.stringify({ a: { label: 'A' } }),
  };
  const check = (root) =>
    checkSourceKeys(join(root, 'i18n'), [join(root, 'libs')]);

  it('accepts a quoted scope key that its catalog defines', () => {
    const root = tree({
      ...catalogs,
      'libs/x.ts': "const editor = { labelKey: 'settings.a.label' };",
    });
    expect(check(root)).toEqual([]);
  });

  it('reports a quoted scope key its catalog lacks, with the file', () => {
    const root = tree({
      ...catalogs,
      'libs/x.ts': "const editor = { labelKey: 'settings.a.lable' };",
    });
    expect(check(root)).toEqual([
      expect.stringMatching(/x\.ts: settings\.a\.lable/),
    ]);
  });

  it('ignores specs and strings that only start like a key', () => {
    const root = tree({
      ...catalogs,
      'libs/x.spec.ts': "const key = 'settings.missing';",
      'libs/y.ts': "const text = 'settings.page.scss is a file';",
    });
    expect(check(root)).toEqual([]);
  });

  it('ignores a name listed as not a key', () => {
    const root = tree({
      ...catalogs,
      'libs/x.ts': "const projection = { id: 'settings.list' };",
    });
    expect(
      checkSourceKeys(
        join(root, 'i18n'),
        [join(root, 'libs')],
        new Set(['settings.list']),
      ),
    ).toEqual([]);
  });

  it('ignores an injection token named like a key', () => {
    const root = tree({
      ...catalogs,
      'libs/x.ts':
        "export const PORT = new InjectionToken<Port>(\n  'settings.port',\n);",
    });
    expect(check(root)).toEqual([]);
  });
});

describe('checkUnusedKeys', () => {
  const catalogs = {
    'i18n/common/en.json': JSON.stringify({
      call: { ended: { missed: 'Missed', declined: 'Declined' } },
    }),
    'i18n/settings/en.json': JSON.stringify({ a: { label: 'A', hint: 'H' } }),
  };
  const check = (root) =>
    checkUnusedKeys(join(root, 'i18n'), [join(root, 'libs')]);
  const used = {
    'libs/call/call.ts': 'const key = `call.ended.${reason}`;',
    'libs/a/a.html': `<p *transloco="let t; prefix: 'settings.a'">{{ t('label') }}</p>`,
    'libs/a/a.ts': "const hintKey = 'hint';",
  };

  it('accepts whole keys, a prefix with its relative keys, and keys built in code', () => {
    expect(check(tree({ ...catalogs, ...used }))).toEqual([]);
  });

  it('reports a key that no source writes', () => {
    const root = tree({
      ...catalogs,
      ...used,
      'libs/a/a.ts': '',
      'libs/b/b.ts': "const other = 'hint';",
      'libs/b/b.spec.ts': "const key = 'settings.a.hint';",
    });
    expect(check(root)).toEqual([expect.stringMatching(/^settings\.a\.hint:/)]);
  });

  it('does not take a built string without a dot for the start of every key', () => {
    const root = tree({
      ...catalogs,
      'libs/x.ts': 'const version = `c${n}`; const size = `settings${n}`;',
    });
    expect(check(root)).toHaveLength(4);
  });

  it('checks the keys it is given in place of the scope catalogs', () => {
    const root = tree({ 'shell/menu.ts': "const label = t('menu.file');" });
    expect(
      checkUnusedKeys(
        undefined,
        [join(root, 'shell')],
        ['menu.file', 'menu.edit'],
      ),
    ).toEqual([expect.stringMatching(/^menu\.edit:/)]);
  });
});
