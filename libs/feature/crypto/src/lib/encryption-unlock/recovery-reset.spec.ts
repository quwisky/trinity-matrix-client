import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { describe, expect, it } from 'vitest';
import { RESET_CONFIRMATION_WORD } from './recovery-reset';

function consequences(): string {
  TestBed.configureTestingModule({
    providers: [provideI18nTesting(['common', 'crypto'])],
  });
  return TestBed.inject(TranslocoService).translate(
    'crypto.reset.consequences',
  );
}

describe('reset copy', () => {
  it('states every consequence the user cannot discover afterwards', () => {
    const text = consequences();
    expect(text).toContain('backup on the server is deleted');
    expect(text).toContain('verified again');
    expect(text).toContain('People you verified must be verified again');
    expect(text).toContain('new recovery key');
  });

  it('separates them with blank lines, which the dialog now renders', () => {
    // The alert dialog renders `message` with `whitespace-pre-line` precisely so these
    // read as separate points. Joined into one run-on sentence they are, in
    // practice, not read at all — and this is the last screen before deletion.
    expect(consequences().split('\n\n')).toHaveLength(4);
  });

  it('uses a confirmation word that cannot be typed by accident', () => {
    expect(RESET_CONFIRMATION_WORD).toBe('RESET');
  });
});
