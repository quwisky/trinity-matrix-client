import type { Observable } from 'rxjs';

export type AccountRestoreFailure =
  | 'transient-network'
  | 'corrupt-local-state'
  | 'crypto-failure'
  /** A keyed crypto store whose key is missing; only a new-device sign-in helps. */
  | 'crypto-store-key-lost'
  /** A crypto store made by the other backend (native or WASM); sign out and in again. */
  | 'crypto-backend-mismatch'
  /** A native crypto store that cannot be opened right now (busy, timed out); retry. */
  | 'crypto-store-unavailable'
  /** The OS keychain cannot be reached right now; retry once it is unlocked. */
  | 'secure-storage-unavailable'
  /** A defect in a background restore; a retry may still bring the Account back. */
  | 'unexpected';

export type AccountRuntimeOperation =
  | 'restoring-accounts'
  | 'establishing-account'
  | 'switching-account'
  | 'signing-out-account'
  | 'deleting-account'
  | 'resetting-installation';

/** Callbacks used by a caller coordinating work around an Active Account switch. */
export interface AccountSwitchCoordination {
  /** Cancellable work that must settle before Account adapter preparation begins. */
  readonly prepare: () => Observable<void>;
  /** The adapter is ready and Account Runtime is crossing into its owned commit. */
  readonly onCommitStarted?: () => void;
}

export type AccountLifecycleOperation = Extract<
  AccountRuntimeOperation,
  'signing-out-account' | 'deleting-account' | 'resetting-installation'
>;

export type AccountRestoreRole = 'active' | 'inactive';

interface AccountRestoreOutcomeBase {
  readonly accountId: string;
  readonly role: AccountRestoreRole;
}

export type AccountRestoreOutcome =
  | (AccountRestoreOutcomeBase & { readonly kind: 'ready' })
  | (AccountRestoreOutcomeBase & {
      readonly kind: 'reauthentication-required';
    })
  | (AccountRestoreOutcomeBase & { readonly kind: 'timed-out' })
  | (AccountRestoreOutcomeBase & {
      readonly kind: 'failed';
      readonly failure: AccountRestoreFailure;
    });

interface AccountRestoreResultBase {
  readonly accounts: readonly AccountRestoreOutcome[];
}

export type AccountRestoreResult =
  | (AccountRestoreResultBase & { readonly kind: 'no-accounts' })
  | (AccountRestoreResultBase & {
      readonly kind: 'local-state-unavailable';
    })
  | (AccountRestoreResultBase & {
      readonly kind: 'restored';
      readonly activeAccountId: string;
    })
  | (AccountRestoreResultBase & {
      readonly kind: 'restored-with-inactive-failures';
      readonly activeAccountId: string;
    })
  | (AccountRestoreResultBase & {
      readonly kind: 'active-account-unavailable';
      readonly activeAccountId: string;
    })
  | (AccountRestoreResultBase & {
      readonly kind: 'transition-in-progress';
      readonly operation: AccountRuntimeOperation;
    });

export type AccountEstablishmentPlacement = 'active' | 'inactive';

export type AccountEstablishmentIntent =
  | {
      readonly placement: 'active';
      readonly liveAccounts: 'keep' | 'replace';
      readonly accountRecord: 'upsert' | 'new';
      /**
       * Read just before placement. False keeps the started account live but inactive and
       * leaves the live accounts as they are: the person who asked has moved on.
       */
      readonly placementWanted?: () => boolean;
    }
  | {
      readonly placement: 'inactive';
      readonly liveAccounts: 'keep';
      readonly accountRecord: 'upsert' | 'new';
    };

/** One exact inactive-Account retry; unavailable means it is no longer retryable. */
export type InactiveAccountRestoreRetryOutcome =
  | AccountRestoreOutcome
  | { readonly kind: 'unavailable' }
  | {
      readonly kind: 'transition-in-progress';
      readonly operation: AccountRuntimeOperation;
    };

export type AccountEstablishmentFailure =
  | 'account-already-stored'
  | 'homeserver-mismatch'
  | 'active-account-required'
  | 'local-state-unavailable'
  | 'reauthentication-required'
  | 'transient-network'
  | 'crypto-failure'
  | 'crypto-store-key-lost'
  | 'crypto-backend-mismatch'
  | 'crypto-store-unavailable'
  | 'secure-storage-unavailable'
  /** No usable keychain, and the person chose not to store the secrets unprotected. */
  | 'unprotected-storage-declined';

/** A failure, plus the server the Account is saved under when a sign-in used another one. */
export type AccountEstablishmentFailureDetail =
  | {
      readonly failure: Exclude<
        AccountEstablishmentFailure,
        'homeserver-mismatch'
      >;
    }
  | {
      readonly failure: 'homeserver-mismatch';
      readonly storedBaseUrl: string;
    };

interface AccountEstablishmentOutcomeBase {
  readonly accountId: string;
  readonly placement: AccountEstablishmentPlacement;
}

