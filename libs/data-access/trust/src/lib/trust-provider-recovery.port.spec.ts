import { afterEach, describe, expect, it, vi } from 'vitest';
import { providerActionUrl } from './trust-provider-recovery.port';

describe('providerActionUrl', () => {
  afterEach(() => vi.restoreAllMocks());

  it('builds the page address in a browser without URL.canParse', () => {
    vi.spyOn(URL, 'canParse').mockImplementation(() => {
      throw new TypeError('URL.canParse is not a function');
    });

    expect(
      providerActionUrl(
        {
          url: 'https://id.example/account?lang=en',
          actionsSupported: ['reset'],
        },
        ['other', 'reset'],
        { device: 'D1' },
      ),
    ).toBe('https://id.example/account?lang=en&action=reset&device=D1');
  });

  it('gives no address for one that does not parse', () => {
    expect(
      providerActionUrl({ url: 'not a url', actionsSupported: ['reset'] }, [
        'reset',
      ]),
    ).toBeNull();
  });
});
