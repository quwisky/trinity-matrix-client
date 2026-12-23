import { describe, expect, it } from 'vitest';
import { GLOB_MAX_LENGTH, matchesGlob } from './glob';

describe('matchesGlob', () => {
  it('matches a literal pattern only against the same text', () => {
    expect(matchesGlob('evil.com', 'evil.com')).toBe(true);
    expect(matchesGlob('evil.com', 'evil.com.au')).toBe(false);
    expect(matchesGlob('evil.com', 'notevil.com')).toBe(false);
    expect(matchesGlob('', '')).toBe(true);
    expect(matchesGlob('', 'a')).toBe(false);
  });

  it('lets * stand for any run of characters, including none', () => {
    expect(matchesGlob('*', '')).toBe(true);
    expect(matchesGlob('*', 'anything.example')).toBe(true);
    expect(matchesGlob('*.evil.com', 'chat.evil.com')).toBe(true);
    expect(matchesGlob('*.evil.com', 'a.b.evil.com')).toBe(true);
    expect(matchesGlob('*.evil.com', 'evil.com')).toBe(false);
    expect(matchesGlob('evil.*', 'evil.')).toBe(true);
    expect(matchesGlob('e*l.c*m', 'evil.com')).toBe(true);
    expect(matchesGlob('e*l.c*m', 'evil.org')).toBe(false);
  });

  it('lets ? stand for exactly one character', () => {
    expect(matchesGlob('evil?.com', 'evil1.com')).toBe(true);
    expect(matchesGlob('evil?.com', 'evil.com')).toBe(false);
    expect(matchesGlob('evil?.com', 'evil12.com')).toBe(false);
    expect(matchesGlob('?', '')).toBe(false);
  });

  it('treats a port as ordinary text', () => {
    expect(matchesGlob('evil.com', 'evil.com:8448')).toBe(false);
    expect(matchesGlob('evil.com:*', 'evil.com:8448')).toBe(true);
  });

  it('is case-sensitive unless asked to ignore case', () => {
    expect(matchesGlob('Evil.com', 'evil.com')).toBe(false);
    expect(matchesGlob('Evil.com', 'evil.com', { ignoreCase: true })).toBe(
      true,
    );
    expect(matchesGlob('*.EVIL.com', 'a.evil.COM', { ignoreCase: true })).toBe(
      true,
    );
  });

  it('takes regular-expression metacharacters literally', () => {
    expect(matchesGlob('evil.com', 'evilxcom')).toBe(false);
    expect(matchesGlob('(a|b)+', 'a')).toBe(false);
    expect(matchesGlob('(a|b)+', '(a|b)+')).toBe(true);
    expect(matchesGlob('[a-z]', 'b')).toBe(false);
    expect(matchesGlob('[::1]', '[::1]')).toBe(true);
    expect(matchesGlob('a\\d', 'a1')).toBe(false);
    expect(matchesGlob('^a$', 'a')).toBe(false);
  });

  it('finishes a pathological pattern quickly', () => {
    const pattern = `${'*a'.repeat(GLOB_MAX_LENGTH / 2 - 1)}*b`;
    const text = 'a'.repeat(GLOB_MAX_LENGTH);
    const started = performance.now();

    expect(matchesGlob(pattern, text)).toBe(false);

    expect(performance.now() - started).toBeLessThan(200);
  });

  it('never matches a pattern or text over the length cap', () => {
    const long = 'a'.repeat(GLOB_MAX_LENGTH + 1);

    expect(matchesGlob('*', long)).toBe(false);
    expect(matchesGlob(long, long)).toBe(false);
  });
});
