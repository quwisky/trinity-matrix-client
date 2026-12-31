import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import { HomeserverCodes } from './homeserver-codes';
import type {
  CodeActions,
  SignUpCode,
  SignUpMode,
} from './sign-up-codes.model';

/** The codes a server accepts for signing up. Every command is cold. */
@Injectable({ providedIn: 'root' })
export class ServerAdminSignUpCodesService implements CodeActions {
  private readonly homeserverCodes = inject(HomeserverCodes);

  codes(accountId: string): Observable<readonly SignUpCode[]> {
    return this.homeserverCodes.codes(accountId);
  }

  create(
    accountId: string,
    limits: { accounts: number | null; days: number | null },
  ): Observable<SignUpCode> {
    return this.homeserverCodes.create(accountId, limits);
  }

  delete(accountId: string, code: string): Observable<void> {
    return this.homeserverCodes.delete(accountId, code);
  }

  signUpMode(accountId: string): Observable<SignUpMode | null> {
    return this.homeserverCodes.signUpMode(accountId);
  }
}
