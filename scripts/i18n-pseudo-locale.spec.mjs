import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generate, pseudo } from './i18n-pseudo-locale.mjs';

describe('pseudo-locale', () => {
  it('accents text and brackets it', () => {
    expect(pseudo('Save')).toBe('[Şȧȧṽḗḗ]');
  });

  it('leaves ICU syntax and parameter names intact', () => {
    expect(pseudo('{count, plural, one {# item} other {# items}}')).toBe(
      '{count, plural, one {[# īŧḗḗḿ]} other {[# īŧḗḗḿş]}}',
    );
    expect(pseudo('Hello {name}')).toBe('[Ħḗḗŀŀǿǿ {name}]');
  });

  it('writes en-XA.json for every scope, keeping keys and structure', () => {
    const root = mkdtempSync(join(tmpdir(), 'i18n-pseudo-'));
    mkdirSync(join(root, 'in/common'), { recursive: true });
    writeFileSync(
      join(root, 'in/common/en.json'),
      JSON.stringify({ shell: { save: 'Save' } }),
    );
    generate({ sourceDir: join(root, 'in'), outDir: join(root, 'out') });
    expect(
      JSON.parse(readFileSync(join(root, 'out/common/en-XA.json'), 'utf8')),
    ).toEqual({ shell: { save: '[Şȧȧṽḗḗ]' } });
  });
});
