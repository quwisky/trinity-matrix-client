import { TestBed } from '@angular/core/testing';
import { AutoDiscovery } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HostNetworkPolicyService } from '@trinity/platform-native';
import { HomeserverDiscoveryService } from './homeserver-discovery.service';

vi.mock('matrix-js-sdk', async (importActual) => {
  const actual = await importActual<typeof import('matrix-js-sdk')>();
  return {
    ...actual,
    AutoDiscovery: {
      ...actual.AutoDiscovery,
      findClientConfig: vi.fn(),
      setFetchFn: vi.fn(),
    },
  };
});

const findClientConfig = vi.mocked(AutoDiscovery.findClientConfig);

function homeserver(state: string, base_url?: string) {
  return { 'm.homeserver': { state, base_url } } as never;
}

describe('HomeserverDiscoveryService', () => {
  const allowOrigin = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        HomeserverDiscoveryService,
        MockProvider(HostNetworkPolicyService, { allowOrigin }),
      ],
    });
  });

  it('discovers and normalizes a homeserver base URL', async () => {
    findClientConfig.mockResolvedValue(
      homeserver(AutoDiscovery.SUCCESS, 'https://hs.example/'),
    );

    await expect(
      firstValueFrom(
        TestBed.inject(HomeserverDiscoveryService).discover('example.org'),
      ),
    ).resolves.toEqual({
      domain: 'example.org',
      baseUrl: 'https://hs.example',
    });
  });

  it('falls back to the entered domain and extracts a domain from an MXID', async () => {
    findClientConfig.mockResolvedValue(
      homeserver(AutoDiscovery.SUCCESS, undefined),
    );

    const result = await firstValueFrom(
      TestBed.inject(HomeserverDiscoveryService).discover('@me:example.org'),
    );

    expect(findClientConfig).toHaveBeenCalledWith('example.org');
    expect(result.baseUrl).toBe('https://example.org');
  });

  it('reads a server typed with its port as that server, not the port', async () => {
    findClientConfig.mockResolvedValue(
      homeserver(AutoDiscovery.SUCCESS, undefined),
    );

    const result = await firstValueFrom(
      TestBed.inject(HomeserverDiscoveryService).discover('example.org:8448'),
    );

    expect(findClientConfig).toHaveBeenCalledWith('example.org:8448');
    expect(result.baseUrl).toBe('https://example.org:8448');
  });

  it('refuses a homeserver reached over plain http, and does not let the app reach it', async () => {
    findClientConfig.mockResolvedValue(
      homeserver(AutoDiscovery.FAIL_ERROR, 'http://hs.example'),
    );

    await expect(
      firstValueFrom(
        TestBed.inject(HomeserverDiscoveryService).discover('example.org'),
      ),
    ).rejects.toMatchObject({ messageKey: 'requestFailure.insecureServer' });
    expect(allowOrigin).not.toHaveBeenCalledWith('http://hs.example');
  });

  it('accepts plain http to this device, for a server in development', async () => {
    findClientConfig.mockResolvedValue(
      homeserver(AutoDiscovery.SUCCESS, 'http://localhost:8008'),
    );

    await expect(
      firstValueFrom(
        TestBed.inject(HomeserverDiscoveryService).discover('localhost'),
      ),
    ).resolves.toMatchObject({ baseUrl: 'http://localhost:8008' });
  });

  it('fails when the SDK cannot discover a homeserver', async () => {
    findClientConfig.mockResolvedValue(homeserver(AutoDiscovery.FAIL_PROMPT));

    await expect(
      firstValueFrom(
        TestBed.inject(HomeserverDiscoveryService).discover('nope.invalid'),
      ),
    ).rejects.toThrow(/Could not discover/);
  });

  it('allows both the probe and resolved origins for the host network policy', async () => {
    findClientConfig.mockResolvedValue(
      homeserver(AutoDiscovery.SUCCESS, 'https://matrix.example/'),
    );

    await firstValueFrom(
      TestBed.inject(HomeserverDiscoveryService).discover('example.org'),
    );

    expect(allowOrigin).toHaveBeenCalledWith('https://example.org');
    expect(allowOrigin).toHaveBeenCalledWith('https://matrix.example');
  });
  it('declares no origins for a lookup that only checks a server', async () => {
    findClientConfig.mockResolvedValue(
      homeserver(AutoDiscovery.SUCCESS, 'https://matrix.example/'),
    );

    await expect(
      firstValueFrom(
        TestBed.inject(HomeserverDiscoveryService).discover('example.org', {
          allowOrigins: false,
        }),
      ),
    ).resolves.toEqual({
      domain: 'example.org',
      baseUrl: 'https://matrix.example',
    });
    expect(allowOrigin).not.toHaveBeenCalled();
  });
});
