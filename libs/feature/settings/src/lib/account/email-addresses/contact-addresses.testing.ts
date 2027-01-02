import { signal, type Provider } from '@angular/core';
import {
  ContactAddressesWorkflow,
  IdentityServerService,
  type ContactAddress,
  type ContactAddressesLoad,
  type ContactAddressRemoveResult,
  type IdentityServerChoice,
  type IdentityServerRefused,
} from '@trinity/data-access/contact-addresses';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { MockProvider } from 'ng-mocks';
import { of, type Observable } from 'rxjs';
import { vi } from 'vitest';

export const ALICE = '@alice:example.org';
export const BOB = '@bob:example.org';
export const EMAIL: ContactAddress = { medium: 'email', address: 'a@b.c' };
export const PHONE: ContactAddress = { medium: 'msisdn', address: '4912345' };
export const SERVER = 'https://vector.im';
/** The account's own choice, which is asked what it lists. */
export const CHOSEN = {
  kind: 'set',
  url: SERVER,
  source: 'account',
} as const satisfies IdentityServerChoice;

export const loaded = (
  addresses: readonly ContactAddress[],
  canChange = true,
): ContactAddressesLoad => ({ kind: 'loaded', addresses, canChange });

/** What an identity server lists. */
export const found = (...addresses: string[]): Observable<unknown> =>
  of({ kind: 'loaded', published: new Set(addresses) });

export interface AccountAddresses {
  load?: ContactAddressesLoad;
  choice?: IdentityServerChoice | IdentityServerRefused;
  findable?: Observable<unknown>;
}

/** Alice's account on a homeserver and an identity server that agree to everything. */
export function fakeAddressServers({
  load = loaded([EMAIL]),
  choice = CHOSEN,
  findable = found(),
}: AccountAddresses = {}) {
  const activeUserId = signal(ALICE);
  const workflow = {
    load: vi.fn((_accountId: string): Observable<ContactAddressesLoad> =>
      of(load),
    ),
    remove: vi.fn((): Observable<ContactAddressRemoveResult> =>
      of({ kind: 'removed', unbind: 'success' }),
    ),
  };
  const identity = {
    choice: vi.fn(() => of(choice)),
    check: vi.fn((url: string): Observable<unknown> => of({ kind: 'ok', url })),
    use: vi.fn((): Observable<unknown> => of({ kind: 'saved', url: SERVER })),
    turnOff: vi.fn((): Observable<unknown> => of({ kind: 'saved' })),
    terms: vi.fn((): Observable<unknown> => of({ kind: 'accepted' })),
    acceptTerms: vi.fn((): Observable<unknown> => of({ kind: 'accepted' })),
    sendPublishCheck: vi.fn((): Observable<unknown> =>
      of({ kind: 'sent', pending: { address: 'a@b.c' } }),
    ),
    unpublish: vi.fn((): Observable<unknown> => of({ kind: 'unpublished' })),
    unpublishAll: vi.fn((): Observable<unknown> => of({ kind: 'unpublished' })),
    findable: vi.fn(() => findable),
  };
  const providers: Provider[] = [
    MockProvider(MatrixClientService, {
      activeUserId: activeUserId.asReadonly(),
    }),
    { provide: ContactAddressesWorkflow, useValue: workflow },
    { provide: IdentityServerService, useValue: identity },
  ];
  return { activeUserId, workflow, identity, providers };
}
