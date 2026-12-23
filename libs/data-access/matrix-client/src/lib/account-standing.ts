import { M_USER_LOCKED, M_USER_SUSPENDED } from '@trinity/util/matrix';

type Fetch = typeof globalThis.fetch;

/** A request that sends an event to a room, which a suspended account is refused. */
const EVENT_SEND = /\/_matrix\/client\/[^?]*\/rooms\/[^/?]+\/send\//;

export function isAccountLocked(error: unknown): boolean {
  return (error as { errcode?: unknown } | null)?.errcode === M_USER_LOCKED;
}

/**
 * Wraps an account's `fetch` to report its suspension: `true` when its homeserver refuses a
 * request with `M_USER_SUSPENDED`, `false` when it accepts an event the account sends.
 * `fetch` defaults to the global one, read at each request.
 */
export function watchSuspension(
  fetch: Fetch | undefined,
  report: (suspended: boolean) => void,
): Fetch {
  return async (input, init) => {
    const response = await (fetch ?? globalThis.fetch)(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (response.status === 403) {
      const body = (await response
        .clone()
        .json()
        .catch(() => null)) as { errcode?: unknown } | null;
      if (body?.errcode === M_USER_SUSPENDED) report(true);
    } else if (response.ok && init?.method === 'PUT' && EVENT_SEND.test(url)) {
      report(false);
    }
    return response;
  };
}
