import { Injectable, computed, inject, signal } from '@angular/core';
import {
  Direction,
  MatrixEventEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import {
  EMPTY,
  defer,
  filter,
  finalize,
  from,
  map,
  of,
  type Observable,
} from 'rxjs';
import { MediaPipeline } from '@trinity/data-access/media';
import { RoomEncryptionFlags } from '@trinity/util/matrix';
import { latestGuard, type LatestToken } from '@trinity/util/ui';
import type { ConversationKey } from './conversation-messages';
import type { MessageView } from './message-presentation';
import { isRoomTimelineRow } from './normalize-timeline-event';
import { projectMessage } from './project-message';

export type ContextOutcome =
  | { readonly kind: 'opened' }
  | { readonly kind: 'not-found' | 'forbidden' | 'failed' | 'unreadable' };

// Kept out of the startup bundle until a window first opens.
const loadHistoryPages = () => import('./history-pages');

interface ContextRow {
  readonly event: MatrixEvent;
  readonly view: MessageView | null;
}

/**
 * One message with the messages around it, read from the server and never through the
 * room's live timeline. Read-only: the window lives until it is closed or replaced.
 */
@Injectable()
export class ConversationContextController {
  private readonly mediaPipeline = inject(MediaPipeline);
  private readonly windows = latestGuard();
  private token = this.windows.next();
  private key: ConversationKey | null = null;
  private client: MatrixClient | null = null;
  private encryption = new RoomEncryptionFlags();
  /** Stops following the open window's late decryptions. */
  private unwatch: (() => void)[] = [];
  private readonly rows = signal<readonly ContextRow[]>([]);
  private readonly target = signal<string | null>(null);
  private readonly olderToken = signal<string | null>(null);
  private readonly newerToken = signal<string | null>(null);
  private readonly busy = signal(false);

  /** Oldest first. */
  readonly messages = computed(() =>
    this.rows().flatMap(({ view }) => (view ? [view] : [])),
  );
  readonly targetId = this.target.asReadonly();
  readonly canLoadOlder = computed(() => this.olderToken() !== null);
  readonly canLoadNewer = computed(() => this.newerToken() !== null);
  readonly loading = this.busy.asReadonly();

  attach(key: ConversationKey, client: MatrixClient): void {
    this.key = Object.freeze({ ...key });
    this.client = client;
    this.encryption = new RoomEncryptionFlags();
    void this.encryption.refresh(client.getCrypto?.(), key.roomId);
  }

  /** Retired handles fail closed rather than following the Active Account. */
  release(): void {
    this.close();
    this.key = null;
    this.client = null;
  }

  /**
   * Cold. Replaces any open window. Completes without a value when another `open`,
   * `close` or `release` replaces it first.
   */
  open(eventId: string): Observable<ContextOutcome> {
    return defer(() => {
      this.close();
      const context = this.context();
      if (!context) return of({ kind: 'failed' } as const);
      const { client, room } = context;
      const token = this.token;
      this.busy.set(true);
      return from(
        loadHistoryPages()
          .then(({ fetchContextEvents }) =>
            fetchContextEvents(client, room.roomId, eventId),
          )
          .catch(() => 'failed' as const),
      ).pipe(
        filter(() => this.windows.isCurrent(token)),
        map((result): ContextOutcome => {
          if (typeof result === 'string') return { kind: result };
          const target = this.row(client, room, result.target);
          if (
            !target.view ||
            result.target.isRedacted() ||
            result.target.isDecryptionFailure()
          ) {
            return { kind: 'unreadable' };
          }
          this.rows.set([
            ...this.project(client, room, result.before),
            target,
            ...this.project(client, room, result.after),
          ]);
          this.target.set(eventId);
          this.olderToken.set(result.startToken);
          this.newerToken.set(result.endToken);
          return { kind: 'opened' };
        }),
        finalize(() => this.settle(token)),
      );
    });
  }

  close(): void {
    this.token = this.windows.next();
    for (const stop of this.unwatch) stop();
    this.unwatch = [];
    this.rows.set([]);
    this.target.set(null);
    this.olderToken.set(null);
    this.newerToken.set(null);
    this.busy.set(false);
  }

  loadOlder(): Observable<void> {
    return this.loadPage(Direction.Backward);
  }

  loadNewer(): Observable<void> {
    return this.loadPage(Direction.Forward);
  }

  /** One page at a time: a call while one loads completes at once. */
  private loadPage(direction: Direction): Observable<void> {
    return defer(() => {
      const older = direction === Direction.Backward;
      const fromToken = older ? this.olderToken() : this.newerToken();
      const context = this.context();
      if (!context || !fromToken || this.busy()) return EMPTY;
      const { client, room } = context;
      const token = this.token;
      this.busy.set(true);
      return from(
        loadHistoryPages().then(({ fetchHistoryEvents }) =>
          fetchHistoryEvents(client, room.roomId, fromToken, direction),
        ),
      ).pipe(
        filter(() => this.windows.isCurrent(token)),
        map(({ events, nextToken }) => {
          // Backward pages arrive newest first.
          const page = this.project(
            client,
            room,
            older ? [...events].reverse() : events,
          );
          this.rows.update((rows) =>
            older ? [...page, ...rows] : [...rows, ...page],
          );
          (older ? this.olderToken : this.newerToken).set(nextToken);
        }),
        finalize(() => this.settle(token)),
      );
    });
  }

  private settle(token: LatestToken): void {
    if (this.windows.isCurrent(token)) this.busy.set(false);
  }

  private project(
    client: MatrixClient,
    room: Room,
    events: readonly MatrixEvent[],
  ): ContextRow[] {
    return events.filter(isRoomTimelineRow).map((event) => {
      if (event.isDecryptionFailure()) this.watch(client, room, event);
      return this.row(client, room, event);
    });
  }

  private row(
    client: MatrixClient,
    room: Room,
    event: MatrixEvent,
  ): ContextRow {
    return {
      event,
      view: projectMessage(
        client,
        room,
        event,
        null,
        this.encryption.isEncrypted(room),
        this.mediaPipeline,
      ),
    };
  }

  /** History events are mapped without re-emitting, so their Decrypted fires only on them. */
  private watch(client: MatrixClient, room: Room, event: MatrixEvent): void {
    const onDecrypted = (): void => {
      const row = this.row(client, room, event);
      this.rows.update((rows) =>
        rows.map((current) => (current.event === event ? row : current)),
      );
    };
    event.on(MatrixEventEvent.Decrypted, onDecrypted);
    this.unwatch.push(() => event.off(MatrixEventEvent.Decrypted, onDecrypted));
  }

  private context(): {
    readonly client: MatrixClient;
    readonly room: Room;
  } | null {
    const room = this.key && this.client?.getRoom(this.key.roomId);
    return this.client && room ? { client: this.client, room } : null;
  }
}

export type ConversationContext = Pick<
  ConversationContextController,
  | 'open'
  | 'close'
  | 'messages'
  | 'targetId'
  | 'canLoadOlder'
  | 'canLoadNewer'
  | 'loading'
  | 'loadOlder'
  | 'loadNewer'
>;
