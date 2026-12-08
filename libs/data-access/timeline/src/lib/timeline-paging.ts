import { signal, type Signal } from '@angular/core';
import { Direction, type MatrixClient, type Room } from 'matrix-js-sdk';
import {
  Observable,
  Subject,
  catchError,
  defer,
  finalize,
  from,
  map,
  of,
  switchMap,
  take,
  tap,
  timeout,
} from 'rxjs';
import { scrollbackLive } from './live-scrollback';
import type { MessageView } from './message-presentation';

const SCROLLBACK = 30;

/**
 * Outcome of a "jump to date" attempt. A union rather than `string | null`: the outcomes
 * need different things said to the user and are not failures of one kind.
 */
export type JumpToDateResult =
  /** The event is loaded and can be scrolled to. */
  | { kind: 'found'; eventId: string }
  /** Reachable in principle, but further back than the bounded scrollback goes. */
  | { kind: 'too-far' }
  /** The room has nothing at or after that date (a date before it existed, or the future). */
  | { kind: 'no-event' }
  /** The homeserver does not implement MSC3030 at all. */
  | { kind: 'unsupported' }
  /** The request itself did not complete — offline, rate-limited, refused, timed out. */
  | { kind: 'failed' };

/**
 * Max `scrollback` pages a date jump spends: 20 x 30 events is roughly the history people
 * scroll to by hand, and it bounds the worst case at 20 sequential requests.
 */
const MAX_JUMP_PAGES = 20;

/**
 * How long a jump waits for paging already running to end: nothing times out a
 * `/messages` request, so a hung one would otherwise block every jump in the room.
 */
export const JUMP_WAIT_MS = 30_000;

/**
 * Map a rejection onto the outcome the UI should describe.
 *
 * Only two error codes mean something specific; everything else is a REQUEST failure, not
 * a fact about the room (a captive portal, or a 429 from this feature's own scrollback
 * burst, must not read as "no messages that day"). The caller's `catchError` also catches
 * backfill `scrollback` rejections, so the default must never claim anything about the
 * room's contents.
 */
function classifyJumpFailure(err: unknown): JumpToDateResult {
  const code = (err as { errcode?: string } | null)?.errcode;
  // M_UNRECOGNIZED is what a server that never heard of the endpoint returns; the SDK
  // surfaces a 404 on the route the same way.
  if (code === 'M_UNRECOGNIZED') {
    return { kind: 'unsupported' };
  }
  // M_NOT_FOUND is the endpoint working and reporting that the room has no such event.
  if (code === 'M_NOT_FOUND') {
    return { kind: 'no-event' };
  }
  return { kind: 'failed' };
}

/** What {@link TimelinePaging} reads from, and asks of, the timeline that owns it. */
export interface TimelinePagingHost {
  /** The open room, shown or not. */
  readonly room: () => Room | null;
  /** The client the room was opened on. */
  readonly client: () => MatrixClient | null;
  readonly visible: () => boolean;
  /** The open room and its client while the Conversation is shown, else null. */
  readonly openContext: () => { client: MatrixClient; room: Room } | null;
  /** Re-project the rows from the live timeline. */
  readonly refresh: () => void;
  readonly messages: Signal<MessageView[]>;
}

/**
 * History paging for one open timeline: older pages, a refill after a rewind, and paging
 * back to an event or a date. At most one paging run is in flight; the others wait for it.
 */
export class TimelinePaging {
  private readonly _loadingOlder = signal(false);
  readonly loadingOlder = this._loadingOlder.asReadonly();
  /** Emits each time paging ends; see {@link refill}. */
  private readonly pagingIdle = new Subject<void>();

  constructor(private readonly host: TimelinePagingHost) {}

  /** Page in older history (backward pagination of the live timeline). */
  loadOlder(): Observable<void> {
    return defer(() => {
      const room = this.host.room();
      const client = this.host.client();
      if (!this.host.visible() || !room || !client || this._loadingOlder()) {
        return of(void 0);
      }
      this._loadingOlder.set(true);
      return from(scrollbackLive(client, room, SCROLLBACK)).pipe(
        tap(() => this.host.refresh()),
        // Reset on success *or* error, or a failed scrollback leaves pagination disabled.
        finalize(() => this.done()),
        map(() => void 0),
      );
    });
  }