export type AccountEstablishmentOutcome =
  | (AccountEstablishmentOutcomeBase & { readonly kind: 'ready' })
  | (AccountEstablishmentOutcomeBase &
      AccountEstablishmentFailureDetail & { readonly kind: 'failed' })
  | (AccountEstablishmentOutcomeBase & {
      readonly kind: 'transition-in-progress';
    });

export type AccountSwitchFailure =
  | 'account-unavailable'
  | 'local-state-unavailable'
  | 'workspace-transition-failed';

export type AccountSwitchOutcome =
  | {
      readonly kind: 'ready';
      readonly accountId: string;
    }
  | {
      readonly kind: 'failed';
      readonly accountId: string;
      readonly failure: AccountSwitchFailure;
    }
  | {
      readonly kind: 'transition-in-progress';
      readonly accountId: string;
      readonly operation: AccountRuntimeOperation;
    };

export type AccountCleanupScope =
  | 'notifications'
  | 'provider-session'
  | 'matrix-session'
  | 'crypto-and-cache'
  | 'account-registry'
  | 'drafts'
  | 'indexed-db'
  | 'secure-storage'
  | 'preferences'
  | 'service-worker'
  | 'shared-files';

export type AccountCleanupRecovery =
  'retry-sign-out' | 'retry-installation-reset' | 'restart-application';

export interface AccountCleanupIssue {
  readonly scope: AccountCleanupScope;
  readonly recovery: AccountCleanupRecovery;
}

/** A cleanup scope whose underlying operation may still settle after observation ended. */
export interface AccountCleanupPending {
  readonly scope: AccountCleanupScope;
  readonly recovery: AccountCleanupRecovery;
}

interface AccountSignOutResultBase {
  readonly accountId: string;
  readonly activeAccountId: string | null;
  readonly remainingAccountIds: readonly string[];
}

export type AccountSignOutOutcome =
  | (AccountSignOutResultBase & { readonly kind: 'ready' })
  | (AccountSignOutResultBase & {
      readonly kind: 'partial-cleanup';
      readonly issues: readonly AccountCleanupIssue[];
    })
  | {
      readonly kind: 'uncertain-cleanup';
      readonly accountId: string;
      readonly issues: readonly AccountCleanupIssue[];
      readonly pending: readonly AccountCleanupPending[];
    }
  | {
      readonly kind: 'failed';
      readonly accountId: string;
      readonly failure: 'account-unavailable' | 'local-state-unavailable';
      readonly recovery: 'retry-sign-out';
    }
  | {
      readonly kind: 'transition-in-progress';
      readonly accountId: string;
      readonly operation: AccountRuntimeOperation;
    };

export type InstallationResetOutcome =
  | { readonly kind: 'ready' }
  | {
      readonly kind: 'partial-cleanup';
      readonly issues: readonly AccountCleanupIssue[];
    }
  | {
      readonly kind: 'uncertain-cleanup';
      readonly issues: readonly AccountCleanupIssue[];
      readonly pending: readonly AccountCleanupPending[];
    }
  | {
      readonly kind: 'transition-in-progress';
      readonly operation: AccountRuntimeOperation;
    };

export type AccountLifecycleState =
  | { readonly phase: 'idle' }
  | {
      readonly phase: 'running';
      readonly attempt: number;
      readonly operation: AccountLifecycleOperation;
      readonly outcome: AccountSignOutOutcome | InstallationResetOutcome;
    }
  | {
      readonly phase: 'settled';
      readonly attempt: number;
      readonly operation: AccountLifecycleOperation;
      readonly outcome: AccountSignOutOutcome | InstallationResetOutcome;
    };

export type AccountRuntimeState =
  | { readonly phase: 'idle' }
  | {
      readonly phase: 'restoring';
      readonly activeAccountId: string | null;
      readonly totalAccounts: number;
      readonly outcomes: readonly AccountRestoreOutcome[];
    }
  | {
      readonly phase: 'cancelled';
      readonly activeAccountId: string | null;
      readonly totalAccounts: number;
      readonly outcomes: readonly AccountRestoreOutcome[];
    }
  | {
      readonly phase: 'failed';
      readonly activeAccountId: string | null;
      readonly totalAccounts: number;
      readonly outcomes: readonly AccountRestoreOutcome[];
    }
  | { readonly phase: 'settled'; readonly result: AccountRestoreResult }
  | {
      readonly phase: 'establishing';
      readonly accountId: string;
      readonly placement: AccountEstablishmentPlacement;
    }
  | {
      readonly phase: 'establishment-settled';
      readonly outcome: AccountEstablishmentOutcome;
    }
  | {
      readonly phase: 'establishment-cancelled' | 'establishment-failed';
      readonly accountId: string;
      readonly placement: AccountEstablishmentPlacement;
    }
  | { readonly phase: 'switching'; readonly accountId: string }
  | {
      readonly phase: 'switch-settled';
      readonly outcome: AccountSwitchOutcome;
    }
  | {
      readonly phase: 'switch-cancelled' | 'switch-failed';
      readonly accountId: string;
    };

/** A sign-in that created a device this installation had not used for the Account. */
export interface NewDeviceEstablishment {
  readonly accountId: string;
  readonly deviceId: string;
}
