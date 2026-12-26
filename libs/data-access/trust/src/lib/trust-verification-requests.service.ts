import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import {
  CryptoEvent,
  VerificationPhase,
  VerificationRequestEvent,
  type VerificationRequest,
} from 'matrix-js-sdk/lib/crypto-api';
import {
  EMPTY,
  Observable,
  defer,
  exhaustMap,
  filter,
  finalize,
  from,
  fromEventPattern,
  ignoreElements,
  map,
  merge,
  startWith,
  switchMap,
  takeWhile,
} from 'rxjs';
import { TrustCryptoPort } from '@trinity/data-access/matrix-client';

interface UnansweredRequest {
  readonly request: VerificationRequest;
  readonly dismissed: boolean;
}

/** Whether another device or person asked, and nobody has accepted, declined or timed out. */
export function awaitsAnswer(request: VerificationRequest): boolean {
  try {
    return (
      !request.initiatedByMe &&
      (request.phase === VerificationPhase.Unsent ||
        request.phase === VerificationPhase.Requested)
    );
  } catch {
    // The SDK cannot read the phase of a request already under way through another copy.
    return false;
  }
}

/**
 * Unanswered verification requests of every live Account, so one that reaches a background
 * Account is not missed. {@link TrustVerificationService} owns answering, which only the
 * Account on screen can do: it takes the request from here when that Account comes on screen.
 */
@Injectable({ providedIn: 'root' })
export class TrustVerificationRequestsService {
  private readonly injector = inject(Injector);
  private readonly cryptoPort = inject(TrustCryptoPort);
  private readonly requests = signal<ReadonlyMap<string, UnansweredRequest>>(
    new Map(),
  );

  /** An Account that is not on screen and is being asked to verify, or null. */
  readonly waitingAccountId = computed(() => {
    const active = this.cryptoPort.activeAccountId();
    const waiting = [...this.requests()].find(
      ([accountId, { dismissed }]) => accountId !== active && !dismissed,
    );
    return waiting?.[0] ?? null;
  });

  /** Owned by the Application Runtime session; releases every listener on unsubscribe. */
  run(): Observable<never> {
    return toObservable(this.cryptoPort.liveAccountIds, {
      injector: this.injector,
    }).pipe(
      switchMap((ids) => {
        this.retain(ids);
        return merge(...ids.map((id) => this.watch(id)));
      }),
      ignoreElements(),
      finalize(() => this.requests.set(new Map())),
    );
  }

  unanswered(accountId: string): VerificationRequest | null {
    return this.requests().get(accountId)?.request ?? null;
  }

  /** Stop naming the Account for this request, which stays unanswered. */
  dismiss(accountId: string): void {
    const waiting = this.requests().get(accountId);
    if (waiting) this.set(accountId, { ...waiting, dismissed: true });
  }

  /** Follow one request at a time, as the dialog does; the first one keeps its place. */
  private watch(accountId: string): Observable<void> {
    return defer(() => {
      const context = this.cryptoPort.forAccount(accountId);
      if (!context) return EMPTY;
      const { client, crypto } = context;
      const received = fromEventPattern<VerificationRequest>(
        (handler) =>
          client.on(CryptoEvent.VerificationRequestReceived, handler),
        (handler) =>
          client.off(CryptoEvent.VerificationRequestReceived, handler),
      );
      const held = this.unanswered(accountId);
      const earlier = held
        ? [held]
        : (crypto?.getVerificationRequestsToDeviceInProgress(accountId) ?? []);
      return merge(from(earlier), received).pipe(
        filter(awaitsAnswer),
        exhaustMap((request) => this.follow(accountId, request)),
      );
    });
  }

  private follow(
    accountId: string,
    request: VerificationRequest,
  ): Observable<void> {
    return fromEventPattern<void>(
      (handler) => request.on(VerificationRequestEvent.Change, handler),
      (handler) => request.off(VerificationRequestEvent.Change, handler),
    ).pipe(
      startWith(undefined),
      map(() => awaitsAnswer(request)),
      takeWhile(Boolean, true),
      map((waiting) => {
        if (!waiting) {
          this.set(accountId, null);
        } else if (this.unanswered(accountId) !== request) {
          this.set(accountId, { request, dismissed: false });
        }
      }),
    );
  }

  private set(accountId: string, waiting: UnansweredRequest | null): void {
    this.requests.update((current) => {
      const next = new Map(current);
      if (waiting) next.set(accountId, waiting);
      else next.delete(accountId);
      return next;
    });
  }

  /** Drop Accounts that are no longer live. */
  private retain(ids: readonly string[]): void {
    this.requests.update(
      (current) => new Map([...current].filter(([id]) => ids.includes(id))),
    );
  }
}
