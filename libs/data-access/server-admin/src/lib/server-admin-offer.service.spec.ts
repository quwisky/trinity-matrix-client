import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { describe, expect, it } from 'vitest';
import { ServerAdminOfferService } from './server-admin-offer.service';
import { ServerAdminSessionsService } from './server-admin-sessions.service';

const ME = '@me:hs';
const OTHER = '@other:hs';

describe('ServerAdminOfferService', () => {
  it('offers accounts through the homeserver, unless a separate admin access is held', () => {
    TestBed.configureTestingModule({
      providers: [
        MockProvider(ServerAdminSessionsService, {
          sessionOf: (id: string) => (id === ME ? ({} as never) : null),
        }),
      ],
    });
    const offer = TestBed.inject(ServerAdminOfferService);

    expect(offer.offerOf(OTHER)).toEqual({
      accounts: 'available',
      passwords: true,
      by: 'homeserver',
    });
    expect(offer.offerOf(ME)).toEqual({
      accounts: 'unreachable',
      passwords: true,
      by: 'sign-in-service',
    });
  });
});
