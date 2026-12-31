export interface AdminUserSummary {
  readonly userId: string;
  readonly displayName: string | null;
  readonly avatarMxc: string | null;
  readonly admin: boolean;
  readonly locked: boolean;
  readonly deactivated: boolean;
}

export interface AdminUser extends AdminUserSummary {
  /** Null when the server doesn't say. */
  readonly suspended: boolean | null;
  /** In milliseconds. */
  readonly createdAt: number | null;
  /** The bridge that manages the account. */
  readonly bridgeId: string | null;
  /** Whether its account can be managed; `unknown` when the sign-in service has no such account. */
  readonly manageable: 'yes' | 'unknown' | 'unreachable';
}
