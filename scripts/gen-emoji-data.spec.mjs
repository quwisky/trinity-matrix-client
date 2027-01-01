import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OUT, renderEmojiData } from './gen-emoji-data.mjs';

const directory = join(import.meta.dirname, '..', OUT);

describe('emoji data', () => {
  it('matches the installed emojibase-data', () => {
    const committed = Object.fromEntries(
      globSync('*.json', { cwd: directory }).map((name) => [
        name,
        readFileSync(join(directory, name), 'utf8'),
      ]),
    );
    const fresh = renderEmojiData();
    const names = new Set([...Object.keys(fresh), ...Object.keys(committed)]);

    expect(
      [...names].filter((name) => committed[name] !== fresh[name]),
      'The emoji data is out of date: run `pnpm emoji:generate` and commit the result.',
    ).toEqual([]);
  });

  it('has a row in every language for every emoji', () => {
    const [{ emoji }, ...others] = Object.values(renderEmojiData()).map(
      (file) => JSON.parse(file),
    );

    expect(emoji.length).toBeGreaterThan(1800);
    for (const rows of others) {
      expect(rows).toHaveLength(emoji.length);
    }
  });
});