  /**
   * Page the room back in after its live timeline was rewound to empty: to about `depth`
   * events while the Conversation is shown, at least one page; one page while it is
   * retained. The view shows the rewound timeline at once, so it ends at the newest
   * message. Starts once any paging already running ends; unsubscribing stops it after the
   * page in flight. Cold.
   */
  refill(depth: number): Observable<void> {
    return defer(() => {
      const room = this.host.room();
      const client = this.host.client();
      if (!room || !client) return of(void 0);
      this.host.refresh();
      if (this._loadingOlder()) {
        return this.pagingIdle.pipe(
          take(1),
          switchMap(() => this.refill(depth)),
        );
      }
      const target = this.host.visible() ? depth : 1;
      let stopped = false;
      this._loadingOlder.set(true);
      return from(
        this.pageBackLoop(
          client,
          room,
          () => stopped || room.getLiveTimeline().getEvents().length >= target,
        ),
      ).pipe(
        finalize(() => {
          stopped = true;
          this.done();
          this.host.refresh();
        }),
        map(() => void 0),
      );
    });
  }

  /** Paging has ended: older history may be requested again. */
  done(): void {
    this._loadingOlder.set(false);
    this.pagingIdle.next();
  }

  /**
   * Page history back until `eventId` is in the live timeline, so a jump to a pinned or
   * searched message that was never loaded has an element to scroll to. Emits whether it
   * is now loaded; bounded by {@link MAX_JUMP_PAGES}, like a date jump. Starts once any
   * paging already running ends; unsubscribing stops it after the page in flight. Cold.
   */
  loadEvent(eventId: string): Observable<boolean> {
    return defer(() => {
      const ctx = this.host.openContext();
      if (!ctx) return of(false);
      const { client, room } = ctx;
      const loaded = (): boolean => room.findEventById(eventId) !== undefined;
      if (loaded()) return of(true);
      if (this._loadingOlder()) {
        return this.afterPaging(room, () => this.loadEvent(eventId), {
          gone: false,
          timedOut: false,
        });
      }
      let stopped = false;
      this._loadingOlder.set(true);
      return from(
        this.pageBackLoop(client, room, () => stopped || loaded()),
      ).pipe(
        tap(() => this.host.refresh()),
        finalize(() => {
          stopped = true;
          this.done();
        }),
      );
    });
  }

  /**
   * Find the first message on or after `dayStartMs` and page history back until it is
   * loaded, so the caller can scroll to it. Cold; runs on subscribe.
   *
   * `timestampToEvent` (MSC3030) answers for the WHOLE room, so it can name an event
   * thousands back that this client has never seen; scrolling to an id the DOM lacks
   * silently does nothing, hence the paging loop.
   *
   * The loop is `scrollback`, extending the LIVE timeline rather than opening a windowed
   * timeline at the target: leaving the live timeline breaks read receipts and unread state.
   * The cost is reaching only dates within {@link MAX_JUMP_PAGES} pages; anything further
   * reports `too-far`.
   *
   * Every outcome is named: a silent `null` couldn't tell "the room is empty" from a server
   * that can't do this or a date before the room existed.
   */
  jumpToDate(dayStartMs: number): Observable<JumpToDateResult> {
    return defer(() => {
      const ctx = this.host.openContext();
      if (!ctx) {
        return of<JumpToDateResult>({ kind: 'no-event' });
      }
      const { client, room } = ctx;
      // Forward: the first event at or after midnight. Backward would land on the PREVIOUS
      // day's last message when the day's own messages all sit later in the day.
      return from(
        client.timestampToEvent(room.roomId, dayStartMs, Direction.Forward),
      ).pipe(
        switchMap((response) =>
          this.pageBackTo(
            client,
            room,
            response.event_id as string,
            dayStartMs,
          ),
        ),
        catchError((err: unknown) => of(classifyJumpFailure(err))),
      );
    });
  }

