import {
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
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
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { MediaPipeline } from '@trinity/data-access/media';
import { SystemLineSettingsService } from '@trinity/platform-native';
import {
  RoomEncryptionFlags,
  isDisplayableMessage,
} from '@trinity/util/matrix';
import { SPOILER_LABEL } from '@trinity/runtime/i18n';
import { latestGuard, type LatestToken } from '@trinity/util/ui';
// Through the barrel, as lazy feature code imports it: this chunk then shares the startup
// chunks whole rather than splitting them, which grew the startup bundle.
import { ConversationRuntime, type ConversationHandle } from '../index';
import type { MessageView, SystemLineCategory } from './message-presentation';
import { isRoomTimelineRow } from './normalize-timeline-event';
import { projectMessage } from './project-message';
import { checkShields, rowShieldFor } from './shields';

export type ContextOutcome =
  | { readonly kind: 'opened' }
  | {
      readonly kind:
        'not-found' | 'forbidden' | 'suspended' | 'failed' | 'unreadable';
    };

// Kept out of the startup bundle until a window first opens.
const loadHistoryPages = () => import('./history-pages');

interface ContextRow {
  readonly event: MatrixEvent;
  readonly view: MessageView | null;
}

/**
 * One message of the focused Conversation with the messages around it, read from the server and
 * never through the room's live timeline. Read-only: the window lives until it is closed or
 * replaced, its injection context is destroyed, or another Conversation (or none) takes focus.
 */
export class ConversationContextController {
  private readonly runtime = inject(ConversationRuntime);
  private readonly matrix = inject(MatrixClientService);
  private readonly mediaPipeline = inject(MediaPipeline);
  private readonly spoiler = inject(SPOILER_LABEL);
  private readonly systemLines = inject(SystemLineSettingsService);
  private readonly windows = latestGuard();
  private token = this.windows.next();
  /** The Conversation the open window was read from. */
  private handle: ConversationHandle | null = null;
  private encryption = new RoomEncryptionFlags();
  /** Stops following the open window's late decryptions. */
  private unwatch: (() => void)[] = [];
  private readonly rows = signal<readonly ContextRow[]>([]);
  private readonly target = signal<string | null>(null);
  private readonly olderToken = signal<string | null>(null);
  private readonly newerToken = signal<string | null>(null);
  private readonly busy = signal(false);

  /** Oldest first, without the system lines the user hid in the room. */
  readonly messages = computed(() =>
    this.rows().flatMap(({ event, view }) =>
      view && (isDisplayableMessage(event) || this.shows(view.systemCategory))
        ? [view]
        : [],
    ),
  );
  readonly targetId = this.target.asReadonly();
  readonly canLoadOlder = computed(() => this.olderToken() !== null);
  readonly canLoadNewer = computed(() => this.newerToken() !== null);
  readonly loading = this.busy.asReadonly();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.close());
    // A room or account switch, sign-out and account removal all change or clear the focus.
    effect(() => {
      const focused = this.runtime.focused();
      untracked(() => {
        if (this.handle && focused !== this.handle) this.close();
      });
    });
  }

  /**
   * Cold. Replaces any open window. Completes without a value when another `open`,
   * `close`, the view's destruction or a focus change replaces it first.
   */
  open(eventId: string): Observable<ContextOutcome> {
    return defer(() => {
      this.close();
      const context = this.context();
      if (!context) return of({ kind: 'failed' } as const);
      const { handle, client, room } = context;
      this.handle = handle;
      this.encryption = new RoomEncryptionFlags();
      const encryption = this.encryption.refresh(
        client.getCrypto?.(),
        room.roomId,
      );
      const token = this.token;
      this.busy.set(true);
      return from(
        loadHistoryPages()
          .then(({ fetchContextEvents }) =>
            fetchContextEvents(client, room.roomId, eventId),
          )
          .then(async (result) => {
            if (typeof result === 'string') return result;
            // Marked before shown: this may be the only place these messages are read.
            await encryption;
            await checkShields(client, [
              ...result.before,
              result.target,
              ...result.after,
            ]);
            return result;
          })
          .catch(() => 'failed' as const),
      ).pipe(
        filter(() => this.current(token)),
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
    this.handle = null;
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
      if (
        !context ||
        context.handle !== this.handle ||
        !fromToken ||
        this.busy()
      )
        return EMPTY;
      const { client, room } = context;
      const token = this.token;
      this.busy.set(true);
      return from(
        loadHistoryPages().then(async ({ fetchHistoryEvents }) => {
          const page = await fetchHistoryEvents(
            client,
            room.roomId,
            fromToken,
            direction,
          );
          await checkShields(client, page.events);
          return page;
        }),
      ).pipe(
        filter(() => this.current(token)),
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

  /** Also false between a focus change and the effect that closes the window. */
  private current(token: LatestToken): boolean {
    return (
      this.windows.isCurrent(token) && this.runtime.focused() === this.handle
    );
  }

  private shows(category: SystemLineCategory | null | undefined): boolean {
    switch (category) {
      case 'membership':
        return this.systemLines.showMembership();
      case 'profile':
        return this.systemLines.showProfile();
      case 'room':
        return this.systemLines.showRoomChanges();
      case 'call':
        return true;
      default:
        // No category: a no-op change, which the room drops as well.
        return false;
    }
  }

  private settle(token: LatestToken): void {
    if (this.windows.isCurrent(token)) this.busy.set(false);
  }

  private project(
    client: MatrixClient,
    room: Room,
    events: readonly MatrixEvent[],
  ): ContextRow[] {
    const rowShield = this.rowShieldIn(room);
    return events
      .filter((event) => isRoomTimelineRow(event, room))
      .map((event) => {
        if (event.isDecryptionFailure()) this.watch(client, room, event);
        return this.row(client, room, event, rowShield);
      });
  }

  /** Build it once for the events shown together. */
  private rowShieldIn(room: Room): ReturnType<typeof rowShieldFor> {
    return rowShieldFor(room, this.encryption.isEncrypted(room));
  }

  private row(
    client: MatrixClient,
    room: Room,
    event: MatrixEvent,
    rowShield = this.rowShieldIn(room),
  ): ContextRow {
    return {
      event,
      view: projectMessage(
        client,
        room,
        event,
        // A state change is a system line, which carries no mark.
        event.isState() ? null : rowShield(event),
        this.encryption.isEncrypted(room),
        this.mediaPipeline,
        this.spoiler,
      ),
    };
  }

  /** History events are mapped without re-emitting, so their Decrypted fires only on them. */
  private watch(client: MatrixClient, room: Room, event: MatrixEvent): void {
    const onDecrypted = async (): Promise<void> => {
      await checkShields(client, [event]);
      const row = this.row(client, room, event);
      this.rows.update((rows) =>
        rows.map((current) => (current.event === event ? row : current)),
      );
    };
    event.on(MatrixEventEvent.Decrypted, onDecrypted);
    this.unwatch.push(() => event.off(MatrixEventEvent.Decrypted, onDecrypted));
  }

  private context(): {
    readonly handle: ConversationHandle;
    readonly client: MatrixClient;
    readonly room: Room;
  } | null {
    const handle = this.runtime.focused();
    const client = handle && this.matrix.clientFor(handle.key.accountId);
    const room = client?.getRoom(handle?.key.roomId);
    return handle && client && room ? { handle, client, room } : null;
  }
}
