import { describe, expect, it } from 'vitest';
import {
  CLEAR_DATA_CONFIRMATION_WORD,
  CLEAR_DATA_CONSEQUENCES,
  classifyClearDataIntent,
  clearDataMessage,
  roomKeysAtRiskHeader,
  signedInWarning,
} from './account-cleanup-confirmation';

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

describe('signedInWarning', () => {
  it('names the one signed-in account', () => {
    expect(signedInWarning(['@a:hs'])).toMatch(
      /^This account is signed in on this device: @a:hs\. /,
    );
  });

  it('counts and names several accounts', () => {
    expect(signedInWarning(['@a:hs', '@b:hs'])).toMatch(
      /^2 accounts are signed in on this device: @a:hs, @b:hs\. /,
    );
  });

  it('says the devices may stay listed on the homeserver', () => {
    expect(signedInWarning(['@a:hs'])).toContain(
      'the devices may still be listed on your homeserver',
    );
  });

  it('warns without naming anyone when the accounts cannot be read', () => {
    expect(signedInWarning(null)).toBe(
      'Any accounts signed in on this device will be signed out here.',
    );
  });

  it('says nothing when no account is signed in', () => {
    expect(signedInWarning([])).toBe('');
  });
});

describe('clearDataMessage', () => {
  const prompt = `Type ${CLEAR_DATA_CONFIRMATION_WORD} to confirm.`;

  it('puts the signed-in warning before the consequences and the prompt', () => {
    expect(clearDataMessage(['@a:hs']).split('\n\n')).toEqual([
      signedInWarning(['@a:hs']),
      ...CLEAR_DATA_CONSEQUENCES.split('\n\n'),
      prompt,
    ]);
  });

  it('leaves no empty paragraph when no account is signed in', () => {
    expect(clearDataMessage([])).toBe(
      `${CLEAR_DATA_CONSEQUENCES}\n\n${prompt}`,
    );
  });
});

describe('roomKeysAtRiskHeader', () => {
  it('claims a missing backup only when that is known', () => {
    expect(roomKeysAtRiskHeader(false)).toBe('Room keys are not backed up');
    expect(roomKeysAtRiskHeader(null)).toBe('Room keys may not be backed up');
  });
});
