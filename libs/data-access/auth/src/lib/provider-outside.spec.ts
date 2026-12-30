import { describe, expect, it } from 'vitest';
import { AUTH_METADATA } from './auth-metadata.fixture';
import { providerOutside } from './provider-outside';

describe('providerOutside', () => {
  it('is null when every provider address belongs to the server', () => {
    expect(providerOutside(AUTH_METADATA, 'op.example')).toBeNull();
  });

  it('names both hosts when the provider is on another site', () => {
    expect(providerOutside(AUTH_METADATA, 'one.example:8448')).toEqual({
      provider: 'op.example',
      homeserver: 'one.example:8448',
    });
  });

  it.each([
    'authorization_endpoint',
    'token_endpoint',
    'revocation_endpoint',
    'device_authorization_endpoint',
    'issuer',
  ])('finds a single %s on another site', (address) => {
    expect(
      providerOutside(
        { ...AUTH_METADATA, [address]: 'https://elsewhere.example/x' },
        'op.example',
      ),
    ).toEqual({ provider: 'elsewhere.example', homeserver: 'op.example' });
  });

  it('does not require a device authorization endpoint', () => {
    expect(
      providerOutside(
        { ...AUTH_METADATA, device_authorization_endpoint: undefined },
        'op.example',
      ),
    ).toBeNull();
  });
});
