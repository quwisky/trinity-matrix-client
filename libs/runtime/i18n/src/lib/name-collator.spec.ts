import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { LocaleService } from './locale.service';
import { injectNameCollator } from './name-collator';

function setup(options?: Intl.CollatorOptions) {
  const formatLocales = signal<readonly string[] | undefined>(['en']);
  TestBed.configureTestingModule({
    providers: [{ provide: LocaleService, useValue: { formatLocales } }],
  });
  const collator = TestBed.runInInjectionContext(() =>
    injectNameCollator(options),
  );
  return { formatLocales, collator };
}

describe('injectNameCollator', () => {
  it('rebuilds the collator when the format locale changes', () => {
    const { formatLocales, collator } = setup();
    expect(collator().resolvedOptions().locale).toBe('en');
    formatLocales.set(['sv']);
    expect(collator().resolvedOptions().locale).toBe('sv');
  });

  it('keeps one collator while the locale chain is unchanged', () => {
    const { collator } = setup();
    expect(collator()).toBe(collator());
  });

  it('passes the options through', () => {
    const { collator } = setup({ sensitivity: 'base' });
    expect(collator().resolvedOptions().sensitivity).toBe('base');
  });
});
