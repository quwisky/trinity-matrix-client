/** What an admin sign-in brought back. Held in memory only: it can manage the whole server. */
export interface AdminGrant {
  readonly accountId: string;
  readonly homeserverUrl: string;
  readonly accessToken: string;
  readonly refreshToken?: string;
  /** In milliseconds. */
  readonly expiresAt?: number;
  readonly issuer: string;
  readonly clientId: string;
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string;
}
