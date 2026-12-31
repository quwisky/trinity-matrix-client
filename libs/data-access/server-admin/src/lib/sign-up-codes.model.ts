import type { Observable } from 'rxjs';

export interface SignUpCode {
  readonly code: string;
  /** Null for no limit. */
  readonly accountsAllowed: number | null;
  readonly accountsCreated: number;
  /** In milliseconds; null for no end. */
  readonly endsAt: number | null;
}

/** What signing up asks for: a code, nothing of the kind, or it is turned off. */
export type SignUpMode = 'code' | 'open' | 'off';

/** What manages sign-up codes, done by whoever keeps the server's accounts. Cold. */
export interface CodeActions {
  codes(accountId: string): Observable<readonly SignUpCode[]>;
  /** The server makes up the code. Null for no limit or no end. */
  create(
    accountId: string,
    limits: { accounts: number | null; days: number | null },
  ): Observable<SignUpCode>;
  /** Also succeeds when the code is already gone. */
  delete(accountId: string, code: string): Observable<void>;
  /** Null when the server's answer says neither. */
  signUpMode(accountId: string): Observable<SignUpMode | null>;
}
