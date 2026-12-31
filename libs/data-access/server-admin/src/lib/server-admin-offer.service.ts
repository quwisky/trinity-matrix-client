import { Injectable, inject } from '@angular/core';
import { ServerAdminSessionsService } from './server-admin-sessions.service';

export interface ServerAdminOffer {
  /** Whether accounts and sign-up codes can be managed. */
  readonly accounts: 'checking' | 'available' | 'unreachable';
  /** Whether people sign in with passwords. */
  readonly passwords: boolean;
  /** Who does it, which changes what some actions mean. */
  readonly by: 'homeserver' | 'sign-in-service';
}

const BY_HOMESERVER: ServerAdminOffer = {
  accounts: 'available',
  passwords: true,
  by: 'homeserver',
};

// shortcut: accounts and codes can't be managed through MAS, until its requests are built.
const BY_SIGN_IN_SERVICE: ServerAdminOffer = {
  accounts: 'unreachable',
  passwords: true,
  by: 'sign-in-service',
};

/** What an account can manage on its server. */
@Injectable({ providedIn: 'root' })
export class ServerAdminOfferService {
  private readonly sessions = inject(ServerAdminSessionsService);

  /** Reads signals. */
  offerOf(accountId: string): ServerAdminOffer {
    return this.sessions.sessionOf(accountId)
      ? BY_SIGN_IN_SERVICE
      : BY_HOMESERVER;
  }
}
