import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { fakeEmitter } from '@trinity/testing';
import { ClientEvent } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatrixClientService } from './matrix-client.service';
import {
  TrustCryptoPort,
  type TrustCryptoProjectionConfig,
} from './trust-crypto.port';

function setup(clients: Record<string, unknown>) {
  const accountIds = signal<readonly string[]>(Object.keys(clients));
  TestBed.configureTestingModule({
    providers: [
      TrustCryptoPort,
      MockProvider(MatrixClientService, {
        activeUserId: signal<string | null>(null).asReadonly(),
        accountIds: accountIds.asReadonly(),
        clientFor: vi.fn((id: string) => (clients[id] ?? null) as never),
      }),
    ],
  });
  return { port: TestBed.inject(TrustCryptoPort), accountIds };
}

afterEach(() => TestBed.resetTestingModule());

describe('TrustCryptoPort', () => {
  it('lists every account with a live client', () => {
    const { port, accountIds } = setup({ '@a:hs': {}, '@b:hs': {} });

    expect(port.liveAccountIds()).toEqual(['@a:hs', '@b:hs']);
    accountIds.set(['@a:hs']);
    expect(port.liveAccountIds()).toEqual(['@a:hs']);
  });

  it('reads one live account’s client and crypto without making it active', () => {
    const crypto = { isCrossSigningReady: vi.fn() };
    const client = { getCrypto: () => crypto };
    const { port } = setup({ '@b:hs': client });

    expect(port.forAccount('@b:hs')).toEqual({ client, crypto });
    expect(port.activeAccountId()).toBeNull();
  });

  it('reports no crypto before it starts, and nothing for an account that is not live', () => {
    const client = { getCrypto: () => undefined };
    const { port } = setup({ '@b:hs': client });

    expect(port.forAccount('@b:hs')).toEqual({ client, crypto: null });
    expect(port.forAccount('@gone:hs')).toBeNull();
  });
});

/** A port over one active client, which a test may take away to model a signed-out app. */
function setupActive(crypto?: object) {
  const client = { ...fakeEmitter(), getCrypto: () => crypto };
  const active = signal<typeof client | null>(client);
  const holder = { id: 'holder' };
  TestBed.configureTestingModule({
    providers: [
      TrustCryptoPort,
      {
        provide: MatrixClientService,
        useValue: {
          activeUserId: signal<string | null>('@a:hs').asReadonly(),
          accountIds: signal<readonly string[]>(['@a:hs']).asReadonly(),
          activeHolder: () => holder,
          get isInitialized() {
            return active() !== null;
          },
          get instance() {
            return active();
          },
        },
      },
    ],
  });
  const port = TestBed.inject(TrustCryptoPort);
  const project = (config: TrustCryptoProjectionConfig) =>
    TestBed.runInInjectionContext(() => port.project(config));
  return { port, client, active, holder, project };
}

describe('TrustCryptoPort active account', () => {
  it('captures the active client with its crypto, or null before crypto starts', () => {
    const crypto = { isCrossSigningReady: vi.fn() };
    const started = setupActive(crypto);
    expect(started.port.active()).toEqual({ client: started.client, crypto });
    expect(started.port.activeAccountId()).toBe('@a:hs');
    TestBed.resetTestingModule();

    const { port, client } = setupActive();
    expect(port.active()).toEqual({ client, crypto: null });
  });

  it('is available only while an account is active, and hands out its key holder', () => {
    const { port, active, holder } = setupActive();

    expect(port.isAvailable()).toBe(true);
    expect(port.secretStorageKey()).toBe(holder);
    active.set(null);
    expect(port.isAvailable()).toBe(false);
  });
});

describe('TrustCryptoPort projection', () => {
  it('rebuilds from the active client on connect and on each listed event', async () => {
    const { client, project } = setupActive();
    const rebuild = vi.fn();
    const projection = project({
      id: 'trust.test',
      rebuild,
      events: [ClientEvent.AccountData],
    });

    expect(projection.isConnected()).toBe(false);
    projection.connect();
    expect(projection.isConnected()).toBe(true);
    expect(projection.client()).toBe(client);
    expect(rebuild).toHaveBeenCalledTimes(1);
    expect(rebuild.mock.calls[0][0]).toBe(client);

    client.emit(ClientEvent.AccountData);
    await Promise.resolve();
    expect(rebuild).toHaveBeenCalledTimes(2);

    projection.schedule();
    await Promise.resolve();
    expect(rebuild).toHaveBeenCalledTimes(3);
  });

  it('binds its own listeners to the client and removes them on disconnect', () => {
    const { client, project } = setupActive();
    const bind = vi.fn();
    const unbind = vi.fn();
    const reset = vi.fn();
    const projection = project({
      id: 'trust.test',
      bind,
      unbind,
      reset,
      reprojectOnSwitch: false,
    });

    projection.connect();
    expect(bind).toHaveBeenCalledWith(client);
    expect(unbind).not.toHaveBeenCalled();

    projection.disconnect();
    expect(unbind).toHaveBeenCalledWith(client);
    expect(reset).toHaveBeenCalled();
    expect(projection.isConnected()).toBe(false);
    expect(projection.client()).toBeNull();
  });

  it('stays connected for as long as one run is subscribed', () => {
    const { project } = setupActive();
    const projection = project({ id: 'trust.test' });

    const first = projection.run().subscribe();
    const second = projection.run().subscribe();
    first.unsubscribe();
    expect(projection.isConnected()).toBe(true);
    second.unsubscribe();
    expect(projection.isConnected()).toBe(false);
  });

  it('does not connect without an active account', () => {
    const { active, project } = setupActive();
    const rebuild = vi.fn();
    active.set(null);
    const projection = project({ id: 'trust.test', rebuild });

    projection.connect();

    expect(projection.isConnected()).toBe(false);
    expect(projection.client()).toBeNull();
    expect(rebuild).not.toHaveBeenCalled();
  });
});
