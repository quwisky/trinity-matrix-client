import { InjectionToken } from '@angular/core';
import type { AdminGrant } from '@trinity/util/matrix';

/** App-composed, because server administration owns the access an admin sign-in brings back. */
export interface AdminAccessReceiver {
  /** Replaces an earlier access of the same account. */
  begin(grant: AdminGrant): void;
}

export const ADMIN_ACCESS_RECEIVER = new InjectionToken<AdminAccessReceiver>(
  'auth.admin-access-receiver',
);
