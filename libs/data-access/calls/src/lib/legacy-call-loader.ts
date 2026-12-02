import type { MatrixClient } from 'matrix-js-sdk';
import type { LegacyCallRuntime } from './legacy-call-runtime';

const loaded = new Map<MatrixClient, Promise<LegacyCallRuntime>>();

/** The client's legacy call runtime, loading the SDK's call code on first use. */
export function legacyRuntimeFor(
  client: MatrixClient,
): Promise<LegacyCallRuntime> {
  let runtime = loaded.get(client);
  if (!runtime) {
    runtime = import('./legacy-call-runtime').then(({ attachLegacyCalls }) =>
      attachLegacyCalls(client),
    );
    // A failed chunk load is retried on the next call.
    runtime.catch(() => loaded.delete(client));
    loaded.set(client, runtime);
  }
  return runtime;
}

/** Stops the runtime of every client not in `clients`: the SDK's `stopClient` leaves its TURN timer running. */
export function retainLegacyRuntimes(
  clients: readonly (MatrixClient | null)[],
): void {
  for (const [client, runtime] of loaded) {
    if (clients.includes(client)) continue;
    loaded.delete(client);
    runtime.then((started) => started.stop()).catch(() => undefined);
  }
}
