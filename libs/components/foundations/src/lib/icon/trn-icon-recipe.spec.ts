import { describe, expect, it } from 'vitest';
import { resolveTrnIconSize } from './trn-icon-recipe';

describe('Trinity icon recipe', () => {
  it('retains inherited sizing when no ordinal size is set', () => {
    expect(resolveTrnIconSize(null)).toBe('');
  });
});
