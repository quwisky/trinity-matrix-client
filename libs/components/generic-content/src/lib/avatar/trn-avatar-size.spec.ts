import { describe, expect, it } from 'vitest';
import { resolveTrnAvatarSize } from './trn-avatar-size';

describe('Trinity avatar size recipe', () => {
  it('bounds and prioritizes the exact geometry escape', () => {
    expect(resolveTrnAvatarSize('sm', 64)).toBe(64);
    expect(resolveTrnAvatarSize('sm', 2)).toBe(16);
    expect(resolveTrnAvatarSize('sm', 400)).toBe(256);
    expect(resolveTrnAvatarSize('sm', Number.NaN)).toBe(40);
  });
});
