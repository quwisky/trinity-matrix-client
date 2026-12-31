import type { Observable } from 'rxjs';

export interface SignUpCode {
  /** What the server knows it by, which may be the code itself; not to be shown or logged. */
  readonly id: string;
  readonly code: string;
  /** Null for no limit. */
  readonly accountsAllowed: number | null;
  readonly accountsCreated: number;
  /** In milliseconds; null for no end. */
  readonly endsAt: number | null;
  readonly revoked: boolean;
}

/**
 * What signing up asks for: a code, nothing of the kind, or it is turned off. With
 * `no-passwords`, nobody can sign up with a password. With `not-reported`, a code may be asked for
 * all the same: MAS doesn't report every setting that does.
 */
export type SignUpMode =
  'code' | 'open' | 'off' | 'no-passwords' | 'not-reported';

/** What manages sign-up codes, done by whoever keeps the server's accounts. Cold. */
export interface CodeActions {
  codes(accountId: string): Observable<readonly SignUpCode[]>;
  /** The server makes up the code. Null for no limit or no end. */
  create(
    accountId: string,
    limits: { accounts: number | null; days: number | null },
  ): Observable<SignUpCode>;
  /** Deletes it, or revokes it where codes can't be deleted. Succeeds when that was done already. */
  retire(accountId: string, id: string): Observable<void>;
  /** Null when the server's answer says neither. */
  signUpMode(accountId: string): Observable<SignUpMode | null>;
}
