import { InjectionToken } from '@angular/core';
import type { Observable } from 'rxjs';

/** Who signs a server's accounts in: an OAuth provider, or the server itself (`legacy`). */
export type ServerSignInKind = 'oauth' | 'legacy' | 'unknown';

/** What an admin sign-in brought back. Held in memory only: it can manage the whole server. */
export interface AdminGrant {
  readonly accountId: string;
  readonly homeserverUrl: string;
  readonly accessToken: string;
  readonly refreshToken?: string;
  /** In milliseconds. */
  readonly expiresAt?: number;
  readonly issuer: string;
  readonly clientId: string;
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string;
}

/** App-composed, because Accounts owns how a server signs in. */
export interface ServerSignInPort {
  /** `unknown` when the server could not be asked. */
  accountManagementFor(accountId: string): Observable<{
    readonly kind: ServerSignInKind;
    /** Whether the provider is a Matrix Authentication Service, which grants admin rights. */
    readonly isMas?: boolean;
  }>;
}

export const SERVER_SIGN_IN = new InjectionToken<ServerSignInPort>(
  'server-admin.server-sign-in',
);
