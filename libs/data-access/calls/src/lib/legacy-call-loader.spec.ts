import type { MatrixClient } from 'matrix-js-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  legacyRuntimeFor,
  retainLegacyRuntimes,
  startedLegacyRuntime,
} from './legacy-call-loader';

const attach = vi.hoisted(() =>
  vi.fn((client: unknown) => ({ client, stop: vi.fn() })),
);

vi.mock('./legacy-call-runtime', () => ({ attachLegacyCalls: attach }));

describe('legacy call loader', () => {
  const a = {} as MatrixClient;
  const b = {} as MatrixClient;

  afterEach(() => {
    retainLegacyRuntimes([]);
    attach.mockClear();
  });

  it('attaches each client once', async () => {
    expect(await legacyRuntimeFor(a)).toBe(await legacyRuntimeFor(a));
    expect(attach).toHaveBeenCalledExactlyOnceWith(a);
  });

  it('reports a runtime as started only once it is attached', async () => {
    const loading = legacyRuntimeFor(a);
    expect(startedLegacyRuntime(a)).toBeUndefined();
    const runtime = await loading;
    expect(startedLegacyRuntime(a)).toBe(runtime);
    retainLegacyRuntimes([]);
    expect(startedLegacyRuntime(a)).toBeUndefined();
  });

  it('stops the runtimes of clients that are gone', async () => {
    const kept = await legacyRuntimeFor(a);
    const gone = await legacyRuntimeFor(b);

    retainLegacyRuntimes([a, null]);
    await Promise.resolve();

    expect(gone.stop).toHaveBeenCalledOnce();
    expect(kept.stop).not.toHaveBeenCalled();
    expect(await legacyRuntimeFor(b)).not.toBe(gone);
  });
});
