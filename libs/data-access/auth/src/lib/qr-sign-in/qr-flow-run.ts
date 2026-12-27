import {
  ClientRendezvousFailureReason,
  MSC4108FailureReason,
  RendezvousError,
  type RendezvousFailureListener,
} from 'matrix-js-sdk/lib/rendezvous';
import { Observable, Subscription, take, type Subscriber } from 'rxjs';
import { qrSignInFailureOf, type QrSignInFailure } from './qr-sign-in.model';
import type { QrRendezvousFlow } from './qr-sign-in.adapter';

// Thrown by the SDK's rendezvous session when the homeserver has no MSC4108 endpoint.
const INVALID_RENDEZVOUS_URI = 'Invalid rendezvous URI';
const STOPPED = Symbol('stopped');

/**
 * One subscription's flow. It reports only the first failure, stops at the next step once
 * ended, and on teardown tells the other device unless the flow finished or the channel
 * already ended.
 */
export class FlowRun<S extends { kind: string }> {
  private flow?: QrRendezvousFlow;
  private ended = false;
  private finished = false;
  private channelEnded = false;
  private released = false;
  private outlivesChannel = false;
  private heldFailure: unknown;
  private readonly reads = new Subscription();
  private respond?: (match: boolean) => void;
  /** Set once the flow's outcome stands: a later failure ends with it instead. */
  private failAs?: S;

  /** Send a decline before cancelling, so the other device learns the user stopped. */
  declineOnCancel = false;
  /**
   * Delete the rendezvous session at the end. The existing device leaves that to the new
   * device, which reads the secrets only after the existing device has sent them. The SDK's
   * cancel still deletes it.
   */
  closesSession = true;

  constructor(
    private readonly subscriber: Subscriber<
      S | { kind: 'failed'; reason: QrSignInFailure }
    >,
  ) {}

  readonly onFailure: RendezvousFailureListener = (reason) => {
    if (this.outlivesChannel) {
      this.channelEnded = true;
      this.heldFailure ??= reason;
      return;
    }
    this.fail(reason, true);
  };

  start(body: () => Promise<void>): void {
    body().catch((error: unknown) => {
      if (error !== STOPPED) this.fail(error);
    });
  }

  attach(flow: QrRendezvousFlow): void {
    this.flow = flow;
    if (this.ended) {
      void this.release();
      throw STOPPED;
    }
  }

  /** `discard` receives a value that arrives after the run ended. */
  async step<T>(work: Promise<T>, discard?: (value: T) => void): Promise<T> {
    const value = await work;
    if (this.ended) {
      discard?.(value);
      throw STOPPED;
    }
    return value;
  }

  /** {@link step} for an observable, which teardown unsubscribes. */
  read<T>(source: Observable<T>): Promise<T> {
    return this.step(
      new Promise<T>((resolve, reject) => {
        this.reads.add(
          source.pipe(take(1)).subscribe({
            next: resolve,
            error: reject,
            complete: () =>
              reject(new Error('The sign-in step returned nothing.')),
          }),
        );
      }),
    );
  }

  /**
   * {@link read} for a step that needs no channel, so the channel ending does not stop it.
   * Once it has a value, the outcome `failAs` stands, whatever happens to the channel.
   */
  async readWithoutChannel<T>(source: Observable<T>, failAs: S): Promise<T> {
    this.outlivesChannel = true;
    const value = await this.read(source);
    this.outlivesChannel = false;
    this.failAs = failAs;
    if (this.heldFailure !== undefined) {
      this.fail(this.heldFailure, true);
      throw STOPPED;
    }
    return value;
  }

  /** Resolves with the first answer given after this call; earlier answers are ignored. */
  awaitAnswer(): Promise<boolean> {
    return new Promise((resolve) => (this.respond = resolve));
  }

  answer(match: boolean): void {
    const respond = this.respond;
    this.respond = undefined;
    respond?.(match);
  }

  emit(state: S): void {
    if (!this.ended) this.subscriber.next(state);
  }

  finish(state: S): void {
    this.finished = true;
    this.emit(state);
    this.subscriber.complete();
  }

  fail(error: unknown, channelEnded = false): void {
    if (this.ended) return;
    this.channelEnded ||= channelEnded || error instanceof RendezvousError;
    if (this.failAs) {
      this.subscriber.next(this.failAs);
      this.subscriber.complete();
      return;
    }
    const reason =
      error instanceof RendezvousError
        ? error.code
        : error instanceof Error && error.message === INVALID_RENDEZVOUS_URI
          ? ClientRendezvousFailureReason.HomeserverLacksSupport
          : error;
    this.subscriber.next({
      kind: 'failed',
      reason: qrSignInFailureOf(reason),
    });
    this.subscriber.complete();
  }

  teardown(): void {
    this.ended = true;
    this.reads.unsubscribe();
    this.respond = undefined;
    void this.release();
  }

  private async release(): Promise<void> {
    const flow = this.flow;
    if (!flow || this.released) return;
    this.released = true;
    if (!this.finished && !this.channelEnded) {
      if (this.declineOnCancel) {
        await flow.declineLoginOnExistingDevice().catch(() => undefined);
      }
      await flow
        .cancel(MSC4108FailureReason.UserCancelled)
        .catch(() => undefined);
    }
    if (this.closesSession) await flow.close().catch(() => undefined);
  }
}
