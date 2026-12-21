import { classifyClearDataIntent } from './account-cleanup-confirmation';

describe('classifyClearDataIntent', () => {
  it('confirms only the confirmation word, whatever its case or padding', () => {
    expect(classifyClearDataIntent('RESET TRINITY')).toBe('confirmed');
    expect(classifyClearDataIntent('  reset trinity\n')).toBe('confirmed');
  });

  it('erases nothing for any other text', () => {
    for (const typed of ['', 'RESET', 'RESET  TRINITY', 'RESET TRINITY!']) {
      expect(classifyClearDataIntent(typed)).toBe('mistyped');
    }
  });

  it('treats a dismissed prompt as cancelled, not mistyped', () => {
    expect(classifyClearDataIntent(null)).toBe('cancelled');
  });
});
