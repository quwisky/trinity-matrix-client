import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  CryptoEvent,
  VerificationPhase,
  VerificationRequestEvent,
  type VerificationRequest,
} from 'matrix-js-sdk/lib/crypto-api';
import { MockProvider } from 'ng-mocks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TrustCryptoPort,
  type ActiveTrustCrypto,
} from '@trinity/data-access/matrix-client';
import { fakeEmitter } from '@trinity/testing';
import { TrustVerificationRequestsService } from './trust-verification-requests.service';

function fakeRequest(phase = VerificationPhase.Requested) {
  const emitter = fakeEmitter();
  const request = {
    ...emitter,
    phase,
    initiatedByMe: false,
    setPhase(next: VerificationPhase) {
      request.phase = next;
      emitter.emit(VerificationRequestEvent.Change);
    },
  };
  return request;
}

type FakeRequest = ReturnType<typeof fakeRequest>;

const asRequest = (request: FakeRequest): VerificationRequest =>
  request as unknown as VerificationRequest;

function fakeAccount(userId: string, inProgress: FakeRequest[] = []) {
  const client = { ...fakeEmitter(), getUserId: () => userId };
  const crypto = {
    getVerificationRequestsToDeviceInProgress: vi.fn(() => inProgress),
  };
  return {
    context: { client, crypto } as unknown as ActiveTrustCrypto,
    receive: (request: FakeRequest) =>
      client.emit(CryptoEvent.VerificationRequestReceived, request),
  };
}

function setup(accounts: Record<string, ReturnType<typeof fakeAccount>>) {
  const liveAccountIds = signal<readonly string[]>(Object.keys(accounts));
  const activeAccountId = signal<string | null>('@a:hs');
  TestBed.configureTestingModule({
    providers: [
      MockProvider(TrustCryptoPort, {
        liveAccountIds: liveAccountIds.asReadonly(),
        activeAccountId: activeAccountId.asReadonly(),
        forAccount: (id: string) => accounts[id]?.context ?? null,
      }),
    ],
  });
  const service = TestBed.inject(TrustVerificationRequestsService);
  const lifetime = service.run().subscribe();
  TestBed.tick();
  return { service, liveAccountIds, activeAccountId, lifetime };
}

afterEach(() => TestBed.resetTestingModule());

describe('TrustVerificationRequestsService', () => {
  it('names a background account that is asked to verify, until it is answered', () => {
    const b = fakeAccount('@b:hs');
    const { service } = setup({ '@a:hs': fakeAccount('@a:hs'), '@b:hs': b });
    const request = fakeRequest();
    expect(service.waitingAccountId()).toBeNull();

    b.receive(request);
    expect(service.waitingAccountId()).toBe('@b:hs');
    expect(service.unanswered('@b:hs')).toBe(asRequest(request));

    request.setPhase(VerificationPhase.Cancelled);
    expect(service.waitingAccountId()).toBeNull();
    expect(service.unanswered('@b:hs')).toBeNull();
  });

  it('leaves a request to the account on screen to its own dialog', () => {
    const a = fakeAccount('@a:hs');
    const { service, activeAccountId } = setup({ '@a:hs': a });

    a.receive(fakeRequest());
    expect(service.waitingAccountId()).toBeNull();

    activeAccountId.set('@b:hs');
    expect(service.waitingAccountId()).toBe('@a:hs');
  });

  it('finds a request that arrived before it started listening', () => {
    const request = fakeRequest();
    const { service } = setup({
      '@b:hs': fakeAccount('@b:hs', [
        fakeRequest(VerificationPhase.Ready),
        request,
      ]),
    });

    expect(service.unanswered('@b:hs')).toBe(asRequest(request));
  });

  it('keeps a request while other accounts come and go, and drops it with its own', () => {
    const b = fakeAccount('@b:hs');
    const { service, liveAccountIds } = setup({
      '@b:hs': b,
      '@c:hs': fakeAccount('@c:hs'),
    });
    b.receive(fakeRequest());

    liveAccountIds.set(['@b:hs']);
    TestBed.tick();
    expect(service.waitingAccountId()).toBe('@b:hs');

    liveAccountIds.set([]);
    TestBed.tick();
    expect(service.waitingAccountId()).toBeNull();
  });

  it('stops naming an account once dismissed, without answering the request', () => {
    const b = fakeAccount('@b:hs');
    const { service } = setup({ '@b:hs': b });
    const request = fakeRequest();
    b.receive(request);

    service.dismiss('@b:hs');

    expect(service.waitingAccountId()).toBeNull();
    // Switching to the account still presents it.
    expect(service.unanswered('@b:hs')).toBe(asRequest(request));

    request.setPhase(VerificationPhase.Cancelled);
    b.receive(fakeRequest());
    expect(service.waitingAccountId()).toBe('@b:hs');
  });

  it('forgets everything when its session ends', () => {
    const b = fakeAccount('@b:hs');
    const { service, lifetime } = setup({ '@b:hs': b });
    b.receive(fakeRequest());

    lifetime.unsubscribe();
    expect(service.waitingAccountId()).toBeNull();
    b.receive(fakeRequest());
    expect(service.waitingAccountId()).toBeNull();
  });
});
