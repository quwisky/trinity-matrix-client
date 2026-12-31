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
 * Only `homeserver`'s answers count: the SDK sends other servers' requests through here too.
 * Answers from its admin interface don't count.
 * `fetch` defaults to the global one, read at each request.
 */
export function watchSuspension(
  fetch: Fetch | undefined,
  homeserver: string,
  report: (suspended: boolean) => void,
): Fetch {
  return async (input, init) => {
    const response = await (fetch ?? globalThis.fetch)(input, init);
    const url = input instanceof Request ? input.url : String(input);
    const target = urlOf(url);
    const home = urlOf(homeserver);
    if (!target || !home || target.origin !== home.origin) return response;
    // A refusal there is about whom the request names, such as a room's admin.
    const adminPath = `${home.pathname.replace(/\/$/, '')}/_synapse/admin/`;
    if (target.pathname.startsWith(adminPath)) return response;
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

/** The parsed URL, or null for one that does not parse (never the homeserver's). */
function urlOf(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}
