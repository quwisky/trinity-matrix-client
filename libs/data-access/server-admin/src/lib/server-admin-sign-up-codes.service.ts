import { Injectable, inject, untracked } from '@angular/core';
import { Observable, defer } from 'rxjs';
import { HomeserverCodes } from './homeserver-codes';
import { MasCodes } from './mas-codes';
import { ServerAdminSessionsService } from './server-admin-sessions.service';
import type {
  CodeActions,
  SignUpCode,
  SignUpMode,
} from './sign-up-codes.model';

/** The codes a server accepts for signing up. Every command is cold. */
@Injectable({ providedIn: 'root' })
export class ServerAdminSignUpCodesService implements CodeActions {
  private readonly sessions = inject(ServerAdminSessionsService);
  private readonly homeserverCodes = inject(HomeserverCodes);
  private readonly masCodes = inject(MasCodes);

  codes(accountId: string): Observable<readonly SignUpCode[]> {
    return defer(() => this.keeperOf(accountId).codes(accountId));
  }

  create(
    accountId: string,
    limits: { accounts: number | null; days: number | null },
  ): Observable<SignUpCode> {
    return defer(() => this.keeperOf(accountId).create(accountId, limits));
  }

  retire(accountId: string, id: string): Observable<void> {
    return defer(() => this.keeperOf(accountId).retire(accountId, id));
  }

  signUpMode(accountId: string): Observable<SignUpMode | null> {
    return defer(() => this.keeperOf(accountId).signUpMode(accountId));
  }

  private keeperOf(accountId: string): CodeActions {
    return untracked(() => this.sessions.sessionOf(accountId))
      ? this.masCodes
      : this.homeserverCodes;
  }
}
