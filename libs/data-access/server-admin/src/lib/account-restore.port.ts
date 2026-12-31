import { InjectionToken, type Signal } from '@angular/core';

/** App-composed, because Accounts owns bringing the saved accounts back after a start. */
export interface AccountRestorePort {
  readonly state: Signal<{ readonly phase: string }>;
  readonly hasActiveAccount: Signal<boolean>;
  readonly restoringAccountIds: Signal<ReadonlySet<string>>;
}

export const ACCOUNT_RESTORE = new InjectionToken<AccountRestorePort>(
  'server-admin.account-restore',
);
