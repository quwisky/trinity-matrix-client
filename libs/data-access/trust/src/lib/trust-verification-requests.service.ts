import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { ClientEvent, EventType, type MatrixEvent } from 'matrix-js-sdk';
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
  filter,
  finalize,
  from,
  fromEventPattern,
  ignoreElements,
  merge,
  mergeMap,
  startWith,
  switchMap,
  takeWhile,
  tap,
} from 'rxjs';
import {
  TrustCryptoPort,
  type TrustMatrixClient,
} from '@trinity/data-access/matrix-client';
import { displayText } from '@trinity/util/matrix';

/** A notice that an Account which is not on screen is being asked to verify. */
export interface WaitingVerification {
  readonly accountId: string;
  /** Who asks, or null for another of the Account's own devices. */
  readonly otherUserId: string | null;
}

interface UnansweredRequest extends WaitingVerification {
  readonly request: VerificationRequest;
  readonly dismissed: boolean;
}

/** Requests held per Account from other people, and as many again from its own devices. */
export const MAX_HELD = 20;

/** Whether another device or person asked, and nobody has accepted, declined or timed out. */
export function awaitsAnswer(request: VerificationRequest): boolean {
  try {
    return (
      !request.initiatedByMe &&
      // The phase only follows once the answer has been sent.
      !request.accepting &&
      !request.declining &&
      (request.phase === VerificationPhase.Unsent ||
        request.phase === VerificationPhase.Requested)
    );
  } catch {
    // The SDK cannot read the phase of a request already under way through another copy.
    return false;
  }
}

/** Never the Account's own devices, whatever its ignore list says. */
export function isFromIgnoredUser(
  client: TrustMatrixClient,
  request: VerificationRequest,
): boolean {
  return (
    !request.isSelfVerification && client.isUserIgnored(request.otherUserId)
  );
}

/**
 * Unanswered verification requests of every live Account, so one that reaches a background
 * Account, or arrives while another is on screen, is not missed. {@link TrustVerificationService}
 * owns answering, which only the Account on screen can do: it takes the next request from here
 * when that Account comes on screen and when it is done with the one before.
 */
@Injectable({ providedIn: 'root' })
export class TrustVerificationRequestsService {
  private readonly injector = inject(Injector);
  private readonly cryptoPort = inject(TrustCryptoPort);
  /** In the order they arrived. */
  private readonly held = signal<readonly UnansweredRequest[]>([]);

  /** What to say about an Account that is not on screen, or null. */
  readonly waiting = computed<WaitingVerification | null>(() => {
    const active = this.cryptoPort.activeAccountId();
    return ownDeviceFirst(
      this.held().filter(
        ({ accountId, dismissed }) => accountId !== active && !dismissed,
      ),
    );
  });

  /** Owned by the Application Runtime session; releases every listener on unsubscribe. */
  run(): Observable<never> {
    return toObservable(this.cryptoPort.liveAccountIds, {
      injector: this.injector,
    }).pipe(
      switchMap((ids) => {
        this.keep(({ accountId }) => ids.includes(accountId));
        return merge(...ids.map((id) => this.watch(id)));
      }),
      ignoreElements(),
      finalize(() => this.held.set([])),
    );
  }

  /**
   * The request to answer next: the one the notice would name, else a dismissed one. Never
   * another copy of `ended`, whose end the SDK may not show on every copy yet.
   */
  unanswered(
    accountId: string,
    ended: VerificationRequest | null = null,
  ): VerificationRequest | null {
    const client = this.cryptoPort.forAccount(accountId)?.client;
    if (!client) return null;
    const open = this.held().filter(
      ({ accountId: owner, request }) =>
        owner === accountId &&
        awaitsAnswer(request) &&
        !isFromIgnoredUser(client, request) &&
        !(ended && isSameFlow(request, ended)),
    );
    const next =
      ownDeviceFirst(open.filter(({ dismissed }) => !dismissed)) ??
      ownDeviceFirst(open);
    return next?.request ?? null;
  }

  /** Stop showing the notice for this request, which stays unanswered. */
  dismiss(shown: WaitingVerification): void {
    this.held.update((current) =>
      current.map((held) =>
        held === shown ? { ...held, dismissed: true } : held,
      ),
    );
  }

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
        // The SDK adds the event's source as a second argument, which would make this an array.
        (request: VerificationRequest) => request,
      );
      // Only what is held is followed, so a request that is left out must not stay held.
      this.dropUnwanted(accountId, client);
      const ignoring = fromEventPattern<MatrixEvent>(
        (handler) => client.on(ClientEvent.AccountData, handler),
        (handler) => client.off(ClientEvent.AccountData, handler),
        (event: MatrixEvent) => event,
      ).pipe(
        filter((event) => event.getType() === EventType.IgnoredUserList),
        tap(() => this.dropUnwanted(accountId, client)),
        ignoreElements(),
      );
      const held = this.held().filter((entry) => entry.accountId === accountId);
      const earlier = held.length
        ? held.map(({ request }) => request)
        : (crypto?.getVerificationRequestsToDeviceInProgress(accountId) ?? []);
      const followed = merge(from(earlier), received).pipe(
        filter(
          (request) =>
            awaitsAnswer(request) &&
            !isFromIgnoredUser(client, request) &&
            this.hold(accountId, request),
        ),
        mergeMap((request) => this.releaseOnceAnswered(request)),
      );
      return merge(ignoring, followed);
    });
  }

  private releaseOnceAnswered(request: VerificationRequest): Observable<void> {
    return fromEventPattern<void>(
      (handler) => request.on(VerificationRequestEvent.Change, handler),
      (handler) => request.off(VerificationRequestEvent.Change, handler),
    ).pipe(
      startWith(undefined),
      takeWhile(() => awaitsAnswer(request), true),
      tap(() => {
        if (!awaitsAnswer(request)) {
          this.keep((held) => held.request !== request);
        }
      }),
    );
  }

  /** False for another copy of a held request, and once there are too many of its kind. */
  private hold(accountId: string, request: VerificationRequest): boolean {
    const held = this.held();
    if (held.some((entry) => entry.request === request)) return true;
    const alike = held.filter(
      (entry) =>
        entry.accountId === accountId &&
        entry.request.isSelfVerification === request.isSelfVerification,
    );
    if (
      alike.length >= MAX_HELD ||
      alike.some((entry) => isSameFlow(entry.request, request))
    ) {
      return false;
    }
    this.held.set([
      ...held,
      {
        accountId,
        otherUserId: request.isSelfVerification
          ? null
          : (displayText(request.otherUserId) ?? ''),
        request,
        dismissed: false,
      },
    ]);
    return true;
  }

  private dropUnwanted(accountId: string, client: TrustMatrixClient): void {
    this.keep(
      (entry) =>
        entry.accountId !== accountId ||
        (awaitsAnswer(entry.request) &&
          !isFromIgnoredUser(client, entry.request)),
    );
  }

  private keep(wanted: (held: UnansweredRequest) => boolean): void {
    this.held.update((current) => current.filter(wanted));
  }
}

function isSameFlow(a: VerificationRequest, b: VerificationRequest): boolean {
  return a.otherUserId === b.otherUserId && a.transactionId === b.transactionId;
}

function ownDeviceFirst(
  held: readonly UnansweredRequest[],
): UnansweredRequest | null {
  return (
    held.find(({ request }) => request.isSelfVerification) ?? held[0] ?? null
  );
}
