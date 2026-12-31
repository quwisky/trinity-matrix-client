import { EMPTY, Observable, defer, expand, map, mergeMap, toArray } from 'rxjs';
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

/** An answer of the sign-in service that is not as documented. */
export class UnreadableAnswerError extends Error {
  constructor() {
    super("The sign-in service's answer could not be read.");
    this.name = 'UnreadableAnswerError';
  }
}

const PAGE_AFTER = 'page[after]';
const PAGE_SIZE = 100;

/**
 * Reads every page of a list. Fails when any page does: with `unsupported` when there is no list
 * at all, and with an {@link UnreadableAnswerError} when its pages don't fit together. The number
 * of pages is up to the service, so callers limit the time. Cold.
 */
export function allResources(
  requests: MasAdminRequests,
  accountId: string,
  path: string,
  filter: Readonly<Record<string, boolean | string>> = {},
): Observable<readonly unknown[]> {
  const page = (
    after: string | null,
    seen: ReadonlySet<string>,
  ): Observable<ResourcePage> =>
    requests
      .get<RawAnswer | null>(accountId, path, {
        ...filter,
        'page[first]': PAGE_SIZE,
        ...(after !== null && { [PAGE_AFTER]: after }),
      })
      .pipe(
        map((answer) => {
          if (!Array.isArray(answer?.data)) {
            throw after === null ? unsupported() : new UnreadableAnswerError();
          }
          const next = nextPlace(answer.links?.next);
          // Following it would never end.
          if (next !== null && seen.has(next)) {
            throw new UnreadableAnswerError();
          }
          return { resources: answer.data, next };
        }),
      );
  return defer(() => {
    const seen = new Set<string>();
    return page(null, seen).pipe(
      expand(({ next }) =>
        next === null ? EMPTY : page(next, seen.add(next)),
      ),
      mergeMap(({ resources }) => resources),
      toArray(),
    );
  });
}

/** Only the first page, for a list whose items leave it once they are dealt with. Cold. */
export function firstResources(
  requests: MasAdminRequests,
  accountId: string,
  path: string,
  filter: Readonly<Record<string, boolean | string>>,
): Observable<{
  readonly resources: readonly unknown[];
  readonly isLast: boolean;
}> {
  return requests
    .get<RawAnswer | null>(accountId, path, {
      ...filter,
      'page[first]': PAGE_SIZE,
    })
    .pipe(
      map((answer) => {
        if (!Array.isArray(answer?.data)) throw unsupported();
        return { resources: answer.data, isLast: answer.links?.next == null };
      }),
    );
}

export function unsupported(): ServerAdminError {
  return new ServerAdminError('unsupported');
}

/** Only the place is taken from the address, so the token goes nowhere the server names. */
function nextPlace(next: unknown): string | null {
  if (next == null) return null;
  const place = new URLSearchParams(String(next).split('?')[1]).get(PAGE_AFTER);
  if (!place) throw new UnreadableAnswerError();
  return place;
}
