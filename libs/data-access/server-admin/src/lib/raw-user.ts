/** A user as the homeserver's admin interface describes them. */
export interface RawUser {
  readonly name: string;
  readonly displayname?: string | null;
  readonly avatar_url?: string | null;
  readonly admin?: boolean | number;
  readonly locked?: boolean;
  readonly deactivated?: boolean | number;
  readonly suspended?: boolean;
  /** In seconds about one user, in milliseconds in the list of users. */
  readonly creation_ts?: number | null;
  readonly appservice_id?: string | null;
}

export function userPath(userId: string): string {
  return `/v2/users/${encodeURIComponent(userId)}`;
}
