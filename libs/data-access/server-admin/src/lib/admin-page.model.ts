/** One page of an admin list. */
export interface AdminPage<T> {
  readonly items: readonly T[];
  /** The number of items before the next page, as the server gave it; null on the last page. */
  readonly next: string | null;
}
