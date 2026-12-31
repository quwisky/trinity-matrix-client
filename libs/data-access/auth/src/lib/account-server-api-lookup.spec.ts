import { describe, expect, it } from 'vitest';
import { isMasTokenEndpoint } from './account-server-api-lookup';

describe('isMasTokenEndpoint', () => {
  it.each([
    'https://a.example/oauth2/token',
    'https://a.example/auth/oauth2/token',
  ])('recognises %s', (url) => {
    expect(isMasTokenEndpoint(url)).toBe(true);
  });

  it.each([
    'https://a.example/_tuwunel/oidc/token',
    'https://a.example/oauth2/token/x',
    'https://a.example/token?next=/oauth2/token',
    'not a url',
  ])('refuses %s', (url) => {
    expect(isMasTokenEndpoint(url)).toBe(false);
  });
});
