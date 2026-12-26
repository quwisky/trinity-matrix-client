/** How long one homeserver round-trip of a crypto flow may wait. */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Await `work`, but not forever.
 *
 * Account-data writes resolve only when their echo returns over /sync, so a stalled sync
 * loop leaves them pending indefinitely, though the request has already gone out. Giving up
 * stops the waiting, not the work.
 */
export async function withTimeout<T>(
  work: Promise<T>,
  ms = REQUEST_TIMEOUT_MS,
  failure: string | Error = 'Timed out waiting for the homeserver.',
): Promise<T> {
  // The loser of the race stays pending; without this its later rejection would surface
  // as an unhandled one.
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(typeof failure === 'string' ? new Error(failure) : failure),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
