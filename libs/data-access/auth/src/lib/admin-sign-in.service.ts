import { Injectable, inject } from '@angular/core';
import type { ValidatedAuthMetadata } from 'matrix-js-sdk';
import { Observable, defer, map, switchMap, take } from 'rxjs';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { SessionStorageService } from '@trinity/platform-native';
import {
  type AdminGrant,
  accountUnavailableError,
  type OidcSessionBinding,
} from '@trinity/util/matrix';
import { isMasTokenEndpoint } from './account-server-api-lookup';
import { AuthService } from './auth.service';
import {
  OidcClientService,
  type OidcGrantContext,
} from './oidc-client.service';
import { matchesPinnedProvider } from './pinned-provider';
import { providerOutside, type OutsideProvider } from './provider-outside';
import { SignInRedirectService } from './sign-in-redirect.service';

/** Synapse's and MAS's admin rights. Without a device scope, the account gets no new device. */
export const ADMIN_SCOPE =
  'urn:matrix:client:api:* urn:synapse:admin:* urn:mas:admin';

/** The sign-in page of an account's server, checked and ready to open. */
export interface AdminSignInPage {
  readonly accountId: string;
  readonly baseUrl: string;
  readonly metadata: ValidatedAuthMetadata;
  /** Must be confirmed by the person first; null when it needn't be. */
  readonly outside: OutsideProvider | null;
}

/**
 * A separate sign-in that asks a server's Matrix Authentication Service (MAS) for admin
 * rights. It never adds or changes an account, and its tokens are returned, never stored.
 */
@Injectable({ providedIn: 'root' })
export class AdminSignInService {
  private readonly auth = inject(AuthService);
  private readonly matrix = inject(MatrixClientService);
  private readonly oidc = inject(OidcClientService);
  private readonly redirect = inject(SignInRedirectService);
  private readonly storage = inject(SessionStorageService);

  /** Errors when the server can't be asked, or doesn't sign in through MAS. */
  find(accountId: string): Observable<AdminSignInPage> {
    return defer(() => this.storage.record(accountId)).pipe(
      take(1),
      switchMap((record) => {
        const baseUrl =
          this.matrix.clientFor(accountId)?.baseUrl ?? record?.baseUrl;
        if (!baseUrl) throw accountUnavailableError();
        return this.auth.getDelegatedAuthConfig(baseUrl).pipe(
          map((metadata) => {
            if (!metadata || !isMasTokenEndpoint(metadata.token_endpoint)) {
              throw new Error("The server's sign-in grants no admin rights.");
            }
            return {
              accountId,
              baseUrl,
              metadata,
              outside: outsideProvider(accountId, metadata, record?.oidc),
            };
          }),
        );
      }),
    );
  }

  /** `returnPath` is the admin page to come back to; `''` for the directory. */
  open(page: AdminSignInPage, returnPath: string): Observable<void> {
    return this.redirect.startOidc({
      baseUrl: page.baseUrl,
      metadata: page.metadata,
      scope: ADMIN_SCOPE,
      expectedUserId: page.accountId,
      adminReturnPath: returnPath,
    });
  }

  /** Fails with SignedInAsOtherError, and revokes the tokens, when somebody else signed in. */
  complete(
    code: string,
    context: OidcGrantContext,
    accountId: string,
  ): Observable<AdminGrant> {
    return this.oidc.completeAdminGrant(code, context, accountId);
  }
}

/** Null too for the provider the account signed in with, wherever it is. */
function outsideProvider(
  accountId: string,
  metadata: ValidatedAuthMetadata,
  binding: OidcSessionBinding | undefined,
): OutsideProvider | null {
  if (binding && matchesPinnedProvider(metadata, binding)) return null;
  const serverName = accountId.slice(accountId.indexOf(':') + 1);
  return providerOutside(metadata, serverName);
}
