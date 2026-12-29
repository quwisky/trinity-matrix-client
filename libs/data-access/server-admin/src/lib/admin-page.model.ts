/** One page of an admin list. */
export interface AdminPage<T> {
  readonly items: readonly T[];
  /** The number of items before the next page, as the server gave it; null on the last page. */
  readonly next: string | null;
}

export const PAGE_SIZE = 50;

export interface RawNextPage {
  readonly next_token?: number | string | null;
}

export function nextPage({ next_token }: RawNextPage): string | null {
  return next_token == null ? null : String(next_token);
}
