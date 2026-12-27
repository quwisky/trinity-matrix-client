import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrustCryptoPort } from '@trinity/data-access/matrix-client';
import {
  ProjectionRuntime,
  type CapabilityHealthFact,
} from '@trinity/runtime/projection';
import { MockProvider } from 'ng-mocks';
import { NEVER, Observable, firstValueFrom, of, throwError } from 'rxjs';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { TrustLifetime, type TrustLifetimeEvent } from './trust-lifetime';
import { TrustService } from './trust.service';
import { TrustVerificationService } from './trust-verification.service';
import { TrustDehydrationService } from './trust-dehydration';

// A failed rebuild is these specs' subject; the runtime's development warning would only add noise.
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('TrustLifetime', () => {
  const activeAccountId = signal<string | null>('@a:example.org');
  let runtime: ProjectionRuntime;
  let service: TrustLifetime;
  let healthFailure: boolean;
  let verificationFailure: boolean;
  let stallHealth: boolean;
  let healthConnections: number;
  let verificationConnections: number;
  let healthRetries: number;
  let verificationRetries: number;
  let releaseHealth: () => void;
  let invalidateHealth: () => void;
  let invalidateVerification: () => void;
  let events: TrustLifetimeEvent[];
  let dehydrationStart: Mock<TrustDehydrationService['start']>;
  const clients = new Map<string, object>();

  const latest = (): CapabilityHealthFact => {
    const event = events
      .filter((candidate) => candidate.kind === 'health')
      .at(-1);
    if (!event || event.kind !== 'health')
      throw new Error('Missing Trust health');
    return event.fact;
  };

  beforeEach(() => {
    activeAccountId.set('@a:example.org');
    healthFailure = false;
    verificationFailure = false;
    stallHealth = false;
    healthConnections = 0;
    verificationConnections = 0;
    healthRetries = 0;
    verificationRetries = 0;
    events = [];
    dehydrationStart = vi
      .fn<TrustDehydrationService['start']>()
      .mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        MockProvider(TrustCryptoPort, {
          activeAccountId,
          forAccount: (id: string) => {
            const client = clients.get(id) ?? { id };
            clients.set(id, client);
            return { client, crypto: null } as never;
          },
        }),
        MockProvider(TrustDehydrationService, { start: dehydrationStart }),
        MockProvider(TrustService, {
          runProjection: () =>
            projection('trust.health', {
              failed: () => healthFailure,
              stalled: () => stallHealth,
              connected: () => (healthConnections += 1),
              controls: (invalidate, release) => {
                invalidateHealth = invalidate;
                releaseHealth = release;
              },
            }),
          retryProjection: () => {
            healthRetries += 1;
            invalidateHealth();
          },
        }),
        MockProvider(TrustVerificationService, {
          runProjection: () =>
            projection('crypto.verification-requests', {
              failed: () => verificationFailure,
              stalled: () => false,
              connected: () => (verificationConnections += 1),
              controls: (invalidate) => {
                invalidateVerification = invalidate;
              },
            }),
          retryProjection: () => {
            verificationRetries += 1;
            invalidateVerification();
          },
        }),
      ],
    });
    runtime = TestBed.inject(ProjectionRuntime);
    service = TestBed.inject(TrustLifetime);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  const run = () => service.run().subscribe((event) => events.push(event));

  it('is cold, acknowledges once, and owns both Trust projections until teardown', () => {
    const source = service.run();
    expect(healthConnections).toBe(0);
    expect(verificationConnections).toBe(0);

    const subscription = source.subscribe((event) => events.push(event));

    expect(latest()).toMatchObject({
      condition: 'available',
      ownership: 'retained',
      preparation: 'acknowledged',
    });
    expect(events.filter((event) => event.kind === 'prepared')).toHaveLength(1);
    expect(healthConnections).toBe(1);
    expect(verificationConnections).toBe(1);
    expect(subscription.closed).toBe(false);
    subscription.unsubscribe();
  });

  it('resumes dehydration once for each Account that attaches', () => {
    activeAccountId.set(null);
    const subscription = run();
    TestBed.tick();
    expect(dehydrationStart).not.toHaveBeenCalled();

    activeAccountId.set('@b:example.org');
    TestBed.tick();
    activeAccountId.set('@c:example.org');
    TestBed.tick();

    expect(dehydrationStart.mock.calls).toEqual([
      [clients.get('@b:example.org'), 'resume'],
      [clients.get('@c:example.org'), 'resume'],
    ]);
    subscription.unsubscribe();
  });

  it('does not resume dehydration again when Trust retries', async () => {
    vi.useFakeTimers();
    healthFailure = true;
    const subscription = run();
    healthFailure = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(latest().condition).toBe('available');

    expect(dehydrationStart).toHaveBeenCalledOnce();
    subscription.unsubscribe();
  });

  it('treats no-Account dormancy as expected and attaches when an Account appears', () => {
    activeAccountId.set(null);
    const subscription = run();
    TestBed.tick();

    expect(latest()).toMatchObject({
      demanded: false,
      condition: 'not-applicable',
      code: 'trust-dormant',
    });
    expect(healthConnections).toBe(0);

    activeAccountId.set('@b:example.org');
    TestBed.tick();
    expect(latest().condition).toBe('available');
    expect(healthConnections).toBe(1);
    subscription.unsubscribe();
  });

  it('retries a failed first preparation quietly and reports nothing once it recovers', async () => {
    vi.useFakeTimers();
    healthFailure = true;
    const subscription = run();
    expect(latest().condition).not.toBe('degraded');

    healthFailure = false;
    await vi.advanceTimersByTimeAsync(1_000);

    expect(latest()).toMatchObject({
      condition: 'available',
      preparation: 'acknowledged',
    });
    expect(
      events.some(
        (event) =>
          event.kind === 'health' && event.fact.condition === 'degraded',
      ),
    ).toBe(false);
    subscription.unsubscribe();
  });

  it('retries quietly for an Account that signs in after the app started without one', async () => {
    vi.useFakeTimers();
    activeAccountId.set(null);
    const subscription = run();
    TestBed.tick();

    for (const accountId of ['@b:example.org', '@c:example.org']) {
      healthFailure = true;
      activeAccountId.set(accountId);
      TestBed.tick();
      // The second quiet retry is the one that finds it working.
      await vi.advanceTimersByTimeAsync(1_000);
      healthFailure = false;
      await vi.advanceTimersByTimeAsync(3_000);
      expect(latest().condition).toBe('available');
    }

    expect(
      events.some(
        (event) =>
          event.kind === 'health' && event.fact.condition === 'degraded',
      ),
    ).toBe(false);
    expect(events.filter((event) => event.kind === 'prepared')).toHaveLength(1);
    subscription.unsubscribe();
  });

  it('reports an initial refresh failure and repairs the retained failed projection only', async () => {
    vi.useFakeTimers();
    healthFailure = true;
    const subscription = run();
    await vi.advanceTimersByTimeAsync(4_000);
    const failed = latest();

    expect(failed).toMatchObject({
      condition: 'degraded',
      ownership: 'retained',
      preparation: 'failed',
      code: 'trust-reconciliation-failed',
    });
    healthFailure = false;

    await expect(
      firstValueFrom(service.recover(failed.context, failed.generation)),
    ).resolves.toEqual({ kind: 'success' });
    // Two quiet startup retries, then the explicit recovery.
    expect(healthRetries).toBe(3);
    expect(verificationRetries).toBe(0);
    expect(healthConnections).toBe(1);
    expect(latest().condition).toBe('available');
    subscription.unsubscribe();
  });

  it('reports a later event failure without releasing ownership and clears it on current success', async () => {
    const subscription = run();
    healthFailure = true;
    invalidateHealth();
    await Promise.resolve();

    expect(latest()).toMatchObject({
      condition: 'degraded',
      ownership: 'retained',
      preparation: 'acknowledged',
    });
    healthFailure = false;
    invalidateHealth();
    await Promise.resolve();
    expect(latest().condition).toBe('available');
    subscription.unsubscribe();
  });

  it('targets a retained verification projection failure without restarting Trust health', async () => {
    vi.useFakeTimers();
    verificationFailure = true;
    const subscription = run();
    await vi.advanceTimersByTimeAsync(4_000);
    const failed = latest();
    expect(failed.condition).toBe('degraded');
    verificationFailure = false;

    await expect(
      firstValueFrom(service.recover(failed.context, failed.generation)),
    ).resolves.toEqual({ kind: 'success' });
    expect(verificationRetries).toBe(3);
    expect(healthRetries).toBe(0);
    expect(healthConnections).toBe(1);
    expect(verificationConnections).toBe(1);
    subscription.unsubscribe();
  });

  it('recreates both Trust projections when owned lifetime was released', async () => {
    const subscription = run();
    releaseHealth();
    const failed = latest();
    expect(failed).toMatchObject({
      condition: 'degraded',
      ownership: 'released',
      code: 'trust-ownership-released',
    });

    await expect(
      firstValueFrom(service.recover(failed.context, failed.generation)),
    ).resolves.toEqual({ kind: 'success' });
    expect(healthConnections).toBe(2);
    expect(verificationConnections).toBe(2);
    expect(latest().condition).toBe('available');
    subscription.unsubscribe();
  });

  it('isolates Accounts and rejects recovery from an obsolete generation', async () => {
    healthFailure = true;
    const subscription = run();
    const failedA = latest();

    healthFailure = false;
    activeAccountId.set('@b:example.org');
    expect(
      await firstValueFrom(
        service.recover(failedA.context, failedA.generation),
      ),
    ).toEqual({ kind: 'unavailable' });
    TestBed.tick();
    expect(latest().context).not.toBe(failedA.context);
    expect(latest().condition).toBe('available');
    subscription.unsubscribe();
  });

  it('bounds preparation without completing the retained session lifetime', () => {
    vi.useFakeTimers();
    stallHealth = true;
    const subscription = run();
    expect(latest().preparation).toBe('pending');

    vi.advanceTimersByTime(10_000);

    expect(latest()).toMatchObject({
      condition: 'degraded',
      ownership: 'retained',
      code: 'trust-preparation-timeout',
    });
    expect(subscription.closed).toBe(false);
    subscription.unsubscribe();
  });

  function projection(
    id: string,
    options: {
      failed: () => boolean;
      stalled: () => boolean;
      connected: () => void;
      controls: (invalidate: () => void, release: () => void) => void;
    },
  ): Observable<void> {
    return new Observable((subscriber) => {
      options.connected();
      let release = (): void => undefined;
      const lease = runtime.activate({
        id,
        scope: { kind: 'active-account' },
        attach: (invalidate) => {
          options.controls(invalidate, () => release());
          return () => undefined;
        },
        reconcile: () =>
          options.stalled()
            ? NEVER
            : options.failed()
              ? throwError(() => new Error('private Trust fault'))
              : of(undefined),
        reset: () => undefined,
      });
      release = () => lease.release();
      subscriber.next();
      return release;
    });
  }
});
