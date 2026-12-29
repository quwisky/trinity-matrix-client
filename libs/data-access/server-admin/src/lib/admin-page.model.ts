/** One page of an admin list. */
export interface AdminPage<T> {
  readonly items: readonly T[];
  /** The number of items before the next page, as the server gave it; null on the last page. */
  readonly next: string | null;
}

export const PAGE_SIZE = 50;

/** Most lists name the next page `next_token`; the list of rooms, `next_batch`. */
export interface RawNextPage {
  readonly next_token?: number | string | null;
  readonly next_batch?: number | string | null;
}

export function nextPage({
  next_token,
  next_batch,
}: RawNextPage): string | null {
  const next = next_token ?? next_batch;
  return next == null ? null : String(next);
}
