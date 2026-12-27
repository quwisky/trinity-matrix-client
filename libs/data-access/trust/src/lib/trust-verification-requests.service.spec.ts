import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClientEvent, EventType } from 'matrix-js-sdk';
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
import {
  MAX_HELD,
  TrustVerificationRequestsService,
} from './trust-verification-requests.service';

let flows = 0;

function fakeRequest(
  phase = VerificationPhase.Requested,
  from: { otherUserId?: string; transactionId?: string } = {},
) {
  const emitter = fakeEmitter();
  const request = {
    ...emitter,
    phase,
    initiatedByMe: false,
    accepting: false,
    declining: false,
    isSelfVerification: !from.otherUserId,
    otherUserId: from.otherUserId ?? '@me:hs',
    transactionId: from.transactionId ?? `flow-${++flows}`,
    setPhase(next: VerificationPhase) {
      request.phase = next;
      emitter.emit(VerificationRequestEvent.Change);
    },
  };
  return request;
}

type FakeRequest = ReturnType<typeof fakeRequest>;

const fromBob = () =>
  fakeRequest(VerificationPhase.Requested, { otherUserId: '@bob:hs' });

const asRequest = (request: FakeRequest): VerificationRequest =>
  request as unknown as VerificationRequest;

function fakeAccount(
  userId: string,
  inProgress: FakeRequest[] = [],
  ignored: string[] = [],
) {
  const client = {
    ...fakeEmitter(),
    getUserId: () => userId,
    isUserIgnored: (id: string) => ignored.includes(id),
  };
  const crypto = {
    getVerificationRequestsToDeviceInProgress: vi.fn(() => inProgress),
  };
  return {
    context: { client, crypto } as unknown as ActiveTrustCrypto,
    receive: (request: FakeRequest) =>
      // The SDK passes a crypto event on with its source as one more argument.
      client.emit(CryptoEvent.VerificationRequestReceived, request, crypto),
    ignore: (id: string) => {
      ignored.push(id);
      client.emit(ClientEvent.AccountData, {
        getType: () => EventType.IgnoredUserList,
      });
    },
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

const isFollowed = (request: FakeRequest): boolean =>
  request.listenerCount(VerificationRequestEvent.Change) > 0;

function dismissShown(service: TrustVerificationRequestsService): void {
  const shown = service.waiting();
  if (!shown) throw new Error('No notice is shown.');
  service.dismiss(shown);
}

afterEach(() => TestBed.resetTestingModule());

describe('TrustVerificationRequestsService', () => {
  it('names a background account that is asked to verify, until it is answered', () => {
    const b = fakeAccount('@b:hs');
    const { service } = setup({ '@a:hs': fakeAccount('@a:hs'), '@b:hs': b });
    const request = fakeRequest();
    expect(service.waiting()).toBeNull();

    b.receive(request);
    expect(service.waiting()?.accountId).toBe('@b:hs');
    expect(service.unanswered('@b:hs')).toBe(asRequest(request));

    request.setPhase(VerificationPhase.Cancelled);
    expect(service.waiting()).toBeNull();
    expect(service.unanswered('@b:hs')).toBeNull();
  });

  it('leaves a request to the account on screen to its own dialog', () => {
    const a = fakeAccount('@a:hs');
    const { service, activeAccountId } = setup({ '@a:hs': a });

    a.receive(fakeRequest());
    expect(service.waiting()).toBeNull();

    activeAccountId.set('@b:hs');
    expect(service.waiting()?.accountId).toBe('@a:hs');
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
    expect(service.waiting()?.accountId).toBe('@b:hs');

    liveAccountIds.set([]);
    TestBed.tick();
    expect(service.waiting()).toBeNull();
  });

  it('stops naming an account once dismissed, without answering the request', () => {
    const b = fakeAccount('@b:hs');
    const { service } = setup({ '@b:hs': b });
    const request = fakeRequest();
    b.receive(request);

    dismissShown(service);

    expect(service.waiting()).toBeNull();
    // Switching to the account still presents it.
    expect(service.unanswered('@b:hs')).toBe(asRequest(request));
  });

  it('shows a device’s request that arrives after another person’s was dismissed', () => {
    const b = fakeAccount('@b:hs');
    const { service } = setup({ '@b:hs': b });
    const bobs = fromBob();
    const phones = fakeRequest();
    b.receive(bobs);
    expect(service.waiting()?.otherUserId).toBe('@bob:hs');
    dismissShown(service);

    b.receive(phones);

    expect(service.waiting()).toMatchObject({
      accountId: '@b:hs',
      otherUserId: null,
    });
    expect(service.unanswered('@b:hs')).toBe(asRequest(phones));

    phones.setPhase(VerificationPhase.Cancelled);
    expect(service.waiting()).toBeNull();
    expect(service.unanswered('@b:hs')).toBe(asRequest(bobs));
  });

  it('spells out invisible and look-alike characters in who asks', () => {
    const b = fakeAccount('@b:hs');
    const { service } = setup({ '@b:hs': b });
    b.receive(
      fakeRequest(VerificationPhase.Requested, {
        otherUserId: '@bob\uA789hs\u202E:other.example',
      }),
    );

    expect(service.waiting()?.otherUserId).toBe(
      '@bob\\u{A789}hs\\u{202E}:other.example',
    );
  });

  it('puts the account’s own devices before other people', () => {
    const b = fakeAccount('@b:hs');
    const { service } = setup({ '@b:hs': b });
    b.receive(fromBob());
    const phones = fakeRequest();
    b.receive(phones);

    expect(service.waiting()?.otherUserId).toBeNull();
    expect(service.unanswered('@b:hs')).toBe(asRequest(phones));

    dismissShown(service);
    expect(service.waiting()?.otherUserId).toBe('@bob:hs');
  });

  it('holds a limited number from other people, and always room for a device', () => {
    const b = fakeAccount('@b:hs');
    const { service } = setup({ '@b:hs': b });
    const others = Array.from({ length: 30 }, fromBob);
    for (const request of others) b.receive(request);
    const phones = fakeRequest();
    b.receive(phones);

    expect(service.unanswered('@b:hs')).toBe(asRequest(phones));
    expect(others.filter(isFollowed)).toHaveLength(MAX_HELD);

    for (const request of others) request.setPhase(VerificationPhase.Cancelled);
    phones.setPhase(VerificationPhase.Cancelled);
    expect(service.unanswered('@b:hs')).toBeNull();
    expect(others.filter(isFollowed)).toHaveLength(0);
  });

  it('holds a request once when it is found and received', () => {
    const found = fakeRequest(VerificationPhase.Requested, {
      transactionId: 'same',
    });
    const b = fakeAccount('@b:hs', [found]);
    const { service } = setup({ '@b:hs': b });

    b.receive(
      fakeRequest(VerificationPhase.Requested, { transactionId: 'same' }),
    );
    dismissShown(service);

    expect(service.waiting()).toBeNull();
  });

  it('leaves out people the account ignores, never its own devices', () => {
    const b = fakeAccount('@b:hs', [], ['@bob:hs', '@me:hs']);
    const { service } = setup({ '@b:hs': b });

    b.receive(fromBob());
    expect(service.waiting()).toBeNull();
    expect(service.unanswered('@b:hs')).toBeNull();

    b.receive(fakeRequest());
    expect(service.waiting()?.accountId).toBe('@b:hs');
  });

  it('does not offer a request of someone ignored since it arrived', () => {
    const b = fakeAccount('@b:hs');
    const { service } = setup({ '@b:hs': b });
    b.receive(fromBob());
    expect(service.waiting()).not.toBeNull();

    b.ignore('@bob:hs');

    expect(service.waiting()).toBeNull();
    expect(service.unanswered('@b:hs')).toBeNull();
  });

  it('forgets a request being answered when the accounts change', () => {
    const b = fakeAccount('@b:hs');
    const { service, liveAccountIds } = setup({
      '@b:hs': b,
      '@c:hs': fakeAccount('@c:hs'),
    });
    const request = fakeRequest();
    b.receive(request);
    request.accepting = true;

    liveAccountIds.set(['@b:hs']);
    TestBed.tick();

    expect(service.waiting()).toBeNull();
  });

  it('does not offer another copy of the request that just ended', () => {
    const b = fakeAccount('@b:hs');
    const { service } = setup({ '@b:hs': b });
    const held = fakeRequest();
    b.receive(held);
    const copy = fakeRequest(VerificationPhase.Cancelled, {
      transactionId: held.transactionId,
    });

    expect(service.unanswered('@b:hs', asRequest(copy))).toBeNull();
    expect(service.unanswered('@b:hs')).toBe(asRequest(held));
  });

  it.each(['accepting', 'declining'] as const)(
    'has nothing left to answer once the user is %s it',
    (answering) => {
      const b = fakeAccount('@b:hs');
      const { service } = setup({ '@b:hs': b });
      const request = fakeRequest();
      b.receive(request);

      request[answering] = true;

      expect(service.unanswered('@b:hs')).toBeNull();
    },
  );

  it('forgets everything when its session ends', () => {
    const b = fakeAccount('@b:hs');
    const { service, lifetime } = setup({ '@b:hs': b });
    b.receive(fakeRequest());

    lifetime.unsubscribe();
    expect(service.waiting()).toBeNull();
    b.receive(fakeRequest());
    expect(service.waiting()).toBeNull();
  });
});
