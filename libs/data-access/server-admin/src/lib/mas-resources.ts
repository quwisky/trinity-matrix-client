import { EMPTY, Observable, expand, map, mergeMap, toArray } from 'rxjs';
import type { MasAdminRequests } from './mas-admin-requests.service';
import { ServerAdminError } from './server-admin-error';

/** What the sign-in service (MAS) answers with: one resource, or a page of them. */
export interface RawAnswer {
  readonly data?: unknown;
  readonly links?: { readonly next?: unknown } | null;
}

interface ResourcePage {
  readonly resources: readonly unknown[];
  /** The place in the list where the next page starts; null on the last page. */
  readonly next: string | null;
}

const PAGE_AFTER = 'page[after]';

/**
 * Reads every page of a list. Fails when any page does. The number of pages is up to the service,
 * so callers limit the time. Cold.
 */
export function allResources(
  requests: MasAdminRequests,
  accountId: string,
  path: string,
  filter: Readonly<Record<string, boolean | string>> = {},
): Observable<readonly unknown[]> {
  const page = (after: string | null): Observable<ResourcePage> =>
    requests
      .get<RawAnswer | null>(accountId, path, {
        ...filter,
        'page[first]': 100,
        ...(after !== null && { [PAGE_AFTER]: after }),
      })
      .pipe(
        map((answer) => {
          if (!Array.isArray(answer?.data)) throw unsupported();
          const next = nextPlace(answer.links?.next);
          // Following it would never end.
          if (next !== null && next === after) throw unsupported();
          return { resources: answer.data, next };
        }),
      );
  return page(null).pipe(
    expand(({ next }) => (next === null ? EMPTY : page(next))),
    mergeMap(({ resources }) => resources),
    toArray(),
  );
}

export function hasHappened(time: unknown): boolean {
  if (time != null && typeof time !== 'string') throw unsupported();
  return time != null;
}

export function unsupported(): ServerAdminError {
  return new ServerAdminError('unsupported');
}

/** Only the place is taken from the address, so the token goes nowhere the server names. */
function nextPlace(next: unknown): string | null {
  if (next == null) return null;
  const place = new URLSearchParams(String(next).split('?')[1]).get(PAGE_AFTER);
  if (!place) throw unsupported();
  return place;
}
