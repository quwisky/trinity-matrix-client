import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The build copies this page as it is onto the app's own origin, on every platform.
const page = readFileSync(
  resolve(
    import.meta.dirname,
    '../node_modules/@element-hq/element-call-embedded/dist/index.html',
  ),
  'utf8',
);
const meta = page.match(
  /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/,
);
const directives = new Map(
  (meta?.[1] ?? '').split(';').map((directive) => {
    const [name, ...sources] = directive.trim().split(/\s+/);
    return [name, sources];
  }),
);

describe('the bundled Element Call page', () => {
  it('carries its script policy ahead of every script', () => {
    expect(meta, 'patches/@element-hq__element-call-embedded').not.toBeNull();
    expect(meta.index).toBeLessThan(page.search(/<(?:script|link|body)/i));
  });

  // Its address can name an analytics host, whose script would run as Trinity.
  it('runs only its own files and its own inline scripts', () => {
    const inline = [
      ...page.matchAll(/<script>([\s\S]*?)<\/script\b[^>]*>/gi),
    ].map(
      ([, code]) =>
        `'sha256-${createHash('sha256').update(code).digest('base64')}'`,
    );

    expect(inline).not.toEqual([]);
    expect(directives.get('script-src')).toEqual([
      "'self'",
      ...inline,
      "'wasm-unsafe-eval'",
    ]);
    expect(directives.get('default-src')).toEqual(["'self'"]);
    expect(directives.get('object-src')).toEqual(["'none'"]);
    expect(directives.get('base-uri')).toEqual(["'none'"]);
  });
});
