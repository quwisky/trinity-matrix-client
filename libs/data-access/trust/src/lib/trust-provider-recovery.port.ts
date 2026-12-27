import { InjectionToken } from '@angular/core';
import { of, type Observable } from 'rxjs';

/** Provider metadata Trust needs to deep-link an externally managed recovery action. */
export interface TrustProviderManagement {
  readonly url: string;
  readonly actionsSupported: readonly string[];
}

/**
 * The provider's page for the first of `actions` it supports, or null when it supports none or
 * gives no usable address.
 */
export function providerActionUrl(
  management: TrustProviderManagement,
  actions: readonly string[],
  params: Readonly<Record<string, string>> = {},
): string | null {
  const action = actions.find((name) =>
    management.actionsSupported.includes(name),
  );
  if (!action) return null;
  let url: URL;
  try {
    url = new URL(management.url);
  } catch {
    return null;
  }
  url.searchParams.set('action', action);
  for (const [name, value] of Object.entries(params)) {
    url.searchParams.set(name, value);
  }
  return url.toString();
}

/** A page where the person confirms a Trust change for an account without a password. */
export interface TrustBrowserStep {
  readonly url: string;
  /** The server still waits for it after the person said they finished. */
  readonly pending: boolean;
}

/** Resolves true once the person says they confirmed, false to cancel. */
export type TrustBrowserConfirmation = (
  step: TrustBrowserStep,
) => Promise<boolean>;

/** App-composed Accounts integration; Trust never imports authentication lifecycle code. */
export interface TrustProviderRecoveryPort {
  accountManagement(): Observable<TrustProviderManagement | null>;
}

const NO_PROVIDER_RECOVERY: TrustProviderRecoveryPort = {
  accountManagement: () => of(null),
};

export const TRUST_PROVIDER_RECOVERY =
  new InjectionToken<TrustProviderRecoveryPort>('trust.provider-recovery', {
    factory: () => NO_PROVIDER_RECOVERY,
  });