  /**
   * Scroll history back until `eventId` is loaded, then name something the list can
   * actually scroll to.
   *
   * The server's event id is a POSITION, not a target: `findEventById` answers for the raw
   * event, but the timeline renders only the projection. The first event of a day is often
   * an `m.reaction`, an `m.replace` edit or a hidden membership line, and in an encrypted
   * room `scrollback` resolves BEFORE decryption, so the target is momentarily a raw
   * `m.room.encrypted` the projection drops. Returning the raw id then jumps to a missing
   * element: the dialog closes, nothing moves, no error is shown.
   *
   * So the raw id only decides how far back to page; the target is the first RENDERED
   * message at or after the requested midnight.
   *
   * Paging stops early when the server runs out of history, or a room whose start has been
   * reached would burn every remaining page on empty requests. Starts once any paging
   * already running ends; unsubscribing stops it after the page in flight.
   */
  private pageBackTo(
    client: MatrixClient,
    room: Room,
    eventId: string,
    dayStartMs: number,
  ): Observable<JumpToDateResult> {
    const loaded = (): boolean => room.findEventById(eventId) !== undefined;
    return defer((): Observable<JumpToDateResult> => {
      if (loaded()) {
        return of(this.renderableFrom(dayStartMs));
      }
      if (this._loadingOlder()) {
        return this.afterPaging(
          room,
          () => this.pageBackTo(client, room, eventId, dayStartMs),
          { gone: { kind: 'too-far' }, timedOut: { kind: 'failed' } },
        );
      }
      let stopped = false;
      this._loadingOlder.set(true);
      return from(
        this.pageBackLoop(client, room, () => stopped || loaded()),
      ).pipe(
        tap(() => this.host.refresh()),
        // Reset on success *or* error, as loadOlder does; a stuck flag disables pagination.
        finalize(() => {
          stopped = true;
          this.done();
        }),
        map((reached): JumpToDateResult =>
          reached ? this.renderableFrom(dayStartMs) : { kind: 'too-far' },
        ),
      );
    });
  }

  /**
   * Run `start` once the paging already running ends: `gone` when `room` is no longer the
   * open, shown room by then, `timedOut` when paging has not ended within
   * {@link JUMP_WAIT_MS}.
   */
  private afterPaging<T>(
    room: Room,
    start: () => Observable<T>,
    outcome: { readonly gone: T; readonly timedOut: T },
  ): Observable<T> {
    return this.pagingIdle.pipe(
      take(1),
      map(() => true),
      timeout({ first: JUMP_WAIT_MS, with: () => of(false) }),
      switchMap((idle) => {
        if (!idle) return of(outcome.timedOut);
        return this.host.openContext()?.room === room
          ? start()
          : of(outcome.gone);
      }),
    );
  }

  /**
   * The first projected message at or after `dayStartMs`, or `no-event` when nothing from
   * then on renders. `messages()` is in timeline order.
   */
  private renderableFrom(dayStartMs: number): JumpToDateResult {
    const target = this.host.messages().find((m) => m.timestamp >= dayStartMs);
    return target
      ? { kind: 'found', eventId: target.id }
      : { kind: 'no-event' };
  }

  private async pageBackLoop(
    client: MatrixClient,
    room: Room,
    loaded: () => boolean,
  ): Promise<boolean> {
    for (let page = 0; page < MAX_JUMP_PAGES; page++) {
      await scrollbackLive(client, room, SCROLLBACK);
      // The user can leave during up to 20 sequential requests, and nothing unsubscribes this
      // (the subscription is tied to the PAGE, not the open room). Without this check the
      // loop keeps paging a closed room and its `finalize` clears `_loadingOlder` for
      // whichever room is open by then, stranding that room's viewport-fill loop.
      if (this.host.room() !== room) {
        return false;
      }
      if (loaded()) {
        return true;
      }
      // Not an unchanged event count: a page of thread replies, or one dropped after a gappy
      // sync, adds nothing to the live timeline while older history remains.
      if (
        room.getLiveTimeline().getPaginationToken(Direction.Backward) === null
      ) {
        return false; // start of the room: no more history to page in
      }
    }
    return false;
  }
}
