import type { MatrixClient } from 'matrix-js-sdk';
import type { LegacyCallRuntime } from './legacy-call-runtime';

const loaded = new Map<MatrixClient, Promise<LegacyCallRuntime>>();
const started = new Map<MatrixClient, LegacyCallRuntime>();

/** The client's legacy call runtime, loading the SDK's call code on first use. */
export function legacyRuntimeFor(
  client: MatrixClient,
): Promise<LegacyCallRuntime> {
  let runtime = loaded.get(client);
  if (!runtime) {
    runtime = import('./legacy-call-runtime').then(({ attachLegacyCalls }) => {
      const attached = attachLegacyCalls(client);
      started.set(client, attached);
      return attached;
    });
    // A failed chunk load is retried on the next call.
    runtime.catch(() => loaded.delete(client));
    loaded.set(client, runtime);
  }
  return runtime;
}

/** The client's runtime once it runs: from then on its handler sees every live call event itself. */
export function startedLegacyRuntime(
  client: MatrixClient,
): LegacyCallRuntime | undefined {
  return started.get(client);
}

/** Stops the runtime of every client not in `clients`: the SDK's `stopClient` leaves its TURN timer running. */
export function retainLegacyRuntimes(
  clients: readonly (MatrixClient | null)[],
): void {
  for (const [client, runtime] of loaded) {
    if (clients.includes(client)) continue;
    loaded.delete(client);
    started.delete(client);
    runtime.then((attached) => attached.stop()).catch(() => undefined);
  }
}
