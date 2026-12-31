import type { Observable } from 'rxjs';

export interface NewAccount {
  readonly username: string;
  /** Empty for none. */
  readonly displayName: string;
  /** Null where nobody has one. */
  readonly password: string | null;
}

/**
 * `taken` and `refused` are about the username; nothing was created then. `under-way` is about
 * an earlier request for the same account that has no answer yet; nothing was sent then.
 */
export type NewAccountAnswer =
  | { readonly kind: 'created'; readonly userId: string }
  | {
      /** Setting its password failed, as `password` says. */
      readonly kind: 'created-without-password';
      readonly userId: string;
      readonly password: 'refused' | 'failed' | 'uncertain';
    }
  | { readonly kind: 'taken' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'under-way' };

/** `under-way` as in {@link NewAccountAnswer}. */
export type ReactivationAnswer = 'reactivated' | 'already-active' | 'under-way';

/** `devices-remain`: the password was reset, but signing out their devices failed. */
export type PasswordResetAnswer = 'reset' | 'devices-remain';

/**
 * `may-return`: they were signed out, but the sign-in service still has sessions of them, or may
 * have, and so may bring them back.
 */
export type SignOutAnswer = 'signed-out' | 'may-return';

/** What changes an account itself, done by whoever keeps the server's accounts. Cold. */
export interface AccountActions {
  create(accountId: string, account: NewAccount): Observable<NewAccountAnswer>;
  /** `newPassword` is null where nobody has one. */
  reactivate(
    accountId: string,
    userId: string,
    newPassword: string | null,
  ): Observable<ReactivationAnswer>;
  setLocked(
    accountId: string,
    userId: string,
    locked: boolean,
  ): Observable<void>;
  resetPassword(
    accountId: string,
    userId: string,
    change: { newPassword: string; signOutDevices: boolean },
  ): Observable<PasswordResetAnswer>;
  signOutDevices(
    accountId: string,
    userId: string,
    deviceIds: readonly string[],
  ): Observable<SignOutAnswer>;
  deactivate(accountId: string, userId: string): Observable<void>;
}
