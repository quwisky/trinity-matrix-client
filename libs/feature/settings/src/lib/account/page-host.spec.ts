import { describe, expect, it } from 'vitest';
import { pageHost } from './page-host';

describe('pageHost', () => {
  it('reads the host, with a port that is not the usual one', () => {
    expect(pageHost('https://auth.example.org:8443/account/')).toBe(
      'auth.example.org:8443',
    );
  });

  it.each(['urn:account', 'not a url', ''])(
    'is null when there is no host: "%s"',
    (url) => {
      expect(pageHost(url)).toBeNull();
    },
  );
});
