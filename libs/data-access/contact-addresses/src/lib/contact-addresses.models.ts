import type { UiaPasswordPrompt } from '@trinity/util/matrix';

export interface ContactAddress {
  readonly medium: 'email' | 'msisdn';
  readonly address: string;
}

export type ContactAddressRefusal =
  | 'not-verified'
  | 'in-use'
  | 'cannot-send'
  /** The homeserver has no way to verify a phone number. */
  | 'not-supported'
  /** The server started verifying a phone number in a way Trinity cannot finish. */
  | 'cannot-confirm'
  | 'wrong-code'
  | 'invalid'
  | 'rate-limited'
  | 'unreachable'
  | 'cancelled'
  | 'attempts-exceeded'
  | 'no-usable-stage'
  | 'account-unavailable'
  | 'failed';

export interface ContactAddressRefused {
  readonly kind: 'refused';
  readonly reason: ContactAddressRefusal;
  readonly retryAfterMs?: number;
}

export type ContactAddressesLoad =
  | {
      readonly kind: 'loaded';
      readonly addresses: readonly ContactAddress[];
      readonly canChange: boolean;
    }
  | ContactAddressRefused;

/** A verification the homeserver started for an address that is not on the account yet. */
export interface PendingContactAddress {
  readonly accountId: string;
  readonly sid: string;
  readonly clientSecret: string;
  readonly sendAttempt: number;
  /** A re-authentication session the server already accepted, reused so the next attempt does not ask again. */
  readonly uiaSession?: string;
}

export interface PendingEmail extends PendingContactAddress {
  readonly email: string;
}

export interface PendingPhone extends PendingContactAddress {
  /** ISO 3166-1 alpha-2 code of the country the number is read in. */
  readonly country: string;
  readonly number: string;
  /** The number as the server read it, in international format, for display. */
  readonly formatted: string;
  /** Where the server wants the texted code sent; always https. */
  readonly submitUrl: string;
}

export type EmailLinkResult =
  | { readonly kind: 'sent'; readonly pending: PendingEmail }
  | ContactAddressRefused;

export type PhoneCodeResult =
  | { readonly kind: 'sent'; readonly pending: PendingPhone }
  | ContactAddressRefused;

export type PhoneCodeCheck =
  { readonly kind: 'verified' } | ContactAddressRefused;

/** The re-authentication answers the person gives while an address is added. */
export interface ContactAddressStages {
  readonly password: UiaPasswordPrompt;
  /** Resolves true once the person reports the fallback page finished, false to go back. */
  readonly confirmInBrowser: (step: {
    readonly url: string;
    readonly pending: boolean;
  }) => Promise<boolean>;
}

export type ContactAddressAddResult<P extends PendingContactAddress> =
  | { readonly kind: 'added' }
  /** The address has not been verified yet; retry with this pending address. */
  | { readonly kind: 'not-verified'; readonly pending: P }
  | ContactAddressRefused;

export type ContactAddressRemoveResult =
  | {
      readonly kind: 'removed';
      /** `no-support` means the identity server could not unbind, so the address may stay findable. */
      readonly unbind: 'success' | 'no-support';
    }
  | ContactAddressRefused;
